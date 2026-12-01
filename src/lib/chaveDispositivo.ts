// Identidade do aparelho para o login por rosto. A chave privada ECDSA P-256 mora no cofre do SO, no lado
// Rust (`src-tauri/src/dispositivo.rs`), e NUNCA chega aqui: o webview só pede assinaturas. O que fica no
// `localStorage` não é secreto (id, tipo e nome do dispositivo registrado).

import { invoke } from "@tauri-apps/api/core";
import {
  DISPOSITIVO_ASSINATURA_HEADER,
  DISPOSITIVO_HEADER,
  DISPOSITIVO_TS_HEADER,
  mensagemParaAssinatura,
} from "./assinatura";
import { agoraDoServidor } from "./relogio";
import { marcarRostoDesligado } from "./rostoDesligado";

const KEY = "berzerk_dispositivo_v1";

export type TipoDispositivo = "coletor" | "bancada";

export type DispositivoLocal = {
  dispositivoId: string;
  tipo: TipoDispositivo;
  nome: string;
};

let atual: DispositivoLocal | null = carregar();
const ouvintes = new Set<(d: DispositivoLocal | null) => void>();

function carregar(): DispositivoLocal | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<DispositivoLocal>;
    return p?.dispositivoId && p?.nome && (p.tipo === "bancada" || p.tipo === "coletor")
      ? { dispositivoId: p.dispositivoId, tipo: p.tipo, nome: p.nome }
      : null;
  } catch {
    return null;
  }
}

function definir(novo: DispositivoLocal | null): void {
  atual = novo;
  try {
    if (novo) localStorage.setItem(KEY, JSON.stringify(novo));
    else localStorage.removeItem(KEY);
  } catch {
    /* sem storage: vale só nesta execução */
  }
  for (const fn of ouvintes) {
    try {
      fn(novo);
    } catch (err) {
      console.warn("[dispositivo] ouvinte falhou:", err);
    }
  }
}

/** A bancada registrada, ou `null` (não registrada: o app segue só com o Google). */
export function getDispositivo(): DispositivoLocal | null {
  return atual;
}

export function onDispositivoChange(fn: (d: DispositivoLocal | null) => void): () => void {
  ouvintes.add(fn);
  return () => {
    ouvintes.delete(fn);
  };
}

/** Grava o registro local (depois de o Nexus aceitar a chave). */
export function guardarDispositivo(d: DispositivoLocal): void {
  definir(d);
}

/**
 * Boot: o registro só vale se a chave ainda está no cofre. Cofre LIMPO/trocado (a consulta respondeu "não
 * tem") = não registrada, e o registro local some junto (senão o app assinaria sem chave). Já um ERRO do
 * cofre (trancado, serviço fora do ar, passageiro) NÃO apaga nada: o registro segue no disco e o rosto fica
 * desligado só em memória nesta execução, com aviso discreto no Login. Só 401 `dispositivo_nao_autorizado`
 * revogado/desconhecido apaga o registro (ver `api.ts`).
 */
export async function conferirDispositivoNoBoot(): Promise<void> {
  if (!atual) return;
  try {
    const tem = await invoke<boolean>("dispositivo_tem_chave");
    if (!tem) definir(null);
  } catch (err) {
    console.warn("[dispositivo] cofre indisponível no boot:", err instanceof Error ? err.message : "erro");
    marcarRostoDesligado("cofre");
  }
}

export function gerarChave(): Promise<string> {
  return invoke<string>("dispositivo_gerar_chave");
}

/** Apaga a chave do cofre e o registro local (revogado, desconhecido ou registro que falhou). */
export async function apagarDispositivo(): Promise<void> {
  definir(null);
  try {
    await invoke("dispositivo_apagar");
  } catch (err) {
    console.warn("[dispositivo] não consegui apagar a chave do cofre:", err);
  }
}

export function assinarMensagem(mensagem: string): Promise<string> {
  return invoke<string>("dispositivo_assinar", { mensagem });
}

/** Headers de assinatura de UMA request. `corpoSha256Hex` vazio = sem corpo. */
export async function cabecalhosAssinados(input: {
  metodo: string;
  caminho: string;
  corpoSha256Hex: string;
}): Promise<Record<string, string>> {
  const d = atual;
  if (!d) throw new Error("Esta bancada não está registrada.");
  const ts = agoraDoServidor();
  const assinatura = await assinarMensagem(mensagemParaAssinatura({ ...input, ts }));
  return {
    [DISPOSITIVO_HEADER]: d.dispositivoId,
    [DISPOSITIVO_TS_HEADER]: String(ts),
    [DISPOSITIVO_ASSINATURA_HEADER]: assinatura,
  };
}

/** Parâmetros da assinatura do `$connect` do WebSocket (`WS\n$connect\n<ts>\n`). */
export async function parametrosAssinadosDoWs(): Promise<{ dispositivo: string; ts: string; assinatura: string }> {
  const d = atual;
  if (!d) throw new Error("Esta bancada não está registrada.");
  const ts = agoraDoServidor();
  const assinatura = await assinarMensagem(
    mensagemParaAssinatura({ metodo: "WS", caminho: "$connect", ts, corpoSha256Hex: "" }),
  );
  return { dispositivo: d.dispositivoId, ts: String(ts), assinatura };
}

/** `windows` | `linux` | `macos`, pelo user agent do webview. */
export function plataformaDoAparelho(ua: string = typeof navigator !== "undefined" ? navigator.userAgent : ""): string {
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "macos";
  if (/Linux|X11/i.test(ua)) return "linux";
  return "windows";
}
