// Cliente HTTP da separacao-api (nexus). Base URL configurável + bearer token.
//
// AUTENTICAÇÃO: a sessão do NEXUS (Cognito, pool staff) — quem logou é quem
// separa. O Bearer é o `id_token` (o access token do Cognito não carrega
// `email`, e a API usa o e-mail pra casar `usuarios`/papéis). O nexus valida o
// token nativamente e resolve as permissões pelo RBAC dele; o app só reflete o
// que a API responder.

import { getVersion } from "@tauri-apps/api/app";
import { caminhoAssinado, sha256Hex } from "./assinatura";
import { getBearer } from "./bearer";
import { apagarDispositivo, cabecalhosAssinados } from "./chaveDispositivo";
import { forceLogout, registrarMotivoDeSaida } from "./idleSession";
import { registrarDateDoServidor } from "./relogio";
import {
  bloquearSessaoRosto,
  getSessaoRostoSync,
  limparSessaoRosto,
  sessaoRostoBloqueada,
} from "./sessaoRosto";
import { bloquear } from "./updateGate";
import { marcarRostoDesligado } from "./rostoDesligado";

const DEFAULT_BASE = "http://localhost:3010";

/** Header combinado com o nexus (`DESKTOP_VERSAO_HEADER` em contracts). */
const VERSION_HEADER = "X-Berzerk-Client-Version";

export function apiBaseUrl(): string {
  return (import.meta.env.VITE_SEPARACAO_API_URL ?? DEFAULT_BASE).replace(/\/$/, "");
}

/**
 * Versão do binário, resolvida UMA vez e reaproveitada — `getVersion()` é IPC
 * pro Rust e roda em toda chamada da mesa se deixarmos.
 *
 * Fora do Tauri (vite dev no navegador) ela falha, e aí o header não vai. É o
 * comportamento certo: sem header o nexus entende "não é o desktop" e deixa
 * passar, então desenvolver no browser não fica atrás de uma trava que existe
 * pra máquina da mesa.
 */
let versaoPromise: Promise<string | null> | null = null;
function clientVersion(): Promise<string | null> {
  versaoPromise ??= getVersion().catch(() => null);
  return versaoPromise;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOpts = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | undefined>;
  signal?: AbortSignal;
  /**
   * Bearer avulso no lugar do da sessão (login por rosto: o id token Google do SUPERVISOR na liberação por
   * SSO, que não pode virar a sessão do app). Sempre assinado pelo dispositivo.
   */
  bearer?: string;
};

/**
 * Rotas que o Nexus exige ASSINADAS pelo dispositivo mesmo sem sessão por rosto (`DispositivoGuard`
 * sem `bzr_`). Com sessão por rosto TODA request é assinada.
 */
const ROTAS_ASSINADAS_SEM_SESSAO = new Set([
  "/auth/rosto/liveness",
  "/auth/rosto/identificar",
  "/auth/rosto/usuarios",
  "/auth/rosto/liberar",
  "/auth/rosto/liberar-sso",
]);

/** Com a sessão por rosto BLOQUEADA só estas passam (o servidor também só aceita estas). */
const ROTAS_COM_SESSAO_BLOQUEADA = new Set([
  "/auth/rosto/desbloquear",
  "/auth/rosto/sair",
  "/separacao/lote/devolver",
]);

/** `code` do corpo de erro do Nexus (cai em `error`, o campo dos erros antigos). */
export function codigoDoErro(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { code?: unknown; error?: unknown };
  if (typeof b.code === "string") return b.code;
  if (typeof b.error === "string") return b.error;
  return null;
}

export function motivoDoErro(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const m = (body as { motivo?: unknown }).motivo;
  return typeof m === "string" ? m : null;
}

/** O erro é "a sessão por rosto está bloqueada" (local ou do servidor): a tela fica quieta. */
export function ehSessaoBloqueada(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401 && codigoDoErro(err.body) === "sessao_rosto_bloqueada";
}

