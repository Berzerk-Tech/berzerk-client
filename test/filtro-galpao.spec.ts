// Filtro do galpão (12/2026): regra pura de "o que está marcado" → "o que criar/tirar no Nexus".
import { describe, expect, it } from "vitest";
import type { ExclusaoGlobal } from "../src/services/exclusoesGlobais";
import {
  chavePar,
  paresEmFalta,
  pedidosTravados,
  planejarGalpao,
  podeFiltrarGalpao,
} from "../src/lib/filtroGalpao";

const termo = (id: string, produto: string, tamanho: string | null, presos = 0): ExclusaoGlobal => ({
  id,
  termo: tamanho ? `${produto} - ${tamanho}` : produto,
  produto,
  tamanho,
  criadoPor: null,
  criadoEm: null,
  pedidosPresos: { total: presos, puros: presos, mistos: 0 },
});

const nomes = new Map([
  ["oversized - zeus", "Oversized - Zeus"],
  ["leg day", "Leg Day"],
]);

describe("filtro do galpão", () => {
  it("termo com tamanho vira um par; sem tamanho vira os 5; XXG cai no XG", () => {
    const s = paresEmFalta([termo("1", "Oversized - Zeus", "G"), termo("2", "Leg Day", null), termo("3", "Oversized - Zeus", "XXG")]);
    expect(s.has(chavePar("Oversized - Zeus", "G"))).toBe(true);
    expect(s.has(chavePar("Oversized - Zeus", "XG"))).toBe(true);
    for (const t of ["P", "M", "G", "GG", "XG"] as const) expect(s.has(chavePar("Leg Day", t))).toBe(true);
    expect(s.size).toBe(7);
  });

  it("nada mudou = plano vazio", () => {
    const termos = [termo("1", "Oversized - Zeus", "G")];
    expect(planejarGalpao(termos, paresEmFalta(termos), nomes)).toEqual({ remover: [], adicionar: [] });
  });

  it("marcar um tamanho novo adiciona só ele, com o nome de exibição", () => {
    const marcados = new Set([chavePar("Oversized - Zeus", "M")]);
    expect(planejarGalpao([], marcados, nomes)).toEqual({
      remover: [],
      adicionar: [{ produto: "Oversized - Zeus", tamanho: "M" }],
    });
  });

  it("desmarcar tira o termo", () => {
    const termos = [termo("1", "Oversized - Zeus", "G")];
    const plano = planejarGalpao(termos, new Set(), nomes);
    expect(plano.remover.map((t) => t.id)).toEqual(["1"]);
    expect(plano.adicionar).toEqual([]);
  });

  it("desmarcar 1 tamanho de um termo SEM tamanho: sai o termo e voltam os outros 4 um a um", () => {
    const termos = [termo("1", "Leg Day", null)];
    const marcados = paresEmFalta(termos);
    marcados.delete(chavePar("Leg Day", "M"));
    const plano = planejarGalpao(termos, marcados, nomes);
    expect(plano.remover.map((t) => t.id)).toEqual(["1"]);
    expect(plano.adicionar.map((a) => a.tamanho).sort()).toEqual(["G", "GG", "P", "XG"]);
    expect(plano.adicionar.every((a) => a.produto === "Leg Day")).toBe(true);
  });

  it("pedidos travados somam os presos de cada termo", () => {
    expect(pedidosTravados([termo("1", "A", "G", 10), termo("2", "B", "M", 5)])).toBe(15);
  });

  it("só curadoria da separação ou admin abre o filtro", () => {
    expect(podeFiltrarGalpao(["separacao:manage"])).toBe(true);
    expect(podeFiltrarGalpao(["*"])).toBe(true);
    expect(podeFiltrarGalpao(["separacao:operate", "separacao:liberar"])).toBe(false);
    expect(podeFiltrarGalpao(undefined)).toBe(false);
  });
});
