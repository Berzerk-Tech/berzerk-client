// BLACK pelo servidor, nas telas: fila (chip e `black: true` no claim), tela de
// escolha (UMA contagem) e modal de filtros (estados e lista).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order } from "../src/services/orders";
import type { RespostaBlack } from "../src/lib/black";

const claimLote = vi.fn();
const getMe = vi.fn();
const getQueueCounts = vi.fn();
vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return {
    ...real,
    claimLote: (...a: unknown[]) => claimLote(...a),
    getMe: (...a: unknown[]) => getMe(...a),
    getMeusPedidos: vi.fn(async () => ({ orders: [] })),
    getQueueCounts: (...a: unknown[]) => getQueueCounts(...a),
    getQueueDates: vi.fn(async () => ({ dates: [], total: 0, semData: 0 })),
    getQueueProducts: vi.fn(async () => ({ products: [] })),
    iniciarSeparacao: vi.fn(async () => null),
    releaseSeparacao: vi.fn(async () => null),
    devolverLote: vi.fn(async () => ({ devolvidos: 0 })),
    completeSeparacao: vi.fn(async () => null),
  };
});
vi.mock("../src/services/listas", async () => {
  const real = await vi.importActual<typeof import("../src/services/listas")>("../src/services/listas");
  return { ...real, getListas: vi.fn(async () => ({ listas: [] })), recuperarLista: vi.fn() };
});

type Estado =
  | { tipo: "ok"; dados: RespostaBlack; atualizadoEm: number }
  | { tipo: "indisponivel" }
  | { tipo: "erro"; mensagem: string };
let estadoBlack: Estado = { tipo: "indisponivel" };
const carregarBlack = vi.fn(async () => estadoBlack);
vi.mock("../src/services/black", () => ({
  carregarBlack: (...a: unknown[]) => (carregarBlack as unknown as (...x: unknown[]) => unknown)(...a),
  blackAtivoEmCache: () => estadoBlack.tipo === "ok" && estadoBlack.dados.ativo,
}));

vi.mock("../src/contexts/RfidContext", () => ({
  useRfid: () => ({
    connected: true, host: "http://localhost:9093", lastError: null, reconnect: async () => {},
    startReadingSession: () => ({ stop: () => {}, reset: async () => {} }),
    startPresenceSession: () => () => {},
    resolveEpcs: async () => new Map(),
  }),
}));
vi.mock("../src/lib/realtime", () => ({
  subscribeQueueChanged: () => () => {},
  subscribeExclusoesGlobaisChanged: () => () => {},
  subscribeEventos: () => () => {},
  subscribeEvento: () => () => {},
  subscribePrintJobsChanged: () => () => {},
}));
vi.mock("../src/lib/beep", () => ({ beepOk: () => {}, beepError: () => {} }));
vi.mock("../src/lib/printer", () => ({ printPdfBase64: vi.fn(async () => ({ ok: true })) }));
vi.mock("../src/services/printerConfig", () => ({ getLabelPrinter: () => null }));
vi.mock("../src/lib/cognito", () => ({
  getSessaoSync: () => ({ sub: "op-1", email: "operadora@berzerk.com.br" }),
  getIdToken: async () => null,
  sair: async () => {},
  getSessao: async () => null,
  onSessaoChange: () => () => {},
}));

const { SeparacaoRunner } = await import("../src/components/SeparacaoRunner");
const { Separacao } = await import("../src/components/Separacao");
const { PickingFiltersModal } = await import("../src/components/PickingFiltersModal");
const { BlackLotesModal } = await import("../src/components/BlackLotesModal");

const dados = (extra: Partial<RespostaBlack> = {}): Estado => ({
  tipo: "ok",
  atualizadoEm: 1,
  dados: {
    ativo: true, validoAte: null, calculadoEm: null,
    totais: { itens: 1, pecas: 120, pedidos: 9 },
    itens: [{ varianteId: "v1", produtoId: "p1", produto: "Oversized - Zeus", tamanho: "M", imagemUrl: null, subidoNaoRecebido: 300, siteAgora: 180, excedente: 120, pedidos: 9 }],
    podeVerLotes: false,
    ...extra,
  },
});

const pedido = (n: number): Order =>
  ({
    id: `ord-${n}`, tinyOrderId: `${700000 + n}`, numero: `${700000 + n}`, channel: "tiny", status: "ready",
    predominantSize: "M", separationMode: "normal", claimedBy: "op-1", claimedAt: "2026-11-30T12:00:00.000Z",
    separatedBy: null, separatedAt: null, rfidTags: null,
    items: [{ id: `o${n}`, ean: `789${n}`, sku: `S${n}`, nome: "Camiseta Zeus - M", tamanho: "M", quantidade: 1, imagemUrl: null }],
    createdAt: "2026-11-30T12:00:00.000Z", updatedAt: "2026-11-30T12:00:00.000Z", clienteNome: `C${n}`,
    dataEmissao: "2026-11-30T12:00:00.000Z", prioritario: false,
  }) as Order;

const QUEUE = { mode: "normal" as const, size: "M", sizes: ["M"] };
const tick = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
};
const texto = (el: HTMLElement) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

beforeEach(() => {
  localStorage.clear();
  estadoBlack = { tipo: "indisponivel" };
  carregarBlack.mockClear();
  claimLote.mockReset().mockResolvedValue({ orders: [pedido(1), pedido(2)], fila: { restantes: 0 } });
  getQueueCounts.mockReset().mockResolvedValue({ sizes: { M: 5 }, mixed: 0, mixedBySize: {} });
  getMe.mockReset().mockResolvedValue({ actorId: "op-1", email: "x@berzerk.com.br", permissions: ["separacao:operate"], liberacaoSupervisorAtiva: true });
});
afterEach(cleanup);

