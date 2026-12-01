// Login por rosto: a mensagem que o aparelho assina é contrato com o Nexus (`mensagemParaAssinatura` de
// `@berzerk/contracts`). Um byte diferente quebra a assinatura de TODA request — estes testes travam o formato.

import { describe, expect, it } from "vitest";
import {
  caminhoAssinado,
  codigoPareamentoValido,
  deslocamentoDoDate,
  mensagemParaAssinatura,
  normalizarCodigoPareamento,
  sha256Hex,
} from "../src/lib/assinatura";
import { decidirTelaInicial } from "../src/lib/telaInicial";

describe("mensagemParaAssinatura", () => {
  it("método em maiúsculas, caminho com query, ts e hash do corpo, separados por \\n", () => {
    expect(
      mensagemParaAssinatura({
        metodo: "post",
        caminho: "/api/auth/rosto/identificar",
        ts: 1796000000000,
        corpoSha256Hex: "3b1f",
      }),
    ).toBe("POST\n/api/auth/rosto/identificar\n1796000000000\n3b1f");
  });

  it("sem corpo o último campo é a string vazia (não o sha256 de \"\")", () => {
    const m = mensagemParaAssinatura({ metodo: "GET", caminho: "/api/separacao/me", ts: "17", corpoSha256Hex: "" });
    expect(m).toBe("GET\n/api/separacao/me\n17\n");
    expect(m.endsWith("\n")).toBe(true);
  });

  it("WebSocket: método WS, caminho $connect e corpo vazio", () => {
    expect(mensagemParaAssinatura({ metodo: "WS", caminho: "$connect", ts: 5, corpoSha256Hex: "" })).toBe(
      "WS\n$connect\n5\n",
    );
  });
});

describe("caminhoAssinado", () => {
  it("é pathname + search da URL final, com o prefixo /api e a query sem decodificar", () => {
    const u = new URL("https://api-nexus.cloud.berzerk.com.br/api/auth/rosto/usuarios?busca=ana%20l");
    expect(caminhoAssinado(u)).toBe("/api/auth/rosto/usuarios?busca=ana%20l");
    // O que o fetch manda é o que a URL serializa: query montada por searchParams usa o mesmo texto nos dois lados.
    const v = new URL("https://x.test/api/foo");
    v.searchParams.set("busca", "ana l");
    expect(caminhoAssinado(v)).toBe("/api/foo?busca=ana+l");
    expect(new URL(v.toString()).pathname + new URL(v.toString()).search).toBe(caminhoAssinado(v));
  });

  it("sem query não leva '?'", () => {
    expect(caminhoAssinado(new URL("http://localhost:1420/api/separacao/me"))).toBe("/api/separacao/me");
  });
});

describe("sha256Hex", () => {
  it("hash dos bytes UTF-8 em hex minúsculo", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    // Acento conta como UTF-8 (2 bytes), não como o caractere.
    expect(await sha256Hex('{"nome":"José"}')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("código de pareamento", () => {
  it("aceita colar com espaço, hífen e minúsculas", () => {
    expect(normalizarCodigoPareamento(" abcd-efgh ")).toBe("ABCDEFGH");
    expect(normalizarCodigoPareamento("ab cd 23 45")).toBe("ABCD2345");
  });

  it("valida: 8 caracteres do alfabeto sem 0/O/1/I", () => {
    expect(codigoPareamentoValido("ABCDEFGH")).toBe(true);
    expect(codigoPareamentoValido("23456789")).toBe(true);
    expect(codigoPareamentoValido("ABCDEFG")).toBe(false);
    expect(codigoPareamentoValido("ABCDEFGHJ")).toBe(false);
    for (const ruim of ["0BCDEFGH", "OBCDEFGH", "1BCDEFGH", "IBCDEFGH"]) {
      expect(codigoPareamentoValido(ruim)).toBe(false);
    }
  });
});

describe("relógio", () => {
  it("deslocamento servidor − local pelo header date; ausente/ inválido = null", () => {
    const servidor = Date.UTC(2026, 11, 1, 12, 0, 0);
    expect(deslocamentoDoDate(new Date(servidor).toUTCString(), servidor - 300_000)).toBe(300_000);
    expect(deslocamentoDoDate(null, 1)).toBeNull();
    expect(deslocamentoDoDate("lixo", 1)).toBeNull();
  });
});

describe("decidirTelaInicial", () => {
  it("não registrada: Google, como sempre", () => {
    expect(decidirTelaInicial({ registrada: false, rostoDesligado: false })).toBe("google");
    // Desligado não muda nada pra quem nem registrou.
    expect(decidirTelaInicial({ registrada: false, rostoDesligado: true })).toBe("google");
  });
  it("registrada: o rosto é a ação principal", () => {
    expect(decidirTelaInicial({ registrada: true, rostoDesligado: false })).toBe("rosto");
  });
  it("registrada mas o servidor disse desligado: só Google, com aviso", () => {
    expect(decidirTelaInicial({ registrada: true, rostoDesligado: true })).toBe("google-rosto-desligado");
  });
});
