// Etiquetagem por impressão direta (opt-in por PC): o Nexus aloca os EPCs do
// job e este app manda o ZPL pra impressora RFID (`impressora_rfid_enviar`),
// uma etiqueta por chamada, em série e SEM retentativa de envio (reenviar o
// mesmo ZPL pode gerar duas etiquetas com o mesmo EPC). O caminho da iTAG
// (`lib/itag/iprint.ts`) continua o padrão e não passa por aqui.
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { ApiError, codigoDoErro } from "./api";
import { getDeviceConfig } from "./devices";
import type { PrintJobResult } from "./itag/iprint";
import { textoDoErro } from "./impressoraRfid";
import { decodeSgtin96Detalhado } from "./sgtin";
import * as printJobsService from "../services/printJobs";
import type { EtiquetaAlocada } from "../services/printJobs";
import {
  contarPresos,
  definirDesfecho,
  descartarPendentes,
  logarDescartados,
  marcarEnviando,
  mensagemDescartados,
  registrarPendentes,
  removerPendentes,
  respostaDefinitiva,
  type FlushDeps,
} from "./etiquetagemDiretaPendentes";

/** Confirma ao Nexus a cada N etiquetas enviadas. */
export const CONFIRMAR_A_CADA = 25;
const TENTATIVAS_CONFIRMAR = 3;
const ESPERA_CONFIRMAR_MS = 700;
const DESCRICAO_MAX = 80;

export type SinalDireto = { interrompido: boolean };

export type DiretoDeps = Partial<FlushDeps> & {
  enviar: (destino: string, etiqueta: { descricao: string; ean: string; epcHex: string; confirmar: boolean }) => Promise<unknown>;
  alocar: (jobId: string) => Promise<EtiquetaAlocada[]>;
  confirmar: (jobId: string, epcs: string[]) => Promise<unknown>;
  esperar: (ms: number) => Promise<void>;
};

const depsPadrao: DiretoDeps = {
  enviar: (destino, etiqueta) => invoke("impressora_rfid_enviar", { destino, etiqueta }),
  alocar: printJobsService.alocarEpcs,
  confirmar: printJobsService.confirmarEpcsImpressos,
  esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
};

// ── Estado da impressão (no módulo: sobrevive à remontagem do componente) ──

export type EstadoDireto = {
  jobId: string;
  rotulo: string;
  feitas: number;
  total: number;
  interrompendo: boolean;
};

let estado: EstadoDireto | null = null;
const ouvintes = new Set<() => void>();

function definirEstado(e: EstadoDireto | null): void {
  estado = e;
  ouvintes.forEach((f) => f());
}

export function subscreverEstadoDireto(f: () => void): () => void {
  ouvintes.add(f);
  return () => ouvintes.delete(f);
}

export function estadoDireto(): EstadoDireto | null {
  return estado;
}

/** Hook: progresso e "interrompendo" da impressão direta em andamento. */
export function useEstadoDireto(): EstadoDireto | null {
  return useSyncExternalStore(subscreverEstadoDireto, estadoDireto, estadoDireto);
}

// Uma impressão direta por vez por estação. O chamador reserva ANTES do
// primeiro await (duplo clique não cria dois jobs) e libera no fim.
let reservado = false;
let sinalAtual: SinalDireto | null = null;

export function reservarDireto(): boolean {
  if (reservado) return false;
  reservado = true;
  return true;
}

export function liberarDireto(): void {
  reservado = false;
}

export function impressaoDiretaEmAndamento(): boolean {
  return reservado;
}

export function interromperImpressaoDireta(): void {
  if (sinalAtual) sinalAtual.interrompido = true;
  if (estado) definirEstado({ ...estado, interrompendo: true });
}

/** O ✕ do job não pode cancelar por baixo do laço de impressão: recusa se ele está imprimindo aqui. */
export function recusaCancelarJobDireto(jobId: string): string | null {
  return estado?.jobId === jobId ? "Interrompa a impressão antes de cancelar." : null;
}

// ── Validação do que o Nexus alocou ──

export class AlocacaoInvalidaError extends Error {}

