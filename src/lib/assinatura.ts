// Funções PURAS do login por rosto: mensagem assinada pelo aparelho, hash do corpo, código de pareamento
// e relógio. O contrato é o do Nexus (`packages/contracts/src/auth-rosto.ts`, `docs/auth-rosto.md`): a
// mudança de um byte aqui quebra a assinatura de TODA request, então os testes travam o formato.

/** Headers de assinatura do dispositivo (CORS: o API Gateway libera exatamente estes três). */
export const DISPOSITIVO_HEADER = "x-berzerk-dispositivo";
export const DISPOSITIVO_TS_HEADER = "x-berzerk-dispositivo-ts";
export const DISPOSITIVO_ASSINATURA_HEADER = "x-berzerk-dispositivo-assinatura";

/** Prefixo do token da sessão por rosto. */
export const SESSAO_ROSTO_PREFIXO = "bzr_";

/**
 * Mensagem que o aparelho assina: `"<METODO>\n<path com /api + ?query>\n<ts>\n<sha256 hex do corpo cru>"`.
 * Sem corpo, o último campo é a string VAZIA (não o sha256 de ""). No WebSocket: método `WS`, caminho
 * `$connect`, corpo vazio.
 */
export function mensagemParaAssinatura(input: {
  metodo: string;
  caminho: string;
  ts: number | string;
  corpoSha256Hex: string;
}): string {
  return `${input.metodo.toUpperCase()}\n${input.caminho}\n${input.ts}\n${input.corpoSha256Hex}`;
}

/** sha256 hex dos bytes UTF-8 de `texto` (Web Crypto). */
export async function sha256Hex(texto: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `pathname + search` da URL final — exatamente o que o servidor vê como `originalUrl`. */
export function caminhoAssinado(url: URL): string {
  return url.pathname + url.search;
}

// ── Código de pareamento ─────────────────────────────────────────────────────

/** Alfabeto do Nexus (sem 0/O/1/I) e tamanho do código. */
export const ALFABETO_PAREAMENTO = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const TAMANHO_CODIGO_PAREAMENTO = 8;

/** Aceita colar com espaço/hífen/minúsculas: maiúsculas, só letras e dígitos. */
export function normalizarCodigoPareamento(bruto: string): string {
  return bruto.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function codigoPareamentoValido(codigo: string): boolean {
  return (
    codigo.length === TAMANHO_CODIGO_PAREAMENTO &&
    [...codigo].every((c) => ALFABETO_PAREAMENTO.includes(c))
  );
}

// ── Relógio ──────────────────────────────────────────────────────────────────

/** Deslocamento (servidor − local) em ms a partir do header `date` de uma resposta; `null` se não vier/inválido. */
export function deslocamentoDoDate(dateHeader: string | null | undefined, agoraLocalMs: number): number | null {
  if (!dateHeader) return null;
  const servidor = Date.parse(dateHeader);
  return Number.isFinite(servidor) ? servidor - agoraLocalMs : null;
}
