// Sessão por rosto (`bzr_…`) — a outra identidade do app, ao lado do Google (Cognito).
//
// Estados: `nenhuma | ativa | bloqueada`. "Bloqueada" é ausência: a pessoa continua dona da sessão, a mesa
// e o lote ficam como estão, e só o rosto dela (ou outro rosto, que troca de usuário) destrava.
//
// O token e os dados moram no cofre do SO (comandos Rust `sessao_rosto_*`), não no `localStorage`. A cópia
// em memória é a fonte síncrona do render; o cofre é só persistência (gravação best-effort).

import { invoke } from "@tauri-apps/api/core";
import type { TipoDispositivo } from "./chaveDispositivo";

export type DadosSessaoRosto = {
  token: string;
  /** ISO. */
  expiraEm: string;
  usuario: { id: string; nome: string };
  /** `null` = sem bloqueio por ausência. */
  inatividadeMinutos: number | null;
  tipoDispositivo: TipoDispositivo;
};

export type EstadoSessaoRosto =
  | { estado: "nenhuma" }
  | { estado: "ativa"; dados: DadosSessaoRosto }
  | { estado: "bloqueada"; dados: DadosSessaoRosto };

const NENHUMA: EstadoSessaoRosto = { estado: "nenhuma" };

let atual: EstadoSessaoRosto = NENHUMA;
const ouvintes = new Set<(e: EstadoSessaoRosto) => void>();

function publicar(novo: EstadoSessaoRosto): void {
  atual = novo;
  for (const fn of ouvintes) {
    try {
      fn(novo);
    } catch (err) {
      console.warn("[sessao-rosto] ouvinte falhou:", err);
    }
  }
}

/** Grava a sessão no cofre (nunca loga o conteúdo). */
function persistir(e: EstadoSessaoRosto): void {
  const trabalho =
    e.estado === "nenhuma"
      ? invoke("sessao_rosto_apagar")
      : invoke("sessao_rosto_guardar", { json: JSON.stringify({ bloqueada: e.estado === "bloqueada", ...e.dados }) });
  Promise.resolve(trabalho).catch((err: unknown) => {
    console.warn("[sessao-rosto] falha ao persistir no cofre:", err instanceof Error ? err.message : "erro");
  });
}

export function getEstadoSessaoRosto(): EstadoSessaoRosto {
  return atual;
}

/** Dados da sessão, ativa OU bloqueada (`null` = sem sessão por rosto). */
export function getSessaoRostoSync(): DadosSessaoRosto | null {
  return atual.estado === "nenhuma" ? null : atual.dados;
}

export function sessaoRostoBloqueada(): boolean {
  return atual.estado === "bloqueada";
}

export function onSessaoRostoChange(fn: (e: EstadoSessaoRosto) => void): () => void {
  ouvintes.add(fn);
  return () => {
    ouvintes.delete(fn);
  };
}

/** Boot: relê a sessão do cofre. Expirada ou ilegível = sem sessão (e some do cofre). */
export async function carregarSessaoRosto(agora: number = Date.now()): Promise<void> {
  let json: string | null = null;
  try {
    json = await invoke<string | null>("sessao_rosto_ler");
  } catch (err) {
    console.warn("[sessao-rosto] cofre indisponível no boot:", err instanceof Error ? err.message : "erro");
    return;
  }
  if (!json) return;
  const lida = interpretarSessaoGuardada(json, agora);
  if (!lida) {
    persistir(NENHUMA);
    return;
  }
  publicar(lida);
}

/** Apaga do cofre uma sessão guardada que não serve mais (bancada sem chave, por exemplo). */
export function descartarSessaoGuardada(): void {
  persistir(NENHUMA);
}

