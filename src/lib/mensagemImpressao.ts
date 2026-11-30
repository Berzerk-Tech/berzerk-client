// Texto do "enviado pra impressora" da separação. Sem impressora de etiqueta
// escolhida em Configurações o job vai pra impressora padrão do Windows e, em
// estação sem ela, nada sai: nesse caso a mensagem vira aviso (30/11).

export const AVISO_SEM_IMPRESSORA =
  "Esta estação não tem impressora escolhida: a folha foi pra impressora padrão do Windows. Se não saiu, escolha a impressora em Configurações e reimprima em Listas impressas.";

/** `sujeito` ex.: "Enviado", "Folha enviada". Com impressora: "<sujeito> pra <nome>"; sem: o aviso (frase completa, com ponto final). */
export function mensagemDeImpressao(printer: string | null | undefined, sujeito = "Enviado"): string {
  const nome = (printer ?? "").trim();
  return nome ? `${sujeito} pra ${nome}` : AVISO_SEM_IMPRESSORA;
}

export function temImpressora(printer: string | null | undefined): boolean {
  return !!(printer ?? "").trim();
}
