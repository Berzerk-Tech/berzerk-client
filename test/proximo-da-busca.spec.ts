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

  test("segue a ordem recebida: duas listas impressas casando na busca, termina a Lista 1 antes", () => {
    // quem chama passa o lote JÁ na ordem da mesa (lista mais antiga primeiro, pulados no fim)
    const ordenado = [ped("l1a", "Mojo"), ped("l1b", "Mojo"), ped("l2a", "Mojo"), ped("l2b", "Mojo")];
    expect(proximoPelaBusca({ termo: "mojo", lote: ordenado, saiu: "l1a" }).pedido?.id).toBe("l1b");
    expect(proximoPelaBusca({ termo: "mojo", lote: ordenado.slice(1), saiu: "l1b" }).pedido?.id).toBe("l2a");
  });

  test("pedido que casa mas não é elegível (em falta/filtro) fora da lista de candidatos não é escolhido", () => {
    const emFalta = new Set(["m2"]);
    const candidatos = [ped("m1", "Mojo"), ped("m2", "Mojo"), ped("g", "Bubbles")].filter((o) => !emFalta.has(o.id));
    expect(proximoPelaBusca({ termo: "mojo", lote: candidatos, saiu: "m1" }).esgotou).toBe(true);
  });

  test("pular com só o próprio pedido casando: esgotou aqui, e quem chama NÃO limpa porque o pedido da mesa ainda casa", () => {
    const mesa = ped("2", "Mojo");
    const r = proximoPelaBusca({ termo: "mojo", lote: [mesa, ped("3", "Bubbles")], saiu: "2" });
    expect(r.esgotou).toBe(true);
    expect(casaBusca(mesa, "mojo")).toBe(true);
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
