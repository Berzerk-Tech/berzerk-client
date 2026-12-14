// Agregação do Filtro do galpão: puros + mistos por produto × tamanho, sem contar pedido em dobro.
import { describe, expect, it } from "vitest";
import { agruparProdutosDoGalpao } from "../src/lib/filtroGalpao";
import type { QueueProduct } from "../src/services/orders";

const linha = (o: Partial<QueueProduct> & { nome: string }): QueueProduct => ({
  produto: null,
  tamanho: null,
  ean: null,
  imagemUrl: null,
  quantidade: 1,
  pedidos: o.orderIds?.length ?? 1,
  orderIds: [],
  ...o,
});

describe("agruparProdutosDoGalpao", () => {
  it("produto só em pedidos mistos ganha o tamanho da linha", () => {
    const r = agruparProdutosDoGalpao([
      { modo: "total", fila: "M", products: [linha({ nome: "Oversized - Hera - XG", tamanho: "XG", orderIds: ["a", "b"] })] },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].nome).toBe("Oversized - Hera");
    expect(r[0].pedidos).toEqual({ XG: 2 });
  });

  it("mesma linha de misto vinda de dois buckets conta uma vez", () => {
    const l = linha({ nome: "Oversized - Hera - G", tamanho: "G", orderIds: ["a", "b"] });
    const r = agruparProdutosDoGalpao([
      { modo: "total", fila: "M", products: [l] },
      { modo: "total", fila: "G", products: [l] },
    ]);
    expect(r[0].pedidos).toEqual({ G: 2 });
  });

  it("dois EANs do mesmo produto × tamanho com pedidos sobrepostos não dobram", () => {
    const r = agruparProdutosDoGalpao([
      {
        modo: "total",
        fila: "G",
        products: [
          linha({ nome: "Oversized - Hera - G", tamanho: "G", ean: "1", orderIds: ["a", "b"] }),
          linha({ nome: "Oversized - Hera - G", tamanho: "G", ean: "2", orderIds: ["b", "c"] }),
        ],
      },
    ]);
    expect(r[0].pedidos).toEqual({ G: 3 });
  });

  it("puro + misto somam no mesmo número", () => {
    const r = agruparProdutosDoGalpao([
      { modo: "normal", fila: "G", products: [linha({ nome: "Oversized - Hera - G", tamanho: "G", orderIds: ["a", "b"] })] },
      { modo: "total", fila: "G", products: [linha({ nome: "Oversized - Hera - G", tamanho: "G", orderIds: ["c"] })] },
    ]);
    expect(r[0].pedidos).toEqual({ G: 3 });
  });

  it("linha de misto sem tamanho é ignorada", () => {
    const r = agruparProdutosDoGalpao([
      { modo: "total", fila: "G", products: [linha({ nome: "Brinde", tamanho: null, orderIds: ["a"] })] },
    ]);
    expect(r).toEqual([]);
  });

  it("tamanho no meio do nome continua agrupando e guarda o nome do Nexus", () => {
    const r = agruparProdutosDoGalpao([
      { modo: "normal", fila: "GG" as never, products: [] },
      {
        modo: "normal",
        fila: "G",
        products: [linha({ nome: "Oversized - Shura - GG - Branca", produto: "Oversized - Shura - GG - Branca", tamanho: "GG", orderIds: ["a"] })],
      },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0].nome).toBe("Oversized - Shura - Branca");
    expect(r[0].nexus).toEqual({ G: "Oversized - Shura - GG - Branca" });
    expect(r[0].pedidos).toEqual({ G: 1 });
  });

  it("sem orderIds, cai no campo pedidos", () => {
    const r = agruparProdutosDoGalpao([
      { modo: "normal", fila: "M", products: [linha({ nome: "Oversized - Zeus - M", tamanho: "M", pedidos: 9, orderIds: [] })] },
    ]);
    expect(r[0].pedidos).toEqual({ M: 9 });
  });
});
