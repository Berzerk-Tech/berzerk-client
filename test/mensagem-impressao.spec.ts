import { describe, expect, it } from "vitest";
import { AVISO_SEM_IMPRESSORA, mensagemDeImpressao, temImpressora } from "../src/lib/mensagemImpressao";

describe("mensagemDeImpressao", () => {
  it("com impressora diz o nome", () => {
    expect(mensagemDeImpressao("Zebra")).toBe("Enviado pra Zebra");
    expect(mensagemDeImpressao("Zebra", "Folha enviada")).toBe("Folha enviada pra Zebra");
    expect(temImpressora("Zebra")).toBe(true);
  });
  it("sem impressora vira aviso", () => {
    for (const v of [null, undefined, "", "  "]) {
      expect(mensagemDeImpressao(v)).toBe(AVISO_SEM_IMPRESSORA);
      expect(temImpressora(v)).toBe(false);
    }
    expect(AVISO_SEM_IMPRESSORA).toMatch(/impressora padrão do Windows/);
  });
});