describe("fila com o BLACK", () => {
  const entrar = async () => {
    render(<SeparacaoRunner title="Separação" kicker="Fila M" emptyHint="Fila vazia" queue={QUEUE} onBack={() => {}} />);
    await tick();
  };

  it("ligado e ativo: claim leva black:true, nada em excludeProducts, chip próprio e Filtros sem contar", async () => {
    localStorage.setItem("berzerk_black_v1", "1");
    estadoBlack = dados();
    await entrar();
    // O 1º claim pode sair antes do resumo; o seguinte já leva a marca.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Filtros/ })); });
    await tick();
    fireEvent.click(screen.getByRole("button", { name: /^Aplicar/ }));
    await tick();
    const ultimo = claimLote.mock.calls.at(-1)![0] as { filters?: { black?: boolean; excludeProducts?: string[] } };
    expect(ultimo.filters?.black).toBe(true);
    expect(ultimo.filters?.excludeProducts).toBeUndefined();
    expect(texto(screen.getByTestId("chip-black"))).toBe("BLACK · 9 pedidos fora");
    expect(screen.getByRole("button", { name: /^Filtros/ }).textContent?.trim()).toBe("Filtros");
  });

  it("desligado na estação, ou servidor inativo/antigo: sem black e sem chip", async () => {
    estadoBlack = dados();
    await entrar();
    expect(claimLote.mock.calls.every(([a]) => !(a as { filters?: { black?: boolean } }).filters?.black)).toBe(true);
    expect(screen.queryByTestId("chip-black")).toBeNull();
    cleanup();
    claimLote.mockClear();
    localStorage.setItem("berzerk_black_v1", "1");
    estadoBlack = { ...(dados() as Extract<Estado, { tipo: "ok" }>), dados: { ...(dados() as Extract<Estado, { tipo: "ok" }>).dados, ativo: false } };
    await entrar();
    expect(claimLote.mock.calls.every(([a]) => !(a as { filters?: { black?: boolean } }).filters?.black)).toBe(true);
    expect(screen.queryByTestId("chip-black")).toBeNull();
  });
});

describe("tela de escolha da fila", () => {
  it("com o BLACK ligado faz UMA contagem, com black:true, e mostra os pedidos fora", async () => {
    localStorage.setItem("berzerk_black_v1", "1");
    estadoBlack = dados();
    render(<Separacao onBack={() => {}} />);
    await tick();
    expect(getQueueCounts).toHaveBeenCalledTimes(1);
    expect((getQueueCounts.mock.calls[0][0] as { black?: boolean }).black).toBe(true);
    expect(document.body.textContent).toContain("9 pedidos fora pelo BLACK");
  });

  it("'Ver lotes' só com podeVerLotes", async () => {
    localStorage.setItem("berzerk_black_v1", "1");
    estadoBlack = dados({ podeVerLotes: false });
    render(<Separacao onBack={() => {}} />);
    await tick();
    expect(screen.queryByRole("button", { name: "Ver lotes" })).toBeNull();
    cleanup();
    estadoBlack = dados({ podeVerLotes: true });
    render(<Separacao onBack={() => {}} />);
    await tick();
    expect(screen.getByRole("button", { name: "Ver lotes" })).toBeTruthy();
  });
});

describe("modal de filtros: bloco BLACK", () => {
  const props = { filters: {}, onApply: vi.fn(), onClear: vi.fn(), onClose: vi.fn() };
  const bloco = async () => {
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    await tick();
    return screen.getByTestId("filtro-black");
  };

  it.each([
    [{ tipo: "indisponivel" } as Estado, "indisponível neste servidor"],
    [{ tipo: "erro", mensagem: "boom" } as Estado, "não carregou: boom"],
    [(() => { const e = dados() as Extract<Estado, { tipo: "ok" }>; return { ...e, dados: { ...e.dados, ativo: false } } as Estado; })(), "desligado pela gestão"],
    [dados({ totais: { itens: 0, pecas: 0, pedidos: 0 }, itens: [] }), "nada a esconder nesta fila"],
    [dados(), "9 pedidos fora · 120 peças vendidas além do estoque real"],
  ])("estado %#", async (estado, esperado) => {
    estadoBlack = estado;
    expect(texto(await bloco())).toContain(esperado);
  });

  it("Ver lista mostra produto, tamanho e números do servidor", async () => {
    estadoBlack = dados();
    const b = await bloco();
    fireEvent.click(within(b).getByRole("button", { name: "Ver lista" }));
    expect(texto(b)).toContain("Oversized - Zeus - M");
    expect(texto(b)).toContain("subiu 300 · site 180 · faltam 120 · 9 pedidos");
  });

  it("aplicar grava a preferência da estação", async () => {
    estadoBlack = dados();
    const b = await bloco();
    fireEvent.click(within(b).getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: /^Aplicar/ }));
    await tick();
    expect(localStorage.getItem("berzerk_black_v1")).toBe("1");
  });
});

describe("BlackLotesModal", () => {
  it("lista os lotes do servidor agrupados por produto", async () => {
    estadoBlack = dados({
      podeVerLotes: true,
      lotes: [{ loteId: "l1", codigo: "3101", status: "em_costura", oficina: "Cardoso", produtoId: "p1", produto: "Oversized - Zeus", porTamanho: { M: 300 }, total: 300, subiuEm: "2026-11-25T12:00:00Z", parado: false }],
    });
    render(<BlackLotesModal onClose={() => {}} />);
    await tick();
    fireEvent.click(screen.getByRole("button", { name: /Oversized - Zeus/ }));
    expect(document.body.textContent).toContain("3101");
    expect(document.body.textContent).toContain("Cardoso");
  });
});
