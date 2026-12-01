import { describe, expect, it } from "vitest";
import { faltaDoItem, itensEmFalta, pedidoTemFalta, pedidosMistosSemFalta, termosDaSelecao } from "../src/lib/faltaNoGalpao";
import type { PecaMisto, PedidoMisto } from "../src/lib/mistos";
import type { ExclusaoGlobal } from "../src/services/exclusoesGlobais";
import type { Order } from "../src/services/orders";

const termo = (p: Partial<ExclusaoGlobal> & { produto: string }): ExclusaoGlobal => ({
  id: p.id ?? p.produto + (p.tamanho ?? ""),
  termo: p.produto,
  criadoPor: "Thayna",
  criadoEm: "2026-11-30T13:02:00Z",
  tamanho: null,
  ...p,
});
const item = (nome: string, tamanho: string | null = null) => ({ nome, tamanho });

describe("faltaDoItem", () => {
  it("G não casa GG", () => {
    const t = [termo({ produto: "Oversized - Zeus", tamanho: "G" })];
    expect(faltaDoItem(item("Oversized - Zeus - G", "G"), t)).not.toBeNull();
    expect(faltaDoItem(item("Oversized - Zeus - GG", "GG"), t)).toBeNull();
  });
  it("termo com sufixo no texto e sem sufixo", () => {
    const com = [termo({ produto: "Oversized - Zeus - G" })];
    expect(faltaDoItem(item("Oversized - Zeus - G"), com)).not.toBeNull();
    expect(faltaDoItem(item("Oversized - Zeus - GG"), com)).toBeNull();
    const sem = [termo({ produto: "Oversized - Zeus", tamanho: "M" })];
    expect(faltaDoItem(item("Oversized - Zeus - M"), sem)).not.toBeNull();
    expect(faltaDoItem(item("Oversized - Zeus - P"), sem)).toBeNull();
  });
  it("termo sem tamanho casa todos", () => {
    const t = [termo({ produto: "Zeus" })];
    expect(faltaDoItem(item("Oversized - Zeus - P"), t)).not.toBeNull();
    expect(faltaDoItem(item("Oversized - Zeus - XG"), t)).not.toBeNull();
    expect(faltaDoItem(item("Oversized - Hera - XG"), t)).toBeNull();
  });
  it("'Symbol - G' não casa 'Symbol Terra - G'", () => {
    const t = [termo({ produto: "Symbol - G", tamanho: "G" })];
    expect(faltaDoItem(item("Oversized - Symbol - G", "G"), t)).not.toBeNull();
    expect(faltaDoItem(item("Oversized - Symbol Terra - G", "G"), t)).toBeNull();
  });
  it("sem caixa", () => {
    expect(faltaDoItem(item("OVERSIZED - ZEUS - M", "M"), [termo({ produto: "oversized - zeus", tamanho: "M" })])).not.toBeNull();
  });
  it("fábrica vence bancada", () => {
    const t = [
      termo({ id: "b", produto: "Zeus", tamanho: "M", nivel: "bancada" }),
      termo({ id: "f", produto: "Zeus", tamanho: "M", nivel: "fabrica" }),
    ];
    expect(faltaDoItem(item("Oversized - Zeus - M", "M"), t)?.id).toBe("f");
  });
});

describe("pedido", () => {
  const order = {
    items: [
      { id: "1", nome: "Oversized - Zeus - M", tamanho: "M" },
      { id: "2", nome: "Oversized - Hera - M", tamanho: "M" },
    ],
  } as unknown as Order;
  it("itensEmFalta e pedidoTemFalta", () => {
    const t = [termo({ produto: "Zeus", tamanho: "M" })];
    expect(pedidoTemFalta(order, t)).toBe(true);
    expect(itensEmFalta(order, t).map((x) => x.item.id)).toEqual(["1"]);
    expect(pedidoTemFalta(order, [])).toBe(false);
    expect(pedidoTemFalta(order, null)).toBe(false);
  });
});

// 01/12: a operadora marcava "Faltou" (sempre com tamanho) e a peça seguia na lista do Filtro Mistos.
describe("pedidosMistosSemFalta", () => {
  const peca = (nome: string, tamanho: string): PecaMisto => ({ produto: nome.replace(/ - [^-]+$/, ""), nome, tamanho, quantidade: 1, imagemUrl: null, ean: null });
  const ped = (id: string, dele: PecaMisto[], fora: PecaMisto[]): PedidoMisto => ({ id, numero: id, dataEmissao: null, pred: "M", dele, fora, noLote: false });
  const peds = [
    ped("a", [peca("Oversized - Hera - M", "M")], [peca("Oversized - Zeus - G", "G")]),
    ped("b", [peca("Oversized - Hera - M", "M")], [peca("Oversized - Zeus - GG", "GG")]),
    ped("c", [peca("Oversized - Zeus - M", "M")], [peca("Oversized - Apolo - P", "P")]),
  ];
  const ids = (l: PedidoMisto[]) => l.map((p) => p.id);

  it("sem termo devolve a lista como veio", () => {
    expect(pedidosMistosSemFalta(peds, null)).toBe(peds);
    expect(pedidosMistosSemFalta(peds, [])).toBe(peds);
  });
  it("falta com tamanho tira só o pedido que tem a peça naquele tamanho", () => {
    const t = termosDaSelecao([{ produto: "Oversized - Zeus", tamanho: "G" }]);
    expect(ids(pedidosMistosSemFalta(peds, t))).toEqual(["b", "c"]);
  });
  it("a peça em falta pode ser a do tamanho da fila", () => {
    const t = termosDaSelecao([{ produto: "Oversized - Zeus", tamanho: "M" }]);
    expect(ids(pedidosMistosSemFalta(peds, t))).toEqual(["a", "b"]);
  });
  it("falta de todos os tamanhos tira todo pedido com o produto", () => {
    const t = termosDaSelecao([{ produto: "Oversized - Zeus", tamanho: null }]);
    expect(pedidosMistosSemFalta(peds, t)).toEqual([]);
  });
  it("termo da lista do galpão (com nível) casa igual", () => {
    const t = [termo({ produto: "Oversized - Apolo", tamanho: "P", nivel: "fabrica" })];
    expect(ids(pedidosMistosSemFalta(peds, t))).toEqual(["a", "b"]);
  });
});
