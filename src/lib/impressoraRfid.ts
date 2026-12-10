// Impressão RFID direta (TESTE): o Rust monta o ZPL e manda pra Printronix T820
// (src-tauri/src/impressora_rfid.rs). O webview só envia os CAMPOS da etiqueta,
// nunca bytes. A etiquetagem oficial continua pela iTAG; nada daqui é chamado
// por ela.
import { invoke } from "@tauri-apps/api/core";
import { encodeSgtin96, serialDeTeste } from "./sgtin";

export type EtiquetaRfid = {
  descricao: string;
  ean: string;
  epcHex: string;
  confirmar: boolean;
};

export type EnvioRfid = {
  bytesEnviados: number;
  resposta: string | null;
  /** O ZPL que o Rust montou e enviou. */
  zpl: string;
};

/** A iTAG imprime pela fila do Windows `Printronix Auto ID T820 - PGL`, em RAW. */
export const FILA_PADRAO_T820 = "Printronix Auto ID T820 - PGL";

const CHAVE_DESTINO = "berzerk_impressora_rfid_teste_destino_v1";

export function lerDestinoSalvo(): string {
  try {
    return localStorage.getItem(CHAVE_DESTINO) ?? "";
  } catch {
    return "";
  }
}

export function salvarDestino(destino: string): void {
  try {
    localStorage.setItem(CHAVE_DESTINO, destino);
  } catch {
    /* sem storage: só não lembra */
  }
}

/** Destino `fila:<nome>` da impressora escolhida no select. */
export function destinoDaFila(nome: string): string {
  return nome ? `fila:${nome}` : "";
}

/** `fila:<nome>` → nome (o valor do select), senão null (destino livre). */
export function filaDoDestino(destino: string): string | null {
  const m = /^fila:(.*)$/i.exec(destino.trim());
  return m ? m[1].trim() : null;
}

export const EPC_RE = /^[0-9A-Fa-f]{24}$/;

/** EPC SGTIN-96 de teste (serial na faixa alta, ≥ 2^37) pro EAN informado. */
export function gerarEpcDeTeste(ean: string): string {
  const e = ean.trim();
  const digito13 = /^\d{13}$/.test(e) ? Number(e[12]) : 0;
  return encodeSgtin96({ ean13: e, serial: serialDeTeste(digito13) });
}

/** Mensagem de erro do `invoke` (string ou Error) como texto. */
export function textoDoErro(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function montarZpl(etiqueta: EtiquetaRfid): Promise<string> {
  return invoke<string>("impressora_rfid_montar_zpl", { etiqueta });
}

export function enviarEtiqueta(destino: string, etiqueta: EtiquetaRfid): Promise<EnvioRfid> {
  return invoke<EnvioRfid>("impressora_rfid_enviar", { destino, etiqueta });
}
