// Filtro Mistos — a regra pura (src/lib/mistos.ts), batida contra o protótipo
// do Lucas (separacao-dev.html, 04/11/2026): produto = nome sem o tamanho;
// misto do M = peças do M saem da bancada, só as de OUTRO tamanho vêm do
// picking; fica na fila o misto cujas peças de outro tamanho são TODAS dos
// produtos marcados (em P–XG); ranking por "fecha sozinho".
import { describe, expect, it } from "vitest";
import type { Order, QueueProduct } from "../src/services/orders";
import {
  TAMANHOS_MISTOS,
  fechamCom,
  ordenarLoteMistos,
  ordenarPedidosDaLista,
  ordenarPorProdutoFora,
  produtosJaTirados,
  semProdutosJaTirados,
  passaNoFiltroMistos,
  visivelNoFiltroMistos,
  pedidosMistos,
  pedidosMistosDaFila,
  pickingMistos,
  produtoDe,
  rankingMistos,
  tamanhoDaLinha,
  tamanhosForaDaFila,
  tamanhosDaLinha,
  totalDele,
  totalFora,
  pedidosMistosNosFiltros,
} from "../src/lib/mistos";

function linha(nome: string, tamanho: string | null, quantidade: number, orderIds: string[]): QueueProduct {
  return { nome, tamanho, ean: null, imagemUrl: null, quantidade, pedidos: orderIds.length, orderIds };
}

function pedido(id: string, pred: string, itens: { nome: string; tamanho: string; quantidade?: number }[]): Order {
  return {
    id,
    tinyOrderId: null,
    numero: id,
    channel: null,
    status: "pending" as Order["status"],
    predominantSize: pred,
    separationMode: "total",
    claimedBy: "op-1",
    claimedAt: null,
    separatedBy: null,
    separatedAt: null,
    rfidTags: null,
    items: itens.map((it, k) => ({
      id: `${id}-${k}`,
      ean: null,
      sku: null,
      nome: it.nome,
      tamanho: it.tamanho,
      quantidade: it.quantidade ?? 1,
      imagemUrl: null,
    })),
    createdAt: "",
    updatedAt: "",
  };
}

describe("produtoDe", () => {
  it("tira o tamanho do fim do nome, com ou sem hífen", () => {
    expect(produtoDe("Oversized - Baki - G", "G")).toBe("Oversized - Baki");
    expect(produtoDe("Short Dry Fit 2 em 1 - Symbol GG", "GG")).toBe("Short Dry Fit 2 em 1 - Symbol");
    expect(produtoDe("Oversized - Surpresa - XG", null)).toBe("Oversized - Surpresa");
    expect(produtoDe("Bermuda Moletom - Marinho - G3", "G3")).toBe("Bermuda Moletom - Marinho");
  });
  it("exige separador antes do tamanho — não corta a última letra do nome (revisão 04/11)", () => {
    expect(produtoDe("Regata Gym - M", "M")).toBe("Regata Gym");
    expect(produtoDe("Legging Top - G", "G")).toBe("Legging Top");
    expect(produtoDe("Moletom Gang - P", "P")).toBe("Moletom Gang");
    expect(produtoDe("Regata Gym", "M")).toBe("Regata Gym");
  });
  it("número solto só sai depois de hífen — 'Short Dry Fit 2 em 1' fica inteiro", () => {
    expect(produtoDe("Short Dry Fit 2 em 1 - GG", "GG")).toBe("Short Dry Fit 2 em 1");
    expect(produtoDe("Short Dry Fit 2 em 1", null)).toBe("Short Dry Fit 2 em 1");
    expect(produtoDe("Tênis Runner - 42", "42")).toBe("Tênis Runner");
  });
  it("não mutila nome sem tamanho nem nome que é só o tamanho", () => {
    expect(produtoDe("Oversized - Surpresa", null)).toBe("Oversized - Surpresa");
    expect(produtoDe("M", "M")).toBe("M");
  });
});

