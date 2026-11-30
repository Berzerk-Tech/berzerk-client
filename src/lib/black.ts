// Filtro BLACK (29/11/2026, Lucas): na Black Friday o estoque da loja foi
// "bombado" em dois dias (25/11 +119 mil, 27/11 +25 mil; uns 147 mil peças no
// total) com lotes que ainda estão na costura/silk ("Subir no site" pelo
// "A chegar" do nexus). Essas peças estão vendendo, mas não existem na bancada.
//
// Regra, por variante (produto × tamanho):
//   - DIA 0 = a véspera da bombada daquela variante: o estoque do site nessa
//     foto é o estoque REAL (o que existia de verdade).
//   - Vendas depois disso consomem primeiro o real (pedidos mais antigos);
//     o que passar dele foi vendido das peças subidas = o ADICIONAL.
//   - adicional = peças subidas ainda não recebidas − estoque do site agora
//     (nunca negativo). É o mesmo que "vendido desde o dia 0 − real do dia 0".
//   - Cada lote com recebimento confirmado sai das "ainda não recebidas": o
//     adicional da variante cai sozinho e, chegando a 0, ela sai do BLACK.
//
// Com o BLACK ligado, a variante com adicional > 0 entra no Filtro Exclusão
// (termo "Produto - Tamanho", mesmo formato do nome do item do pedido).
// Funções puras; a busca dos dados mora em `services/black.ts`.

import { compararTamanhos } from "./tamanhos";

/** Dias em que o estoque foi bombado (SP). A véspera de cada um é o dia 0. */
export const DIAS_BOMBADA = ["2026-11-25", "2026-11-26", "2026-11-27"] as const;

/** Entrada mínima num dia de bombada pra contar como "subiu" (ruído de recebimento normal fica fora). */
export const MINIMO_SUBIDA = 50;

/**
 * Margem do "Subir no site" (30/11, Lucas): por tamanho a subida retém
 * floor(peças × margem%) e manda o resto pra Shopify (padrão do nexus: 5%).
 * O "subido" do estoque da loja é a GRADE do lote; o que entrou no site é a
 * grade menos a margem. Sem isto o BLACK tirava ~5% a mais.
 */
export const MARGEM_SUBIDA_PCT = 5;

/** Peças que de fato subiram pro site de uma grade, depois da margem. */
export function subiuComMargem(grade: number, margemPct = MARGEM_SUBIDA_PCT): number {
  return grade - Math.floor((grade * margemPct) / 100);
}

/** Teto do `excludeProducts` no body do claim (zod do nexus: máx. 100). */
export const MAX_TERMOS_NEXUS = 100;

export type EstoqueVariante = {
  id: string;
  tamanho: string;
  estoque: number | null;
  /** Peças de lotes já subidos no site e ainda sem recebimento confirmado. */
  subido?: number;
};
export type EstoqueLote = {
  loteId: string;
  codigo: string;
  status: string;
  oficina: string | null;
  porTamanho: Record<string, number>;
  total: number;
  pipelineParado?: boolean;
  desvinculado?: boolean;
  recebido?: boolean;
  subiuNoSite?: { em: string; por: string | null; estado: string } | null;
};
export type EstoqueProduto = {
  id: string;
  nome: string;
  imagemUrl?: string | null;
  categoria?: { nome: string } | null;
  variantes: EstoqueVariante[];
  lotesAChegar?: EstoqueLote[];
};
export type EstoqueLoja = { lidoEm: string | null; produtos: EstoqueProduto[] };

export type MovimentoTamanho = { varianteId: string; tamanho: string; anterior: number; atual: number; diff: number };
export type HistoricoDia = { dia: string; movimentos: { produtoId: string; tamanhos: MovimentoTamanho[] }[] };

export type ItemBlack = {
  produto: string;
  tamanho: string;
  imagemUrl: string | null;
  /** Termo do Filtro Exclusão: "Produto - Tamanho". */
  termo: string;
  /** Dia da bombada desta variante (null = subiu fora dos dias conhecidos). */
  diaBombada: string | null;
  /** Estoque real na véspera da bombada (null = sem foto). */
  estoqueDia0: number | null;
  /** Quanto entrou no site no dia da bombada (foto líquida do dia). */
  subiuNaBombada: number | null;
  /** Peças subidas ainda sem recebimento confirmado. */
  aindaNaoRecebido: number;
  siteAgora: number;
  /** Unidades vendidas sem peça física: o que o BLACK tira. */
  remover: number;
};