const MSG_RELOGIO = "O relógio deste computador está errado. Ajuste a data e a hora.";
const MSG_DESVINCULADA = "Esta bancada foi desvinculada. Peça um novo código ao administrador.";

export async function apiRequest<T>(path: string, opts: RequestOpts = {}): Promise<T> {
  return executar<T>(path, opts, false);
}

async function executar<T>(path: string, opts: RequestOpts, repetiuPorRelogio: boolean): Promise<T> {
  const url = new URL(apiBaseUrl() + path);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v != null) url.searchParams.set(k, v);
    }
  }
  const rota = path.split("?")[0] ?? path;

  // Rotas assinadas SEM sessão (liveness, identificar, usuarios, liberar, liberar-sso): só a assinatura do
  // dispositivo, NUNCA o Bearer `bzr_`, e nunca passam pelo bloqueio local — é por elas que o rosto desbloqueia
  // (a prova de vida do desbloqueio abre `/auth/rosto/liveness` com a sessão bloqueada).
  const semSessao = ROTAS_ASSINADAS_SEM_SESSAO.has(rota);

  // Ausência: a sessão por rosto está BLOQUEADA, então nada vai pra rede (o servidor responderia 401 igual).
  // Polling e GETs de fundo falham aqui em silêncio — quem chama trata como erro comum e a tela, que está
  // coberta pelo overlay, volta ao normal no desbloqueio.
  if (sessaoRostoBloqueada() && !semSessao && !opts.bearer && !ROTAS_COM_SESSAO_BLOQUEADA.has(rota)) {
    throw new ApiError(401, "Sessão bloqueada por ausência.", { code: "sessao_rosto_bloqueada", local: true });
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  const bearer = opts.bearer
    ? { tipo: "google" as const, token: opts.bearer }
    : semSessao
      ? null
      : await getBearer();
  if (bearer) headers.Authorization = `Bearer ${bearer.token}`;
  const corpo = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  if (corpo !== undefined) headers["Content-Type"] = "application/json";
  // Em TODA chamada, não só nas operacionais: é o que permite ao nexus mover a
  // fronteira da trava sem depender de uma versão nova do app.
  const versao = await clientVersion();
  if (versao) headers[VERSION_HEADER] = versao;

  // Login por rosto: com sessão `bzr_` (ou numa rota assinada sem sessão) a request leva a assinatura do
  // dispositivo. Com sessão Google e fora dessas rotas, nada muda.
  const usaRosto = bearer?.tipo === "rosto";
  const assinar = usaRosto || semSessao;
  if (assinar) {
    Object.assign(
      headers,
      await cabecalhosAssinados({
        metodo: opts.method ?? "GET",
        caminho: caminhoAssinado(url),
        corpoSha256Hex: corpo !== undefined ? await sha256Hex(corpo) : "",
      }),
    );
  }

  const res = await fetch(url.toString(), {
    method: opts.method ?? "GET",
    headers,
    body: corpo,
    signal: opts.signal,
  });
  // Mantém o relógio do servidor (a assinatura só vale ±120 s). Sem o header (CORS ainda não expõe) é no-op.
  const dateAtualizado = registrarDateDoServidor(res.headers.get("date"));

  const text = await res.text();
  const data = text ? safeJson(text) : null;
  // 204 (o log de ações da etiquetagem) volta sem corpo — `data` fica null e o
  // caller que tipou `void` não vê diferença.
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    if (data && typeof data === "object" && "message" in data) {
      msg = String((data as { message: unknown }).message);
    }
    const codigo = codigoDoErro(data);
    if (assinar) {
      const falha = await tratarFalhaDeRosto(res.status, codigo, motivoDoErro(data), {
        usaRosto,
        tokenUsado: bearer?.token ?? null,
      });
      if (falha === "relogio") {
        // Relógio: o `date` desta resposta acabou de recalcular o deslocamento — repete UMA vez.
        if (dateAtualizado && !repetiuPorRelogio) return executar<T>(path, opts, true);
        throw new ApiError(res.status, MSG_RELOGIO, data);
      }
      if (falha === "desvinculada") throw new ApiError(res.status, MSG_DESVINCULADA, data);
    }
    // Backstop do nexus: sessão encerrada do lado de lá (inatividade/admin).
    // SÓ com código explícito — um 401 avulso (refresh do token em voo,
    // introspecção GoTrue falhando) não pode derrubar a operadora.
    if (res.status === 401 && isSessionExpired(data)) {
      void forceLogout({ kind: "server", message: msg });
    }
    // 426 Upgrade Required: este app está abaixo da versão mínima que o nexus
    // exige. Vale de QUALQUER chamada — a operadora pode estar no meio de uma
    // bipada quando o admin sobe a mínima —, e o bloqueio é a única saída.
    if (res.status === 426 && isAppDesatualizado(data)) {
      const corpo = data as { versaoMinima?: unknown; versaoAtual?: unknown; mensagem?: unknown };
      void bloquear({
        kind: "servidor",
        versaoMinima: typeof corpo.versaoMinima === "string" ? corpo.versaoMinima : "?",
        versaoAtual: typeof corpo.versaoAtual === "string" ? corpo.versaoAtual : null,
        mensagem: typeof corpo.mensagem === "string" ? corpo.mensagem : msg,
      });
    }
    throw new ApiError(res.status, msg, data);
  }
  return data as T;
}

