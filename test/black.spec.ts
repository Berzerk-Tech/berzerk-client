import { describe, expect, it } from "vitest";
import { calcularBlack, excluirComBlack, itensDaFila, type EstoqueLoja, type HistoricoDia } from "../src/lib/black";

// Leg Day real de 29/11: dia 0 = 24/11, bombada em 25/11.
const estoque: EstoqueLoja = {
  lidoEm: "2026-11-29T12:00:00.000Z",
  produtos: [
    {
      id: "p1",
      nome: "Oversized - Leg Day",
      variantes: [
        { id: "vP", tamanho: "P", estoque: 0, subido: 546 },
        { id: "vM", tamanho: "M", estoque: 755, subido: 1128 },
        { id: "vG", tamanho: "G", estoque: 1589, subido: 1411 },
        { id: "vGG", tamanho: "GG", estoque: 429, subido: 568 },
      ],
    },
    {
      id: "p2",
      nome: "Oversized - Sem Bombada",
      variantes: [{ id: "x", tamanho: "G", estoque: 10, subido: 0 }],
    },
  ],
};
const dia25: HistoricoDia = {
  dia: "2026-11-25",
  movimentos: [
    {
      produtoId: "p1",
      tamanhos: [
        { varianteId: "vP", tamanho: "P", anterior: 0, atual: 500, diff: 500 },
        { varianteId: "vM", tamanho: "M", anterior: 173, atual: 1200, diff: 1027 },
        { varianteId: "vG", tamanho: "G", anterior: 652, atual: 2000, diff: 1348 },
        { varianteId: "vGG", tamanho: "GG", anterior: 199, atual: 700, diff: 501 },
      ],
    },
  ],
};

describe("calcularBlack", () => {
  const r = calcularBlack(estoque, [dia25]);

  it("remove só o vendido além do estoque real (subido com margem de 5% − site agora)", () => {
    const por = Object.fromEntries(r.itens.map((i) => [i.tamanho, i.remover]));
    // P 546 − 27 = 519; M 1128 − 56 = 1072 − 755 = 317; GG 568 − 28 = 540 − 429 = 111.
    expect(por).toEqual({ P: 519, M: 317, GG: 111 });
    expect(r.totalRemover).toBe(519 + 317 + 111);
  });

  it("variante cujo real cobriu as vendas não entra (Leg Day G)", () => {
    expect(r.itens.some((i) => i.tamanho === "G")).toBe(false);
  });

  it("guarda o dia 0 e o termo no formato do item do pedido", () => {
    const m = r.itens.find((i) => i.tamanho === "M")!;
    expect(m.termo).toBe("Oversized - Leg Day - M");
    expect(m.diaBombada).toBe("2026-11-25");
    expect(m.estoqueDia0).toBe(173);
  });

  it("recebimento confirmado derruba o adicional (lote sai do subido)", () => {
    const depois = calcularBlack(
      { ...estoque, produtos: [{ ...estoque.produtos[0], variantes: [{ id: "vM", tamanho: "M", estoque: 755, subido: 700 }] }] },
      [dia25],
    );
    expect(depois.itens).toEqual([]);
  });
});

describe("desconsiderar lote", () => {
  const comLote: EstoqueLoja = {
    ...estoque,
    produtos: [
      {
        ...estoque.produtos[0],
        lotesAChegar: [
          {
            loteId: "L1",
            codigo: "3045",
            status: "Em costura",
            oficina: "IRAJA",
            porTamanho: { M: 300, P: 100 },
            total: 400,
            subiuNoSite: { em: "2026-11-25T16:00:00.000Z", por: null, estado: "enviado" },
          },
          {
            loteId: "L2",
            codigo: "3046",
            status: "Em costura",
            oficina: "FATTO",
            porTamanho: { P: 446, M: 828, G: 1411, GG: 568 },
            total: 3253,
            subiuNoSite: { em: "2026-11-25T16:00:00.000Z", por: null, estado: "enviado" },
          },
        ],
      },
    ],
  };

  it("tira as peças do lote do subido: o adicional cai e o lote fica marcado", () => {
    const r = calcularBlack(comLote, [dia25], new Set(["L1"]));
    const por = Object.fromEntries(r.itens.map((i) => [i.tamanho, i.remover]));
    // Só o L2 conta, lote a lote com margem: P 446 − 22 = 424; M 828 − 41 = 787 − 755 = 32; GG 540 − 429 = 111.
    expect(por).toEqual({ P: 424, M: 32, GG: 111 });
    expect(r.produtos[0].lotes[0].desconsiderado).toBe(true);
  });

  it("sem desconsiderar a conta não muda", () => {
    const r = calcularBlack(comLote, [dia25]);
    // M: (300 − 15) + (828 − 41) = 1072 − 755 = 317, igual à conta pela grade agregada.
    expect(r.itens.find((i) => i.tamanho === "M")!.remover).toBe(317);
    expect(r.produtos[0].lotes[0].desconsiderado).toBe(false);
  });
});

describe("itensDaFila / excluirComBlack", () => {
  const r = calcularBlack(estoque, [dia25]);

  it("puros só levam o tamanho da fila (G não casa GG por engano)", () => {
    expect(itensDaFila(r, "normal", ["GG"]).map((i) => i.termo)).toEqual(["Oversized - Leg Day - GG"]);
    expect(itensDaFila(r, "total", ["M"])).toHaveLength(3);
  });

  it("lote desvinculado do produto não conta", () => {
    const r = calcularBlack(
      {
        ...estoque,
        produtos: [
          {
            ...estoque.produtos[0],
            lotesAChegar: [
              {
                loteId: "X",
                codigo: "1",
                status: "Em costura",
                oficina: null,
                porTamanho: { P: 546 },
                total: 546,
                desvinculado: true,
                subiuNoSite: { em: "2026-11-25T16:00:00.000Z", por: null, estado: "enviado" },
              },
            ],
          },
        ],
      },
      [dia25],
    );
    expect(r.itens).toEqual([]);
  });

  it("respeita o teto do nexus: local primeiro, BLACK pelos maiores", () => {
    const { termos, foraDoTeto } = excluirComBlack(["Minha exclusão"], r.itens, 2);
    expect(termos).toEqual(["Minha exclusão", "Oversized - Leg Day - P"]);
    expect(foraDoTeto).toBe(2);
  });
});
