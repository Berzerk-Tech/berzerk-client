// Etiquetagem por impressão direta (opt-in por PC): o Nexus aloca os EPCs do
// job e este app manda o ZPL pra impressora RFID (`impressora_rfid_enviar`),
// uma etiqueta por chamada, em série. O caminho da iTAG (`lib/itag/iprint.ts`)
// continua o padrão e não passa por aqui.
import { invoke } from "@tauri-apps/api/core";
import { ApiError, codigoDoErro } from "./api";
import { getDeviceConfig } from "./devices";
import type { PrintJobResult } from "./itag/iprint";
import { textoDoErro } from "./impressoraRfid";
import * as printJobsService from "../services/printJobs";
import type { EtiquetaAlocada } from "../services/printJobs";
import {
  contarPresos,
  definirDesfecho,
  flushDepsPadrao,
  marcarEnviando,
  presosDoJob,
  registrarPendentes,
  type FlushDeps,
} from "./etiquetagemDiretaPendentes";

/** Confirma ao Nexus a cada N etiquetas enviadas. */
export const CONFIRMAR_A_CADA = 25;
const TENTATIVAS_CONFIRMAR = 3;
const ESPERA_RETENTATIVA_IMPRESSAO_MS = 1000;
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

export type DiretoParada = "completo" | "interrompido" | "erro_impressao" | "erro_registro";

export type DiretoResultado = {
  parada: DiretoParada;
  /** Etiquetas confirmadas ao Nexus (inclui as já confirmadas numa retomada). */
  impressas: number;
  total: number;
  /** Enviadas à impressora mas sem confirmação no Nexus (só em `erro_registro`). */
  semRegistro: number;
  erro?: string;
};

/** Executa o job direto: alocar, imprimir em série, confirmar em lotes. */
export async function executarImpressaoDireta(
  p: {
    jobId: string;
    destino: string;
    sinal: SinalDireto;
    onProgresso?: (feitas: number, total: number) => void;
  },
  deps: DiretoDeps = depsPadrao,
): Promise<DiretoResultado> {
  const etiquetas = await deps.alocar(p.jobId);
  const total = etiquetas.length;
  let impressas = etiquetas.filter((e) => e.impressoEm).length;
  const pendentes = etiquetas.filter((e) => !e.impressoEm);
  let naoConfirmados: string[] = [];
  p.onProgresso?.(impressas, total);

  // Os EPCs enviados ficam no storage durável (`marcarEnviando`) e sobem pelo
  // flush; aqui só tentamos algumas vezes e sabemos se o job ficou sem preso.
  const flushDeps: FlushDeps = { ...flushDepsPadrao, ...deps, confirmar: deps.confirmar };
  const confirmarPendentes = async (): Promise<string | null> => {
    if (naoConfirmados.length === 0) return null;
    let ultimo: string | null = null;
    for (let t = 0; t < TENTATIVAS_CONFIRMAR; t++) {
      if (t > 0) await deps.esperar(ESPERA_CONFIRMAR_MS * t);
      const r = await registrarPendentes(flushDeps);
      if (presosDoJob(p.jobId) === 0) {
        impressas += naoConfirmados.length;
        naoConfirmados = [];
        return null;
      }
      ultimo = r.erro ?? "falha ao registrar";
    }
    return ultimo;
  };

  const fechar = (parada: DiretoParada, erro?: string): DiretoResultado => ({
    parada,
    impressas,
    total,
    semRegistro: naoConfirmados.length,
    ...(erro ? { erro } : {}),
  });

  for (const et of pendentes) {
    if (p.sinal.interrompido) {
      const falhaReg = await confirmarPendentes();
      return falhaReg ? fechar("erro_registro", falhaReg) : fechar("interrompido");
    }
    const payload = {
      descricao: et.descricao.slice(0, DESCRICAO_MAX),
      ean: et.ean13,
      epcHex: et.epc,
      confirmar: false,
    };
    // ANTES de enviar: registrar a mais é inofensivo, a menos apagaria EPC de etiqueta física.
    marcarEnviando(p.jobId, et.epc);
    try {
      await deps.enviar(p.destino, payload);
    } catch {
      await deps.esperar(ESPERA_RETENTATIVA_IMPRESSAO_MS);
      try {
        await deps.enviar(p.destino, payload);
      } catch (e2) {
        // Não dá pra saber se a etiqueta saiu: o EPC fica marcado (registrar a
        // mais é inofensivo) e conta como enviado.
        naoConfirmados.push(et.epc);
        const falhaReg = await confirmarPendentes();
        if (falhaReg) return fechar("erro_registro", falhaReg);
        return fechar("erro_impressao", textoDoErro(e2));
      }
    }
    naoConfirmados.push(et.epc);
    if (naoConfirmados.length >= CONFIRMAR_A_CADA) {
      const falhaReg = await confirmarPendentes();
      if (falhaReg) return fechar("erro_registro", falhaReg);
    }
    p.onProgresso?.(impressas + naoConfirmados.length, total);
  }

  const falhaReg = await confirmarPendentes();
  if (falhaReg) return fechar("erro_registro", falhaReg);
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
    if (codigo === "job_grande_demais") {
      const max = (e.body as { maximo?: unknown } | undefined)?.maximo;
      return typeof max === "number"
        ? `Quantidade grande demais pra impressão direta. O máximo é ${max} etiquetas por job.`
        : "Quantidade grande demais pra impressão direta.";
    }
    if (codigo === "epc_colidiu") {
      return "O Nexus recusou a alocação dos EPCs (colisão). Avise a T.I.; nada foi impresso.";
    }
    if (e.status === 400) {
      return "O servidor ainda não tem a impressão direta. Desligue a opção em Configurações pra imprimir pela iTAG.";
    }
  }
  return textoDoErro(e);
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

