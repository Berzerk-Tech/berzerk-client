// Panorama "onde estão os pedidos": regras puras (bucket, fusão por sub,
// ordem com "você" primeiro, totais) e o 404 do `getPanorama` (nexus antigo).
import { describe, expect, it } from "vitest";
import { haQuanto, resumoDaFila, resumoGeral } from "../src/lib/panorama";
import { SEM_TAMANHO } from "../src/lib/filas";
import type { PanoramaFila, PanoramaOperadora, PanoramaResponse } from "../src/services/orders";

let resposta: () => unknown = () => Promise.resolve(null);
import { vi } from "vitest";
vi.mock("../src/lib/api", async () => {
  const real = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return { ...real, apiRequest: () => resposta() };
});
const { ApiError } = await import("../src/lib/api");
const { getPanorama } = await import("../src/services/orders");

const op = (sub: string, pedidos: number, extra: Partial<PanoramaOperadora> = {}): PanoramaOperadora => ({
  sub,
  nome: sub.toUpperCase(),
  pedidos,
  pecas: pedidos * 2,
  naLista: 0,
  desde: null,
  numeros: Array.from({ length: pedidos }, (_, i) => `${sub}${i}`),
  ...extra,
});
const fila = (f: Partial<PanoramaFila>): PanoramaFila => ({
  canal: "ecommerce",
  modo: "puro",
  tamanho: "M",
  aguardando: 0,
  operadoras: [],
  ...f,
});
const resp = (filas: PanoramaFila[]): PanoramaResponse => ({ geradoEm: "2026-12-07T12:00:00Z", filas });

describe("resumoDaFila", () => {
  it("junta tamanhos crus no bucket (PP -> P, XXG -> XG) e null -> sem tamanho", () => {
    const r = resp([
      fila({ tamanho: "P", aguardando: 2 }),
      fila({ tamanho: "PP", aguardando: 3 }),
      fila({ tamanho: "XXG", aguardando: 4 }),
      fila({ tamanho: null, aguardando: 5 }),
      fila({ tamanho: "M", aguardando: 9, modo: "mistos" }),
      fila({ tamanho: "P", aguardando: 7, canal: "mercado_livre" }),
    ]);
    expect(resumoDaFila(r, "ecommerce", "puro", "P").aguardando).toBe(5);
    expect(resumoDaFila(r, "ecommerce", "puro", "XG").aguardando).toBe(4);
    expect(resumoDaFila(r, "ecommerce", "puro", SEM_TAMANHO).aguardando).toBe(5);
    expect(resumoDaFila(r, "ecommerce", "puro", "M").aguardando).toBe(0);
  });

  it("funde operadoras pelo sub e ordena com 'você' primeiro", () => {
    const r = resp([
      fila({
        tamanho: "P",
        aguardando: 1,
        operadoras: [op("ana", 2, { desde: "2026-12-07T11:00:00Z", naLista: 1 }), op("eu", 1)],
      }),
      fila({
        tamanho: "PP",
        aguardando: 2,
        operadoras: [op("ana", 3, { desde: "2026-12-07T10:00:00Z", naLista: 2 }), op("bia", 9)],
      }),
    ]);
    const s = resumoDaFila(r, "ecommerce", "puro", "P", "eu");
    expect(s.operadoras.map((o) => o.sub)).toEqual(["eu", "bia", "ana"]);
    const ana = s.operadoras.find((o) => o.sub === "ana")!;
    expect(ana.pedidos).toBe(5);
    expect(ana.pecas).toBe(10);
    expect(ana.naLista).toBe(3);
    expect(ana.desde).toBe("2026-12-07T10:00:00Z");
    expect(ana.numeros).toHaveLength(5);
    expect(s.aguardando).toBe(3);
    expect(s.comOperadoras).toBe(15);
    expect(s.total).toBe(18);
    // sem meuSub: só por pedidos
    expect(resumoDaFila(r, "ecommerce", "puro", "P").operadoras[0].sub).toBe("bia");
  });
});

describe("resumoGeral", () => {
  it("omite filas vazias, soma totais e conta operadoras distintas", () => {
    const r = resp([
      fila({ tamanho: "M", aguardando: 4, operadoras: [op("ana", 2)] }),
      fila({ tamanho: "G", aguardando: 0, operadoras: [] }),
      fila({ tamanho: "P", modo: "mistos", aguardando: 1, operadoras: [op("ana", 1), op("bia", 3)] }),
    ]);
    const g = resumoGeral(r);
    expect(g.itens.map((i) => `${i.modo}-${i.queue}`)).toEqual(["puro-M", "mistos-P"]);
    expect(g.aguardando).toBe(5);
    expect(g.comOperadoras).toBe(6);
    expect(g.total).toBe(11);
    expect(g.operadoras).toBe(2);
  });

  it("vazio devolve zeros", () => {
    const g = resumoGeral(resp([]));
    expect(g.itens).toEqual([]);
    expect(g.total).toBe(0);
  });
});

describe("haQuanto", () => {
  const agora = Date.parse("2026-12-07T12:00:00Z");
  it("formata", () => {
    expect(haQuanto("2026-12-07T11:59:30Z", agora)).toBe("agora");
    expect(haQuanto("2026-12-07T11:52:00Z", agora)).toBe("há 8 min");
    expect(haQuanto("2026-12-07T10:40:00Z", agora)).toBe("há 1 h 20");
    expect(haQuanto("2026-12-07T10:00:00Z", agora)).toBe("há 2 h");
  });
  it("null para inválido", () => {
    expect(haQuanto(null, agora)).toBeNull();
    expect(haQuanto("xx", agora)).toBeNull();
  });
});

describe("getPanorama", () => {
  it("404 devolve null; outros erros propagam", async () => {
    resposta = () => Promise.reject(new ApiError(404, "nf", null));
    expect(await getPanorama()).toBeNull();
    resposta = () => Promise.reject(new ApiError(500, "boom", null));
    await expect(getPanorama()).rejects.toBeInstanceOf(ApiError);
    resposta = () => Promise.resolve({ geradoEm: "x", filas: [] });
    expect((await getPanorama())?.filas).toEqual([]);
  });
});
