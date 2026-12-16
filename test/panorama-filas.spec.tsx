// Organograma do panorama: "Na fila" + operadoras, "Você", expandir números,
// estado vazio e fechar o modal no Esc.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/operador", () => ({ getOperadorSub: () => "eu" }));

import { PanoramaDaFila, PanoramaGeralModal } from "../src/components/PanoramaFilas";
import { resumoDaFila } from "../src/lib/panorama";
import type { PanoramaResponse } from "../src/services/orders";

afterEach(cleanup);

const resp: PanoramaResponse = {
  geradoEm: new Date().toISOString(),
  filas: [
    {
      canal: "ecommerce",
      modo: "puro",
      tamanho: "M",
      aguardando: 7,
      operadoras: [
        { sub: "ana", nome: "Ana", pedidos: 5, pecas: 9, naLista: 2, desde: null, numeros: ["111", "222"] },
        { sub: "eu", nome: "Leo", pedidos: 1, pecas: 1, naLista: 0, desde: null, numeros: ["333"] },
      ],
    },
  ],
};

describe("PanoramaDaFila", () => {
  it("mostra Na fila, operadoras, Você e expande os números", () => {
    const resumo = resumoDaFila(resp, "ecommerce", "puro", "M", "eu");
    const onVerTodas = vi.fn();
    render(<PanoramaDaFila resumo={resumo} titulo="M · Puro" atualizadoEm={resp.geradoEm} onVerTodas={onVerTodas} />);
    expect(screen.getByText("M · Puro")).toBeTruthy();
    expect(screen.getByText("Na fila")).toBeTruthy();
    expect(screen.getByText("aguardando")).toBeTruthy();
    expect(screen.getByText("Você")).toBeTruthy();
    expect(screen.getByText("2 na lista impressa")).toBeTruthy();
    const ana = screen.getByRole("button", { name: /Ana/ });
    expect(ana.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(ana);
    expect(ana.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("#111")).toBeTruthy();
    expect(screen.getByText("+3")).toBeTruthy();
    fireEvent.click(ana);
    expect(screen.queryByText("#111")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver todas as filas" }));
    expect(onVerTodas).toHaveBeenCalled();
  });

  it("sem operadoras mostra a frase e mantém Na fila", () => {
    const resumo = resumoDaFila(resp, "ecommerce", "puro", "P");
    render(<PanoramaDaFila resumo={{ ...resumo, aguardando: 3, total: 3 }} titulo="P · Puro" atualizadoEm={null} onVerTodas={() => {}} />);
    expect(screen.getByText("Ninguém separando esta fila agora.")).toBeTruthy();
    expect(screen.getByText("Na fila")).toBeTruthy();
  });
});

describe("PanoramaGeralModal", () => {
  it("mostra totais e fecha no Esc", () => {
    const onClose = vi.fn();
    render(<PanoramaGeralModal panorama={resp} onClose={onClose} />);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Com operadoras")).toBeTruthy();
    expect(screen.getByText("2 operadoras separando")).toBeTruthy();
    expect(screen.getByText("E-commerce · Puro")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("estado vazio", () => {
    render(<PanoramaGeralModal panorama={{ geradoEm: "", filas: [] }} onClose={() => {}} />);
    expect(screen.getByText("Nenhum pedido nas filas agora.")).toBeTruthy();
  });
});