// Uma impressão direta por vez por estação.
let emAndamento = false;
let sinalAtual: SinalDireto | null = null;

export function impressaoDiretaEmAndamento(): boolean {
  return emAndamento;
}

export function interromperImpressaoDireta(): void {
  if (sinalAtual) sinalAtual.interrompido = true;
}

/**
 * Roda o job direto e devolve no mesmo formato do caminho da iTAG: sucesso só
 * quando TODAS as etiquetas saíram e foram registradas; senão falha com a
 * mensagem "X de N impressas" (o job é marcado como falho pelo chamador e o
 * lote continua na fila).
 */
export async function imprimirDireto(
  p: { jobId: string; destino: string; onProgresso?: (feitas: number, total: number) => void },
  deps?: DiretoDeps,
): Promise<PrintJobResult> {
  if (emAndamento) {
    return { success: false, error: "Já existe uma impressão direta em andamento nesta estação." };
  }
  emAndamento = true;
  const sinal: SinalDireto = { interrompido: false };
  sinalAtual = sinal;
  try {
    let r: DiretoResultado;
    try {
      r = await executarImpressaoDireta({ ...p, sinal }, deps);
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
    // Saíram da impressora: confirmadas + as ainda sem registro.
    const base = `${r.impressas + r.semRegistro} de ${r.total} impressas`;
    const fim =
      " O lote continua na fila: use a impressão manual pra completar o restante.";
    let motivo: string;
    if (r.parada === "interrompido") motivo = "interrompido pelo operador";
    else if (r.parada === "erro_impressao") motivo = `erro na impressora: ${r.erro}`;
    else
      motivo =
        `não foi possível registrar no Nexus (${r.erro}); ` +
        `${r.semRegistro} etiqueta(s) saíram da impressora sem registro`;
    const msg = `${base}, ${motivo}.${fim}`;
    if (r.parada === "erro_registro") {
      // NÃO fecha o job: o app registra os EPCs sozinho e só então aplica este desfecho.
      definirDesfecho(p.jobId, { tipo: "falhar", mensagem: msg });
      return { success: false, error: MSG_PRESOS(contarPresos()), jobAberto: true };
    }
    return { success: false, error: msg };
  } finally {
    emAndamento = false;
    sinalAtual = null;
  }
}
