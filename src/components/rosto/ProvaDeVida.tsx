// Prova de vida (Rekognition Face Liveness) de UMA tentativa: abre a sessão na API, mostra a câmera, e
// entrega o id analisado a `confirmar` (o POST de identificar/desbloquear/liberar). Cada tentativa abre uma
// sessão de liveness NOVA (cada uma custa dinheiro e é de uso único) e só por clique da pessoa: o componente
// monta por um clique do pai, e depois de qualquer erro só um clique em "Tentar de novo" abre outra. Nunca
// há reabertura automática.
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { ApiError, codigoDoErro } from "../../lib/api";
import {
  abrirLiveness,
  desafioDaSessao,
  mensagemDeErroLiveness,
  mensagemDeErroRosto,
  type FinalidadeLiveness,
  type LivenessSessao,
} from "../../lib/authRosto";
import { botaoDiscreto, botaoPrimario, botaoSecundario, caixaErro, cartaoDoDetector, texto } from "./estilos";

// Chunk à parte: tensorflow + mediapipe + CSS do Amplify só descem quando a pessoa chega na câmera.
const LivenessDetector = lazy(() => import("./LivenessDetector"));

/** Depois da análise o resultado pode demorar a ficar pronto: tenta de novo em `liveness_em_andamento`. */
const CONFIRMAR_TENTATIVAS = 4;
const CONFIRMAR_INTERVALO_MS = 1200;

type Fase = "preparando" | "aviso" | "camera" | "confirmando" | "erro";

export type ProvaDeVidaProps = {
  finalidade: FinalidadeLiveness;
  /** Faz o POST que usa a sessão de liveness já analisada. Lança em erro (a mensagem aparece aqui). */
  confirmar: (livenessSessionId: string) => Promise<void>;
  onCancelar: () => void;
  /** O Nexus respondeu 409 `auth_rosto_desligado`: o pai para de oferecer o rosto. */
  onDesligado?: () => void;
  cancelarRotulo?: string;
};

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function ProvaDeVida({ finalidade, confirmar, onCancelar, onDesligado, cancelarRotulo }: ProvaDeVidaProps) {
  const [tentativa, setTentativa] = useState(1);
  const [fase, setFase] = useState<Fase>("preparando");
  const [sessao, setSessao] = useState<LivenessSessao | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [semNovaTentativa, setSemNovaTentativa] = useState(false);
  // StrictMode (dev) roda o efeito duas vezes: a promise por tentativa evita abrir duas sessões pagas.
  const abertura = useRef<{ tentativa: number; promessa: Promise<LivenessSessao> } | null>(null);

  useEffect(() => {
    let cancelado = false;
    if (abertura.current?.tentativa !== tentativa) {
      abertura.current = { tentativa, promessa: abrirLiveness(finalidade) };
    }
    abertura.current.promessa
      .then((s) => {
        if (cancelado) return;
        setSessao(s);
        // Desafio de luz (liberar, ou API antiga sem o campo) pisca cores: avisa antes da câmera, porque a tela
        // inicial da AWS, que trazia esse aviso, foi desligada. Desafio de movimento vai direto pra câmera.
        setFase(desafioDaSessao(s.desafio) === "luz" ? "aviso" : "camera");
      })
      .catch((e: unknown) => {
        if (cancelado) return;
        falhar(e);
      });
    return () => {
      cancelado = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa, finalidade]);

  function falhar(e: unknown, mensagem?: string) {
    const codigo = e instanceof ApiError ? codigoDoErro(e.body) : null;
    if (codigo === "auth_rosto_desligado") {
      setSemNovaTentativa(true);
      onDesligado?.();
    }
    setErro(mensagem ?? mensagemDeErroRosto(e));
    setFase("erro");
  }

  async function aoAnalisar() {
    if (!sessao) return;
    setFase("confirmando");
    for (let i = 1; i <= CONFIRMAR_TENTATIVAS; i++) {
      try {
        await confirmar(sessao.sessionId);
        return; // o pai muda de tela (sessão iniciada, liberada…)
      } catch (e) {
        const codigo = e instanceof ApiError ? codigoDoErro(e.body) : null;
        if (codigo === "liveness_em_andamento" && i < CONFIRMAR_TENTATIVAS) {
          await dormir(CONFIRMAR_INTERVALO_MS);
          continue;
        }
        falhar(e);
        return;
      }
    }
  }

  function novaTentativa() {
    setErro(null);
    setSessao(null);
    setFase("preparando");
    setTentativa((t) => t + 1);
  }

  if (fase === "erro") {
    return (
      <div style={coluna}>
        {erro && <div style={caixaErro}>{erro}</div>}
        {!semNovaTentativa && (
          <button type="button" style={botaoPrimario} onClick={novaTentativa}>
            Tentar de novo
          </button>
        )}
        <button type="button" style={botaoSecundario} onClick={onCancelar}>
          {cancelarRotulo ?? "Voltar"}
        </button>
      </div>
    );
  }

  if (fase === "aviso" && sessao) {
    return (
      <div style={coluna}>
        <p style={{ ...texto, fontSize: 14, color: "var(--text)" }}>A tela vai piscar em cores por alguns segundos.</p>
        <p style={texto}>Luzes coloridas podem causar crises em pessoas com epilepsia. Se for o seu caso, não continue.</p>
        <button type="button" style={botaoPrimario} onClick={() => setFase("camera")}>
          Continuar
        </button>
        <button type="button" style={botaoSecundario} onClick={onCancelar}>
          Cancelar
        </button>
      </div>
    );
  }

  if (fase === "preparando" || fase === "confirmando" || !sessao) {
    return (
      <div style={coluna}>
        <p style={texto}>{fase === "confirmando" ? "Conferindo seu rosto…" : "Preparando…"}</p>
        {fase === "preparando" && (
          <button type="button" style={botaoDiscreto} onClick={onCancelar}>
            Cancelar
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ ...coluna, maxWidth: "none" }}>
      <div style={cartaoDoDetector}>
        <Suspense fallback={<p style={{ ...texto, padding: 24, textAlign: "center" }}>Carregando a verificação…</p>}>
          <LivenessDetector
            key={sessao.sessionId}
            sessao={sessao}
            onConcluida={aoAnalisar}
            onErro={(estado) => {
              setSessao(null);
              falhar(null, mensagemDeErroLiveness(estado));
            }}
            onCancelada={onCancelar}
          />
        </Suspense>
      </div>
    </div>
  );
}

const coluna: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
  width: "100%",
  maxWidth: 520,
};
