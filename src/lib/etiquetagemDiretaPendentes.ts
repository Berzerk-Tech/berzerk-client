// Pendências DURÁVEIS da etiquetagem direta. Etiqueta que saiu da impressora
// nunca pode perder o EPC no servidor: antes de mandar cada etiqueta, o EPC
// entra aqui (registrar a mais é inofensivo, a menos não é) e só sai quando o
// Nexus confirma (`epcs/impressos`). Sobrevive a crash/fechamento do app. O
// desfecho do job (concluir/falhar) que falta aplicar fica junto, e só é
// aplicado depois que todos os EPCs do job subiram.
import { ApiError } from "./api";
import { textoDoErro } from "./impressoraRfid";
import { logAction } from "../services/actionLog";
import * as printJobsService from "../services/printJobs";

const CHAVE = "berzerk_etiquetagem_direta_pendentes_v1";
const BLOCO = 500;

export type Desfecho = { tipo: "concluir"; impressas: number } | { tipo: "falhar"; mensagem: string };
type Entrada = { jobId: string; epcs: string[]; desfecho?: Desfecho };

export type FlushDeps = {
  confirmar: (jobId: string, epcs: string[]) => Promise<unknown>;
  concluir: (jobId: string, impressas: number) => Promise<unknown>;
  falhar: (jobId: string, mensagem: string) => Promise<unknown>;
};

export const flushDepsPadrao: FlushDeps = {
  confirmar: printJobsService.confirmarEpcsImpressos,
  concluir: (j, n) => printJobsService.markDone(j, n),
  falhar: (j, m) => printJobsService.markFailed(j, m),
};

function ler(): Entrada[] {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE) ?? "[]");
    return Array.isArray(v) ? (v as Entrada[]).filter((e) => e && typeof e.jobId === "string" && Array.isArray(e.epcs)) : [];
  } catch {
    return [];
  }
}

function gravar(lista: Entrada[]): void {
  try {
    if (lista.length === 0) localStorage.removeItem(CHAVE);
    else localStorage.setItem(CHAVE, JSON.stringify(lista));
  } catch {
    /* sem storage: só perde a durabilidade */
  }
}

function mexer(jobId: string, fn: (e: Entrada) => void): void {
  const lista = ler();
  let e = lista.find((x) => x.jobId === jobId);
  if (!e) {
    e = { jobId, epcs: [] };
    lista.push(e);
  }
  fn(e);
  gravar(lista.filter((x) => x.epcs.length > 0 || x.desfecho));
}

/** Chamar ANTES de mandar a etiqueta pra impressora. */
export function marcarEnviando(jobId: string, epc: string): void {
  mexer(jobId, (e) => {
    if (!e.epcs.includes(epc)) e.epcs.push(epc);
  });
}

export function definirDesfecho(jobId: string, desfecho: Desfecho): void {
  mexer(jobId, (e) => {
    e.desfecho = desfecho;
  });
}

export function presosDoJob(jobId: string): number {
  return ler().find((e) => e.jobId === jobId)?.epcs.length ?? 0;
}

/** O job tem EPC por registrar ou desfecho por aplicar. */
export function temPendencia(jobId: string): boolean {
  return ler().some((e) => e.jobId === jobId);
}

export function contarPresos(): number {
  return ler().reduce((s, e) => s + e.epcs.length, 0);
}

export function temPendenciaQualquer(): boolean {
  return ler().length > 0;
}

/** Resposta definitiva do servidor: não adianta tentar de novo. */
function definitivo(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 409 || e.status === 422);
}

let fila: Promise<unknown> = Promise.resolve();

export type ResultadoFlush = { presos: number; fechados: number; erro: string | null };

async function executar(deps: FlushDeps): Promise<ResultadoFlush> {
  let fechados = 0;
  let erro: string | null = null;
  for (const entrada of ler()) {
    const { jobId } = entrada;
    for (let i = 0; i < entrada.epcs.length; i += BLOCO) {
      const bloco = entrada.epcs.slice(i, i + BLOCO);
      try {
        await deps.confirmar(jobId, bloco);
        mexer(jobId, (e) => {
          e.epcs = e.epcs.filter((x) => !bloco.includes(x));
        });
      } catch (e) {
        if (definitivo(e)) {
          console.warn(`[etiquetagem-direta] pendência do job ${jobId} descartada:`, e);
          logAction({
            action: "pendencia_descartada",
            jobId,
            details: { epcs: entrada.epcs.length, erro: textoDoErro(e) },
          });
          mexer(jobId, (x) => {
            x.epcs = [];
          });
          break;
        }
        erro = textoDoErro(e);
        break; // rede/5xx: mantém e tenta depois
      }
    }
    const atual = ler().find((e) => e.jobId === jobId);
    if (atual && atual.epcs.length === 0 && atual.desfecho) {
      try {
        if (atual.desfecho.tipo === "concluir") await deps.concluir(jobId, atual.desfecho.impressas);
        else await deps.falhar(jobId, atual.desfecho.mensagem);
        fechados++;
        mexer(jobId, (x) => {
          x.desfecho = undefined;
        });
      } catch (e) {
        if (definitivo(e)) {
          console.warn(`[etiquetagem-direta] desfecho do job ${jobId} descartado:`, e);
          mexer(jobId, (x) => {
            x.desfecho = undefined;
          });
        } else {
          erro = textoDoErro(e);
        }
      }
    }
  }
  return { presos: contarPresos(), fechados, erro };
}

/**
 * Manda `impressos` de tudo que está pendente (por job, blocos de até 500) e,
 * quando o job fica sem EPC por subir, aplica o desfecho guardado. Serializada.
 */
export function registrarPendentes(deps: FlushDeps = flushDepsPadrao): Promise<ResultadoFlush> {
  const p = fila.then(() => executar(deps));
  fila = p.catch(() => undefined);
  return p;
}
