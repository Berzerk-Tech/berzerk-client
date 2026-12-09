import { describe, expect, it } from "vitest";
import { decodeSgtin96, encodeSgtin96, SERIAL_TESTE_MIN, serialDeTeste } from "../src/lib/sgtin";

const EPC = "3035E22D2848678000007C50";
const EAN = "7899978741427";

/** Serial (38 bits) e filtro (3 bits) lidos direto dos bits do EPC. */
function serialEFiltro(epc: string) {
  const v = BigInt(`0x${epc}`);
  return { serial: v & ((1n << 38n) - 1n), filtro: Number((v >> 85n) & 7n) };
}

describe("encodeSgtin96", () => {
  it("é o inverso do decode (ida e volta com o EPC real)", () => {
    expect(decodeSgtin96(EPC)).toBe(EAN);
    const { serial, filtro } = serialEFiltro(EPC);
    expect(filtro).toBe(1);
    expect(encodeSgtin96({ ean13: EAN, serial, filtro })).toBe(EPC);
  });

  it("job real da iTAG: 7897439358981 com serial 0x306C", () => {
    const epc = "3035E2057C230E800000306C";
    // O EAN da Berzerk não segue o dígito verificador GS1: o decode recalcula o
    // 13º dígito (6) e só os 12 primeiros batem com o EAN cadastrado (...981).
    expect(decodeSgtin96(epc)?.slice(0, 12)).toBe("789743935898");
    expect(encodeSgtin96({ ean13: "7897439358981", serial: 0x306c })).toBe(epc);
  });

  it("ida e volta com serial alto e filtros diferentes", () => {
    for (const filtro of [0, 1, 7]) {
      const epc = encodeSgtin96({ ean13: EAN, serial: (1n << 38n) - 1n, filtro });
      expect(epc).toMatch(/^30[0-9A-F]{22}$/);
      expect(decodeSgtin96(epc)).toBe(EAN);
      expect(serialEFiltro(epc)).toEqual({ serial: (1n << 38n) - 1n, filtro });
    }
  });

  it("recusa entrada inválida", () => {
    expect(() => encodeSgtin96({ ean13: "123", serial: 1 })).toThrow();
    expect(() => encodeSgtin96({ ean13: "78999787414AB", serial: 1 })).toThrow();
    expect(() => encodeSgtin96({ ean13: EAN, serial: -1 })).toThrow();
    expect(() => encodeSgtin96({ ean13: EAN, serial: 1n << 38n })).toThrow();
    expect(() => encodeSgtin96({ ean13: EAN, serial: 1, filtro: 8 })).toThrow();
  });
});

describe("serialDeTeste", () => {
  it("fica na faixa alta, reservada a teste, e cabe em 38 bits", () => {
    for (let i = 0; i < 50; i++) {
      const s = serialDeTeste();
      expect(s >= SERIAL_TESTE_MIN).toBe(true);
      expect(s < 1n << 38n).toBe(true);
      expect(decodeSgtin96(encodeSgtin96({ ean13: EAN, serial: s }))).toBe(EAN);
    }
  });
});
