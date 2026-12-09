import { describe, expect, it } from "vitest";
import {
  destinoDaFila,
  EPC_RE,
  FILA_PADRAO_T820,
  filaDoDestino,
  gerarEpcDeTeste,
  textoDoErro,
} from "../src/lib/impressoraRfid";
import { decodeSgtin96 } from "../src/lib/sgtin";

describe("impressoraRfid", () => {
  it("destino da fila de ida e volta", () => {
    expect(destinoDaFila(FILA_PADRAO_T820)).toBe("fila:Printronix Auto ID T820 - PGL");
    expect(filaDoDestino("fila:Printronix Auto ID T820 - PGL")).toBe(FILA_PADRAO_T820);
    expect(filaDoDestino("tcp:10.0.0.5")).toBeNull();
    expect(destinoDaFila("")).toBe("");
  });

  it("EPC de teste tem 24 hex, decodifica pro EAN e usa serial alto", () => {
    const epc = gerarEpcDeTeste("7897439358981");
    expect(EPC_RE.test(epc)).toBe(true);
    expect(decodeSgtin96(epc)?.slice(0, 12)).toBe("789743935898");
    expect(BigInt(`0x${epc}`) & ((1n << 38n) - 1n)).toBeGreaterThanOrEqual(1n << 37n);
  });

  it("EPC de teste recusa EAN inválido", () => {
    expect(() => gerarEpcDeTeste("123")).toThrow();
  });

  it("textoDoErro", () => {
    expect(textoDoErro(new Error("x"))).toBe("x");
    expect(textoDoErro("falhou")).toBe("falhou");
  });
});