/** Confere TUDO antes de imprimir qualquer etiqueta. Lança `AlocacaoInvalidaError`. */
export function validarAlocacao(etiquetas: EtiquetaAlocada[], totalEsperado?: number): void {
  const falha = (m: string) => {
    throw new AlocacaoInvalidaError(`Alocação do Nexus inválida (${m}). Nada foi impresso; avise a T.I.`);
  };
  if (etiquetas.length === 0) falha("nenhuma etiqueta");
  if (typeof totalEsperado === "number" && etiquetas.length !== totalEsperado) {
    falha(`vieram ${etiquetas.length} etiquetas, o job tem ${totalEsperado}`);
  }
  const epcs = new Set<string>();
  const ordens = new Set<number>();
  for (const e of etiquetas) {
    if (!/^[0-9A-F]{24}$/.test(e.epc ?? "")) falha(`EPC malformado: ${String(e.epc)}`);
    if (!/^\d{13}$/.test(e.ean13 ?? "")) falha(`EAN malformado: ${String(e.ean13)}`);
    const d = decodeSgtin96Detalhado(e.epc);
    if (!d || !d.exato) falha(`EPC ${e.epc} fora do layout Nexus`);
    else if (d.ean !== e.ean13) falha(`EPC ${e.epc} não corresponde ao EAN ${e.ean13}`);
    if (epcs.has(e.epc)) falha(`EPC repetido: ${e.epc}`);
    if (ordens.has(e.ordem)) falha(`ordem repetida: ${e.ordem}`);
    epcs.add(e.epc);
    ordens.add(e.ordem);
  }
}

/** Descrição pra etiqueta: sem `^` e `~` (comandos do ZPL), 80 code points, `sku` se ficar vazia. */
export function descricaoDaEtiqueta(e: Pick<EtiquetaAlocada, "descricao" | "sku" | "ean13">): string {
  const limpa = (t: string) => Array.from((t ?? "").replace(/[\^~]/g, "")).slice(0, DESCRICAO_MAX).join("").trim();
  return limpa(e.descricao) || limpa(e.sku) || e.ean13;
}

function faltaramPorTamanho(etiquetas: EtiquetaAlocada[], saiu: Set<string>): Record<string, number> {
  const r: Record<string, number> = {};
  for (const e of etiquetas) {
    if (e.impressoEm || saiu.has(e.epc)) continue;
    r[e.tamanho] = (r[e.tamanho] ?? 0) + 1;
  }
  return r;
}

export function textoFaltaram(f: Record<string, number>): string {
  const partes = Object.entries(f).map(([t, n]) => `${t} ${n}`);
  return partes.length > 0 ? `Faltaram: ${partes.join(", ")}.` : "";
}

export type DiretoParada =
  | "completo"
  | "interrompido"
  | "erro_impressao"
  | "erro_registro"
  | "erro_descartado";

export type DiretoResultado = {
  parada: DiretoParada;
  /** Etiquetas confirmadas ao Nexus (inclui as já confirmadas antes). */
  impressas: number;
  total: number;
  /** Enviadas à impressora mas sem confirmação no Nexus (`erro_registro`). */
  semRegistro: number;
  /** EPCs que o Nexus recusou de forma definitiva (`erro_descartado`). */
  descartados: string[];
  /** O que não saiu, por tamanho. */
  faltaram: Record<string, number>;
  erro?: string;
};

