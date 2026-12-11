// Próximo pedido da mesa quando a operadora tem uma BUSCA ativa na sidebar.
//
// 10/12 (vídeo do CD): ela filtrou "mojo" (2 pedidos), concluiu o primeiro e a
// mesa abriu um pedido de OUTRA estampa enquanto o segundo "mojo" seguia na
// lista filtrada. O termo era estado local da sidebar e o "próximo" nunca o via.
//
// Regra: depois de uma ação EXPLÍCITA que tira o pedido da mesa (concluir,
// pular, soltar), com termo não vazio o próximo é o primeiro pedido do lote que
// casa com a busca. Se nenhum casa mais, quem chama limpa a busca e segue a
// regra de sempre. Digitar na busca ou refresh de fundo NÃO passam por aqui
// (pedido fixo, `pedidoFixo.ts`).
import { proximoDepoisDe } from "./proximoDaMesa";

type PedidoBuscavel = {
  id: string;
  numero?: string | null;
  clienteNome?: string | null;
  items: ReadonlyArray<{ nome?: string | null; ean?: string | null; sku?: string | null }>;
};

/** Termo como a sidebar o normaliza (trim + minúsculo). */
export function normalizarTermo(busca: string): string {
  return busca.trim().toLowerCase();
}

/** Casa o termo (já normalizado) com número, cliente ou item (nome/EAN/SKU) do pedido. */
export function casaBusca(o: PedidoBuscavel, termo: string): boolean {
  if ((o.numero ?? "").toLowerCase().includes(termo)) return true;
  if ((o.clienteNome ?? "").toLowerCase().includes(termo)) return true;
  return o.items.some(
    (it) =>
      (it.nome ?? "").toLowerCase().includes(termo) ||
      (it.ean ?? "").toLowerCase().includes(termo) ||
      (it.sku ?? "").toLowerCase().includes(termo),
  );
}

/**
 * @param termo termo já normalizado (vazio = sem busca)
 * @param lote candidatos JÁ na ordem da mesa (`ordenarLote`: lista mais antiga, folha, entrega em
 *   mãos na frente, pulados no fim) e já elegíveis (filtros efetivos, chip de lista): quem chama monta
 * @param saiu id do pedido que acabou de sair da mesa (nunca é devolvido)
 * @param deixados ids que ela pulou ao clicar (ver `deixadosAoClicar`)
 * @returns `ativa` = há termo; `pedido` = próximo que casa; `esgotou` = há termo e nada casa mais
 */
export function proximoPelaBusca<T extends PedidoBuscavel>(args: {
  termo: string;
  lote: readonly T[];
  saiu: string;
  deixados?: ReadonlySet<string>;
}): { ativa: boolean; pedido: T | null; esgotou: boolean } {
  const { termo, lote, saiu } = args;
  if (termo.length === 0) return { ativa: false, pedido: null, esgotou: false };
  const casam = lote.filter((o) => o.id !== saiu && casaBusca(o, termo));
  if (casam.length === 0) return { ativa: true, pedido: null, esgotou: true };
  const { pedido } = proximoDepoisDe(args.deixados ?? new Set<string>(), saiu, casam);
  return { ativa: true, pedido, esgotou: false };
}

export function avisoBuscaEsgotada(busca: string): string {
  return `Acabaram os pedidos de "${busca.trim()}" no seu lote.`;
}
