// Qual pedido vem pra mesa depois que um SAIU (concluído ou devolvido).
//
// A mesa segue em frente a partir do pedido que saiu: o que a operadora deixou
// pra trás de propósito (clicou num pedido mais abaixo) não volta a cada
// conclusão. Só que a lista muda entre uma conclusão e outra — o servidor repõe
// o lote, e quando outra operadora entra ou sai da mesma fila chegam pedidos
// MAIS ANTIGOS, que entram no topo ou no meio da lista. Até a 0.10.13 a escolha
// percorria a sequência ANTIGA, então esses pedidos novos nunca eram a vez: a
// lista mostrava 01 e 02 parados e a mesa abria o 03 (08/12, M Puro: 1179201 e
// 1179208 chegaram no topo e a mesa foi direto pro 1179291).
//
// Regra: percorre a lista NOVA, na ordem em que ela aparece, e pula só o que
// estava ANTES do pedido que saiu na lista antiga. Pedido que acabou de chegar
// nunca foi deixado pra trás, então entra na vez pela posição dele.

/**
 * @param sequenciaAntes ids da lista visível ANTES de o lote ser recarregado
 * @param saiu id do pedido que acabou de sair da mesa
 * @param visiveisAgora lista visível nova, já na ordem da mesa
 */
export function proximoDepoisDe<T extends { id: string }>(
  sequenciaAntes: readonly string[],
  saiu: string,
  visiveisAgora: readonly T[],
): T | null {
  const candidatos = visiveisAgora.filter((o) => o.id !== saiu);
  if (candidatos.length === 0) return null;
  const i = sequenciaAntes.indexOf(saiu);
  if (i <= 0) return candidatos[0];
  const deixadosPraTras = new Set(sequenciaAntes.slice(0, i));
  return candidatos.find((o) => !deixadosPraTras.has(o.id)) ?? candidatos[0];
}