/**
 * Efeitos globais das falhas do login por rosto. Devolve o que a chamada precisa saber:
 * - `relogio`: 401 `dispositivo_nao_autorizado` por relógio fora da janela;
 * - `desvinculada`: o dispositivo foi revogado/é desconhecido — chave e sessão locais apagadas;
 * - `null`: nada de especial (o erro segue como erro normal).
 */
async function tratarFalhaDeRosto(
  status: number,
  codigo: string | null,
  motivo: string | null,
  ctx: { usaRosto: boolean; tokenUsado: string | null },
): Promise<"relogio" | "desvinculada" | null> {
  // A trava do servidor está desligada: o app volta a oferecer só o Google nesta execução.
  if (status === 409 && codigo === "auth_rosto_desligado") {
    marcarRostoDesligado();
    // A trava é kill-switch no servidor: com sessão por rosto (ativa ou bloqueada) ela já não vale mais.
    // Limpa e vai pro Login, sem abrir outra prova de vida.
    if (getSessaoRostoSync()) {
      limparSessaoRosto();
      registrarMotivoDeSaida({ kind: "aviso", message: "Login por rosto ainda não está ligado." });
    }
    return null;
  }
  if (status !== 401 && status !== 403) return null;
  // Só mexe na sessão se ela ainda é a MESMA que fez a request (uma resposta atrasada não derruba a nova).
  const mesmaSessao = ctx.usaRosto && getSessaoRostoSync()?.token === ctx.tokenUsado;
  if (status === 401 && codigo === "sessao_rosto_invalida" && mesmaSessao) {
    limparSessaoRosto();
    registrarMotivoDeSaida({ kind: "aviso", message: "Sua sessão por rosto terminou. Entre de novo." });
    return null;
  }
  if (status === 401 && codigo === "sessao_rosto_bloqueada" && mesmaSessao) {
    bloquearSessaoRosto();
    return null;
  }
  if (status === 401 && codigo === "dispositivo_nao_autorizado") {
    if (motivo === "relogio") return "relogio";
    if (motivo === "revogado" || motivo === "desconhecido") {
      limparSessaoRosto();
      await apagarDispositivo();
      registrarMotivoDeSaida({ kind: "aviso", message: MSG_DESVINCULADA });
      return "desvinculada";
    }
  }
  return null;
}

function isAppDesatualizado(body: unknown): boolean {
  return (
    !!body &&
    typeof body === "object" &&
    "error" in body &&
    (body as { error: unknown }).error === "app_desatualizado"
  );
}

function isSessionExpired(body: unknown): boolean {
  return (
    !!body &&
    typeof body === "object" &&
    "error" in body &&
    (body as { error: unknown }).error === "SESSION_EXPIRED"
  );
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