/** Interpreta o JSON do cofre. Pura (testada). */
export function interpretarSessaoGuardada(json: string, agora: number): EstadoSessaoRosto | null {
  try {
    const p = JSON.parse(json) as Partial<DadosSessaoRosto> & { bloqueada?: boolean };
    if (
      !p ||
      typeof p.token !== "string" ||
      !p.token.startsWith("bzr_") ||
      typeof p.expiraEm !== "string" ||
      !p.usuario?.id ||
      (p.tipoDispositivo !== "bancada" && p.tipoDispositivo !== "coletor")
    )
      return null;
    const expira = Date.parse(p.expiraEm);
    if (!Number.isFinite(expira) || expira <= agora) return null;
    const dados: DadosSessaoRosto = {
      token: p.token,
      expiraEm: p.expiraEm,
      usuario: { id: p.usuario.id, nome: p.usuario.nome ?? "" },
      inatividadeMinutos: typeof p.inatividadeMinutos === "number" ? p.inatividadeMinutos : null,
      tipoDispositivo: p.tipoDispositivo,
    };
    return { estado: p.bloqueada ? "bloqueada" : "ativa", dados };
  } catch {
    return null;
  }
}

/** Sessão nova (identificar, liberação ou troca de usuário no desbloqueio): nasce ativa. */
export function iniciarSessaoRosto(dados: DadosSessaoRosto): void {
  const e: EstadoSessaoRosto = { estado: "ativa", dados };
  publicar(e);
  persistir(e);
}

/** Ausência: ativa → bloqueada (idempotente; sem sessão não faz nada). */
export function bloquearSessaoRosto(): void {
  if (atual.estado !== "ativa") return;
  const e: EstadoSessaoRosto = { estado: "bloqueada", dados: atual.dados };
  largarFoco();
  publicar(e);
  persistir(e);
}

/** Mesmo rosto desbloqueou: volta a ativa; `expiraEm` novo se o servidor mandou. */
export function desbloquearSessaoRosto(expiraEm?: string): void {
  if (atual.estado === "nenhuma") return;
  const dados = expiraEm ? { ...atual.dados, expiraEm } : atual.dados;
  const e: EstadoSessaoRosto = { estado: "ativa", dados };
  publicar(e);
  persistir(e);
}

/** Sem sessão por rosto (sair, inválida, dispositivo revogado). */
export function limparSessaoRosto(): void {
  if (atual.estado === "nenhuma") return;
  publicar(NENHUMA);
  persistir(NENHUMA);
}

// ── Guarda de teclado enquanto bloqueada ─────────────────────────────────────
// Vários módulos escutam `keydown` na `window` (atalhos da expedição, leitor "keyboard wedge" do RFID…) e
// popovers/diálogos em portal ficam FORA da árvore `inert`. Registrado AQUI, no carregamento do módulo, este
// listener é o primeiro da fila de captura da `window`: com a sessão bloqueada nenhum evento de teclado chega
// a eles (`stopImmediatePropagation`), e o que não é do overlay (nem do aviso de atualização obrigatória)
// também perde a ação padrão (`preventDefault`: Enter num botão em foco, Tab, Espaço). Dentro da zona livre
// (`data-berzerk-teclado-livre`) a ação padrão fica: Enter/Espaço num botão do overlay continuam clicando.
/** Marca o contêiner (overlay de ausência, tela de atualização) em que o teclado continua funcionando. */
export const ATRIBUTO_TECLADO_LIVRE = "data-berzerk-teclado-livre";

export function alvoNaZonaLivre(alvo: EventTarget | null): boolean {
  return alvo instanceof Element && alvo.closest(`[${ATRIBUTO_TECLADO_LIVRE}]`) !== null;
}

if (typeof window !== "undefined") {
  for (const tipo of ["keydown", "keyup", "keypress"] as const) {
    window.addEventListener(
      tipo,
      (ev) => {
        if (atual.estado !== "bloqueada") return;
        if (!alvoNaZonaLivre(ev.target)) ev.preventDefault();
        ev.stopImmediatePropagation();
      },
      true,
    );
  }
}

/** Ao bloquear: tira o foco de quem o tinha (botão, campo, item de menu) pra nada ficar "armado" por baixo. */
function largarFoco(): void {
  if (typeof document === "undefined") return;
  const ativo = document.activeElement;
  if (ativo instanceof HTMLElement && ativo !== document.body && !alvoNaZonaLivre(ativo)) ativo.blur();
}
