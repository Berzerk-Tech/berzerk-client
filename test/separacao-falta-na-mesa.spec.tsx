// Peça em falta no galpão aparece na mesa: selo no card, pedido com falta no fim da ordem,
// aviso quando outra estação marca/devolve, botão "Devolver os N" e "Faltou" no card.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order } from "../src/services/orders";

const claimLote = vi.fn();
const getMe = vi.fn();
const devolverEmFalta = vi.fn();

vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return {
    ...real,
    claimLote: (...a: unknown[]) => claimLote(...a),
    getMe: (...a: unknown[]) => getMe(...a),
    getMeusPedidos: vi.fn(async () => ({ orders: [] })),
    getQueueDates: vi.fn(async () => ({ dates: [], total: 0, semData: 0 })),
    iniciarSeparacao: vi.fn(async () => null),
    releaseSeparacao: vi.fn(async () => null),
    devolverLote: vi.fn(async () => ({ devolvidos: 0 })),
    devolverEmFalta: (...a: unknown[]) => devolverEmFalta(...a),
    completeSeparacao: vi.fn(async () => null),
  };
});

vi.mock("../src/contexts/RfidContext", () => ({
  useRfid: () => ({
    connected: true,
    host: "http://localhost:9093",
    lastError: null,
    reconnect: async () => {},
    startReadingSession: () => ({ stop: () => {}, reset: async () => {} }),
    startPresenceSession: () => () => {},
    resolveEpcs: async () => new Map(),
  }),
}));

let aoEvento: (tipo: string) => void = () => {};
vi.mock("../src/lib/realtime", () => ({
  subscribeQueueChanged: () => () => {},
  subscribeExclusoesGlobaisChanged: () => () => {},
  subscribeEventos: (_tipos: string[], cb: (t: string) => void) => {
    aoEvento = cb;
    return () => {};
  },
  subscribeEvento: () => () => {},
  subscribePrintJobsChanged: () => () => {},
}));

const getExclusoesGlobais = vi.fn(async (): Promise<unknown> => null);
const adicionarExclusaoGlobal = vi.fn();
const removerExclusaoGlobal = vi.fn();
vi.mock("../src/services/exclusoesGlobais", async () => {
  const real = await vi.importActual<typeof import("../src/services/exclusoesGlobais")>("../src/services/exclusoesGlobais");
  return {
    ...real,
    getExclusoesGlobais: () => getExclusoesGlobais(),
    adicionarExclusaoGlobal: (...a: unknown[]) => adicionarExclusaoGlobal(...a),
    removerExclusaoGlobal: (...a: unknown[]) => removerExclusaoGlobal(...a),
  };
});

vi.mock("../src/lib/beep", () => ({ beepOk: () => {}, beepError: () => {} }));
vi.mock("../src/lib/cognito", () => ({
  getSessaoSync: () => ({ sub: "op-1", email: "operadora@berzerk.com.br" }),
  getIdToken: async () => null,
  sair: async () => {},
  getSessao: async () => null,
  onSessaoChange: () => () => {},
}));

const { SeparacaoRunner } = await import("../src/components/SeparacaoRunner");

function pedido(n: number, produto = `Camiseta Oversized ${n}`): Order {
  return {
    id: `ord-${n}`,
    tinyOrderId: `${700000 + n}`,
    numero: `${700000 + n}`,
    channel: "tiny",
    status: "ready",
    predominantSize: "M",
    separationMode: "normal",
    claimedBy: "op-1",
    claimedAt: "2026-11-30T12:00:00.000Z",
    separatedBy: null,
    separatedAt: null,
    rfidTags: null,
    items: [
      {
        id: `ord-${n}-it-0`,
        ean: `78900000${n}`,
        sku: `SKU-${n}`,
        nome: `${produto} - M`,
        tamanho: "M",
        quantidade: 1,
        imagemUrl: null,
      },
    ],
    createdAt: "2026-11-30T12:00:00.000Z",
    updatedAt: "2026-11-30T12:00:00.000Z",
    clienteNome: `Cliente ${n}`,
    dataEmissao: "2026-11-30T12:00:00.000Z",
    prioritario: false,
  } as Order;
}

const termo = (id: string, produto: string, extra: Record<string, unknown> = {}) => ({
  id,
  termo: `${produto} - M`,
  produto,
  tamanho: "M",
  criadoPor: "Thayna",
  criadoEm: "2026-11-30T13:02:00.000Z",
  nivel: "bancada",
  podeRemover: true,
  ...extra,
});
const galpao = (termos: unknown[], extra: Record<string, unknown> = {}) => ({
  termos,
  atualizadoEm: `t${termos.length}`,
  aceitaTamanho: true,
  aceitaNivel: true,
  podeMarcarFabrica: false,
  ...extra,
});