/** Executa o job direto: valida, aloca, imprime em série, confirma em lotes. */
export async function executarImpressaoDireta(
  p: {
    jobId: string;
    destino: string;
    sinal: SinalDireto;
    /** Total de etiquetas do job (soma dos itens), conferido contra o `alocar`. */
    totalEsperado?: number;
    onProgresso?: (feitas: number, total: number) => void;
  },
  deps: DiretoDeps = depsPadrao,
): Promise<DiretoResultado> {
  const etiquetas = await deps.alocar(p.jobId);
  validarAlocacao(etiquetas, p.totalEsperado);
  const total = etiquetas.length;
  let impressas = etiquetas.filter((e) => e.impressoEm).length;
  const pendentes = etiquetas.filter((e) => !e.impressoEm);
  // Lista em memória dos enviados ainda não confirmados (a confirmação usa
  // ESTA lista, não só o storage).
  let naoConfirmados: string[] = [];
  const saiu = new Set<string>();
  let descartados: string[] = [];
  p.onProgresso?.(impressas, total);

  type Falha = { tipo: "rede"; erro: string } | { tipo: "descartado"; erro: string };
  const confirmarPendentes = async (): Promise<Falha | null> => {
    if (naoConfirmados.length === 0) return null;
    let ultimo = "";
    for (let t = 0; t < TENTATIVAS_CONFIRMAR; t++) {
      if (t > 0) await deps.esperar(ESPERA_CONFIRMAR_MS * t);
      try {
        await deps.confirmar(p.jobId, naoConfirmados);
        removerPendentes(p.jobId, naoConfirmados);
        impressas += naoConfirmados.length;
        naoConfirmados = [];
        return null;
      } catch (e) {
        if (respostaDefinitiva(e)) {
          const erro = textoDoErro(e);
          descartados = [...naoConfirmados];
          descartarPendentes(p.jobId);
          naoConfirmados = [];
          logarDescartados(p.jobId, descartados, erro);
          return { tipo: "descartado", erro };
        }
        ultimo = textoDoErro(e);
      }
    }
    return { tipo: "rede", erro: ultimo };
  };

  const fechar = (parada: DiretoParada, erro?: string): DiretoResultado => ({
    parada,
    impressas,
    total,
    semRegistro: naoConfirmados.length,
    descartados,
    faltaram: faltaramPorTamanho(etiquetas, saiu),
    ...(erro ? { erro } : {}),
  });
  const falhaDeRegistro = (f: Falha) =>
    f.tipo === "descartado" ? fechar("erro_descartado", f.erro) : fechar("erro_registro", f.erro);

  for (const et of pendentes) {
    if (p.sinal.interrompido) {
      const f = await confirmarPendentes();
      return f ? falhaDeRegistro(f) : fechar("interrompido");
    }
    const payload = {
      descricao: descricaoDaEtiqueta(et),
      ean: et.ean13,
      epcHex: et.epc,
      confirmar: false,
    };
    // ANTES de enviar, e conferido: se não persistiu, lança e nada é enviado.
    try {
      marcarEnviando(p.jobId, et.epc);
    } catch (e) {
      const f = await confirmarPendentes();
      if (f) return falhaDeRegistro(f);
      return fechar("erro_impressao", textoDoErro(e));
    }
    saiu.add(et.epc);
    naoConfirmados.push(et.epc);
    try {
      await deps.enviar(p.destino, payload);
    } catch (e) {
      // SEM nova tentativa. Pode ter saído: o EPC segue marcado e é registrado.
      const f = await confirmarPendentes();
      if (f) return falhaDeRegistro(f);
      return fechar("erro_impressao", `${textoDoErro(e)}. Confira se a última etiqueta saiu`);
    }
    if (naoConfirmados.length >= CONFIRMAR_A_CADA) {
      const f = await confirmarPendentes();
      if (f) return falhaDeRegistro(f);
    }
    p.onProgresso?.(impressas + naoConfirmados.length, total);
  }

  const f = await confirmarPendentes();
  if (f) return falhaDeRegistro(f);
  p.onProgresso?.(impressas, total);
  return fechar("completo");
}

/** Mensagem pro operador a partir de um erro da API na criação/alocação do job direto. */
export function mensagemErroDireta(e: unknown): string {
  if (e instanceof ApiError) {
    const codigo = codigoDoErro(e.body);
    if (codigo === "emissao_nexus_desligada") {
      return "A impressão direta está desligada no Nexus. Desligue a opção em Configurações pra imprimir pela iTAG.";
    }
    if (codigo === "job_aberto_outro_emissor") {
      return "Este lote tem uma impressão em aberto pelo outro caminho (iTAG ou direta). Conclua ou cancele essa antes.";
    }
    if (codigo === "job_grande_demais") {
      const max = (e.body as { maximo?: unknown } | undefined)?.maximo;
      return typeof max === "number"
        ? `Quantidade grande demais pra impressão direta. O máximo é ${max} etiquetas por job.`
        : "Quantidade grande demais pra impressão direta.";
    }
    if (codigo === "epc_colidiu") {
      return "O Nexus recusou a alocação dos EPCs (colisão). Avise a T.I.; nada foi impresso.";
    }
    if (e.status === 400 && /emissor/i.test(safeJson(e.body))) {
      return "O servidor ainda não tem a impressão direta. Desligue a opção em Configurações pra imprimir pela iTAG.";
    }
  }
  return textoDoErro(e);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return "";
  }
}

