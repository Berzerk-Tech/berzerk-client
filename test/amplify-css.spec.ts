// O CSS do Amplify UI não pode vazar regras globais (`html`, `body`, `*`, `:root`) pro app depois da primeira
// prova de vida. Roda o escopador no CSS REAL instalado — se uma versão nova do pacote trouxer outra regra
// global, este teste falha e avisa.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { escoparCssDoAmplify, seletoresDoCss, usarCssDaProvaDeVida } from "../src/components/rosto/amplifyCss";

const css = readFileSync("node_modules/@aws-amplify/ui-react-liveness/dist/styles.css", "utf8");

/** Parte de seletor que NÃO é do Amplify (`.amplify-*`, `[data-amplify-*]`) nem do detector: vaza pro app. */
function globais(seletores: string[]): string[] {
  return seletores
    .flatMap((s) => s.split(",").map((p) => p.trim()))
    .filter((p) => {
      if (!p || p.startsWith("@")) return false;
      if (p === "from" || p === "to" || /^\d+(\.\d+)?%$/.test(p)) return false; // keyframes
      if (p.includes("amplify") || p.startsWith(".liveness-detector")) return false;
      if (p === "[aria-invalid=true])") return false; // resto de um `:not(…, …)` quebrado na vírgula
      return true;
    });
}

describe("escoparCssDoAmplify", () => {
  it("o CSS cru tem regras globais (é por isso que existe o escopador)", () => {
    expect(globais(seletoresDoCss(css)).length).toBeGreaterThan(0);
  });

  it("depois do escopo não sobra nenhum seletor global", () => {
    const out = escoparCssDoAmplify(css);
    expect(globais(seletoresDoCss(out))).toEqual([]);
    // O tema continua valendo dentro do wrapper.
    expect(out).toContain("[data-amplify-theme]");
    expect(out.length).toBeGreaterThan(css.length * 0.95);
  });

  it("também em CSS minificado (como o `?inline` do build entrega)", () => {
    const min = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s*([{};:,>])\s*/g, "$1").replace(/\s+/g, " ");
    expect(globais(seletoresDoCss(min)).length).toBeGreaterThan(0);
    expect(globais(seletoresDoCss(escoparCssDoAmplify(min)))).toEqual([]);
  });
});

describe("usarCssDaProvaDeVida", () => {
  it("injeta um <style> só enquanto há detector e remove ao soltar", () => {
    const a = usarCssDaProvaDeVida("body{margin:0}.amplify-x{color:red}");
    const b = usarCssDaProvaDeVida("body{margin:0}.amplify-x{color:red}");
    expect(document.querySelectorAll("style[data-berzerk-amplify]")).toHaveLength(1);
    expect(document.querySelector("style[data-berzerk-amplify]")!.textContent).not.toContain("body{");
    a();
    expect(document.querySelectorAll("style[data-berzerk-amplify]")).toHaveLength(1);
    b();
    b(); // idempotente
    expect(document.querySelectorAll("style[data-berzerk-amplify]")).toHaveLength(0);
  });
});
