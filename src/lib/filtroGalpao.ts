// Filtro do galpão (12/2026, pedido do Lucas): a supervisão marca produto ×
// tamanho em falta e isso vale pra TODAS as estações (lista global do Nexus).
// Aqui mora só a regra pura: de "o que está marcado na tela" pra "o que criar e
// o que tirar no Nexus". A tela é `FiltroGalpaoModal.tsx`.
import type { ExclusaoGlobal } from "../services/exclusoesGlobais";
import { QUEUES, queueFor } from "./filas";
import { chaveMisto, produtoDe, tamanhoDaLinha } from "./mistos";
import type { QueueProduct } from "../services/orders";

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

/**
 * Nome do produto de um termo, sem o tamanho no fim. O app antigo gravava o nome
 * do item ("Oversized - Symbol Terra - G" + tamanho G); sem isso o termo virava
 * um "produto" à parte, sem foto, em vez de cair na linha do produto.
 */
export function produtoDoTermo(t: Pick<ExclusaoGlobal, "produto" | "tamanho">): string {
  return t.tamanho ? produtoDaTela(t.produto, t.tamanho) : t.produto.trim();
}

const escapar = (s: string) => s.replace(/[^A-Za-z0-9]/g, "\\$&");

/**
 * Nome do produto pra AGRUPAR na tela: `produtoDe` (tira o tamanho do fim) e, se
 * o tamanho estiver no meio com a cor depois ("Oversized - Shura - GG - Branca"),
 * tira esse pedaço também → "Oversized - Shura - Branca". Só exibição: pro Nexus
 * vai sempre o nome que ele conhece (o tamanho no meio ele não tira).
 */
export function produtoDaTela(nome: string, ...tamanhos: (string | null | undefined)[]): string {
  const original = nome.trim();
  for (const tam of tamanhos) {
    const t = tam?.trim();
    if (!t) continue;
    const base = produtoDe(original, t);
    if (base !== original) return base;
    const meio = original.replace(new RegExp(`\\s+-\\s+${escapar(t)}(?=\\s+-\\s+\\S)`, "i"), "").trim();
    if (meio && meio !== original) return meio;
  }
  return original;
}

/** Pares que um termo do galpão cobre: o tamanho dele, ou os 5 quando ele não tem tamanho. */
export function paresDoTermo(t: Pick<ExclusaoGlobal, "produto" | "tamanho">): string[] {
  const q = bucketDoTermo(t);
  const tams = t.tamanho ? (q ? [q] : []) : TAMANHOS_GALPAO;
  const produto = produtoDoTermo(t);
  return tams.map((tam) => chavePar(produto, tam));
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
  adicionar: { produto: string; tamanho: TamanhoGalpao; par: string }[];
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
    // `nomes` pode trazer o nome do Nexus por par (cor depois do tamanho); senão o do produto.
    adicionar.push({ produto: nomes.get(par) ?? nomes.get(chave) ?? chave, tamanho, par });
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

/** Tipo do produto pro filtro da tela: a primeira palavra do nome ("Oversized - Byakko" → "Oversized"). */
export function tipoDoProduto(nome: string): string {
  const w = nome.trim().split(/[\s\-–]+/)[0] ?? "";
  if (!w) return "Outros";
  return w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1).toLocaleLowerCase("pt-BR");
}

/** Usuário que pode abrir o filtro: curadoria da separação ou admin. Mesma regra do Nexus (trava "só a supervisão"). */
export function podeFiltrarGalpao(permissions: readonly string[] | null | undefined): boolean {
  return !!permissions?.some((p) => p === "separacao:manage" || p === "*");
}

/** Produto da tela do filtro do galpão, com os pedidos por tamanho. */
export type Produto = {
  chave: string;
  nome: string;
  imagem: string | null;
  /** Pedidos prontos que contêm a peça por tamanho (livres + presos pela lista do galpão), sem repetir pedido. */
  pedidos: Partial<Record<TamanhoGalpao, number>>;
  /** Nome que o Nexus usa pra esse tamanho, quando difere do `nome` (cor depois do tamanho). */
  nexus: Partial<Record<TamanhoGalpao, string>>;
};

export type RespostaGalpao = {
  modo: "normal" | "total";
  /** Bucket da consulta (puro: é o tamanho da linha; misto: tamanho predominante do pedido). */
  fila: TamanhoGalpao;
  products: QueueProduct[];
};

/**
 * Junta as respostas do `queue-products` (puros e mistos, uma por bucket) em
 * produto × tamanho. No misto o tamanho é o da PRÓPRIA linha; a mesma linha vem
 * em várias consultas e um produto pode ter várias linhas (EANs), então os
 * pedidos são contados por id (Set), não somados.
 */
export function agruparProdutosDoGalpao(respostas: readonly RespostaGalpao[]): Produto[] {
  const porChave = new Map<string, Produto>();
  const ids = new Map<string, Set<string>>();
  const semId = new Map<string, number>();
  for (const r of respostas) {
    for (const p of r.products) {
      let t: TamanhoGalpao;
      if (r.modo === "normal") t = r.fila;
      else {
        const tam = tamanhoDaLinha(p);
        if (!tam) continue;
        const b = queueFor(tam);
        if (!(TAMANHOS_GALPAO as readonly string[]).includes(b)) continue;
        t = b as TamanhoGalpao;
      }
      const doNexus = p.produto?.trim() || produtoDe(p.nome, p.tamanho);
      const nome = produtoDaTela(doNexus, p.tamanho, t);
      const chave = chaveMisto(nome);
      const atual = porChave.get(chave) ?? { chave, nome, imagem: null, pedidos: {}, nexus: {} };
      if (doNexus !== nome) atual.nexus[t] = atual.nexus[t] ?? doNexus;
      atual.imagem = atual.imagem ?? p.imagemUrl;
      porChave.set(chave, atual);
      const k = `${chave}|${t}`;
      if (p.orderIds?.length) {
        const set = ids.get(k) ?? new Set<string>();
        for (const id of p.orderIds) set.add(id);
        ids.set(k, set);
      } else {
        semId.set(k, (semId.get(k) ?? 0) + (p.pedidos ?? 0));
      }
    }
  }
  for (const [chave, prod] of porChave) {
    for (const t of TAMANHOS_GALPAO) {
      const k = `${chave}|${t}`;
      const n = (ids.get(k)?.size ?? 0) + (semId.get(k) ?? 0);
      if (n > 0) prod.pedidos[t] = n;
    }
  }
  return [...porChave.values()];
}
