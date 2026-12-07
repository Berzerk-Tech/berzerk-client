// Fiação do panorama ("onde estão os pedidos") na tela de filas: nexus sem a
// rota (null) deixa a tela como era e nunca mais chama; com a rota, o painel
// só aparece com um tile selecionado, não reserva nada, e a busca para
// enquanto a mesa está aberta.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanoramaResponse } from "../src/services/orders";

const getPanorama = vi.fn();
const claimLote = vi.fn();
const claimOrder = vi.fn();
const ouvintes = new Set<() => void>();

vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return {
    ...real,
    getQueueCounts: vi.fn(async () => ({ sizes: { M: 21 }, mixed: 0, mixedBySize: {} })),
    getMeusPedidos: vi.fn(async () => ({ orders: [] })),
    getEntregaEmMaos: vi.fn(async () => null),
    getPanorama: (...a: unknown[]) => getPanorama(...a),
    claimLote: (...a: unknown[]) => claimLote(...a),
    claimOrder: (...a: unknown[]) => claimOrder(...a),
  };
});
vi.mock("../src/components/SeparacaoRunner", () => ({
  SeparacaoRunner: () => <div data-testid="runner" />,
}));
vi.mock("../src/components/OperatorChip", () => ({ OperatorChip: () => null }));
vi.mock("../src/contexts/RfidContext", () => ({
  useRfid: () => ({ connected: true, host: "http://localhost:9093", reconnect: async () => {} }),
}));
vi.mock("../src/lib/realtime", () => ({
  subscribeQueueChanged: (cb: () => void) => {
    ouvintes.add(cb);
    return () => ouvintes.delete(cb);
  },
  subscribeExclusoesGlobaisChanged: () => () => {},
  subscribeEventos: () => () => {},
}));
vi.mock("../src/lib/cognito", () => ({
  getSessaoSync: () => ({ sub: "op-1", email: "operadora@berzerk.com.br" }),
}));

const { Separacao } = await import("../src/components/Separacao");
const { ApiError } = await import("../src/lib/api");

const PANORAMA: PanoramaResponse = {
  geradoEm: new Date().toISOString(),
  filas: [
    {
      canal: "ecommerce",
      modo: "puro",
      tamanho: "M",
      aguardando: 21,
      operadoras: [
        { sub: "op-2", nome: "Sabrina", pedidos: 15, pecas: 31, naLista: 15, desde: null, numeros: ["874105"] },
      ],
    },
  ],
};

const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
};
async function montar() {
  render(<Separacao onBack={() => {}} />);
  await flush();
}
/** Dispara o `queue.changed` já fora da janela do throttle (10 s). */
async function eventoDepoisDoThrottle() {
  vi.setSystemTime(Date.now() + 11_000);
  await act(async () => { for (const cb of [...ouvintes]) cb(); });
  await flush();
}

describe("Tela de filas: panorama", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    ouvintes.clear();
    getPanorama.mockReset();
    claimLote.mockReset();
    claimOrder.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("nexus sem a rota (null): tela como antes e nenhuma chamada nova", async () => {
    getPanorama.mockResolvedValue(null);
    await montar();
    fireEvent.click(screen.getByRole("button", { name: /^M\s*\d+ pedido/ }));
    expect(screen.queryByText("Onde estão os pedidos")).toBeNull();
    expect(screen.queryByText("Ver todas as filas")).toBeNull();
    await eventoDepoisDoThrottle();
    expect(getPanorama).toHaveBeenCalledTimes(1);
  });

  it("com a rota: painel só com tile selecionado, e não reserva nada", async () => {
    getPanorama.mockResolvedValue(PANORAMA);
    await montar();
    expect(screen.queryByText("Onde estão os pedidos")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^M\s*\d+ pedido/ }));
    expect(screen.getByText("Onde estão os pedidos")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Sabrina/ }));
    expect(screen.getByText("#874105")).toBeTruthy();
    expect(claimLote).not.toHaveBeenCalled();
    expect(claimOrder).not.toHaveBeenCalled();
    expect(screen.queryByTestId("runner")).toBeNull();
  });

  it("503 (foto ainda não pronta): sem painel, e tenta de novo sozinho", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    getPanorama
      .mockRejectedValueOnce(new ApiError(503, "panorama_indisponivel"))
      .mockResolvedValue(PANORAMA);
    render(<Separacao onBack={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    fireEvent.click(screen.getByRole("button", { name: /^M\s*\d+ pedido/ }));
    expect(screen.queryByText("Onde estão os pedidos")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    expect(getPanorama).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Onde estão os pedidos")).toBeTruthy();
  });

  it("refaz no queue.changed e para de buscar com a mesa aberta", async () => {
    getPanorama.mockResolvedValue(PANORAMA);
    await montar();
    await eventoDepoisDoThrottle();
    expect(getPanorama).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: /^M\s*\d+ pedido/ }));
    fireEvent.click(screen.getByRole("button", { name: /Começar a separar/ }));
    await flush();
    expect(screen.getByTestId("runner")).toBeTruthy();
    await eventoDepoisDoThrottle();
    expect(getPanorama).toHaveBeenCalledTimes(2);
  });
});
