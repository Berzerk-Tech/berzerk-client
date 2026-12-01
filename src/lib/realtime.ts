// WebSocket do nexus (API Gateway WS): o backend EMPURRA eventos quando algo
// muda — `queue.changed` (fila de separação: tiny-sync, claim, complete,
// release) e `print-jobs.changed` (jobs de etiqueta RFID criados/concluídos/
// cancelados/falhos). O handshake valida o mesmo token da API (id token do
// Cognito via query param `?token=`, ver ws-handlers do nexus).
//
// WS é gatilho, não fonte de verdade: quem assina refaz o fetch ao receber o
// evento e mantém um polling lento de fallback — se o WS cair, nada quebra.

import { getBearer } from "./bearer";
import { parametrosAssinadosDoWs } from "./chaveDispositivo";
import { onSessaoRostoChange, sessaoRostoBloqueada } from "./sessaoRosto";

/** Eventos que o servidor empurra. Discriminados por `type`. */
export type EventoRealtime = "queue.changed" | "print-jobs.changed" | "exclusoes-globais.changed";

const WS_URL = (import.meta.env.VITE_SEPARACAO_WS_URL ?? "").replace(/\/$/, "");

const INITIAL_RETRY_MS = 3_000;
const MAX_RETRY_MS = 60_000;

/**
 * Como conectar o `$connect`. Google: `?token=<id_token>`, como sempre. Sessão por rosto: o token `bzr_…` vai
 * pelo SUBPROTOCOLO (`Sec-WebSocket-Protocol: bearer, <token>`, que o Nexus aceita e ecoa) — fora da URL, então
 * fora do access log do API Gateway — e só `dispositivo`, `ts` e `assinatura` vão na query (o webview não manda
 * header no WebSocket; a mensagem assinada é `WS\n$connect\n<ts>\n`). Assinada a CADA conexão, reconexão
 * incluída. Sem sessão: URL pura.
 */
export async function montarConexaoDoWs(base: string): Promise<{ url: string; protocolos?: string[] }> {
  const bearer = await getBearer();
  if (!bearer) return { url: base };
  if (bearer.tipo === "google") return { url: `${base}?${new URLSearchParams({ token: bearer.token })}` };
  const a = await parametrosAssinadosDoWs();
  const params = new URLSearchParams({ dispositivo: a.dispositivo, ts: a.ts, assinatura: a.assinatura });
  return { url: `${base}?${params}`, protocolos: ["bearer", bearer.token] };
}

/**
 * Assina UM evento do servidor. `onChange` também dispara ao (re)conectar —
 * ressincroniza o que se perdeu enquanto estava offline. Devolve o unsubscribe.
 *
 * `onStatus` (opcional) reporta o estado da conexão para a UI mostrar o
 * indicador "tempo real" — a Etiquetagem tinha isso com o Realtime do Supabase
 * e a operadora usa o pontinho para saber se pode confiar na tela.
 */
export function subscribeEvento(
  evento: EventoRealtime,
  onChange: () => void,
  onStatus?: (status: "connecting" | "connected" | "disconnected") => void,
): () => void {
  return subscribeEventos([evento], () => onChange(), onStatus);
}

/**
 * Assina VÁRIOS eventos numa conexão só — cada `subscribeEvento` abre um
 * WebSocket próprio, e a Separação precisava de dois (fila + exclusão do
 * galpão). `onEvento("open")` dispara ao (re)conectar, como o `onChange` do
 * assinante único; depois vem o `type` de cada mensagem assinada.
 */
export function subscribeEventos(
  eventos: readonly EventoRealtime[],
  onEvento: (tipo: EventoRealtime | "open") => void,
  onStatus?: (status: "connecting" | "connected" | "disconnected") => void,
): () => void {
  const assinados = new Set<string>(eventos);
  if (!WS_URL) {
    // Sem WS configurado a tela não fica mentindo que está em tempo real.
    onStatus?.("disconnected");
    return () => {};
  }

  let ws: WebSocket | null = null;
  let stopped = false;
  let retryMs = INITIAL_RETRY_MS;
  let timer: number | undefined;
  /** Sessão por rosto bloqueada (ausência): sem socket e sem retry até desbloquear. */
  let pausado = false;

  const schedule = () => {
    if (stopped || pausado) return;
    onStatus?.("disconnected");
    timer = window.setTimeout(() => void connect(), retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  };

  const connect = async () => {
    if (stopped) return;
    if (sessaoRostoBloqueada()) {
      // O servidor recusaria o `$connect`: não fica reconectando em loop. Volta quando desbloquear.
      pausado = true;
      onStatus?.("disconnected");
      return;
    }
    onStatus?.("connecting");
    let alvo: { url: string; protocolos?: string[] } = { url: WS_URL };
    try {
      alvo = await montarConexaoDoWs(WS_URL);
    } catch {
      /* sem sessão/assinatura: tenta mesmo assim; o connect leva 401 e cai no retry */
    }
    // Re-checa DEPOIS do await: se o unsubscribe rodou enquanto buscávamos o
    // token, criar o socket aqui vazaria uma conexão viva pra sempre (o
    // ws?.close() do unsubscribe já passou e não alcança este socket).
    if (stopped) return;
    if (sessaoRostoBloqueada()) {
      pausado = true;
      onStatus?.("disconnected");
      return;
    }

    try {
      ws = alvo.protocolos ? new WebSocket(alvo.url, alvo.protocolos) : new WebSocket(alvo.url);
    } catch {
      schedule();
      return;
    }
    ws.onopen = () => {
      retryMs = INITIAL_RETRY_MS;
      onStatus?.("connected");
      onEvento("open");
    };
    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data as string) as { type?: string };
        // Uma conexão só recebe TODOS os eventos (o broadcast do nexus não tem
        // rooms) — cada assinante filtra pelo `type` que lhe interessa.
        if (data.type && assinados.has(data.type)) onEvento(data.type as EventoRealtime);
      } catch {
        /* mensagem não-JSON: ignora, o fallback lento cobre */
      }
    };
    ws.onclose = () => schedule();
  };

  // Ausência: derruba o socket e para de tentar; ao desbloquear, reconecta na hora (com assinatura nova).
  const pararSessao = onSessaoRostoChange((e) => {
    if (stopped) return;
    if (e.estado === "bloqueada") {
      pausado = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (ws) {
        ws.onclose = null;
        ws.close();
        ws = null;
      }
      onStatus?.("disconnected");
    } else if (pausado) {
      pausado = false;
      retryMs = INITIAL_RETRY_MS;
      void connect();
    }
  });

  void connect();

  return () => {
    stopped = true;
    pararSessao();
    if (timer) clearTimeout(timer);
    ws?.close();
  };
}

/** Atalho histórico: a fila de separação. */
export function subscribeQueueChanged(onChange: () => void): () => void {
  return subscribeEvento("queue.changed", onChange);
}

/**
 * Jobs de etiquetagem. Substitui o Realtime do Supabase que a Etiquetagem
 * assinava (`postgres_changes` em `rfid_print_jobs`, canal
 * `rfid-print-jobs-queue`).
 */
export function subscribePrintJobsChanged(
  onChange: () => void,
  onStatus?: (status: "connecting" | "connected" | "disconnected") => void,
): () => void {
  return subscribeEvento("print-jobs.changed", onChange, onStatus);
}

