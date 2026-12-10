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
          ? [
              { nome: "Oversized - Zeus - M", produto: "Oversized - Zeus", tamanho: "M", ean: null, imagemUrl: null, quantidade: 9, pedidos: 9, orderIds: [] },
              { nome: "Oversized - Shura - M - Branca", produto: "Oversized - Shura - M - Branca", tamanho: "M", ean: null, imagemUrl: null, quantidade: 3, pedidos: 3, orderIds: [] },
            ]
          : p.size === "G"
            ? [
                { nome: "Oversized - Zeus - G", produto: "Oversized - Zeus", tamanho: "G", ean: null, imagemUrl: null, quantidade: 4, pedidos: 4, orderIds: [] },
                { nome: "Oversized - Shura - G - Branca", produto: "Oversized - Shura - G - Branca", tamanho: "G", ean: null, imagemUrl: null, quantidade: 2, pedidos: 2, orderIds: [] },
              ]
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

  it("marcar em falta já mostra quanto vai travar no topo (antes de aplicar)", async () => {
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    expect(screen.getByTestId("kpi-travados").textContent).toBe("7");
    fireEvent.click(screen.getByRole("button", { name: "Oversized - Zeus M" }));
    expect(screen.getByTestId("kpi-travados").textContent).toBe("16");
    expect(screen.getByText(/ao aplicar \(\+9\) · hoje 7/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leg Day G em falta" }));
    expect(screen.getByTestId("kpi-travados").textContent).toBe("9");
  });

  it("termo antigo com o tamanho no nome cai na linha do produto, não vira outro produto", async () => {
    termos = [
      { id: "t2", termo: "Oversized - Zeus - G", produto: "Oversized - Zeus - G", tamanho: "G", criadoPor: null, criadoEm: null, pedidosPresos: { total: 5, puros: 5, mistos: 0 } },
    ];
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    expect(screen.queryByText("Oversized - Zeus - G")).toBeNull();
    expect(screen.getByRole("button", { name: "Oversized - Zeus G em falta" })).toBeTruthy();
    expect(screen.getByText("Nada mudou.")).toBeTruthy();
  });

  it("cor depois do tamanho: uma linha só na tela, e o Nexus recebe o nome que ele conhece", async () => {
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    expect(screen.getByText("Oversized - Shura - Branca")).toBeTruthy();
    expect(screen.queryByText("Oversized - Shura - M - Branca")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Oversized - Shura - Branca M" }));
    expect(screen.getByTestId("kpi-travados").textContent).toBe("10");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Aplicar no galpão" }));
    });
    await drenar();
    expect(adicionar).toHaveBeenCalledWith("Oversized - Shura - M - Branca", "M");
  });

  it("filtro por tipo de produto", async () => {
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    fireEvent.click(screen.getByRole("button", { name: /^Oversized\s*2$/ }));
    expect(screen.queryByText("Leg Day")).toBeNull();
    expect(screen.getByText("Oversized - Zeus")).toBeTruthy();
  });

  it("Por tamanho: botão G mostra o card com Faltou/Voltou", async () => {
    render(<FiltroGalpaoModal exclusoesIniciais={lista()} onAplicado={() => {}} onClose={() => {}} />);
    await drenar();
    fireEvent.click(screen.getByRole("tab", { name: "Por tamanho" }));
    // G é o tamanho que abre; o selo vermelho diz quantas peças estão em falta nele.
    // cada tamanho diz quantos pedidos trava
    expect(screen.getByRole("button", { name: /^M\s*nada travado$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^G\s*trava 7 ped\.\s*1$/ }));
    expect(screen.getByText("Oversized - Zeus - G")).toBeTruthy();
    expect(screen.getByText(/EM FALTA · trava 7 pedidos/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Chegou, voltar pra fila" }).length).toBe(1);
    // Zeus G + Shura Branca G
    expect(screen.getAllByRole("button", { name: "Marcar em falta" }).length).toBe(2);
  });
});