export const MSG_PRESOS = (n: number) =>
  `${n} etiquetas impressas ainda não foram registradas no Nexus. O app tenta de novo sozinho; não cancele este job.`;

/**
 * Antes de qualquer job direto novo: registra o que ficou pendente e, se
 * sobrou EPC que não subiu, devolve a mensagem que bloqueia o job (senão null).
 */
export async function prepararDireto(): Promise<string | null> {
  await registrarPendentes().catch(() => undefined);
  const n = contarPresos();
  return n > 0 ? MSG_PRESOS(n) : null;
}

export function destinoDireto(): string | null {
  const { etiquetagemDireta } = getDeviceConfig();
  const d = etiquetagemDireta.destino.trim();
  return etiquetagemDireta.ativo && d ? d : null;
}

/**
 * Roda o job direto e devolve no mesmo formato do caminho da iTAG: sucesso só
 * quando TODAS as etiquetas saíram e foram registradas. O chamador já deve ter
 * reservado (`reservarDireto`). Falha com `jobAberto` = há EPC por registrar:
 * o job NÃO é fechado agora (o desfecho fica guardado junto da pendência).
 */
export async function imprimirDireto(
  p: {
    jobId: string;
    destino: string;
    rotulo?: string;
    totalEsperado?: number;
    onProgresso?: (feitas: number, total: number) => void;
  },
  deps?: DiretoDeps,
): Promise<PrintJobResult> {
  const sinal: SinalDireto = { interrompido: false };
  sinalAtual = sinal;
  definirEstado({
    jobId: p.jobId,
    rotulo: p.rotulo ?? "",
    feitas: 0,
    total: p.totalEsperado ?? 0,
    interrompendo: false,
  });
  try {
    let r: DiretoResultado;
    try {
      r = await executarImpressaoDireta(
        {
          ...p,
          sinal,
          onProgresso: (feitas, total) => {
            if (estado) definirEstado({ ...estado, feitas, total });
            p.onProgresso?.(feitas, total);
          },
        },
        deps,
      );
    } catch (e) {
      return { success: false, error: mensagemErroDireta(e) };
    }
    if (r.parada === "completo") {
      return {
        success: true,
        epcs: [],
        count: r.impressas,
        requestedCount: r.total,
        partial: false,
        codigoInventario: null,
        polled: false,
      };
    }
    if (r.parada === "erro_descartado") {
      // Descartado nunca é sucesso: erro próprio, o job é marcado como falho.
      const falt = textoFaltaram(r.faltaram);
      return {
        success: false,
        error: `${mensagemDescartados(r.descartados.length, r.erro ?? "")}${falt ? ` ${falt}` : ""}`,
      };
    }
    // Saíram da impressora: confirmadas + as ainda sem registro.
    const base = `${r.impressas + r.semRegistro} de ${r.total} impressas`;
    const falt = textoFaltaram(r.faltaram);
    const fim = ` O lote continua na fila: use a impressão manual pra completar o restante.`;
    let motivo: string;
    if (r.parada === "interrompido") motivo = "interrompido pelo operador";
    else if (r.parada === "erro_impressao") motivo = `erro na impressora: ${r.erro}`;
    else
      motivo =
        `não foi possível registrar no Nexus (${r.erro}); ` +
        `${r.semRegistro} etiqueta(s) saíram da impressora sem registro`;
    const msg = `${base}, ${motivo}.${falt ? ` ${falt}` : ""}${fim}`;
    if (r.parada === "erro_registro") {
      // NÃO fecha o job: o app registra os EPCs sozinho e só então aplica este desfecho.
      definirDesfecho(p.jobId, { tipo: "falhar", mensagem: msg });
      return { success: false, error: MSG_PRESOS(contarPresos()), jobAberto: true };
    }
    return { success: false, error: msg };
  } finally {
    sinalAtual = null;
    definirEstado(null);
  }
}