const QUEUE = { mode: "normal" as const, size: "M", sizes: ["M"] };
const tick = async () => {
  for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve(); });
};
async function montar() {
  render(<SeparacaoRunner title="Separação" kicker="Fila M" emptyHint="Fila vazia" queue={QUEUE} onBack={() => {}} />);
  await tick();
}
/** Números dos pedidos na lateral, na ordem em que aparecem (só os que não são o da mesa). */
const ordemLateral = () => screen.queryAllByTitle("Avançar pra este pedido").map((e) => /#(\d+)/.exec(e.textContent ?? "")?.[1]);

beforeEach(() => {
  localStorage.clear();
  getMe.mockReset().mockResolvedValue({ actorId: "op-1", email: "operadora@berzerk.com.br", permissions: ["separacao:operate"], liberacaoSupervisorAtiva: true });
  claimLote.mockReset().mockResolvedValue({ orders: [pedido(1), pedido(2, "Oversized - Zeus"), pedido(3), pedido(4, "Oversized - Zeus")], fila: { restantes: 0 } });
  getExclusoesGlobais.mockReset().mockResolvedValue(galpao([termo("t1", "Oversized - Zeus")], { devolverEmFalta: true }));
  adicionarExclusaoGlobal.mockReset();
  removerExclusaoGlobal.mockReset();
  devolverEmFalta.mockReset();
});
afterEach(cleanup);

describe("peça em falta na mesa", () => {
  it("selo EM FALTA no card com quem e quando; a peça normal fica sem selo", async () => {
    claimLote.mockResolvedValue({ orders: [pedido(2, "Oversized - Zeus"), pedido(1)], fila: { restantes: 0 } });
    await montar();
    const tarja = screen.getByText(/^EM FALTA/);
    expect(tarja.getAttribute("title")).toContain("Thayna");
    expect(tarja.textContent).toContain("Thayna");
    expect(screen.queryByText("ACABOU NA FÁBRICA")).toBeNull();
  });

  it("nível fábrica: tarja vermelha ACABOU NA FÁBRICA", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t1", "Oversized - Zeus", { nivel: "fabrica" })]));
    claimLote.mockResolvedValue({ orders: [pedido(2, "Oversized - Zeus")], fila: { restantes: 0 } });
    await montar();
    expect(screen.getByText(/^ACABOU NA FÁBRICA/)).toBeTruthy();
  });

  it("pedidos com falta vão pro fim da lateral; o pedido da mesa não troca", async () => {
    await montar();
    // Mesa = #700001 (o primeiro); #700002 e #700004 têm a peça em falta e vão pro fim.
    expect(screen.getAllByText("#700001").length).toBeGreaterThan(0);
    expect(ordemLateral()).toEqual(["700003", "700002", "700004"]);
  });

  it("pedido da mesa com falta continua na mesa (nunca é trocado)", async () => {
    claimLote.mockResolvedValue({ orders: [pedido(2, "Oversized - Zeus"), pedido(1), pedido(3)], fila: { restantes: 0 } });
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    await montar();
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t1", "Oversized - Zeus")]));
    await act(async () => aoEvento("exclusoes-globais.changed"));
    await tick();
    expect(screen.getAllByText("#700002").length).toBeGreaterThan(0);
    expect(screen.getByText(/^EM FALTA/)).toBeTruthy();
    expect(ordemLateral()).toEqual(["700001", "700003"]);
  });

  it("contador 'N com peça em falta' e botão Devolver só com devolverEmFalta", async () => {
    await montar();
    expect(screen.getByText("2 com peça em falta")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Devolver os 2 com peça em falta" })).toBeTruthy();
  });

  it("sem devolverEmFalta no servidor: contador sim, botão não", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t1", "Oversized - Zeus")]));
    await montar();
    expect(screen.getByText("2 com peça em falta")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Devolver os/ })).toBeNull();
  });

  it("Devolver: confirma no diálogo, manda os ids e tira do lote", async () => {
    devolverEmFalta.mockResolvedValue({ devolvidos: 2, ids: ["ord-2", "ord-4"], mantidos: [] });
    await montar();
    // Depois de devolver, o lote recarregado já vem sem eles.
    claimLote.mockResolvedValue({ orders: [pedido(1), pedido(3)], fila: { restantes: 0 } });
    fireEvent.click(screen.getByRole("button", { name: "Devolver os 2 com peça em falta" }));
    expect(screen.getByText(/Eles voltam quando a peça for reposta/)).toBeTruthy();
    expect(devolverEmFalta).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Devolver/ }));
    await waitFor(() => expect(devolverEmFalta).toHaveBeenCalledTimes(1));
    expect([...devolverEmFalta.mock.calls[0][0]].sort()).toEqual(["ord-2", "ord-4"]);
    await tick();
    expect(screen.getByText(/2 pedidos devolvidos\./)).toBeTruthy();
    expect(ordemLateral()).toEqual(["700003"]);
  });

  it("rota ausente (404): avisa e esconde o botão", async () => {
    devolverEmFalta.mockResolvedValue(null);
    await montar();
    fireEvent.click(screen.getByRole("button", { name: "Devolver os 2 com peça em falta" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Devolver/ }));
    await waitFor(() => expect(screen.getByText(/ainda não aceita devolver/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Devolver os/ })).toBeNull();
  });

  it("'Faltou' no card chama adicionarExclusaoGlobal com o nome e o tamanho do item", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    adicionarExclusaoGlobal.mockResolvedValue(galpao([termo("n1", "Camiseta Oversized 1")]));
    await montar();
    fireEvent.click(screen.getByRole("button", { name: "Faltou" }));
    expect(screen.getByText(/Marcar Camiseta Oversized 1 - M em falta pro galpão inteiro\?/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Marcar em falta/ }));
    await waitFor(() => expect(adicionarExclusaoGlobal).toHaveBeenCalledWith("Camiseta Oversized 1 - M", "M", "bancada"));
    await tick();
    // Já em falta: o botão vira "Voltou".
    expect(screen.getByRole("button", { name: "Voltou" })).toBeTruthy();
  });

  it("'Voltou' no card remove o termo; sem podeRemover mostra o cadeado", async () => {
    claimLote.mockResolvedValue({ orders: [pedido(2, "Oversized - Zeus")], fila: { restantes: 0 } });
    removerExclusaoGlobal.mockResolvedValue(galpao([]));
    await montar();
    fireEvent.click(screen.getByRole("button", { name: "Voltou" }));
    await waitFor(() => expect(removerExclusaoGlobal).toHaveBeenCalledWith("t1"));
    cleanup();
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t1", "Oversized - Zeus", { podeRemover: false })]));
    await montar();
    expect(screen.queryByRole("button", { name: "Voltou" })).toBeNull();
    expect(screen.getByTitle("Só quem tirou ou a supervisão devolve.")).toBeTruthy();
  });
});

