// Qual pedido vem pra mesa depois que um SAIU (concluído ou devolvido).
//
// A mesa segue em frente: o que a operadora DEIXOU PRA TRÁS de propósito
// (clicou num pedido mais abaixo na lista) não volta a cada conclusão. Só que a
// lista muda o tempo todo — o servidor repõe o lote, e quando outra operadora
// entra ou sai da mesma fila chegam pedidos MAIS ANTIGOS, que entram no topo ou
// no meio. Até a 0.10.13 a escolha percorria a sequência antiga a partir do
// pedido concluído, então tudo que estivesse acima dele era pulado, inclusive
// pedido que tinha acabado de chegar: a lista mostrava 01 e 02 parados e a mesa
// abria o 03 (08/12, M Puro: 1179201 e 1179208 chegaram no topo às 10:01 e a
// mesa foi direto pro 1179291).
//
// Regra: "deixado pra trás" é só o que estava ACIMA do pedido no momento em que
// ela CLICOU nele. O próximo é o primeiro da lista nova que não foi deixado pra
// trás; pedido que chegou depois do clique nunca foi deixado, então entra na
// vez pela posição dele. Quando só sobram os deixados, a mesa volta pro começo.

/** Ids acima de `alvo` na lista visível: o que ela pula ao clicar nele. */
export function deixadosAoClicar(sequencia: readonly string[], alvo: string): Set<string> {
  const i = sequencia.indexOf(alvo);
  return new Set(i > 0 ? sequencia.slice(0, i) : []);
}

/**
 * @param deixadosPraTras ids que ela pulou de propósito (ver `deixadosAoClicar`)
 * @param saiu id do pedido que acabou de sair da mesa
 * @param visiveisAgora lista visível nova, já na ordem da mesa
 * @returns o próximo e `voltou` = só sobravam os deixados (a marca deve ser zerada)
 */
export function proximoDepoisDe<T extends { id: string }>(
  deixadosPraTras: ReadonlySet<string>,
  saiu: string,
  visiveisAgora: readonly T[],
): { pedido: T | null; voltou: boolean } {
  const candidatos = visiveisAgora.filter((o) => o.id !== saiu);
  if (candidatos.length === 0) return { pedido: null, voltou: true };
  const adiante = candidatos.find((o) => !deixadosPraTras.has(o.id));
  return adiante ? { pedido: adiante, voltou: false } : { pedido: candidatos[0], voltou: true };
}
