// Filtro BLACK: o cálculo mora no Nexus (`GET /separacao/black`). O servidor
// descobre quais produto × tamanho foram vendidos além do estoque real (lote
// que subiu no site antes de chegar), marca os pedidos mais NOVOS que cobrem o
// excedente e a fila tira os marcados quando o pedido leva `black: true`.
// Aqui ficam só os tipos da resposta e os helpers puros que a tela usa.

import { compararTamanhos } from "./tamanhos";

export type ItemBlack = {
  varianteId: string;
  produtoId: string;
  produto: string;
  tamanho: string;
  imagemUrl: string | null;
  /** Peças subidas no site e ainda sem recebimento confirmado. */
  subidoNaoRecebido: number;
  siteAgora: number;
  /** Vendido além do estoque real. */
  excedente: number;
  /** Pedidos marcados por este item. */
  pedidos: number;
};

/** Lote que subiu no site e ainda não teve recebimento confirmado ("Ver lotes"). */
export type LoteBlack = {
  loteId: string;
  codigo: string;
  status: string;
  oficina: string | null;
  produtoId: string;
  produto: string;
  porTamanho: Record<string, number>;
  total: number;
  subiuEm: string;
  parado: boolean;
};

export type RespostaBlack = {
  /** Desligado pela gestão = `false`: o filtro não faz nada. */
  ativo: boolean;
  validoAte: string | null;
  calculadoEm: string | null;
  totais: { itens: number; pecas: number; pedidos: number };
  itens: ItemBlack[];
  podeVerLotes: boolean;
  lotes?: LoteBlack[];
};

export type ProdutoBlack = {
  produtoId: string;
  produto: string;
  lotes: LoteBlack[];
  /** Por tamanho: excedente do produto (vem de `itens`). */
  excedentePorTamanho: Record<string, number>;
  excedente: number;
};

/** Valor de `tamanhos` da consulta: puros recortam pela fila, mistos pedem tudo. */
export function tamanhosDaFila(mode: "normal" | "total", sizes: readonly string[] | undefined): string | undefined {
  if (mode === "total" || !sizes?.length) return undefined;
  return sizes.map((s) => s.trim().toUpperCase()).join(",");
}

/** Itens do BLACK que valem pra esta fila: puros só do tamanho da fila; mistos, todos. */
export function itensDaFila(itens: readonly ItemBlack[], mode: "normal" | "total", sizes: readonly string[]): ItemBlack[] {
  if (mode === "total") return [...itens];
  const alvo = new Set(sizes.map((s) => s.trim().toUpperCase()));
  return itens.filter((i) => alvo.has(i.tamanho.trim().toUpperCase()));
}

/** Agrupa os lotes por produto (maior excedente primeiro), com o excedente por tamanho. */
export function agruparPorProduto(lotes: readonly LoteBlack[], itens: readonly ItemBlack[]): ProdutoBlack[] {
  const por = new Map<string, ProdutoBlack>();
  for (const l of lotes) {
    let p = por.get(l.produtoId);
    if (!p) {
      p = { produtoId: l.produtoId, produto: l.produto.trim(), lotes: [], excedentePorTamanho: {}, excedente: 0 };
      por.set(l.produtoId, p);
    }
    p.lotes.push(l);
  }
  for (const i of itens) {
    const p = por.get(i.produtoId);
    if (!p) continue;
    p.excedentePorTamanho[i.tamanho] = (p.excedentePorTamanho[i.tamanho] ?? 0) + i.excedente;
    p.excedente += i.excedente;
  }
  for (const p of por.values()) p.lotes.sort((a, b) => a.codigo.localeCompare(b.codigo, "pt-BR", { numeric: true }));
  return [...por.values()].sort((a, b) => b.excedente - a.excedente || a.produto.localeCompare(b.produto));
}

/** Itens ordenados por excedente e tamanho (a lista do modal de filtros). */
export function ordenarItens(itens: readonly ItemBlack[]): ItemBlack[] {
  return [...itens].sort(
    (a, b) => b.excedente - a.excedente || a.produto.localeCompare(b.produto) || compararTamanhos(a.tamanho, b.tamanho),
  );
}
