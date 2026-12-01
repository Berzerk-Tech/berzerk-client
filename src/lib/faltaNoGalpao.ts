// Peça em falta no galpão: a regra de casamento entre um item de pedido e a
// lista de exclusões do galpão, num lugar só. A mesa, a aba Mistos, a folha
// impressa e o Picking Geral usam estas funções, nunca comparam por conta.
//
// Casa como o servidor: o NOME do item contém o texto do termo (sem caixa) E,
// quando o termo tem tamanho, o tamanho canônico do item é o mesmo. Termo
// antigo gravado com o tamanho no texto ("Oversized - Zeus - G", sem o campo
// `tamanho`) vale como o tamanho do sufixo, senão "G" casaria com "GG".

import type { ExclusaoGlobal } from "../services/exclusoesGlobais";
import type { Order, OrderItem } from "../services/orders";
import { canonicalizeTamanho, itemSize } from "./itemParecido";
import { produtoDe, type PedidoMisto } from "./mistos";

type ItemMinimo = Pick<OrderItem, "nome" | "tamanho"> & Partial<OrderItem>;

type Efetivo = { texto: string; tamanho: string | null };
// O efetivo de um termo não muda enquanto o objeto é o mesmo: sem este cache o casamento refazia regex por
// item × termo (1.000 pedidos × 70 termos travavam a mesa ~100 ms por passada, várias por atualização).
const efetivos = new WeakMap<ExclusaoGlobal, Efetivo>();

/** Tamanho e texto efetivos do termo (o texto sem sufixo de tamanho só quando o campo `tamanho` manda). */
function termoEfetivo(t: ExclusaoGlobal): Efetivo {
  let ef = efetivos.get(t);
  if (!ef) {
    ef = calcularEfetivo(t);
    efetivos.set(t, ef);
  }
  return ef;
}

function calcularEfetivo(t: ExclusaoGlobal): Efetivo {
  const texto = (t.produto || t.termo).trim().toLowerCase();
  const doCampo = canonicalizeTamanho(t.tamanho);
  if (doCampo) return { texto, tamanho: doCampo };
  // Sem campo: o sufixo do texto, se houver, é o tamanho.
  const base = produtoDe(t.produto || t.termo, null);
  if (base !== (t.produto || t.termo).trim()) {
    const sufixo = itemSize({ nome: t.produto || t.termo, tamanho: null } as OrderItem);
    if (sufixo) return { texto, tamanho: sufixo };
  }
  return { texto, tamanho: null };
}

/** O termo que põe este item em falta. Fábrica vence bancada. `null` = não está em falta. */
export function faltaDoItem(item: ItemMinimo, termos: ExclusaoGlobal[] | null | undefined): ExclusaoGlobal | null {
  if (!termos || termos.length === 0) return null;
  const nome = item.nome?.toLowerCase();
  if (!nome) return null;
  const tam = itemSize(item as OrderItem, { sufixoSemHifen: true });
  let achado: ExclusaoGlobal | null = null;
  for (const t of termos) {
    const ef = termoEfetivo(t);
    if (!ef.texto || !nome.includes(ef.texto)) continue;
    if (ef.tamanho && ef.tamanho !== tam) continue;
    if (t.nivel === "fabrica") return t;
    if (!achado) achado = t;
  }
  return achado;
}

/** Itens do pedido que estão em falta, com o termo de cada um. */
export function itensEmFalta(order: Pick<Order, "items">, termos: ExclusaoGlobal[] | null | undefined): { item: OrderItem; termo: ExclusaoGlobal }[] {
  if (!termos || termos.length === 0) return [];
  const out: { item: OrderItem; termo: ExclusaoGlobal }[] = [];
  for (const item of order.items) {
    const termo = faltaDoItem(item, termos);
    if (termo) out.push({ item, termo });
  }
  return out;
}

export function pedidoTemFalta(order: Pick<Order, "items">, termos: ExclusaoGlobal[] | null | undefined): boolean {
  if (!termos || termos.length === 0) return false;
  return order.items.some((it) => faltaDoItem(it, termos) !== null);
}

/** Texto curto "Thayna · 10:02" pro title do selo. */
export function quemQuandoFalta(t: ExclusaoGlobal, fmt: (iso: string) => string): string {
  const quem = t.criadoPor?.trim();
  const quando = t.criadoEm ? fmt(t.criadoEm) : "";
  return [quem, quando].filter(Boolean).join(" · ");
}

/** Ids dos pedidos do lote com peça em falta. */
export function idsComFalta(pedidos: Order[], termos: ExclusaoGlobal[] | null | undefined): string[] {
  return pedidos.filter((o) => pedidoTemFalta(o, termos)).map((o) => o.id);
}

/** Rótulo "Oversized - Zeus M" pro aviso: produto + tamanho do termo. */
export function rotuloDoTermo(t: ExclusaoGlobal): string {
  return t.tamanho ? `${t.produto} ${t.tamanho}` : t.produto;
}

/**
 * Pedidos com peça em falta vão pro fim da ordem de exibição (estável). Os
 * `protegidos` (pedido da mesa, já iniciados) ficam onde estão. Pedido com
 * lista impressa continua na lista: só vai pro fim DELA.
 */
