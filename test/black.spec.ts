// BLACK pelo servidor: serviço (cache, 404, erro), helpers puros e o campo
// `black` nas rotas da fila.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RespostaBlack } from "../src/lib/black";

type Opts = { method?: string; body?: Record<string, unknown>; query?: Record<string, string | undefined> };
const chamadas: [string, Opts | undefined][] = [];
let resposta: (path: string) => Promise<unknown> = async () => ({});
vi.mock("../src/lib/api", async () => {
  const real = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...real,
    apiRequest: (path: string, opts?: Opts) => {
      chamadas.push([path, opts]);
      return resposta(path);
    },
  };
});

const { ApiError } = await import("../src/lib/api");
const { carregarBlack, blackAtivoEmCache, _resetBlack } = await import("../src/services/black");
const { agruparPorProduto, itensDaFila, tamanhosDaFila } = await import("../src/lib/black");
const { claimLote, claimNext, claimNextMixed, getQueueCounts, getQueueProducts, getQueueDates } = await import("../src/services/orders");

const item = (varianteId: string, produtoId: string, tamanho: string, excedente: number) => ({
  varianteId, produtoId, produto: `Prod ${produtoId}`, tamanho, imagemUrl: null,
  subidoNaoRecebido: 100, siteAgora: 10, excedente, pedidos: 3,
});
const resp = (extra: Partial<RespostaBlack> = {}): RespostaBlack => ({
  ativo: true, validoAte: null, calculadoEm: null,
  totais: { itens: 2, pecas: 30, pedidos: 7 },
  itens: [item("v1", "p1", "M", 20), item("v2", "p1", "G", 10)],
  podeVerLotes: false,
  ...extra,
});

describe("serviço do BLACK", () => {
  beforeEach(() => {
    chamadas.length = 0;
    _resetBlack();
    vi.useRealTimers();
  });

  it("lê /separacao/black (nunca /loja/*), com cache de 60 s e dedupe em voo", async () => {
    resposta = async () => resp();
    const [a, b] = await Promise.all([carregarBlack(), carregarBlack()]);
    expect(a).toBe(b);
    await carregarBlack();
    expect(chamadas.length).toBe(1);
    expect(chamadas[0][0]).toBe("/separacao/black");
    expect(chamadas.some(([p]) => p.startsWith("/loja"))).toBe(false);
    expect(blackAtivoEmCache()).toBe(true);
  });

  it("recorte por tamanhos vai na query e tem cache próprio", async () => {
    resposta = async () => resp();
    await carregarBlack("P,PP");
    await carregarBlack("P,PP");
    await carregarBlack();
    expect(chamadas.length).toBe(2);
    expect(chamadas[0][1]?.query?.tamanhos).toBe("P,PP");
  });

  it("depois de 60 s consulta de novo", async () => {
    vi.useFakeTimers();
    resposta = async () => resp();
    await carregarBlack();
    vi.advanceTimersByTime(61_000);
    await carregarBlack();
    expect(chamadas.length).toBe(2);
  });

  it("404 vira indisponivel e não repete a chamada", async () => {
    resposta = async () => { throw new ApiError(404, "nf", null); };
    expect((await carregarBlack()).tipo).toBe("indisponivel");
    expect((await carregarBlack("M")).tipo).toBe("indisponivel");
    expect((await carregarBlack(undefined, true)).tipo).toBe("indisponivel");
    expect(chamadas.length).toBe(1);
    expect(blackAtivoEmCache()).toBe(false);
  });

  it("erro de rede usa o último valor e só tenta de novo depois de 60 s", async () => {
    vi.useFakeTimers();
    resposta = async () => resp();
    const ok = await carregarBlack();
    vi.advanceTimersByTime(61_000);
    resposta = async () => { throw new Error("rede"); };
    const e1 = await carregarBlack();
    expect(e1.tipo).toBe("ok");
    expect(e1).toBe(ok);
    await carregarBlack();
    expect(chamadas.length).toBe(2); // 1 ok + 1 falha; a seguinte veio do cache
    vi.advanceTimersByTime(61_000);
    await carregarBlack();
    expect(chamadas.length).toBe(3);
  });

  it("erro sem valor anterior devolve erro (também cacheado por 60 s)", async () => {
    resposta = async () => { throw new Error("rede"); };
    expect((await carregarBlack()).tipo).toBe("erro");
    await carregarBlack();
    expect(chamadas.length).toBe(1);
  });
});

describe("helpers puros", () => {
  it("tamanhosDaFila: puros recortam, mistos não", () => {
    expect(tamanhosDaFila("normal", ["p", "PP"])).toBe("P,PP");
    expect(tamanhosDaFila("total", ["M"])).toBeUndefined();
    expect(tamanhosDaFila("normal", [])).toBeUndefined();
  });

  it("itensDaFila: puros só do tamanho; mistos todos", () => {
    const itens = [item("a", "p", "M", 1), item("b", "p", "G", 1)];
    expect(itensDaFila(itens, "normal", ["G"]).map((i) => i.varianteId)).toEqual(["b"]);
    expect(itensDaFila(itens, "total", ["G"]).length).toBe(2);
  });

  it("agruparPorProduto soma o excedente por tamanho e ordena", () => {
    const lote = (id: string, produtoId: string, codigo: string) => ({
      loteId: id, codigo, status: "em_costura", oficina: null, produtoId, produto: `Prod ${produtoId}`,
      porTamanho: { M: 10 }, total: 10, subiuEm: "2026-11-25T10:00:00Z", parado: false,
    });
    const r = agruparPorProduto(
      [lote("1", "p1", "100"), lote("2", "p1", "20"), lote("3", "p2", "5")],
      [item("a", "p1", "M", 5), item("b", "p1", "G", 7), item("c", "p2", "M", 1)],
    );
    expect(r.map((p) => p.produtoId)).toEqual(["p1", "p2"]);
    expect(r[0].excedente).toBe(12);
    expect(r[0].excedentePorTamanho).toEqual({ M: 5, G: 7 });
    expect(r[0].lotes.map((l) => l.codigo)).toEqual(["20", "100"]);
  });
});

describe("black nas rotas da fila", () => {
  beforeEach(() => {
    chamadas.length = 0;
    resposta = async () => ({ orders: [], counts: {}, products: [], dates: [] });
  });

  it("vai no body de lote, claim e claim-mixed só quando ligado, e nunca em excludeProducts", async () => {
    await claimLote({ mode: "normal", sizes: ["M"], filters: { black: true } });
    await claimNext(["M"], { black: true });
    await claimNextMixed(["M"], { black: true });
    for (const [, o] of chamadas) {
      expect(o?.body?.black).toBe(true);
      expect(o?.body?.excludeProducts).toBeUndefined();
    }
    chamadas.length = 0;
    await claimLote({ mode: "normal", sizes: ["M"], filters: {} });
    await claimNext(["M"], {});
    await claimNextMixed(["M"]);
    for (const [, o] of chamadas) expect(o?.body && "black" in o.body).toBe(false);
  });

  it("vai como black=1 na query de queues, queue-products e queue-dates", async () => {
    await getQueueCounts({ black: true });
    await getQueueProducts({ mode: "normal", size: "M", filters: { black: true } });
    await getQueueDates({ mode: "normal", size: "M", filters: { black: true } });
    for (const [, o] of chamadas) expect(o?.query?.black).toBe("1");
    chamadas.length = 0;
    await getQueueCounts({});
    await getQueueProducts({ mode: "normal", size: "M" });
    await getQueueDates({ mode: "normal", size: "M" });
    for (const [, o] of chamadas) expect(o?.query?.black).toBeUndefined();
  });
});
