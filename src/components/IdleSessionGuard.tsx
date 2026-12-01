// Vigia de inatividade — montado só com sessão ativa (ver App). Lê o timeout
// do nexus (`/separacao/me → sessaoInatividadeMinutos`), conta tecla/mouse/leitura RFID
// como atividade e, ao estourar:
// - sessão GOOGLE: derruba a sessão (logout + devolve o lote), como sempre;
// - sessão por ROSTO: só BLOQUEIA a tela (ausência). Nada é devolvido nem deslogado — a mesa continua como
//   estava e o rosto da pessoa (ou de outra, que troca de usuário) destrava. Sem timeout configurado
//   (ou API fora no boot) não faz nada — fail-open, igual ao gating da home.
//
// Sessão por rosto também manda um heartbeat (`POST /auth/rosto/atividade`) no máximo 1x por minuto, e só
// havendo atividade local desde o último: o servidor só conta escritas e heartbeat como presença, e o app
// só enxerga leitura RFID/teclado/mouse.
import { useEffect } from "react";
import { enviarAtividade } from "../lib/authRosto";
import { forceLogout, lastActivityAt, touchActivity } from "../lib/idleSession";
import { getSessaoRostoSync, bloquearSessaoRosto, getEstadoSessaoRosto, onSessaoRostoChange } from "../lib/sessaoRosto";
import { getMe } from "../services/orders";

/** Relê a config de vez em quando — admin mudou o tempo, vale sem relogar. */
const CONFIG_REFRESH_MS = 5 * 60_000;
/** Intervalo curto + comparação por timestamp: aguenta sleep/atraso de timer. */
const CHECK_MS = 5_000;
/** Heartbeat da sessão por rosto: no máximo 1 por minuto. */
export const HEARTBEAT_MS = 60_000;
const ACTIVITY_EVENTS: (keyof WindowEventMap)[] = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
];

/**
 * Limite de ausência em minutos (`null` = sem limite). `meMinutos`: o que o `/me` disse
 * (`undefined` = ainda não leu / API velha). Sessão por rosto cai no `inatividadeMinutos` dela quando o
 * `/me` não respondeu.
 */
export function limiteDeAusenciaMinutos(
  meMinutos: number | null | undefined,
  sessaoRostoMinutos: number | null | undefined,
): number | null {
  const m = meMinutos !== undefined ? meMinutos : (sessaoRostoMinutos ?? null);
  return typeof m === "number" && m > 0 ? m : null;
}

export function IdleSessionGuard() {
  useEffect(() => {
    let alive = true;
    let meMinutos: number | null | undefined;
    let ultimoHeartbeat = Date.now();

    const loadConfig = () =>
      getMe()
        .then((me) => {
          if (!alive) return;
          const min = me.sessaoInatividadeMinutos;
          meMinutos = typeof min === "number" ? min : min === null ? null : undefined;
        })
        .catch(() => {
          /* API indisponível (ou sessão bloqueada): mantém o último valor conhecido */
        });

    // Login conta como atividade — senão um lastActivity velho derrubava na hora.
    touchActivity();
    void loadConfig();
    const cfgTimer = setInterval(loadConfig, CONFIG_REFRESH_MS);
    // Outra pessoa assumiu a sessão (ou ela voltou a ativa): o limite é por papel, então relê o `/me`.
    let tokenVisto = getSessaoRostoSync()?.token;
    const pararSessao = onSessaoRostoChange((e) => {
      const t = getSessaoRostoSync()?.token;
      if (t !== tokenVisto) {
        tokenVisto = t;
        meMinutos = undefined;
      }
      if (e.estado === "ativa") void loadConfig();
    });

    const onActivity = () => {
      // Tela bloqueada: pointer/teclado no overlay não é presença de quem estava logado.
      if (getEstadoSessaoRosto().estado === "bloqueada") return;
      touchActivity();
    };
    for (const ev of ACTIVITY_EVENTS)
      window.addEventListener(ev, onActivity, { capture: true, passive: true });

    const check = setInterval(() => {
      const rosto = getEstadoSessaoRosto();
      if (rosto.estado === "bloqueada") return;
      const limite = limiteDeAusenciaMinutos(
        meMinutos,
        rosto.estado === "ativa" ? rosto.dados.inatividadeMinutos : undefined,
      );
      const agora = Date.now();

      if (
        rosto.estado === "ativa" &&
        lastActivityAt() > ultimoHeartbeat &&
        agora - ultimoHeartbeat >= HEARTBEAT_MS
      ) {
        ultimoHeartbeat = agora;
        void enviarAtividade().catch(() => {
          /* silencioso: o próximo ciclo tenta de novo; o 401 de bloqueio/invalidez é tratado no apiRequest */
        });
      }

      if (limite == null) return;
      if (agora - lastActivityAt() < limite * 60_000) return;
      if (rosto.estado === "ativa") {
        bloquearSessaoRosto();
        return;
      }
      void forceLogout({ kind: "idle", minutes: Math.max(1, Math.round(limite)) });
    }, CHECK_MS);

    return () => {
      alive = false;
      clearInterval(cfgTimer);
      clearInterval(check);
      pararSessao();
      for (const ev of ACTIVITY_EVENTS)
        window.removeEventListener(ev, onActivity, { capture: true });
    };
  }, []);
  return null;
}