export function faltaParaOFim(
  pedidos: Order[],
  termos: ExclusaoGlobal[] | null | undefined,
  protegidos: ReadonlySet<string>,
): Order[] {
  if (!termos || termos.length === 0) return pedidos;
  const emFalta = (o: Order) => !protegidos.has(o.id) && pedidoTemFalta(o, termos);
  if (!pedidos.some(emFalta)) return pedidos;
  const chave = (o: Order): string | null => (o.listaEm ? (o.listaId ?? o.listaEm) : null);
  const resto = pedidos.filter((o) => !emFalta(o));
  const faltas = pedidos.filter(emFalta);
  const porLista = new Map<string | null, Order[]>();
  for (const o of faltas) {
    const k = chave(o);
    porLista.set(k, [...(porLista.get(k) ?? []), o]);
  }
  const out = [...resto];
  for (const [k, grupo] of porLista) {
    if (k === null) {
      out.push(...grupo);
      continue;
    }
    let ultimo = -1;
    out.forEach((o, i) => {
      if (chave(o) === k) ultimo = i;
    });
    out.splice(ultimo < 0 ? out.length : ultimo + 1, 0, ...grupo);
  }
  return out;
}

/** Termos que entraram e que saíram entre duas listas do galpão (por `id`). */
export function diffTermos(
  antes: ExclusaoGlobal[],
  depois: ExclusaoGlobal[],
): { entraram: ExclusaoGlobal[]; sairam: ExclusaoGlobal[] } {
  const a = new Set(antes.map((t) => t.id));
  const d = new Set(depois.map((t) => t.id));
  return { entraram: depois.filter((t) => !a.has(t.id)), sairam: antes.filter((t) => !d.has(t.id)) };
}

/** Frase do aviso quando outra estação mexeu na lista. `null` = nada a avisar. */
export function avisoDeMudancaNoGalpao(
  antes: ExclusaoGlobal[],
  depois: ExclusaoGlobal[],
  lote: Order[],
): string | null {
  const { entraram, sairam } = diffTermos(antes, depois);
  const partes: string[] = [];
  if (entraram.length === 1) {
    const t = entraram[0];
    const n = lote.filter((o) => pedidoTemFalta(o, [t])).length;
    const quem = t.criadoPor?.trim() || "Outra estação";
    const acao = t.nivel === "fabrica" ? "marcou que acabou na fábrica:" : "marcou";
    const fim = t.nivel === "fabrica" ? "" : " em falta";
    partes.push(
      `${quem} ${acao} ${rotuloDoTermo(t)}${fim}.` +
        (n > 0 ? ` ${n} ${n === 1 ? "pedido seu tem" : "pedidos seus têm"} essa peça.` : ""),
    );
  } else if (entraram.length > 1) {
    const n = lote.filter((o) => pedidoTemFalta(o, entraram)).length;
    partes.push(
      `${entraram.length} peças entraram em falta.` +
        (n > 0 ? ` ${n} ${n === 1 ? "pedido seu tem" : "pedidos seus têm"} alguma.` : ""),
    );
  }
  if (sairam.length === 1) partes.push(`${rotuloDoTermo(sairam[0])} voltou.`);
  else if (sairam.length > 1) partes.push(`${sairam.length} peças voltaram.`);
  return partes.length > 0 ? partes.join(" ") : null;
}

/** O tamanho `tamanho` do produto `produto` (nome sem tamanho) está em falta? Pra grade do picking e dos mistos. */
export function tamanhoEmFalta(
  produto: string,
  tamanho: string,
  termos: ExclusaoGlobal[] | null | undefined,
): ExclusaoGlobal | null {
  return faltaDoItem({ nome: `${produto} - ${tamanho}`, tamanho }, termos);
}

/** Termo mínimo pra casar: o que a lista do galpão guarda e o que a tela ainda não salvou têm isto em comum. */
export type TermoDeFalta = { produto: string; tamanho: string | null };

/** Seleção da tela (ainda não salva) no formato que `faltaDoItem` casa. Guarde o resultado: o cache é por objeto. */
export function termosDaSelecao(sel: readonly TermoDeFalta[]): ExclusaoGlobal[] {
  return sel.map((x) => ({ id: "", termo: x.produto, produto: x.produto, tamanho: x.tamanho, criadoPor: null, criadoEm: null }));
}

/**
 * Tira da lista de mistos o pedido com alguma peça (do tamanho da fila ou de
 * fora) em falta no galpão, casando nome E tamanho como o servidor faz no
 * claim. O filtro por nome (`pedidosMistosNosFiltros`) só conhece exclusão de
 * todos os tamanhos; como toda marcação "Faltou" leva tamanho, sem isto a peça
 * excluída continuava na lista e o quadro prometia pedido que o servidor não
 * entrega (01/12).
 */
export function pedidosMistosSemFalta(pedidos: PedidoMisto[], termos: ExclusaoGlobal[] | null | undefined): PedidoMisto[] {
  if (!termos || termos.length === 0) return pedidos;
  return pedidos.filter((p) => ![...p.dele, ...p.fora].some((peca) => faltaDoItem(peca, termos)));
}
