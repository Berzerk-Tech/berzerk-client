// Lista do galpão lenta: o modal abre com a que a mesa já tem, não deixa marcar
// enquanto ela carrega e avisa quando falha.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueProduct } from "../src/services/orders";

const getQueueProducts = vi.fn();
vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return { ...real, getQueueProducts: (...a: unknown[]) => getQueueProducts(...a) };
});
const getExclusoesGlobais = vi.fn();
vi.mock("../src/services/exclusoesGlobais", async () => {
  const real = await vi.importActual<typeof import("../src/services/exclusoesGlobais")>("../src/services/exclusoesGlobais");
  return { ...real, getExclusoesGlobais: () => getExclusoesGlobais() };
});
vi.mock("../src/lib/printer", () => ({ printPdfBase64: vi.fn(async () => ({ ok: true })) }));
vi.mock("../src/services/printerConfig", () => ({ getLabelPrinter: () => null }));

import { PickingFiltersModal } from "../src/components/PickingFiltersModal";

const FILA: QueueProduct[] = [
  { nome: "Moletom Cargo", tamanho: "M", ean: "1", imagemUrl: null, quantidade: 2, pedidos: 2, orderIds: ["a", "b"] },
  { nome: "Camiseta Zeus", tamanho: "M", ean: "2", imagemUrl: null, quantidade: 1, pedidos: 1, orderIds: ["c"] },
];
const T = (id: string, produto: string) => ({
  id, termo: `${produto} - M`, produto, tamanho: "M", criadoPor: "X", criadoEm: "2026-11-04T15:30:00.000Z",
  nivel: "bancada", podeRemover: true, podeMudarNivel: false,
});
const lista = (termos: unknown[]) => ({ termos, atualizadoEm: null, aceitaTamanho: true, aceitaNivel: true, podeMarcarFabrica: false });
const props = { filters: {}, queue: { mode: "normal" as const, size: "M", sizes: ["M"] }, onApply: vi.fn(), onClear: vi.fn(), onClose: vi.fn() };

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  getQueueProducts.mockReset().mockImplementation(async () => ({ products: FILA }));
  getExclusoesGlobais.mockReset();
});

describe("lista do galpão lenta", () => {
  it("com lista inicial o contador já vem cheio antes do GET", async () => {
    getExclusoesGlobais.mockReturnValue(new Promise(() => {}));
    const ini = lista([T("1", "Moletom Cargo"), T("2", "Camiseta Zeus")]);
    render(<PickingFiltersModal {...props} exclusoesGlobaisIniciais={ini as never} />);
    expect(screen.getByText(/Filtro Exclusão \(2\)/)).toBeTruthy();
    expect(screen.queryByText(/Carregando a lista do galpão/)).toBeNull();
  });

  it("sem lista inicial e GET pendente: avisa e o clique não marca", async () => {
    getExclusoesGlobais.mockReturnValue(new Promise(() => {}));
    render(<PickingFiltersModal {...props} />);
    expect(screen.getByText(/Carregando a lista do galpão…/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Faltou Moletom Cargo" }));
    expect(screen.getByText(/Filtro Exclusão/).textContent).not.toMatch(/\(1\)/);
    expect(screen.getByText(/Carregando a lista do galpão…/)).toBeTruthy();
  });

  it("GET falha: avisa, marcação vai pro local e Tentar de novo refaz", async () => {
    getExclusoesGlobais.mockRejectedValueOnce(new Error("timeout"));
    render(<PickingFiltersModal {...props} />);
    expect(await screen.findByText(/Não consegui carregar a lista do galpão/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Faltou Moletom Cargo" }));
    await waitFor(() => expect(screen.getByText(/Filtro Exclusão \(1\)/)).toBeTruthy());
    getExclusoesGlobais.mockResolvedValueOnce(lista([]));
    fireEvent.click(screen.getByText("Tentar de novo"));
    await waitFor(() => expect(screen.queryByText(/Não consegui carregar a lista do galpão/)).toBeNull());
  });

  it("marcação feita antes do GET chegar sobrevive à chegada", async () => {
    let resolver: (v: unknown) => void = () => {};
    getExclusoesGlobais.mockReturnValue(new Promise((r) => (resolver = r)));
    const ini = lista([T("1", "Camiseta Zeus")]);
    render(<PickingFiltersModal {...props} exclusoesGlobaisIniciais={ini as never} />);
    fireEvent.click(await screen.findByRole("button", { name: "Faltou Moletom Cargo" }));
    await waitFor(() => expect(screen.getByText(/Filtro Exclusão \(2\)/)).toBeTruthy());
    resolver(lista([T("1", "Camiseta Zeus")]));
    await waitFor(() => expect(getExclusoesGlobais).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(/Filtro Exclusão \(2\)/)).toBeTruthy();
  });

  it("linha com o tamanho no nome aparece marcada pelo termo do galpão (produto + tamanho) e a de outro tamanho não", async () => {
    const termos = [{ id: "t1", termo: "Oversized - Zeus - G", produto: "Oversized - Zeus", tamanho: "G", criadoPor: "Ana", criadoEm: null }];
    const g = { termos, atualizadoEm: null, aceitaTamanho: true, aceitaNivel: true };
    getExclusoesGlobais.mockResolvedValue(g);
    getQueueProducts.mockResolvedValue({
      products: [
        { nome: "Oversized - Zeus - G", tamanho: "G", ean: "1", imagemUrl: null, quantidade: 1, pedidos: 1, orderIds: ["a"] },
        { nome: "Oversized - Zeus - GG", tamanho: "GG", ean: "2", imagemUrl: null, quantidade: 1, pedidos: 1, orderIds: ["b"] },
      ],
    });
    render(<PickingFiltersModal {...props} exclusoesGlobaisIniciais={g} />);
    const g1 = (await screen.findByText("Oversized - Zeus - G")).closest('[data-testid="linha-fila"]')!;
    const g2 = screen.getByText("Oversized - Zeus - GG").closest('[data-testid="linha-fila"]')!;
    expect(g1.getAttribute("data-marcado")).toBe("1");
    expect(g2.getAttribute("data-marcado")).toBe("0");
  });
});
