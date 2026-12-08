import { describe, expect, test } from "vitest";
import { proximoDepoisDe } from "../src/lib/proximoDaMesa";

const p = (...ids: string[]) => ids.map((id) => ({ id }));

describe("proximoDepoisDe", () => {
  test("concluiu o primeiro: abre o primeiro da lista nova", () => {
    expect(proximoDepoisDe(["a", "b", "c"], "a", p("b", "c"))?.id).toBe("b");
  });

  test("pedido que chegou no topo depois da conclusão é a vez (não fica parado como 01)", () => {
    // Antes: a (mesa), d, e. Chegaram b e c, mais antigos que d.
    expect(proximoDepoisDe(["a", "d", "e"], "a", p("b", "c", "d", "e"))?.id).toBe("b");
  });

  test("pedido novo no meio entra na vez pela posição dele", () => {
    // Ela pulou a e b clicando no c; concluiu o c; chegou n entre c e d.
    expect(proximoDepoisDe(["a", "b", "c", "d"], "c", p("a", "b", "n", "d"))?.id).toBe("n");
  });

  test("o que ela deixou pra trás não volta enquanto houver pedido adiante", () => {
    expect(proximoDepoisDe(["a", "b", "c", "d"], "c", p("a", "b", "d"))?.id).toBe("d");
  });

  test("pedido novo no topo vem antes do que ficou pra trás", () => {
    expect(proximoDepoisDe(["a", "b", "c"], "b", p("n", "a", "c"))?.id).toBe("n");
  });

  test("acabou o que vinha adiante: volta pro começo", () => {
    expect(proximoDepoisDe(["a", "b", "c"], "c", p("a", "b"))?.id).toBe("a");
  });

  test("pedido que saiu não está na lista antiga: primeiro da nova", () => {
    expect(proximoDepoisDe(["a", "b"], "x", p("a", "b"))?.id).toBe("a");
  });

  test("o próprio pedido que saiu nunca é escolhido; lista vazia = null", () => {
    expect(proximoDepoisDe(["a", "b"], "a", p("a", "b"))?.id).toBe("b");
    expect(proximoDepoisDe(["a"], "a", p("a"))).toBeNull();
    expect(proximoDepoisDe(["a"], "a", [])).toBeNull();
  });
});