/** Lote que subiu no site e ainda não teve recebimento confirmado ("Ver lotes"). */
export type LoteBlack = {
  loteId: string;
  /** Marcado em "Desconsiderar": as peças dele contam como já na bancada. */
  desconsiderado: boolean;
  codigo: string;
  status: string;
  oficina: string | null;
  porTamanho: Record<string, number>;
  total: number;
  subiuEm: string;
  parado: boolean;
};
export type ProdutoBlack = {
  produto: string;
  categoria: string;
  imagemUrl: string | null;
  /** Σ `remover` das variantes deste produto. */
  remover: number;
  /** Por tamanho: quanto o BLACK tira. */
  removerPorTamanho: Record<string, number>;
  lotes: LoteBlack[];
};

export type ResumoBlack = {
  itens: ItemBlack[];
  /** Produtos com lote subido e não recebido, maiores `remover` primeiro. */
  produtos: ProdutoBlack[];
  totalRemover: number;
  lidoEm: string | null;
};

/**
 * Calcula o BLACK a partir do estoque da loja agora + as fotos dos dias de bombada.
 * `desconsiderados` (ids de lote): as peças desses lotes saem do "subido" da
 * variante, como se já estivessem na bancada (chegou por fora, manual).
 */
export function calcularBlack(
  estoque: EstoqueLoja,
  historicos: HistoricoDia[],
  desconsiderados: ReadonlySet<string> = new Set(),
): ResumoBlack {
  const dias = [...historicos].sort((a, b) => a.dia.localeCompare(b.dia));
  // Primeira bombada de cada variante: foto da véspera (`anterior`) e quanto subiu.
  const bombada = new Map<string, { dia: string; anterior: number; diff: number }>();
  for (const h of dias) {
    for (const m of h.movimentos) {
      for (const t of m.tamanhos) {
        if (t.diff >= MINIMO_SUBIDA && !bombada.has(t.varianteId)) {
          bombada.set(t.varianteId, { dia: h.dia, anterior: t.anterior, diff: t.diff });
        }
      }
    }
  }
  const itens: ItemBlack[] = [];
  for (const p of estoque.produtos) {
    // Com os lotes na resposta, o subido real de cada tamanho = Σ (grade − margem)
    // dos lotes subidos, não recebidos e não desconsiderados (lote a lote, como a
    // subida arredonda). Sem os lotes, cai na grade agregada menos a margem.
    const lotesSubidos = (p.lotesAChegar ?? []).filter((l) => l.subiuNoSite && !l.recebido && !l.desvinculado);
    const porLote: Record<string, number> = {};
    for (const l of lotesSubidos) {
      if (desconsiderados.has(l.loteId)) continue;
      for (const [t, n] of Object.entries(l.porTamanho)) {
        const k = t.trim().toUpperCase();
        porLote[k] = (porLote[k] ?? 0) + subiuComMargem(n);
      }
    }
    for (const v of p.variantes) {
      const k = v.tamanho.trim().toUpperCase();
      const doServidor = v.subido ?? 0;
      const subido =
        Array.isArray(p.lotesAChegar) ? Math.min(doServidor, porLote[k] ?? 0) : subiuComMargem(doServidor);
      if (subido <= 0) continue;
      const siteAgora = Math.max(0, v.estoque ?? 0);
      const remover = Math.max(0, subido - siteAgora);
      if (remover <= 0) continue;
      const b = bombada.get(v.id) ?? null;
      itens.push({
        produto: p.nome.trim(),
        tamanho: v.tamanho,
        imagemUrl: p.imagemUrl ?? null,
        termo: termoDoItem(p.nome, v.tamanho),
        diaBombada: b?.dia ?? null,
        estoqueDia0: b ? b.anterior : null,
        subiuNaBombada: b ? b.diff : null,
        aindaNaoRecebido: subido,
        siteAgora,
        remover,
      });
    }
  }
  itens.sort((a, b) => b.remover - a.remover || a.produto.localeCompare(b.produto) || compararTamanhos(a.tamanho, b.tamanho));
  const produtos: ProdutoBlack[] = [];
  for (const p of estoque.produtos) {
    const lotes = (p.lotesAChegar ?? [])
      .filter((l) => l.subiuNoSite && !l.recebido && !l.desvinculado)
      .map((l) => ({
        loteId: l.loteId,
        desconsiderado: desconsiderados.has(l.loteId),
        codigo: l.codigo,
        status: l.status,
        oficina: l.oficina,
        porTamanho: l.porTamanho,
        total: l.total,
        subiuEm: l.subiuNoSite!.em,
        parado: !!l.pipelineParado,
      }))
      .sort((a, b) => a.codigo.localeCompare(b.codigo, "pt-BR", { numeric: true }));
    if (lotes.length === 0) continue;
    const nome = p.nome.trim();
    const meus = itens.filter((i) => i.produto === nome);
    produtos.push({
      produto: nome,
      categoria: p.categoria?.nome?.trim() || "Outros",
      imagemUrl: p.imagemUrl ?? null,
      remover: meus.reduce((s, i) => s + i.remover, 0),
      removerPorTamanho: Object.fromEntries(meus.map((i) => [i.tamanho, i.remover])),
      lotes,
    });
  }
  produtos.sort((a, b) => b.remover - a.remover || a.produto.localeCompare(b.produto));
  return { itens, produtos, totalRemover: itens.reduce((s, i) => s + i.remover, 0), lidoEm: estoque.lidoEm };
}

