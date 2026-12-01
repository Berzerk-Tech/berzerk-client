// Relógio do servidor: a API só aceita assinatura com ±120 s de diferença, e PC de bancada com a hora
// errada é comum. O `date` das respostas (quando o CORS o expõe ao webview) mantém um deslocamento
// servidor − local; sem o header, o deslocamento fica 0 e nada quebra.

import { deslocamentoDoDate } from "./assinatura";

let deslocamentoMs = 0;

/** Agora, na hora do servidor (ms). É o `ts` assinado. */
export function agoraDoServidor(): number {
  return Date.now() + deslocamentoMs;
}

/**
 * Atualiza o deslocamento pelo header `date` da resposta. Devolve `true` se o header veio e foi aplicado
 * (quem repete uma request por causa do relógio só repete se isso mudou alguma coisa).
 */
export function registrarDateDoServidor(dateHeader: string | null | undefined): boolean {
  const novo = deslocamentoDoDate(dateHeader, Date.now());
  if (novo === null) return false;
  deslocamentoMs = novo;
  return true;
}

export function deslocamentoAtualMs(): number {
  return deslocamentoMs;
}

/** Só pra testes. */
export function __zerarRelogio(): void {
  deslocamentoMs = 0;
}
