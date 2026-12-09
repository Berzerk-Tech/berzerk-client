// Filtro do galpão (12/2026, pedido do Lucas): a supervisão marca produto ×
// tamanho em falta e isso vale pra TODAS as estações (lista global do Nexus).
// Aqui mora só a regra pura: de "o que está marcado na tela" pra "o que criar e
// o que tirar no Nexus". A tela é `FiltroGalpaoModal.tsx`.
import type { ExclusaoGlobal } from "../services/exclusoesGlobais";
import { QUEUES, queueFor } from "./filas";
import { chaveMisto } from "./mistos";

export type TamanhoGalpao = (typeof QUEUES)[number];
export const TAMANHOS_GALPAO: readonly TamanhoGalpao[] = QUEUES;

/** Chave de um par produto × tamanho (produto sem caixa/espaço extra). */
export function chavePar(produto: string, tam: TamanhoGalpao): string {
  return `${chaveMisto(produto)}|${tam}`;
}

/** Bucket do tamanho do termo (XXG → XG, PP → P). `null` = termo sem tamanho (todos). */
function bucketDoTermo(t: Pick<ExclusaoGlobal, "tamanho">): TamanhoGalpao | null {
  if (!t.tamanho) return null;
  const q = queueFor(t.tamanho);
  return (TAMANHOS_GALPAO as readonly string[]).includes(q) ? (q as TamanhoGalpao) : null;
}

/** Pares que um termo do galpão cobre: o tamanho dele, ou os 5 quando ele não tem tamanho. */
export function paresDoTermo(t: Pick<ExclusaoGlobal, "produto" | "tamanho">): string[] {
  const q = bucketDoTermo(t);
  const tams = t.tamanho ? (q ? [q] : []) : TAMANHOS_GALPAO;
  return tams.map((tam) => chavePar(t.produto, tam));
}

/** O que está em falta hoje no Nexus, como pares produto × tamanho. */
export function paresEmFalta(termos: readonly ExclusaoGlobal[]): Set<string> {
  const out = new Set<string>();
  for (const t of termos) for (const p of paresDoTermo(t)) out.add(p);
  return out;
}

export type PlanoGalpao = {
  /** Termos a tirar (devolver à fila). */
  remover: ExclusaoGlobal[];
  /** Pares a marcar: `produto` é o nome de exibição. */
  adicionar: { produto: string; tamanho: TamanhoGalpao }[];
};

/**
 * Diferença entre a lista do Nexus e o que a supervisão deixou marcado.
 * Termo que cobre algum par DESMARCADO sai inteiro (termo sem tamanho = os 5);
 * os pares dele que continuam marcados voltam como termos de um tamanho só.
 * `nomes` dá o nome de exibição de cada produto (chave → nome).
 */
export function planejarGalpao(
  termos: readonly ExclusaoGlobal[],
  marcados: ReadonlySet<string>,
  nomes: ReadonlyMap<string, string>,
): PlanoGalpao {
  const remover: ExclusaoGlobal[] = [];
  const ficam = new Set<string>();
  for (const t of termos) {
    const pares = paresDoTermo(t);
    if (pares.length > 0 && pares.every((p) => marcados.has(p))) {
      for (const p of pares) ficam.add(p);
    } else {
      remover.push(t);
    }
  }
  const adicionar: PlanoGalpao["adicionar"] = [];
  for (const par of marcados) {
    if (ficam.has(par)) continue;
    const i = par.lastIndexOf("|");
    const chave = par.slice(0, i);
    const tamanho = par.slice(i + 1) as TamanhoGalpao;
    adicionar.push({ produto: nomes.get(chave) ?? chave, tamanho });
  }
  return { remover, adicionar };
}

/** Pedidos que a lista do galpão prende agora (soma dos termos; pedido com 2 peças em falta conta 2). */
export function pedidosTravados(termos: readonly ExclusaoGlobal[]): number {
  return termos.reduce((acc, t) => acc + (t.pedidosPresos?.total ?? 0), 0);
}

/** Pedidos presos por par (termo sem tamanho divide o total entre os pares só pra exibir: usa o total em cada um). */
export function presosPorPar(termos: readonly ExclusaoGlobal[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of termos) {
    const n = t.pedidosPresos?.total ?? 0;
    for (const p of paresDoTermo(t)) out.set(p, (out.get(p) ?? 0) + n);
  }
  return out;
}

/** Usuário que pode abrir o filtro: curadoria da separação ou admin. Mesma regra do Nexus (trava "só a supervisão"). */
export function podeFiltrarGalpao(permissions: readonly string[] | null | undefined): boolean {
  return !!permissions?.some((p) => p === "separacao:manage" || p === "*");
}
