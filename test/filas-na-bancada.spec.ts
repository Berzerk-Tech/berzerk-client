import { describe, expect, it } from "vitest";
import { naBancada, SEM_TAMANHO } from "../src/lib/filas";

describe("naBancada (recorte do Picking Geral dos mistos)", () => {
  it("o tamanho da própria fila e os raros do bucket estão na bancada", () => {
    expect(naBancada("XG", "XG")).toBe(true);
    expect(naBancada("xxg", "XG")).toBe(true);
    expect(naBancada("G1", "XG")).toBe(true);
    expect(naBancada("EG", "XG")).toBe(true);
    expect(naBancada("PP", "P")).toBe(true);
    expect(naBancada("M", "M")).toBe(true);
  });

  it("tamanho de outra fila não está", () => {
    expect(naBancada("M", "XG")).toBe(false);
    expect(naBancada("XG", "GG")).toBe(false);
  });

  it("boné, tamanho único, G3 e tamanho desconhecido ficam na folha da XG", () => {
    for (const t of ["G3", "g3", "U", "UN", "Único", "TU", "42", SEM_TAMANHO, "", null]) {
      expect(naBancada(t, "XG")).toBe(false);
    }
  });
});
