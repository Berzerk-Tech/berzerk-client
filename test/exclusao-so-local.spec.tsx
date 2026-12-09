// Lista do galpão DESLIGADA no Nexus (`ativa: false`, 12/2026): a aba Filtro Exclusão vira só local.
// Marcar vai pro `excludeProducts` desta estação, nada vai pro servidor e o switch some.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueProduct } from "../src/services/orders";

const getQueueProducts = vi.fn();
vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return { ...real, getQueueProducts: (...a: unknown[]) => getQueueProducts(...a) };
});
const getExclusoesGlobais = vi.fn();
const adicionarExclusaoGlobal = vi.fn();
const removerExclusaoGlobal = vi.fn();
vi.mock("../src/services/exclusoesGlobais", async () => {
  const real = await vi.importActual<typeof import("../src/services/exclusoesGlobais")>(
    "../src/services/exclusoesGlobais",
  );
  return {
    ...real,
    getExclusoesGlobais: () => getExclusoesGlobais(),
    adicionarExclusaoGlobal: (...a: unknown[]) => adicionarExclusaoGlobal(...a),
    removerExclusaoGlobal: (...a: unknown[]) => removerExclusaoGlobal(...a),
  };
});
vi.mock("../src/lib/printer", () => ({ printPdfBase64: vi.fn(async () => ({ ok: true })) }));
vi.mock("../src/services/printerConfig", () => ({ getLabelPrinter: () => null }));

import { PickingFiltersModal } from "../src/components/PickingFiltersModal";

const FILA: QueueProduct[] = [
  { nome: "Moletom Cargo", tamanho: "M", ean: "1", imagemUrl: null, quantidade: 2, pedidos: 2, orderIds: ["a", "b"] },
];
const DESLIGADA = { termos: [], atualizadoEm: null, aceitaTamanho: true, aceitaNivel: true, devolverEmFalta: false, ativa: false };
const QUEUE = { mode: "normal" as const, size: "M", sizes: ["M"] };
const props = { filters: {}, queue: QUEUE, onApply: vi.fn(), onClear: vi.fn(), onClose: vi.fn() };

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  getQueueProducts.mockReset().mockImplementation(async () => ({ products: FILA }));
  getExclusoesGlobais.mockReset().mockResolvedValue(DESLIGADA);
  adicionarExclusaoGlobal.mockReset();
  removerExclusaoGlobal.mockReset();
  props.onApply.mockReset();
});

describe("Filtro Exclusão com a lista do galpão desligada", () => {
  it("avisa que vale só aqui, sem o switch; marcar vai pro filtro local e nada vai pro servidor", async () => {
    render(<PickingFiltersModal {...props} />);
    await waitFor(() => expect(screen.getByTestId("global-desligada")).toBeTruthy());
    expect(screen.queryByText("Marcar só nesta estação")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Faltou Moletom Cargo" }));
    fireEvent.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    await waitFor(() => expect(props.onApply).toHaveBeenCalledTimes(1));
    expect(adicionarExclusaoGlobal).not.toHaveBeenCalled();
    expect(removerExclusaoGlobal).not.toHaveBeenCalled();
    expect(props.onApply.mock.calls[0][0].excludeProducts).toEqual(["Moletom Cargo"]);
  });
});
