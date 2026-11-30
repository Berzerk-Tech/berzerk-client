// Peça em falta: folha impressa dos mistos, aba Filtro Mistos e a aba Exclusão em duas colunas.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gerarMistosPdf } from "../src/lib/mistosPdf";
import type { PickingMisto } from "../src/lib/mistos";
import type { ExclusaoGlobal } from "../src/services/exclusoesGlobais";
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
  const real = await vi.importActual<typeof import("../src/services/exclusoesGlobais")>("../src/services/exclusoesGlobais");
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

const termo = (id: string, produto: string, tamanho: string | null, extra: Partial<ExclusaoGlobal> = {}): ExclusaoGlobal => ({
  id,
  termo: tamanho ? `${produto} - ${tamanho}` : produto,
  produto,
  tamanho,
  criadoPor: "Thayna",
  criadoEm: "2026-11-30T13:02:00.000Z",
  nivel: "bancada",
  podeRemover: true,
  ...extra,
});
const galpao = (termos: ExclusaoGlobal[], extra: Record<string, unknown> = {}) => ({
  termos,
  atualizadoEm: null,
  aceitaTamanho: true,
  aceitaNivel: true,
  podeMarcarFabrica: false,
  ...extra,
});

describe("folha impressa dos mistos", () => {
  const linha: PickingMisto = { produto: "Oversized - Zeus", imagemUrl: null, grade: { P: 0, G: 2, GG: 1, XG: 0 }, total: 3, pedidos: 2 };
  const pdf = (termos?: ExclusaoGlobal[]) =>
    Buffer.from(gerarMistosPdf({ fila: "M", pedidos: 2, linhas: [linha], termosFalta: termos }), "base64").toString("latin1");

  it("tamanho em falta sai com FALTA; sem os termos a folha é a de sempre", () => {
    expect(pdf([termo("1", "Oversized - Zeus", "G")])).toContain("(FALTA)");
    expect(pdf()).not.toContain("(FALTA)");
    expect(pdf([])).not.toContain("(FALTA)");
  });

  it("só o tamanho em falta é marcado (G sim, GG não)", () => {
    const marcado = pdf([termo("1", "Oversized - Zeus", "G")]);
    expect(marcado.match(/\(FALTA\)/g)?.length).toBe(1);
  });

  it("produto sem relação com o termo não é marcado", () => {
    expect(pdf([termo("1", "Oversized - Hera", "G")])).not.toContain("(FALTA)");
  });
});

const FILA: QueueProduct[] = [
  { nome: "Oversized - Leg Day - M", produto: "Oversized - Leg Day", tamanho: "M", ean: null, imagemUrl: null, quantidade: 3, pedidos: 3, orderIds: ["a", "b", "c"] },
  { nome: "Oversized - Zeus - G", produto: "Oversized - Zeus", tamanho: "G", ean: null, imagemUrl: null, quantidade: 2, pedidos: 2, orderIds: ["a", "b"] },
  { nome: "Oversized - Zeus - GG", produto: "Oversized - Zeus", tamanho: "GG", ean: null, imagemUrl: null, quantidade: 1, pedidos: 1, orderIds: ["c"] },
  { nome: "Oversized - Hera - G", produto: "Oversized - Hera", tamanho: "G", ean: null, imagemUrl: null, quantidade: 1, pedidos: 1, orderIds: ["b"] },
];
const props = { filters: {}, onApply: vi.fn(), onClear: vi.fn(), onClose: vi.fn() };

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  getQueueProducts.mockReset().mockImplementation(async () => ({ products: FILA }));
  getExclusoesGlobais.mockReset();
  adicionarExclusaoGlobal.mockReset().mockImplementation(async () => galpao([]));
  removerExclusaoGlobal.mockReset().mockImplementation(async () => galpao([]));
  props.onApply.mockReset();
});

describe("aba Filtro Mistos com peça em falta", () => {
  const QUEUE = { mode: "total" as const, size: "M", sizes: ["M"] };

  it("tamanho em falta aparece riscado com o selo; produto com todos os tamanhos em falta mostra 'produto em falta'", async () => {
    getExclusoesGlobais.mockResolvedValue(
      galpao([termo("1", "Oversized - Zeus", "G"), termo("2", "Oversized - Hera", "G")]),
    );
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    fireEvent.click(await screen.findByRole("button", { name: /Filtro Mistos/ }));
    await waitFor(() => expect(screen.getAllByTestId("mistos-em-falta").length).toBe(2));
    const [zeus, hera] = screen.getAllByTestId("mistos-em-falta");
    // Zeus precisa de G e GG; só o G acabou: risca o G, sem o selo do produto.
    expect(zeus.textContent).toContain("G em falta");
    expect(zeus.textContent).not.toContain("produto em falta");
    // Hera só precisa do G e ele acabou.
    expect(hera.textContent).toContain("produto em falta");
    expect(zeus.querySelector("s")?.textContent).toBe("G");
  });

  it("sem lista do galpão a linha fica como era", async () => {
    getExclusoesGlobais.mockResolvedValue(null);
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    fireEvent.click(await screen.findByRole("button", { name: /Filtro Mistos/ }));
    await waitFor(() => screen.getAllByText("fecha sozinho"));
    expect(screen.queryByTestId("mistos-em-falta")).toBeNull();
  });
});

