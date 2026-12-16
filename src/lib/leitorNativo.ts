// Leitor nativo da mesa RFID (USB/serial direto pelo Client, sem iTAG Monitor).
// Ativado pelo MESMO campo `itagHost` de devices.ts, com a mesma regra do Rust:
//   "nativo" | "nativo:usb" | "nativo:hid" → USB
//   "nativo:<porta>[:baud]"               → serial
//   "nativo:hexapad"                      → mesa Acura HexaPad-10 (acha a porta)
//   "nativo:hexapad:<porta>"              → HexaPad nessa porta
//   qualquer outra coisa                  → iTAG Monitor / conector (URL)
import { invoke } from "@tauri-apps/api/core";

export type TipoLeitor = "monitor" | "nativo-usb" | "nativo-serial" | "nativo-hexapad";

export const HOST_MONITOR_PADRAO = "http://localhost:9093";

export type StatusLeitor = {
  ativo: boolean;
  conectado: boolean;
  transporte: string;
  lendo: boolean;
  etiquetas: number;
  leituras: number;
  potencia: number | null;
  potenciaMin: number | null;
  potenciaMax: number | null;
  erro: string | null;
  /** Modelo, quando o driver sabe dizer (ex.: "HexaPad COM5"). */
  modelo?: string | null;
  /** Aviso do driver (ex.: a HexaPad saiu do modo teclado). */
  aviso?: string | null;
};

/** Resto depois do prefixo `nativo` (já com trim), ou null se não for nativo. */
function restoNativo(itagHost: string): string | null {
  const s = (itagHost ?? "").trim();
  const m = /^nativo(?::(.*))?$/i.exec(s);
  if (!m) return null;
  return (m[1] ?? "").trim();
}

export function tipoDoLeitor(itagHost: string): TipoLeitor {
  const resto = restoNativo(itagHost);
  if (resto === null) return "monitor";
  const baixo = resto.toLowerCase();
  if (baixo === "hexapad" || baixo.startsWith("hexapad:")) return "nativo-hexapad";
  if (baixo === "" || baixo === "usb" || baixo === "hid") return "nativo-usb";
  return "nativo-serial";
}

/** Porta serial do host (sem o baud), ou null se não for serial (ou HexaPad sem porta). */
export function portaDoLeitor(itagHost: string): string | null {
  if (tipoDoLeitor(itagHost) === "nativo-hexapad") {
    const resto = (restoNativo(itagHost) ?? "").trim();
    const porta = resto.slice("hexapad:".length).trim();
    return porta || null;
  }
  if (tipoDoLeitor(itagHost) !== "nativo-serial") return null;
  const resto = restoNativo(itagHost) ?? "";
  // Baud é o último segmento, só se for número e houver porta antes.
  const m = /^(.*):(\d+)$/.exec(resto);
  const porta = (m ? m[1] : resto).trim();
  // `nativo:serial` = serial escolhida na tela, ainda sem porta.
  if (porta.toLowerCase() === "serial") return null;
  return porta || null;
}

/** Monta o `itagHost`. Em `monitor` devolve `hostAnteriorMonitor` (se for URL de monitor) ou o padrão. */
export function hostDoLeitor(tipo: TipoLeitor, porta?: string | null, hostAnteriorMonitor?: string): string {
  if (tipo === "nativo-usb") return "nativo";
  if (tipo === "nativo-hexapad") {
    const p = (porta ?? "").trim();
    return p ? `nativo:hexapad:${p}` : "nativo:hexapad";
  }
  if (tipo === "nativo-serial") {
    const p = (porta ?? "").trim();
    // Sem porta ainda: marcador próprio, senão a tela voltava sozinha pra USB.
    return p ? `nativo:${p}` : "nativo:serial";
  }
  const anterior = (hostAnteriorMonitor ?? "").trim();
  if (anterior && tipoDoLeitor(anterior) === "monitor") return anterior;
  return HOST_MONITOR_PADRAO;
}

export function rotuloDoLeitor(itagHost: string): string {
  const tipo = tipoDoLeitor(itagHost);
  if (tipo === "nativo-usb") return "USB";
  if (tipo === "nativo-hexapad") {
    const porta = portaDoLeitor(itagHost);
    return porta ? `HexaPad ${porta}` : "HexaPad";
  }
  if (tipo === "nativo-serial") {
    const porta = portaDoLeitor(itagHost);
    return porta ? `serial ${porta}` : "serial";
  }
  return itagHost;
}

/** Texto do banner: "Mesa RFID desconectada (host)" no monitor (como sempre);
 *  "Mesa RFID desconectada (USB): <erro>" no nativo. */
export function descricaoMesaDesconectada(host: string, lastError?: string | null): string {
  const base = `Mesa RFID desconectada (${rotuloDoLeitor(host)})`;
  if (tipoDoLeitor(host) === "monitor") return base;
  const erro = (lastError ?? "").trim();
  return erro ? `${base}: ${erro}` : base;
}

export async function statusLeitorNativo(): Promise<StatusLeitor> {
  return invoke<StatusLeitor>("leitor_nativo_status");
}

export async function definirPotenciaLeitor(dbm: number): Promise<number> {
  return invoke<number>("leitor_nativo_definir_potencia", { dbm });
}