export function termoDoItem(produto: string, tamanho: string): string {
  return `${produto.trim()} - ${tamanho.trim()}`;
}

/**
 * Itens do BLACK que valem pra esta fila. Puros: só o tamanho da fila (pedido
 * puro só tem peça desse tamanho, e um termo "… - G" casaria o "… - GG" por
 * ILIKE). Mistos: todos os tamanhos, maiores primeiro.
 */
export function itensDaFila(r: ResumoBlack, mode: "normal" | "total", sizes: string[]): ItemBlack[] {
  if (mode === "total") return r.itens;
  const alvo = new Set(sizes.map((s) => s.trim().toUpperCase()));
  return r.itens.filter((i) => alvo.has(i.tamanho.trim().toUpperCase()));
}

/** Tamanhos das filas de puros (os tiles da tela "Escolha a fila"). */
export const TAMANHOS_PUROS = ["P", "M", "G", "GG", "XG"] as const;

type Contagem = { sizes: Record<string, number>; mixed: number; mixedBySize: Record<string, number> };

/**
 * Contagem das filas COM o BLACK: puros, uma consulta por tamanho com só os
 * itens daquele tamanho (senão "… - G" casaria o "… - GG" e passaria do teto
 * de 100 termos); mistos, uma consulta com todos (maiores primeiro, no teto).
 * `base` é a contagem sem BLACK (tamanhos fora das 5 filas vêm dela).
 */
export async function contarComBlack(
  base: Contagem,
  r: ResumoBlack,
  locais: string[] | undefined,
  consultar: (excludeProducts: string[]) => Promise<Contagem>,
): Promise<Contagem & { escondidos: number }> {
  const sizes = { ...base.sizes };
  for (const t of TAMANHOS_PUROS) {
    const itens = itensDaFila(r, "normal", [t]);
    if (itens.length === 0) continue;
    const c = await consultar(excluirComBlack(locais, itens).termos);
    sizes[t] = c.sizes[t] ?? 0;
  }
  let mixedBySize = base.mixedBySize;
  if (r.itens.length > 0) {
    const c = await consultar(excluirComBlack(locais, r.itens).termos);
    mixedBySize = c.mixedBySize;
  }
  const soma = (x: Record<string, number>) => Object.values(x).reduce((s, n) => s + n, 0);
  const mixed = soma(mixedBySize);
  const escondidos = soma(base.sizes) + base.mixed - (soma(sizes) + mixed);
  return { sizes, mixed, mixedBySize, escondidos };
}

/**
 * Soma os termos do BLACK ao Filtro Exclusão local sem passar do teto do
 * nexus: o local da operadora vem primeiro; o BLACK entra pelos de maior
 * `remover` até completar. Devolve também quantos ficaram de fora.
 */
export function excluirComBlack(
  locais: string[] | undefined,
  itens: ItemBlack[],
  max = MAX_TERMOS_NEXUS,
): { termos: string[]; foraDoTeto: number } {
  const vistos = new Set<string>();
  const termos: string[] = [];
  for (const t of locais ?? []) {
    const k = t.trim().toLowerCase();
    if (!k || vistos.has(k)) continue;
    vistos.add(k);
    termos.push(t);
  }
  let foraDoTeto = 0;
  for (const i of itens) {
    const k = i.termo.toLowerCase();
    if (vistos.has(k)) continue;
    if (termos.length >= max) {
      foraDoTeto++;
      continue;
    }
    vistos.add(k);
    termos.push(i.termo);
  }
  return { termos, foraDoTeto };
}