describe("aviso quando outra estação mexe na lista", () => {
  it("primeiro carregamento é silencioso; termo novo avisa com a contagem de pedidos seus", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    claimLote.mockResolvedValue({ orders: [pedido(1), pedido(2, "Oversized - Zeus"), pedido(3, "Oversized - Zeus")], fila: { restantes: 0 } });
    await montar();
    expect(screen.queryByText(/marcou/)).toBeNull();
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t1", "Oversized - Zeus")]));
    await act(async () => aoEvento("exclusoes-globais.changed"));
    await tick();
    expect(screen.getByText(/Thayna marcou Oversized - Zeus M em falta\. 2 pedidos seus têm essa peça\./)).toBeTruthy();
  });

  it("vários termos de uma vez viram um aviso só; termo que sai avisa 'voltou'", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    claimLote.mockResolvedValue({ orders: [pedido(1), pedido(2, "Oversized - Zeus"), pedido(3, "Oversized - Hera")], fila: { restantes: 0 } });
    await montar();
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t1", "Oversized - Zeus"), termo("t2", "Oversized - Hera")]));
    await act(async () => aoEvento("exclusoes-globais.changed"));
    await tick();
    expect(screen.getByText(/2 peças entraram em falta\. 2 pedidos seus têm alguma\./)).toBeTruthy();
    getExclusoesGlobais.mockResolvedValue(galpao([termo("t2", "Oversized - Hera")]));
    await act(async () => aoEvento("exclusoes-globais.changed"));
    await tick();
    expect(screen.getByText(/Oversized - Zeus M voltou\./)).toBeTruthy();
  });

  it("o que esta estação acabou de salvar ('Faltou') não gera aviso", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    const novo = galpao([termo("n1", "Camiseta Oversized 1")]);
    adicionarExclusaoGlobal.mockResolvedValue(novo);
    await montar();
    fireEvent.click(screen.getByRole("button", { name: "Faltou" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Marcar em falta/ }));
    await waitFor(() => expect(adicionarExclusaoGlobal).toHaveBeenCalled());
    await tick();
    getExclusoesGlobais.mockResolvedValue(novo);
    await act(async () => aoEvento("exclusoes-globais.changed"));
    await tick();
    expect(within(document.body).queryByText(/Thayna marcou/)).toBeNull();
  });
});
