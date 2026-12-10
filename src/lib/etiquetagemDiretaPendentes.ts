// Pendências DURÁVEIS da etiquetagem direta. Etiqueta que saiu da impressora
// precisa ter o EPC registrado no Nexus (`epcs/impressos`, aceito com o job em
// qualquer status): antes de mandar cada etiqueta, o EPC entra aqui (registrar
// a mais é inofensivo, a menos não é) e só sai quando o Nexus confirma.
// Sobrevive a crash/fechamento do app. O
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
    /* sem storage: `marcarEnviando` confere e recusa */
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

/**
 * Chamar ANTES de mandar a etiqueta pra impressora. Relê o storage e confere:
 * se não persistiu, LANÇA (o job para antes de enviar a etiqueta).
 */
export function marcarEnviando(jobId: string, epc: string): void {
  mexer(jobId, (e) => {
    if (!e.epcs.includes(epc)) e.epcs.push(epc);
  });
  if (!ler().find((e) => e.jobId === jobId)?.epcs.includes(epc)) {
    throw new Error(
      "Sem espaço pra guardar o controle da impressão neste PC. Libere espaço (ou limpe os dados do app) e tente de novo.",
    );
  }
}

/** Tira EPCs confirmados da lista durável (usado pelo job em andamento). */
export function removerPendentes(jobId: string, epcs: string[]): void {
  mexer(jobId, (e) => {
    e.epcs = e.epcs.filter((x) => !epcs.includes(x));
  });
}

/** Esvazia os EPCs do job (resposta definitiva do servidor) e devolve o que foi descartado. */
export function descartarPendentes(jobId: string): string[] {
  const antes = ler().find((e) => e.jobId === jobId)?.epcs ?? [];
  mexer(jobId, (e) => {
    e.epcs = [];
  });
  return antes;
}

/** Texto padrão de erro pra EPCs descartados por resposta definitiva. */
export function mensagemDescartados(n: number, erro: string): string {
  return `${n} etiquetas impressas não puderam ser registradas no Nexus: ${erro}. Avise a T.I. antes de usar essas etiquetas.`;
}

/** Loga (primeiros 50 + total) os EPCs descartados. */
export function logarDescartados(jobId: string, epcs: string[], erro: string): void {
  console.warn(`[etiquetagem-direta] ${epcs.length} EPC(s) do job ${jobId} descartados:`, erro);
  logAction({
    action: "pendencia_descartada",
    jobId,
    details: { total: epcs.length, epcs: epcs.slice(0, 50), erro },
  });
}

/** Resposta definitiva do servidor: não adianta tentar de novo. */
export function respostaDefinitiva(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.status === 409 || e.status === 422);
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

let fila: Promise<unknown> = Promise.resolve();

export type ResultadoJob = {
  /** EPCs que o Nexus confirmou nesta chamada. */
  subiram: number;
  /** Ainda por registrar (rede/5xx). */
  presos: number;
  /** Descartados por resposta definitiva (404/409/422): NÃO foram registrados. */
  descartados: string[];
  erroDescarte: string | null;
};
export type ResultadoFlush = {
  presos: number;
  fechados: number;
  erro: string | null;
  jobs: Record<string, ResultadoJob>;
};

async function executar(deps: FlushDeps): Promise<ResultadoFlush> {
  let fechados = 0;
  let erro: string | null = null;
  const jobs: Record<string, ResultadoJob> = {};
  for (const entrada of ler()) {
    const { jobId } = entrada;
    const r: ResultadoJob = { subiram: 0, presos: 0, descartados: [], erroDescarte: null };
    jobs[jobId] = r;
    for (let i = 0; i < entrada.epcs.length; i += BLOCO) {
      const bloco = entrada.epcs.slice(i, i + BLOCO);
      try {
        await deps.confirmar(jobId, bloco);
        r.subiram += bloco.length;
        removerPendentes(jobId, bloco);
      } catch (e) {
        if (respostaDefinitiva(e)) {
          r.erroDescarte = textoDoErro(e);
          r.descartados = descartarPendentes(jobId);
          logarDescartados(jobId, r.descartados, r.erroDescarte);
          break;
        }
        erro = textoDoErro(e);
        break; // rede/5xx: mantém e tenta depois
      }
    }
    r.presos = ler().find((e) => e.jobId === jobId)?.epcs.length ?? 0;
    const atual = ler().find((e) => e.jobId === jobId);
    if (atual && atual.epcs.length === 0 && atual.desfecho) {
      // Descartado nunca é sucesso: um "concluir" vira falha com a mensagem própria.
      const d: Desfecho =
        r.descartados.length > 0 && atual.desfecho.tipo === "concluir"
          ? { tipo: "falhar", mensagem: mensagemDescartados(r.descartados.length, r.erroDescarte ?? "") }
          : atual.desfecho;
      try {
        if (d.tipo === "concluir") await deps.concluir(jobId, d.impressas);
        else await deps.falhar(jobId, d.mensagem);
        fechados++;
        mexer(jobId, (x) => {
          x.desfecho = undefined;
        });
      } catch (e) {
        if (respostaDefinitiva(e)) {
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
  return { presos: contarPresos(), fechados, erro, jobs };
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
