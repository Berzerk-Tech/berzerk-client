// Liga/desliga do filtro BLACK: UM estado por estação (não por fila). É
// escolhido na tela "Escolha a fila" (os números já saem filtrados) e vale em
// todas as filas; o botão do Filtro Inteligente mexe no mesmo estado.

import { useEffect, useState } from "react";

const CHAVE = "berzerk_black_v1";
const ouvintes = new Set<(v: boolean) => void>();

export function blackLigado(): boolean {
  try {
    return localStorage.getItem(CHAVE) === "1";
  } catch {
    return false;
  }
}

export function definirBlack(v: boolean): void {
  try {
    if (v) localStorage.setItem(CHAVE, "1");
    else localStorage.removeItem(CHAVE);
  } catch {
    /* sem storage: vale só até fechar o app */
  }
  for (const fn of ouvintes) fn(v);
}

export function useBlackLigado(): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(blackLigado);
  useEffect(() => {
    ouvintes.add(setV);
    return () => {
      ouvintes.delete(setV);
    };
  }, []);
  return [v, definirBlack];
}
