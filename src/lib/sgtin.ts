// Decodificador SGTIN-96 → EAN-13/GTIN-14, em paridade EXATA com o
// `rfidDecoder` do posvenda (engenharia reversa do bundle). As tags da Berzerk
// carregam o GTIN codificado no próprio EPC — dá pra identificar a peça sem
// consultar inventário nenhum.

/** partição → [bits do prefixo da empresa, dígitos, bits do item, dígitos]. */
const PARTITIONS: Record<number, [number, number, number, number]> = {
  0: [40, 12, 4, 1],
  1: [37, 11, 7, 2],
  2: [34, 10, 10, 3],
  3: [30, 9, 14, 4],
  4: [27, 8, 17, 5],
  5: [24, 7, 20, 6],
  6: [20, 6, 24, 7],
};

/**
 * Dígito verificador — soma SEMPRE os 12 primeiros dígitos (paridade exata com
 * o decoder do posvenda, inclusive no ramo GTIN-14).
 */
function checkDigit(digits: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = parseInt(digits[i], 10);
    sum += i % 2 === 0 ? d : d * 3;
  }
  const mod = sum % 10;
  return mod === 0 ? "0" : String(10 - mod);
}

function hexToBits(hex: string): string {
  return hex
    .split("")
    .map((c) => parseInt(c, 16).toString(2).padStart(4, "0"))
    .join("");
}

function bits(bin: string, start: number, len: number): number {
  return parseInt(bin.slice(start, start + len), 2);
}

export type SgtinDecodificado = {
  ean: string;
  /** true = EAN-13 exato (faixa Nexus: o 13º dígito está no serial); false = verificador recalculado. */
  exato: boolean;
};

/**
 * Decodifica um EPC SGTIN-96 (24 hex começando com 0x30) pro EAN-13 (indicador
 * 0) ou GTIN-14, dizendo se o resultado é exato. Exato só na faixa Nexus
 * (partição 5, indicador 0, serial >= 2^37 e bits 36..33 entre 0 e 9): o 13º
 * dígito vem do serial. Fora dela, o 13º dígito é o verificador recalculado
 * (comportamento histórico). Retorna null se não for SGTIN-96 válido.
 */
export function decodeSgtin96Detalhado(epc: string): SgtinDecodificado | null {
  const t = epc.trim().toUpperCase();
  if (!/^[0-9A-F]{24}$/.test(t) || t.slice(0, 2) !== "30") return null;
  const bin = hexToBits(t);
  const partition = bits(bin, 11, 3);
  const layout = PARTITIONS[partition];
  if (!layout) return null;
  const [cpBits, cpDigits, irBits, irDigits] = layout;
  const company = bits(bin, 14, cpBits).toString().padStart(cpDigits, "0");
  const itemRef = bits(bin, 14 + cpBits, irBits).toString().padStart(irDigits, "0");
  const indicator = itemRef[0];
  const rest = itemRef.slice(1);
  if (indicator === "0") {
    const body = company + rest; // 12 dígitos
    if (partition === 5) {
      const serial = BigInt("0b" + bin.slice(96 - 38));
      if (serial >= SERIAL_TESTE_MIN) {
        const digito = Number((serial >> 33n) & 0xfn);
        if (digito <= 9) return { ean: body + String(digito), exato: true };
      }
    }
    return { ean: body + checkDigit(body), exato: false }; // EAN-13
  }
  const body = (indicator + company + rest).slice(0, 13);
  return { ean: body + checkDigit(body), exato: false }; // GTIN-14
}

/** Como `decodeSgtin96Detalhado`, só o código. */
export function decodeSgtin96(epc: string): string | null {
  return decodeSgtin96Detalhado(epc)?.ean ?? null;
}

const SERIAL_BITS = 38n;
/** Faixa reservada a teste: os seriais da iTAG são sequenciais e pequenos (ex.: 0x306C). */
export const SERIAL_TESTE_MIN = 1n << 37n;

/**
 * Inverso exato de `decodeSgtin96`: monta o EPC SGTIN-96 (24 hex) a partir do
 * EAN-13. Mesma convenção do decode: partição 5 (prefixo de empresa de 7
 * dígitos em 24 bits, referência de item de 6 dígitos em 20 bits), indicador 0,
 * e só os 12 primeiros dígitos do EAN entram (o 13º, o verificador, não é
 * gravado; o decode o recalcula). Header 0x30, filtro de 3 bits, serial de 38.
 */
export function encodeSgtin96(p: {
  ean13: string;
  serial: bigint | number;
  filtro?: number;
}): string {
  const ean = p.ean13.trim();
  if (!/^\d{13}$/.test(ean)) throw new Error("O EAN precisa ter 13 dígitos.");
  const filtro = p.filtro ?? 1;
  if (!Number.isInteger(filtro) || filtro < 0 || filtro > 7) {
    throw new Error("Filtro fora de 0 a 7.");
  }
  if (typeof p.serial === "number" && !Number.isSafeInteger(p.serial)) {
    throw new Error("Serial inválido.");
  }
  const serial = BigInt(p.serial);
  if (serial < 0n || serial >= 1n << SERIAL_BITS) {
    throw new Error("Serial fora de 0 a 2^38 - 1.");
  }
  const partition = 5;
  const [cpBits, cpDigits, irBits] = PARTITIONS[partition];
  const company = BigInt(ean.slice(0, cpDigits));
  const itemRef = BigInt("0" + ean.slice(cpDigits, 12)); // indicador 0 + 5 dígitos
  let v = 0x30n;
  v = (v << 3n) | BigInt(filtro);
  v = (v << 3n) | BigInt(partition);
  v = (v << BigInt(cpBits)) | company;
  v = (v << BigInt(irBits)) | itemRef;
  v = (v << SERIAL_BITS) | serial;
  return v.toString(16).toUpperCase().padStart(24, "0");
}

/** Maior `seq` do layout Nexus (33 bits). */
export const SEQ_NEXUS_MAX = (1n << 33n) - 1n;

/**
 * Serial do layout Nexus: `2^37 | (digito13 << 33) | seq`, com `digito13` o 13º
 * dígito do EAN (0 a 9) e `seq` em [1, 2^33 - 1].
 */
export function serialNexus(p: { digito13: number; seq: bigint | number }): bigint {
  if (!Number.isInteger(p.digito13) || p.digito13 < 0 || p.digito13 > 9) {
    throw new Error("O 13º dígito precisa estar entre 0 e 9.");
  }
  if (typeof p.seq === "number" && !Number.isSafeInteger(p.seq)) {
    throw new Error("Sequência inválida.");
  }
  const seq = BigInt(p.seq);
  if (seq < 1n || seq > SEQ_NEXUS_MAX) {
    throw new Error("Sequência fora de 1 a 2^33 - 1.");
  }
  return SERIAL_TESTE_MIN | (BigInt(p.digito13) << 33n) | seq;
}

/**
 * Serial de teste no layout Nexus. A `seq` é aleatória e ALTA (>= 2^32) pra
 * nunca colidir com a sequência do servidor, que começa em 1. Sem `digito13`
 * usa 0 (só serve pra teste de encode).
 */
export function serialDeTeste(digito13 = 0): bigint {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  const baixo32 = BigInt(b[0]);
  return serialNexus({ digito13, seq: (1n << 32n) | baixo32 });
}