describe("aba Exclusão em duas colunas", () => {
  const QUEUE = { mode: "normal" as const, size: "M", sizes: ["M"] };

  it("duas colunas, 'Faltou' marca e a marcação nova aparece à direita com 'Voltou'", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    const cols = await screen.findByTestId("exclusao-colunas");
    expect(within(cols).getByRole("region", { name: "Na sua fila" })).toBeTruthy();
    expect(within(cols).getByRole("region", { name: "Em falta agora" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Faltou Oversized - Hera - G" }));
    const lista = screen.getByTestId("lista-galpao");
    expect(lista.textContent).toContain("Oversized - Hera - G");
    expect(lista.textContent).toContain("novo, ainda não salvo");
    expect(screen.getByRole("button", { name: "Voltou Oversized - Hera - G" })).toBeTruthy();
  });

  it("três grupos com título e contagem", async () => {
    getExclusoesGlobais.mockResolvedValue(
      galpao([
        termo("1", "Oversized - Zeus", "G"),
        termo("2", "Oversized - Hera", "G", { nivel: "fabrica", podeRemover: false }),
      ]),
    );
    render(<PickingFiltersModal {...props} queue={{ mode: "normal", size: "G", sizes: ["G"] }} />);
    const lista = await screen.findByTestId("lista-galpao");
    for (const t of ["Acabou na fábrica", "Faltou na bancada", "Só nesta estação"]) {
      expect(within(lista).getByText(t)).toBeTruthy();
    }
    expect(within(lista).getByText("Acabou na fábrica").parentElement?.textContent).toContain("1");
    expect(within(lista).getByText("Só nesta estação").parentElement?.textContent).toContain("0");
  });

  it("recorte padrão é o tamanho da fila; 'Galpão inteiro' mostra os outros", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([termo("1", "Oversized - Zeus", "G"), termo("2", "Oversized - Leg Day", "M")]));
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    const lista = await screen.findByTestId("lista-galpao");
    expect(lista.textContent).toContain("Oversized - Leg Day");
    expect(lista.textContent).not.toContain("Oversized - Zeus");
    fireEvent.click(screen.getByRole("button", { name: "Galpão inteiro" }));
    expect(screen.getByTestId("lista-galpao").textContent).toContain("Oversized - Zeus");
    fireEvent.click(screen.getByRole("button", { name: "Que eu marquei" }));
    // Criado por "Thayna"; a sessão de teste não é ela → recorte vazio.
    expect(screen.getByTestId("lista-galpao").textContent).not.toContain("Oversized - Zeus");
  });

  it("rodapé resume o que muda e volta a 'Nada mudou.'", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([termo("1", "Oversized - Leg Day", "M")]));
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    await screen.findByTestId("lista-galpao");
    expect(screen.getByTestId("resumo-exclusao").textContent).toBe("Nada mudou.");
    fireEvent.click(screen.getByRole("button", { name: "Faltou Oversized - Zeus - G" }));
    expect(screen.getByTestId("resumo-exclusao").textContent).toMatch(/^Ainda não salvo: 1 entra em falta\. \d+ pedidos? saem? da fila\.$/);
    fireEvent.click(screen.getByRole("button", { name: "Voltou Oversized - Leg Day - M" }));
    expect(screen.getByTestId("resumo-exclusao").textContent).toContain("1 entra em falta, 1 volta pra fila.");
    // O "Voltou" do item novo desfaz a marcação.
    fireEvent.click(screen.getByRole("button", { name: "Tirar Oversized - Zeus - G G do galpão" }));
    expect(screen.getByTestId("resumo-exclusao").textContent).toContain("1 volta pra fila.");
    expect(screen.getByTestId("resumo-exclusao").textContent).not.toContain("entra");
  });

  it("termo digitado à mão fica atrás do link 'Não achou?'", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    await screen.findByTestId("lista-galpao");
    expect(screen.queryByPlaceholderText(/Adicionar termo manual/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Não achou\? Tirar tudo que contém/ }));
    expect(screen.getByPlaceholderText(/Adicionar termo manual/)).toBeTruthy();
  });

  it("BLACK segue na tela, recolhido na coluna da direita", async () => {
    getExclusoesGlobais.mockResolvedValue(galpao([]));
    render(<PickingFiltersModal {...props} queue={QUEUE} />);
    const black = await screen.findByTestId("filtro-black");
    expect(within(black).getByRole("switch")).toBeTruthy();
    expect(screen.getByTestId("lista-galpao").contains(black)).toBe(true);
  });
});
