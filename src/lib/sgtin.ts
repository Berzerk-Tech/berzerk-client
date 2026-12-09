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

/**
 * Decodifica um EPC SGTIN-96 (24 hex começando com 0x30) pro EAN-13 (indicador
 * 0) ou GTIN-14. Retorna null se não for SGTIN-96 válido.
 */
export function decodeSgtin96(epc: string): string | null {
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
    return body + checkDigit(body); // EAN-13
  }
  const body = (indicator + company + rest).slice(0, 13);
  return body + checkDigit(body); // GTIN-14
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

/** Serial aleatório na faixa de teste (>= 2^37), em 38 bits. */
export function serialDeTeste(): bigint {
  const b = new Uint32Array(2);
  crypto.getRandomValues(b);
  const baixo37 = ((BigInt(b[1]) << 32n) | BigInt(b[0])) & (SERIAL_TESTE_MIN - 1n);
  return SERIAL_TESTE_MIN | baixo37;
}
