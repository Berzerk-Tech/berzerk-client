// Tela do Filtro do galpão (12/2026): "O que faltou" + "Por tamanho", aplica pro galpão inteiro.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const adicionar = vi.fn();
const remover = vi.fn();
let termos: Record<string, unknown>[] = [];
const lista = () => ({ termos: [...termos], atualizadoEm: null, podeEditar: true, aceitaTamanho: true });

vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return {
    ...real,
    getQueueCounts: async () => ({ sizes: { M: 30, G: 20 }, mixed: 4, mixedBySize: {} }),
    getQueueProducts: async (p: { size?: string }) => ({
      products:
        p.size === "M"
          ? [{ nome: "Oversized - Zeus - M", produto: "Oversized - Zeus", tamanho: "M", ean: null, imagemUrl: null, quantidade: 9, pedidos: 9, orderIds: [] }]
          : p.size === "G"
            ? [{ nome: "Oversized - Zeus - G", produto: "Oversized - Zeus", tamanho: "G", ean: null, imagemUrl: null, quantidade: 4, pedidos: 4, orderIds: [] }]
            : [],
    }),
  };
});
vi.mock("../src/services/exclusoesGlobais", async () => {
  const real = await vi.importActual<typeof import("../src/services/exclusoesGlobais")>("../src/services/exclusoesGlobais");
  return {
    ...real,
    getExclusoesGlobais: async () => lista(),
    adicionarExclusaoGlobal: async (...a: unknown[]) => {
      adicionar(...a);
      return lista();
    },
    removerExclusaoGlobal: async (...a: unknown[]) => {
      remover(...a);
      return lista();
    },
  };
});

const { FiltroGalpaoModal } = await import("../src/components/FiltroGalpaoModal");

async function drenar() {
  for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve(); });
}

describe("FiltroGalpaoModal", () => {
  beforeEach(() => {
    termos = [
      { id: "t1", termo: "Leg Day - G", produto: "Leg Day", tamanho: "G", criadoPor: null, criadoEm: null, pedidosPresos: { total: 7, puros: 7, mistos: 0 } },
    ];
    adicionar.mockReset();
    remover.mockReset();
  });
  afterEach(() => cleanup());

  it("mostra pedidos no sistema, travados e as linhas por produto (o em falta primeiro)", async () => {
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    // 30 + 20 + 4 mistos livres + 7 travados
    expect(screen.getByText("61")).toBeTruthy();
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.getByText(/G em falta · trava 7 pedidos/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Oversized - Zeus M" })).toBeTruthy();
    // Zeus não tem P na fila: o botão nem aparece.
    expect(screen.queryByRole("button", { name: "Oversized - Zeus P" })).toBeNull();
  });

  it("marcar Zeus M e desmarcar Leg Day G: aplica 1 adição e 1 remoção", async () => {
    const onAplicado = vi.fn();
    const onClose = vi.fn();
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={onAplicado} onClose={onClose} />);
    await drenar();
    fireEvent.click(screen.getByRole("button", { name: "Oversized - Zeus M" }));
    fireEvent.click(screen.getByRole("button", { name: "Leg Day G em falta" }));
    expect(screen.getByText(/mudanças pra aplicar/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Aplicar no galpão" }));
    });
    await drenar();
    expect(remover).toHaveBeenCalledWith("t1");
    expect(adicionar).toHaveBeenCalledWith("Oversized - Zeus", "M");
    expect(onAplicado).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("Por tamanho: botão G mostra o card com Faltou/Voltou", async () => {
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    fireEvent.click(screen.getByRole("tab", { name: "Por tamanho" }));
    // G é o tamanho que abre; o selo vermelho diz quantas peças estão em falta nele.
    fireEvent.click(screen.getByRole("button", { name: /^G\s*1$/ }));
    expect(screen.getByText("Oversized - Zeus - G")).toBeTruthy();
    expect(screen.getByText(/EM FALTA · trava 7 pedidos/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Voltou" }).length).toBe(1);
    expect(screen.getAllByRole("button", { name: "Faltou" }).length).toBe(1);
  });
});
