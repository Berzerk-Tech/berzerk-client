// Filas da Separação — a regra de BUCKET, num lugar só.
//
// Ela decide duas coisas que precisam concordar: em que fila cada tamanho real
// cai (o claim manda a lista de tamanhos do bucket) e, no Picking Geral dos
// mistos, qual seção NÃO entra na folha porque já está na bancada. Enquanto a
// regra morava dentro de `Separacao.tsx`, a folha da fila XG listava XG mas
// não XXG/G1/G2/G3 — o mesmo bucket, visto de outro jeito.

import { canonicalizeTamanho } from "./itemParecido";

/**
 * Filas FIXAS da Separação (regra do Victor): só os 5 tamanhos que existem de
 * verdade na operação. Tamanhos raros são agrupados — o claim manda a lista de
 * tamanhos reais do bucket, então nenhum pedido fica órfão:
 *   PP → fila P;  XXG/G1/G2/G3/qualquer outro → fila XG.
 * "SEM TAMANHO" fica FORA (pedidos antigos, pré-junho — o corte por data é
 * feito no nexus).
 */
export const QUEUES = ["P", "M", "G", "GG", "XG"] as const;

/**
 * Sentinela da fila "sem tamanho" — o MESMO valor que o nexus define em
 * `@berzerk/contracts` (`SEM_TAMANHO`) e aceita em `sizes`. São os pedidos
 * cujo tamanho a ingestão não reconheceu: no banco, `predominant_size IS NULL`.
 */
export const SEM_TAMANHO = "SEM TAMANHO";

/**
 * Filas selecionáveis: as 5 fixas + "Sem tamanho". A sexta fica FORA das 5
 * bancadas (não tem bancada própria) e o tile só aparece quando tem pedido —
 * mas ela precisa existir: sem ela, pedido com tamanho não reconhecido ficava
 * invisível E inclaimável pra sempre, e a fila nunca esvaziava.
 */
export type Queue = (typeof QUEUES)[number] | typeof SEM_TAMANHO;

/** Fila (bancada) em que um tamanho real cai. */
export function queueFor(sizeKey: string): Queue {
  const s = sizeKey.trim().toUpperCase();
  if ((QUEUES as readonly string[]).includes(s)) return s as Queue;
  if (s === "PP") return "P";
  if (s === SEM_TAMANHO) return SEM_TAMANHO;
  return "XG";
}

/**
 * Tamanhos de ROUPA que ficam guardados numa bancada (a própria fila e os
 * raros do mesmo bucket). O resto que o `queueFor` joga na XG por falta de
 * fila própria (tamanho único de boné/acessório, numeração, tamanho que a
 * ingestão não conhece) NÃO está em bancada nenhuma. O G3 também fica de fora:
 * a bancada da XG não guarda G3, a peça vem da prateleira (15/12/2026).
 */
const TAMANHOS_DE_BANCADA: ReadonlySet<string> = new Set([
  "PP", "P", "M", "G", "GG", "XG", "XXG", "XGG", "G1", "G2", "G4", "G5", "G6", "G7", "G8",
]);

/**
 * A peça deste tamanho já está na bancada da fila? É o recorte do Picking
 * Geral dos mistos: o que está na bancada não vai pra folha. `queueFor` sozinho
 * não serve: ele manda "qualquer outro" pra XG (pro pedido não ficar órfão), e
 * com isso boné e tamanho único sumiam da folha da XG (15/12/2026).
 */
export function naBancada(tamanho: string | null | undefined, fila: string): boolean {
  const t = canonicalizeTamanho(tamanho);
  if (!t || !TAMANHOS_DE_BANCADA.has(t)) return false;
  return queueFor(t) === fila.trim().toUpperCase();
}