describe("tamanhoDaLinha", () => {
  it("usa o campo e, sem ele, o fim do nome", () => {
    expect(tamanhoDaLinha({ nome: "x", tamanho: "gg" })).toBe("GG");
    // Só por espaço NÃO é tamanho — a mesma regra do `itemSize` e do nexus.
    expect(tamanhoDaLinha({ nome: "Short … Symbol GG", tamanho: null })).toBe("");
    expect(tamanhoDaLinha({ nome: "Short - Symbol - XG", tamanho: null })).toBe("XG");
    expect(tamanhoDaLinha({ nome: "Sem tamanho nenhum", tamanho: null })).toBe("");
  });
});

describe("pedidosMistosDaFila", () => {
  it("reconstrói pedido → peças pelos orderIds e separa dele/fora", () => {
    const fila = [
      linha("Leg Day - M", "M", 2, ["a", "b"]),
      linha("Zeus - M", "M", 1, ["a"]),
      linha("Myth - G", "G", 1, ["a"]),
      linha("Surpresa - P", "P", 1, ["b"]),
    ];
    const peds = pedidosMistosDaFila(fila, "M");
    const a = peds.find((p) => p.id === "a")!;
    expect(a.pred).toBe("M");
    expect(a.dele.map((i) => i.produto)).toEqual(["Leg Day", "Zeus"]);
    expect(a.fora.map((i) => `${i.produto}/${i.tamanho}`)).toEqual(["Myth/G"]);
    const b = peds.find((p) => p.id === "b")!;
    expect(b.fora.map((i) => i.produto)).toEqual(["Surpresa"]);
  });
  it("distribui a sobra de quantidade pros primeiros pedidos", () => {
    const fila = [linha("Surpresa - G", "G", 3, ["a", "b"]), linha("Leg Day - M", "M", 2, ["a", "b"])];
    const peds = pedidosMistosDaFila(fila, "M");
    expect(peds.find((p) => p.id === "a")!.fora[0].quantidade).toBe(2);
    expect(peds.find((p) => p.id === "b")!.fora[0].quantidade).toBe(1);
  });
  it("pedido sem peça do tamanho da fila mas com peça do bucket usa ela como predominante", () => {
    const fila = [linha("Leg Day - XXG", "XXG", 1, ["a"]), linha("Myth - G", "G", 1, ["a"])];
    const [a] = pedidosMistosDaFila(fila, "XG", ["XG", "XXG", "G1", "G2", "G3"]);
    expect(a.pred).toBe("XXG");
    expect(a.fora.map((i) => i.produto)).toEqual(["Myth"]);
  });
});

