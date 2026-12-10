import { describe, expect, test } from "vitest";
import { avisoBuscaEsgotada, casaBusca, normalizarTermo, proximoPelaBusca } from "../src/lib/proximoDaBusca";

const ped = (id: string, produto: string) => ({
  id,
  numero: id,
  clienteNome: null,
  items: [{ nome: produto, ean: null, sku: null }],
});
const lote = [ped("1", "Bubbles"), ped("2", "Mojo"), ped("3", "Bubbles"), ped("4", "Mojo")];

describe("proximoPelaBusca", () => {
  test("busca vazia: não interfere (comportamento de sempre)", () => {
    expect(proximoPelaBusca({ termo: "", lote, saiu: "2" })).toEqual({ ativa: false, pedido: null, esgotou: false });
  });

  test("2 casando: concluído um, o próximo é o outro que casa, não o seguinte da ordem geral", () => {
    const resto = lote.filter((o) => o.id !== "2");
    const r = proximoPelaBusca({ termo: "mojo", lote: resto, saiu: "2" });
    expect(r.pedido?.id).toBe("4");
    expect(r.esgotou).toBe(false);
  });

  test("último que casa concluído: esgotou, quem chama limpa a busca", () => {
    const resto = lote.filter((o) => o.id !== "4");
    const r = proximoPelaBusca({ termo: "mojo", lote: resto.filter((o) => o.id !== "2"), saiu: "4" });
    expect(r).toEqual({ ativa: true, pedido: null, esgotou: true });
  });

  test("pedido pulado que casa vai pro fim dos que casam", () => {
    const l = [ped("a", "Mojo"), ped("b", "Mojo"), ped("c", "Mojo")];
    const r = proximoPelaBusca({ termo: "mojo", lote: l, saiu: "x", pulados: new Set(["a"]) });
    expect(r.pedido?.id).toBe("b");
    const so = proximoPelaBusca({ termo: "mojo", lote: [ped("a", "Mojo")], saiu: "x", pulados: new Set(["a"]) });
    expect(so.pedido?.id).toBe("a");
  });

  test("pular: o pedido que saiu nunca volta, mesmo casando", () => {
    const r = proximoPelaBusca({ termo: "mojo", lote, saiu: "2", pulados: new Set(["2"]) });
    expect(r.pedido?.id).toBe("4");
    const unico = proximoPelaBusca({ termo: "mojo", lote: [ped("2", "Mojo")], saiu: "2", pulados: new Set(["2"]) });
    expect(unico.esgotou).toBe(true);
  });

  test("respeita o que ela deixou pra trás ao clicar", () => {
    const l = [ped("a", "Mojo"), ped("b", "Mojo"), ped("c", "Mojo")];
    const r = proximoPelaBusca({ termo: "mojo", lote: l, saiu: "c", deixados: new Set(["a"]) });
    expect(r.pedido?.id).toBe("b");
  });
});

describe("casaBusca / aviso", () => {
  test("número, cliente e item", () => {
    expect(casaBusca(ped("1201414", "Mojo"), normalizarTermo(" 1201 "))).toBe(true);
    expect(casaBusca({ ...ped("1", "x"), clienteNome: "Maria" }, "mari")).toBe(true);
    expect(casaBusca(ped("1", "Bubbles"), "mojo")).toBe(false);
  });
  test("aviso", () => {
    expect(avisoBuscaEsgotada(" mojo ")).toBe('Acabaram os pedidos de "mojo" no seu lote.');
  });
});
