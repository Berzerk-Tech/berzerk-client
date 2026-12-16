import { describe, expect, test } from "vitest";
import { deixadosAoClicar, proximoDepoisDe } from "../src/lib/proximoDaMesa";

const p = (...ids: string[]) => ids.map((id) => ({ id }));
const nada = new Set<string>();

describe("deixadosAoClicar", () => {
  test("o que está acima do pedido clicado", () => {
    expect([...deixadosAoClicar(["a", "b", "c", "d"], "c")]).toEqual(["a", "b"]);
  });
  test("primeiro da lista ou fora dela: ninguém", () => {
    expect(deixadosAoClicar(["a", "b"], "a").size).toBe(0);
    expect(deixadosAoClicar(["a", "b"], "x").size).toBe(0);
  });
});

describe("proximoDepoisDe", () => {
  test("sem clique: sempre o primeiro da lista", () => {
    expect(proximoDepoisDe(nada, "a", p("b", "c")).pedido?.id).toBe("b");
  });

  test("pedido que chegou no topo NA resposta da conclusão é a vez", () => {
    expect(proximoDepoisDe(nada, "a", p("b", "c", "d", "e")).pedido?.id).toBe("b");
  });

  test("pedido que chegou no topo ANTES de ela concluir (atualização de fundo) é a vez", () => {
    // 08/12: mesa em C, lote [C, D]; chegam A e B por cima; ela conclui C.
    expect(proximoDepoisDe(nada, "c", p("a", "b", "d")).pedido?.id).toBe("a");
  });

  test("o que ela deixou pra trás ao clicar não volta enquanto houver pedido adiante", () => {
    const deixados = deixadosAoClicar(["a", "b", "c", "d"], "c");
    expect(proximoDepoisDe(deixados, "c", p("a", "b", "d"))).toEqual({ pedido: { id: "d" }, voltou: false });
  });

  test("pedido novo entra na vez mesmo acima dos deixados", () => {
    const deixados = deixadosAoClicar(["a", "b", "c"], "c");
    expect(proximoDepoisDe(deixados, "c", p("n", "a", "b")).pedido?.id).toBe("n");
  });

  test("só sobraram os deixados: volta pro começo e avisa pra zerar a marca", () => {
    const deixados = deixadosAoClicar(["a", "b", "c"], "c");
    expect(proximoDepoisDe(deixados, "c", p("a", "b"))).toEqual({ pedido: { id: "a" }, voltou: true });
  });

  test("o próprio pedido que saiu nunca é escolhido; lista vazia = null", () => {
    expect(proximoDepoisDe(nada, "a", p("a", "b")).pedido?.id).toBe("b");
    expect(proximoDepoisDe(nada, "a", p("a")).pedido).toBeNull();
    expect(proximoDepoisDe(nada, "a", []).pedido).toBeNull();
  });
});