describe("pedidosMistos (fila ∪ lote)", () => {
  it("o lote entra com itens exatos e vence a fila no mesmo id; pedido sem peça fora sai", () => {
    const lote = [pedido("a", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Myth - G", tamanho: "G", quantidade: 2 }])];
    const fila = [linha("Leg Day - M", "M", 2, ["a", "c"]), linha("Zeus - M", "M", 1, ["c"])];
    const peds = pedidosMistos({ fila, lote, size: "M" });
    expect(peds.map((p) => p.id)).toEqual(["a"]); // "c" é puro-M disfarçado: sem peça fora
    expect(peds[0].noLote).toBe(true);
    expect(peds[0].fora[0].quantidade).toBe(2);
  });
});

describe("rankingMistos + fechamCom", () => {
  const peds = pedidosMistosDaFila(
    [
      linha("Leg Day - M", "M", 4, ["a", "b", "c", "d"]),
      linha("Surpresa - G", "G", 3, ["a", "b", "c"]),
      linha("Punk Pink - GG", "GG", 2, ["b", "d"]),
      linha("Vintage - G3", "G3", 1, ["c"]),
    ],
    "M",
  );
  it("ordena por fecha sozinho, depois por aparece", () => {
    const r = rankingMistos(peds);
    expect(r.map((x) => [x.produto, x.aparece, x.sozinho])).toEqual([
      ["Surpresa", 3, 1], // só o "a" fecha sozinho (b tem Punk Pink, c tem Vintage G3)
      ["Punk Pink", 2, 1], // "d"
      ["Vintage", 1, 0], // c também tem Surpresa: não fecha sozinho
    ]);
  });
  it("fica o pedido cujas peças fora são TODAS dos marcados e em PP–G3", () => {
    expect(fechamCom(peds, ["Surpresa"]).map((p) => p.id)).toEqual(["a"]);
    expect(fechamCom(peds, ["surpresa", "PUNK PINK"]).map((p) => p.id).sort()).toEqual(["a", "b", "d"]);
    // G3 agora é aceito: "c" (Surpresa G + Vintage G3) fecha com os dois marcados.
    expect(fechamCom(peds, ["Surpresa", "Punk Pink", "Vintage"]).map((p) => p.id).sort()).toEqual(["a", "b", "c", "d"]);
    expect(fechamCom(peds, [])).toEqual([]);
  });
});

describe("PP e G3 no Filtro Mistos", () => {
  const peds = pedidosMistosDaFila(
    [
      linha("Leg Day - M", "M", 5, ["a", "b", "c", "d", "e"]),
      linha("Zeus - PP", "PP", 1, ["a"]),
      linha("Zeus - G3", "G3", 1, ["b"]),
      linha("Zeus - G1", "G1", 1, ["c"]),
      linha("Zeus - XXG", "XXG", 1, ["d"]),
      linha("Zeus - G", "G", 1, ["e"]),
    ],
    "M",
  );
  it("peça fora em PP, G3, G1, XXG e G passa", () => {
    expect(fechamCom(peds, ["Zeus"]).map((p) => p.id).sort()).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("U, G2 e G8 fecham; tamanho desconhecido (XS) deixa o pedido de fora", () => {
    const p2 = pedidosMistosDaFila(
      [
        linha("Leg Day - M", "M", 4, ["a", "b", "c", "d"]),
        linha("Boné Zeus - U", "U", 1, ["a"]),
        linha("Zeus - G2", "G2", 1, ["b"]),
        linha("Zeus - G8", "G8", 1, ["c"]),
        linha("Zeus - XS", "XS", 1, ["d"]),
      ],
      "M",
    );
    expect(fechamCom(p2, ["Boné Zeus", "Zeus"]).map((p) => p.id).sort()).toEqual(["a", "b", "c"]);
  });
  it("tamanho do item usa os apelidos do servidor (UN→U, EG→XG)", () => {
    const un = pedido("u", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Boné - UN", tamanho: "UN" }]);
    const eg = pedido("e", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Zeus - EG", tamanho: "EG" }]);
    expect([un, eg].map((o) => passaNoFiltroMistos(o, ["Boné", "Zeus"], "M"))).toEqual([true, true]);
  });
  it("TAMANHOS_MISTOS é a lista fechada do nexus, na ordem", () => {
    expect(TAMANHOS_MISTOS).toEqual(["PP", "P", "M", "G", "GG", "XG", "XGG", "XXG", "G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8", "U"]);
  });
  it("caixa extra (G1, U) só na linha que tem peça nesse tamanho", () => {
    expect(tamanhosDaLinha({ grade: { P: 0, G: 1, GG: 0, XG: 0, G1: 2, U: 1 } }, "M")).toEqual(["P", "G", "GG", "XG", "G1", "U"]);
    expect(tamanhosDaLinha({ grade: { P: 0, G: 1, GG: 0, XG: 0 } }, "M")).toEqual(["P", "G", "GG", "XG"]);
  });
  it("passaNoFiltroMistos (Order do lote) aceita PP e G3", () => {
    const pp = pedido("x", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Zeus - PP", tamanho: "PP" }]);
    const g3 = pedido("y", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Zeus - G3", tamanho: "G3" }]);
    const g1 = pedido("z", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Zeus - G1", tamanho: "G1" }]);
    expect([pp, g3, g1].map((o) => passaNoFiltroMistos(o, ["Zeus"], "M"))).toEqual([true, true, true]);
  });
  it("grade: PP e G3 só ganham caixa na linha que tem peça nesses tamanhos", () => {
    const pick = pickingMistos(
      pedidosMistosDaFila(
        [
          linha("Leg Day - M", "M", 3, ["a", "b", "c"]),
          linha("Zeus - PP", "PP", 2, ["a", "b"]),
          linha("Zeus - G", "G", 1, ["c"]),
          linha("Myth - G3", "G3", 1, ["c"]),
          linha("Myth - GG", "GG", 1, ["a"]),
        ],
        "M",
      ),
      "M",
    );
    const zeus = pick.find((x) => x.produto === "Zeus")!;
    const myth = pick.find((x) => x.produto === "Myth")!;
    expect(zeus.grade).toEqual({ P: 0, G: 1, GG: 0, XG: 0, PP: 2 });
    expect(tamanhosDaLinha(zeus, "M")).toEqual(["PP", "P", "G", "GG", "XG"]);
    expect(tamanhosDaLinha(myth, "M")).toEqual(["P", "G", "GG", "XG", "G3"]);
    expect(tamanhosDaLinha({ grade: { P: 0, G: 1, GG: 0, XG: 0 } }, "M")).toEqual(["P", "G", "GG", "XG"]);
    expect(tamanhosForaDaFila("M")).toEqual(["P", "G", "GG", "XG"]);
  });
  it("ordena a lista PP, P, M, G, GG, XG, G3", () => {
    const L = { listaEm: "2026-11-11T10:00:00.000Z", listaId: "L1" };
    const f = (id: string, t: string): Order => ({ ...pedido(id, "M", [{ nome: "Base - M", tamanho: "M" }, { nome: `A - ${t}`, tamanho: t }]), ...L });
    const lista = ["g3", "xg", "pp", "gg", "p", "g"].map((t) => f(t, t.toUpperCase()));
    expect(ordenarPedidosDaLista(lista, "M").map((o) => o.id)).toEqual(["pp", "p", "g", "gg", "xg", "g3"]);
  });
});

describe("passaNoFiltroMistos (Order do lote)", () => {
  const o = pedido("a", "M", [{ nome: "Leg Day - M", tamanho: "M" }, { nome: "Myth - G", tamanho: "G" }]);
  it("sem filtro passa; com filtro aplica a regra pelo nome sem tamanho", () => {
    expect(passaNoFiltroMistos(o, undefined, "M")).toBe(true);
    expect(passaNoFiltroMistos(o, [], "M")).toBe(true);
    expect(passaNoFiltroMistos(o, ["Myth"], "M")).toBe(true);
    expect(passaNoFiltroMistos(o, ["Zeus"], "M")).toBe(false);
  });
  it("pedido de lista impressa aparece na mesa mesmo fora do filtro (11/11)", () => {
    expect(visivelNoFiltroMistos(o, ["Zeus"], "M")).toBe(false);
    expect(visivelNoFiltroMistos({ ...o, listaEm: "2026-11-11T12:00:00Z" }, ["Zeus"], "M")).toBe(true);
  });
  it("item sem tamanho no campo usa o tamanho do nome", () => {
    const semCampo = pedido("b", "M", [{ nome: "Leg Day - M", tamanho: "" }, { nome: "Myth - G", tamanho: "" }]);
    expect(passaNoFiltroMistos(semCampo, ["Myth"], "M")).toBe(true);
  });
});

describe("pickingMistos", () => {
  it("agrupa as peças fora por produto, com a grade dos outros tamanhos, do maior pro menor", () => {
    const peds = pedidosMistosDaFila(
      [
        linha("Leg Day - M", "M", 3, ["a", "b", "c"]),
        linha("Surpresa - G", "G", 2, ["a", "b"]),
        linha("Surpresa - P", "P", 1, ["c"]),
        linha("Punk Pink - GG", "GG", 1, ["a"]),
      ],
      "M",
    );
    expect(tamanhosForaDaFila("M")).toEqual(["P", "G", "GG", "XG"]);
    const pick = pickingMistos(peds, "M");
    expect(pick.map((x) => x.produto)).toEqual(["Surpresa", "Punk Pink"]);
    expect(pick[0].grade).toEqual({ P: 1, G: 2, GG: 0, XG: 0 });
    expect(pick[0].total).toBe(3);
    expect(pick[0].pedidos).toBe(3);
    expect(totalFora(peds)).toBe(4);
    expect(totalDele(peds)).toBe(3);
  });
});

describe("pickingMistos: linhas por menor tamanho fora (12/11/2026)", () => {
  it("ordena por menor tamanho presente, depois total desc, depois produto; sem tamanho conhecido vai pro fim", () => {
    const peds = pedidosMistosDaFila(
      [
        linha("Zeta - XG", "XG", 9, ["a"]),
        linha("Alfa - G", "G", 5, ["b"]),
        linha("Beta - G", "G", 5, ["c"]),
        linha("Gama - G", "G", 8, ["d"]),
        linha("Gama - P", "P", 1, ["d"]),
        linha("Omega - G1", "G1", 20, ["e"]),
      ],
      "M",
    );
    expect(pickingMistos(peds, "M").map((x) => x.produto)).toEqual(["Gama", "Alfa", "Beta", "Zeta", "Omega"]);
  });
});

describe("ordenarPorProdutoFora (Nicole via Roger, 06/11/2026)", () => {
  // Pedido do M com uma peça "fora" (G) do produto dado; sem produto = só peça do M.
  const com = (id: string, fora?: string, extra: Partial<Order> = {}): Order => ({
    ...pedido(id, "M", [{ nome: "Base - M", tamanho: "M" }, ...(fora ? [{ nome: `${fora} - G`, tamanho: "G" }] : [])]),
    ...extra,
  });
  const ids = (os: Order[]) => os.map((o) => o.id);

  it("agrupa por produto fora, na ordem de primeira aparição, e manda sem-fora pro fim", () => {
    const entrada = [com("A", "X"), com("B", "Y"), com("C", "X"), com("D")];
    expect(ids(ordenarPorProdutoFora(entrada, "M"))).toEqual(["A", "C", "B", "D"]);
    expect(ids(entrada)).toEqual(["A", "B", "C", "D"]); // não muta
  });
  it("é estável dentro do grupo e ignora caixa na chave", () => {
    const entrada = [com("1", "Zeus"), com("2", "Leg"), com("3", "zeus"), com("4", "Zeus")];
    expect(ids(ordenarPorProdutoFora(entrada, "M"))).toEqual(["1", "3", "4", "2"]);
  });
});

// Victor (07/11/2026): o quadro "N fecham" ignorava o filtro de exclusão — as
// meninas marcavam 10 produtos pra fechar 58 mistos e o claim entregava 2.
describe("pedidosMistosNosFiltros (mesma régua ilike %termo% do claim)", () => {
  const peds = pedidosMistosDaFila(
    [
      linha("Leg Day - M", "M", 3, ["a", "b", "c"]),
      linha("Surpresa - G", "G", 2, ["a", "b"]),
      linha("Calça RUX - Phantom - G", "G", 1, ["c"]),
      linha("Short Dry Fit 2 em 1 - M", "M", 1, ["b"]),
    ],
    "M",
  );
  it("sem termos devolve tudo", () => {
    expect(pedidosMistosNosFiltros(peds, [], undefined).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
  it("exclusão tira o pedido com QUALQUER peça (dele ou fora) cujo nome contém o termo, case-insensitive", () => {
    expect(pedidosMistosNosFiltros(peds, ["calça rux"]).map((p) => p.id)).toEqual(["a", "b"]);
    expect(pedidosMistosNosFiltros(peds, ["SHORT DRY FIT"]).map((p) => p.id)).toEqual(["a", "c"]);
    expect(pedidosMistosNosFiltros(peds, ["leg day"])).toEqual([]);
  });
  it("adição mantém só pedido com algum termo; termo vazio é ignorado", () => {
    expect(pedidosMistosNosFiltros(peds, [" "], ["phantom"]).map((p) => p.id)).toEqual(["c"]);
    expect(pedidosMistosNosFiltros(peds, ["surpresa"], ["leg day"]).map((p) => p.id)).toEqual(["c"]);
  });
});

// Mesa: pedidos de UMA lista na ordem do picking impresso (tamanho P→XG, depois
// a ordem dos produtos na folha) — substitui o agrupamento por produto dentro
// da lista impressa.
describe("produtosJaTirados e ordem por tamanho do picking", () => {
  // Pedido do M com uma peça fora (tamanho dado) do produto dado; `lista` carimba listaEm/listaId.
  const peca = (id: string, fora: Array<[string, string]>, extra: Partial<Order> = {}): Order => ({
    ...pedido(id, "M", [{ nome: "Base - M", tamanho: "M" }, ...fora.map(([p, t]) => ({ nome: `${p} - ${t}`, tamanho: t }))]),
    ...extra,
  });
  const ids = (os: Order[]) => os.map((o) => o.id);
  const L1 = { listaEm: "2026-11-11T10:00:00.000Z", listaId: "L1" };
  const L2 = { listaEm: "2026-11-11T11:00:00.000Z", listaId: "L2" };

  it("produtosJaTirados: numera pela lista mais antiga, ignora sem lista e pedido puro", () => {
    const lote = [
      peca("a", [["Zeus", "G"]], L2),
      peca("b", [["Leg Day", "GG"]], L1),
      peca("c", [["Surpresa", "G"]]), // sem lista
      peca("d", [["Punk", "G"]], { ...L1, separationMode: "normal" as Order["separationMode"] }), // puro
      peca("e", [["Zeus", "P"], ["Leg Day", "G"]], L2),
    ];
    const t = produtosJaTirados(lote, "M");
    expect(Object.fromEntries(t)).toEqual({ "leg day": 1, zeus: 2 });
    expect(semProdutosJaTirados(["Zeus", "Surpresa", " LEG DAY "], t)).toEqual(["Surpresa"]);
    expect(produtosJaTirados([peca("c", [["Surpresa", "G"]])], "M").size).toBe(0);
  });

  it("ordena por tamanho da peça fora (P, M, G, GG, XG), fora do conjunto e sem fora no fim", () => {
    const lista = [
      peca("xg", [["A", "XG"]], L1),
      peca("g3", [["A", "G3"]], L1),
      peca("g", [["A", "G"]], L1),
      peca("sem", [], L1),
      peca("p", [["A", "P"]], L1),
      peca("gg", [["A", "GG"]], L1),
    ];
    expect(ids(ordenarPedidosDaLista(lista, "M"))).toEqual(["p", "g", "gg", "xg", "g3", "sem"]);
  });

  it("pedido com peças fora de tamanhos diferentes entra pelo menor", () => {
    const lista = [peca("x", [["A", "GG"]], L1), peca("misto", [["A", "GG"], ["A", "P"]], L1), peca("g", [["A", "G"]], L1)];
    expect(ids(ordenarPedidosDaLista(lista, "M"))).toEqual(["misto", "g", "x"]);
  });

  it("dentro do tamanho segue a ordem do picking (total desc, depois produto) e empata pela ordem do servidor", () => {
    // Picking: Zeus tem total 3, Leg Day 2, Abc 1 → Zeus, Leg Day, Abc
    const lista = [
      peca("1", [["Abc", "G"]], L1),
      peca("2", [["Leg Day", "G"]], L1),
      peca("3", [["Zeus", "G"]], L1),
      peca("4", [["Zeus", "G"]], L1),
      peca("5", [["Leg Day", "G"]], L1),
      peca("6", [["Zeus", "G"]], L1),
    ];
    expect(ids(ordenarPedidosDaLista(lista, "M"))).toEqual(["3", "4", "6", "2", "5", "1"]);
    expect(ids(lista)).toEqual(["1", "2", "3", "4", "5", "6"]); // não muta
  });

  it("a ordem dos pedidos da lista segue a nova ordem das linhas", () => {
    // Linhas: Mini (tem P) primeiro; Grande (total 9, só G) depois, mesmo com total maior.
    const lista = [
      peca("g", [["Grande", "G"]], L1),
      peca("g2", [["Grande", "G"]], L1),
      peca("p", [["Mini", "P"]], L1),
      peca("m", [["Mini", "G"]], L1),
    ];
    expect(ids(ordenarPedidosDaLista(lista, "M"))).toEqual(["p", "m", "g", "g2"]);
  });

  it("ordenarLoteMistos: duas listas não se misturam e sem lista fica no fim, com ou sem filtro", () => {
    const lote = [
      peca("a1", [["A", "GG"]], L1),
      peca("a2", [["A", "P"]], L1),
      peca("b1", [["A", "XG"]], L2),
      peca("b2", [["A", "G"]], L2),
      peca("s1", [["Y", "G"]]),
      peca("s2", [["X", "G"]]),
      peca("s3", [["Y", "G"]]),
    ];
    expect(ids(ordenarLoteMistos(lote, "M", false))).toEqual(["a2", "a1", "b2", "b1", "s1", "s2", "s3"]);
    expect(ids(ordenarLoteMistos(lote, "M", true))).toEqual(["a2", "a1", "b2", "b1", "s1", "s3", "s2"]);
  });
});
