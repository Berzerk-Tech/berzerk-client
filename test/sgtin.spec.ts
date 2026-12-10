import { describe, expect, it } from "vitest";
import {
  decodeSgtin96,
  decodeSgtin96Detalhado,
  encodeSgtin96,
  SEQ_NEXUS_MAX,
  SERIAL_TESTE_MIN,
  serialDeTeste,
  serialNexus,
} from "../src/lib/sgtin";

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
      const s = serialDeTeste(Number(EAN[12]));
      expect(s >= SERIAL_TESTE_MIN).toBe(true);
      expect(s < 1n << 38n).toBe(true);
      expect(decodeSgtin96(encodeSgtin96({ ean13: EAN, serial: s }))).toBe(EAN);
    }
  });
});

describe("encode genérico (vetores de etiquetas de teste antigas)", () => {
  // Serial aleatório antigo, anterior ao layout Nexus: aqui só travam
  // prefixo/partição/filtro do encode com serial explícito.
  it("reproduz os dois EPCs impressos", () => {
    expect(
      encodeSgtin96({ ean13: "7896077967424", serial: (1n << 37n) + 0x6148170c2n }),
    ).toBe("3035E1F0345E79A6148170C2");
    expect(
      encodeSgtin96({
        ean13: "7896077967422",
        serial: (1n << 37n) + (1n << 36n) + 0x4a4854ff6n,
      }),
    ).toBe("3035E1F0345E79B4A4854FF6");
  });

  it("bit 37 ligado mas dígito inválido (bits 36..33 = 10): comportamento antigo, exato=false", () => {
    const r = decodeSgtin96Detalhado("3035E1F0345E79B4A4854FF6");
    expect(r).toEqual({ ean: "7896077967420", exato: false });
  });

  it("A6148170C2 cai na faixa Nexus com dígito 3 (...423): aceito, etiqueta de teste antiga que será descartada", () => {
    expect(decodeSgtin96Detalhado("3035E1F0345E79A6148170C2")).toEqual({
      ean: "7896077967423",
      exato: true,
    });
  });
});

describe("layout Nexus (serialNexus)", () => {
  it("monta 2^37 | digito13 << 33 | seq", () => {
    expect(serialNexus({ digito13: 0, seq: 1 })).toBe((1n << 37n) | 1n);
    expect(serialNexus({ digito13: 9, seq: SEQ_NEXUS_MAX })).toBe(
      (1n << 37n) | (9n << 33n) | SEQ_NEXUS_MAX,
    );
  });

  it("ida e volta dos 10 dígitos, com seq 1 e 2^33 - 1, devolve o EAN exato", () => {
    for (let d = 0; d <= 9; d++) {
      const ean = `789607796742${d}`;
      for (const seq of [1n, 12345n, SEQ_NEXUS_MAX]) {
        const epc = encodeSgtin96({ ean13: ean, serial: serialNexus({ digito13: d, seq }) });
        expect(decodeSgtin96Detalhado(epc)).toEqual({ ean, exato: true });
        expect(decodeSgtin96(epc)).toBe(ean);
        expect(BigInt(`0x${epc}`) & SEQ_NEXUS_MAX).toBe(seq);
      }
    }
  });

  it("recusa dígito e seq fora da faixa", () => {
    expect(() => serialNexus({ digito13: 10, seq: 1 })).toThrow();
    expect(() => serialNexus({ digito13: -1, seq: 1 })).toThrow();
    expect(() => serialNexus({ digito13: 0, seq: 0 })).toThrow();
    expect(() => serialNexus({ digito13: 0, seq: SEQ_NEXUS_MAX + 1n })).toThrow();
  });

  it("serialDeTeste usa o layout Nexus com seq alta (>= 2^32)", () => {
    for (let i = 0; i < 50; i++) {
      const s = serialDeTeste(7);
      expect((s >> 33n) & 0xfn).toBe(7n);
      expect((s & SEQ_NEXUS_MAX) >= 1n << 32n).toBe(true);
    }
  });

  it("faixa fora da Nexus segue com verificador recalculado e exato=false", () => {
    expect(decodeSgtin96Detalhado(EPC)).toEqual({ ean: EAN, exato: false });
    expect(decodeSgtin96Detalhado("3035E2057C230E800000306C")?.exato).toBe(false);
  });
});
