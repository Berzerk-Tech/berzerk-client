// O CSS do Amplify UI traz regras GLOBAIS (`html`, `body`, `*`, `:root`) que, uma vez carregadas, mudariam a
// tipografia, a altura mínima e o `line-height` do app inteiro — e carregar o CSS é o que o `import` de
// `styles.css` faz, sem volta. Aqui ele entra como TEXTO (`?inline`), perde essas regras e só vale dentro do
// `[data-amplify-theme]` do detector; o `<style>` é montado com o detector e removido quando ele sai.

/** Tira do CSS do Amplify tudo o que não está sob `[data-amplify-theme]` ou `.amplify-*`. */
export function escoparCssDoAmplify(css: string): string {
  return (
    css
      // `:root, [data-amplify-theme]` / `html, [data-amplify-theme]` → só o escopo do tema.
      .replace(/(?::root|html)\s*,\s*\[data-amplify-theme\]/g, "[data-amplify-theme]")
      // `html:focus-within { scroll-behavior }`.
      .replace(/html:focus-within\s*\{[^{}]*\}/g, "")
      // `body { … }`, `* { box-sizing }` e `input, button, textarea, select { font: inherit }`, sempre no começo
      // de uma regra (depois de `}`/`{`/`;` ou de um comentário): são globais do app inteiro.
      .replace(
        /(?<=^|[{};]|\*\/)(\s*)(?:body|\*|input\s*,\s*button\s*,\s*textarea\s*,\s*select)\s*\{[^{}]*\}/g,
        "$1",
      )
  );
}

/**
 * Preâmbulos (seletores) das regras do CSS, em qualquer profundidade (`@media` etc.), sem comentários. Serve
 * pra conferir, em teste, que não sobrou seletor global.
 */
export function seletoresDoCss(css: string): string[] {
  const limpo = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const saida: string[] = [];
  let ini = 0;
  for (let i = 0; i < limpo.length; i++) {
    const c = limpo[i];
    if (c === "{") {
      saida.push(limpo.slice(ini, i).trim());
      ini = i + 1;
    } else if (c === "}" || c === ";") {
      ini = i + 1;
    }
  }
  return saida;
}

let usos = 0;
let elemento: HTMLStyleElement | null = null;

/** Injeta o CSS (já escopado) enquanto houver quem use; devolve o "soltar". */
export function usarCssDaProvaDeVida(css: string): () => void {
  usos++;
  if (!elemento) {
    elemento = document.createElement("style");
    elemento.setAttribute("data-berzerk-amplify", "");
    elemento.textContent = escoparCssDoAmplify(css);
    document.head.appendChild(elemento);
  }
  let solto = false;
  return () => {
    if (solto) return;
    solto = true;
    usos--;
    if (usos <= 0 && elemento) {
      elemento.remove();
      elemento = null;
      usos = 0;
    }
  };
}
