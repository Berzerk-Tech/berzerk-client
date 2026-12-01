import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { getSessao, getSessaoSync, onSessaoChange, type SessaoCognito } from "./lib/cognito";
import { conferirDispositivoNoBoot, getDispositivo } from "./lib/chaveDispositivo";
import {
  carregarSessaoRosto,
  descartarSessaoGuardada,
  getEstadoSessaoRosto,
  onSessaoRostoChange,
  type EstadoSessaoRosto,
} from "./lib/sessaoRosto";
import { handleOAuthCallback, listenForOAuthCallback } from "./lib/auth";
import {
  initDeepLinks,
  liberarLoginDoHandoff,
  type DeepLinkAuthResult,
} from "./lib/deep-link";
import {
  bloqueioAtual,
  onBloqueioChange,
  verificarAtualizacao,
  type Bloqueio,
} from "./lib/updateGate";
import { getStationShortId } from "./lib/station";
import { iniciarWatchdogMemoria, tomarMotivoDeRecarregamento } from "./lib/memoriaWatchdog";
import { Login } from "./components/Login";
import { BatchBrowser } from "./components/BatchBrowser";
import { HomeMenu, type Screen } from "./components/HomeMenu";
import { Devolucao } from "./components/Devolucao";
import { Expedicao } from "./components/Expedicao";
import { PieceTrace } from "./components/PieceTrace";
import { Separacao } from "./components/Separacao";
import { SettingsPlaceholder } from "./components/SettingsPlaceholder";
import { UpdateRequired } from "./components/UpdateRequired";
import { Toast } from "./components/Toast";
import { IdleSessionGuard } from "./components/IdleSessionGuard";
import { BloqueioOverlay } from "./components/rosto/BloqueioOverlay";
import { ATRIBUTO_TECLADO_LIVRE } from "./lib/sessaoRosto";
import { RfidProvider } from "./contexts/RfidContext";

/**
 * Desde a 0.8.0 há UMA sessão só: a do Nexus (Cognito).
 *
 * A 0.7.0 mantinha uma segunda sessão, derivada do Supabase, porque a
 * Etiquetagem e o Rastreio ainda falavam com as tabelas legadas e precisavam
 * satisfazer a RLS delas. Com a fase 3 do corte, tudo passou a ser API do
 * Nexus com o mesmo Bearer — e com a sessão foram embora o handoff, a tela de
 * "Etiquetagem indisponível" e o retry que ela oferecia.
 *
 * Desde a 0.9.2 a ATUALIZAÇÃO é obrigatória: o banner dispensável saiu e no
 * lugar dele entra uma tela cheia de bloqueio (`UpdateRequired`), disparada
 * pelo 426 do nexus ou pelo updater. Ela vem ANTES de tudo — inclusive do
 * Login: uma mesa desatualizada não tem por que trocar de operadora primeiro.
 * Ver `lib/updateGate.ts`.
 */
export default function App() {
  // Sessão do NEXUS (Cognito): é ela que diz se o app está logado.
  const [sessao, setSessao] = useState<SessaoCognito | null>(() => getSessaoSync());
  // Sessão por rosto (bancada registrada): a outra identidade possível. Tem prioridade quando existe.
  const [rosto, setRosto] = useState<EstadoSessaoRosto>(() => getEstadoSessaoRosto());
  const [loading, setLoading] = useState(true);
  const [screen, setScreen] = useState<Screen>("home");
  const [bloqueio, setBloqueio] = useState<Bloqueio | null>(() => bloqueioAtual());
  const [toast, setToast] = useState<string | null>(null);
  // Mensagem de um deep link berzerk://auth que falhou — repassada pro Login.
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null);
  // Login disparado por deep link: a tela de login mostra o "aguardando navegador".
  const [loginEmVoo, setLoginEmVoo] = useState(false);
  // E-mail que veio no deep link do Nexus — a tela de login diz de quem é a vez.
  const [emailDoHandoff, setEmailDoHandoff] = useState<string | null>(null);

  useEffect(() => {
    // Boot: renova a sessão do Cognito se estiver perto de expirar e só então
    // decide entre Login e app (evita piscar a tela de login em quem já logou).
    // O registro da bancada só vale com a chave no cofre; a sessão por rosto só com o registro.
    const bootRosto = conferirDispositivoNoBoot().then(async () => {
      if (getDispositivo()) await carregarSessaoRosto();
      else descartarSessaoGuardada();
    });
    void Promise.all([getSessao().then((s) => setSessao(s)), bootRosto.catch(() => undefined)]).finally(() =>
      setLoading(false),
    );
    const pararRosto = onSessaoRostoChange((e) => {
      setRosto(e);
      if (e.estado === "nenhuma") setScreen("home");
    });
    // A sessão por rosto pode ter sido carregada antes deste efeito registrar o ouvinte.
    setRosto(getEstadoSessaoRosto());

    const pararSessao = onSessaoChange((s) => {
      setSessao(s);
      if (!s) setScreen("home");
    });

    const stopDeepLink = listenForOAuthCallback(async (url) => {
      const { error } = await handleOAuthCallback(url);
      setLoginEmVoo(false);
      liberarLoginDoHandoff();
      if (error) {
        console.error("OAuth callback falhou:", error);
        setDeepLinkError(error.message);
      } else {
        setDeepLinkError(null);
      }
    });

    // Deep links do Nexus: berzerk://auth (compat), berzerk://login, berzerk://open.
    const stopNexusHandoff = initDeepLinks({
      onLoginIniciado: (email) => {
        setEmailDoHandoff(email);
        setLoginEmVoo(true);
      },
      onAuthResult: (result: DeepLinkAuthResult) => {
        if (result.kind === "success") {
          setDeepLinkError(null);
          // Sessão por rosto: o link não navega nem desmonta nada (a Separação devolveria o lote ao sair).
          if (getEstadoSessaoRosto().estado !== "nenhuma") return;
          setScreen("home");
          setToast(`Conectado como ${result.email}`);
        } else {
          setLoginEmVoo(false);
          liberarLoginDoHandoff();
          setDeepLinkError(result.message);
        }
      },
    });

    const pararBloqueio = onBloqueioChange(setBloqueio);

    // Check de atualização 5s após o boot pra não competir com auth/sessão.
    // Achou versão nova → bloqueia (não é mais um banner que dá pra ignorar).
    const updateTimer = setTimeout(() => void verificarAtualizacao(), 5000);

    // Vigia de memória do renderer: recarrega a janela antes de o Chromium
    // trocar o app pela página de "Out of Memory" (incidente de 27/08 no CD).
    const pararWatchdog = iniciarWatchdogMemoria();
    // Veio de um recarregamento desses? Diz por quê — senão a tela piscando
    // sozinha vira "o sistema travou de novo" no boca a boca do galpão.
    const motivo = tomarMotivoDeRecarregamento();
    if (motivo) setToast(motivo);

    return () => {
      pararRosto();
      pararSessao();
      stopDeepLink();
      stopNexusHandoff();
      pararBloqueio();
      clearTimeout(updateTimer);
      pararWatchdog();
    };
  }, []);

  const naCasca = (node: ReactNode) => (
    <div style={shell}>
      <div style={shellMain}>{node}</div>
    </div>
  );

  const back = () => setScreen("home");

  /**
   * Entrar num módulo dispara uma verificação de atualização — é o momento em
   * que uma versão velha custa caro (lote reservado, etiqueta impressa errada).
   * Não esperamos a resposta: a tela abre normalmente e o bloqueio entra por
   * cima se vier. Prender a entrada num round-trip ao GitHub deixaria a mesa
   * parada toda vez que a internet estivesse ruim, que é o oposto do desejado.
   */
  const entrar = (destino: Screen) => {
    if (destino === "rfid" || destino === "separacao" || destino === "nf") {
      void verificarAtualizacao();
    }
    setScreen(destino);
  };

  // Com sessão por rosto (ativa OU bloqueada) a árvore da mesa NUNCA é desmontada por causa da trava de versão:
  // desmontar o `SeparacaoRunner` devolveria o lote de quem está ausente. A tela de atualização obrigatória
  // entra por cima (fora da árvore `inert`) e a árvore fica como estava.
  const preservarArvore = rosto.estado !== "nenhuma";

  let content: ReactNode;
  if (bloqueio && !preservarArvore) {
    // Antes do `loading` e antes do Login: uma mesa desatualizada não opera,
    // e não há tela abaixo desta que faça sentido mostrar.
    content = <UpdateRequired bloqueio={bloqueio} />;
  } else if (loading) {
    content = (
      <div style={loadingPage}>
        <div style={{ color: "var(--text-muted)", fontSize: 13 }}>Carregando…</div>
      </div>
    );
  } else if (!sessao && rosto.estado === "nenhuma") {
    content = naCasca(
      <Login
        deepLinkError={deepLinkError}
        aguardandoNavegador={loginEmVoo}
        emailDoHandoff={emailDoHandoff}
        onCancelarHandoff={() => {
          setLoginEmVoo(false);
          liberarLoginDoHandoff();
        }}
      />,
    );
  } else {
    // Rosto tem prioridade. Sem e-mail de token, o operador é o nome de cadastro (e o id do usuário).
    const doRosto = rosto.estado !== "nenhuma" ? rosto.dados : null;
    const email = doRosto ? doRosto.usuario.nome || "(sem nome)" : (sessao?.email ?? "(sem email)");
    const operatorId = doRosto ? doRosto.usuario.id : (sessao?.sub ?? "");
    const stationShortId = getStationShortId();
    if (screen === "rfid")
      content = naCasca(
        <BatchBrowser operatorId={operatorId} operatorEmail={email} onBack={back} />,
      );
    else if (screen === "nf") content = naCasca(<Expedicao onBack={back} />);
    else if (screen === "devolucao") content = naCasca(<Devolucao onBack={back} />);
    else if (screen === "rastreio") content = naCasca(<PieceTrace onBack={back} />);
    else if (screen === "separacao") content = naCasca(<Separacao onBack={back} />);
    else if (screen === "settings") content = naCasca(<SettingsPlaceholder onBack={back} />);
    else
      content = naCasca(
        <HomeMenu email={email} stationShortId={stationShortId} onEnter={entrar} />,
      );
  }

  const logado = !!sessao || rosto.estado !== "nenhuma";
  const bloqueada = rosto.estado === "bloqueada";

  // RfidProvider acima da sessão: a conexão da mesa sobrevive a logout/troca de operadora.
  return (
    <RfidProvider>
      {logado && (!bloqueio || preservarArvore) && <IdleSessionGuard />}
      {/*
        Ausência (sessão por rosto bloqueada): a árvore inteira fica `inert` — sem clique, teclado nem foco — mas
        MONTADA, então a mesa e o lote continuam como estavam. `display: contents` não mexe no layout. A chave é o
        token: outra pessoa que desbloqueia traz token novo e a árvore recomeça do zero (Home, sem estado da
        pessoa anterior).
      */}
      <div
        key={rosto.estado !== "nenhuma" ? rosto.dados.token : "google"}
        style={{ display: "contents" }}
        inert={bloqueada || (!!bloqueio && preservarArvore)}
      >
        {toast && !bloqueio && <Toast message={toast} onDismiss={() => setToast(null)} />}
        {content}
      </div>
      {bloqueada && rosto.estado === "bloqueada" && <BloqueioOverlay nome={rosto.dados.usuario.nome} />}
      {/* Atualização obrigatória por cima, FORA do `inert`: o botão Instalar e o teclado têm que funcionar. */}
      {bloqueio && preservarArvore && (
        <div {...{ [ATRIBUTO_TECLADO_LIVRE]: "" }} style={camadaDeAtualizacao}>
          <UpdateRequired bloqueio={bloqueio} />
        </div>
      )}
    </RfidProvider>
  );
}

const camadaDeAtualizacao: CSSProperties = {
  position: "fixed",
  inset: 0,
  // Acima do overlay de ausência (2147483000).
  zIndex: 2147483001,
  overflow: "auto",
  background: "var(--bg)",
};

const loadingPage: CSSProperties = {
  minHeight: "100vh",
  display: "grid",
  placeItems: "center",
  background: "var(--bg)",
};

const shell: CSSProperties = {
  minHeight: "100vh",
  display: "flex",
  flexDirection: "column",
  background: "var(--bg)",
};

const shellMain: CSSProperties = {
  flex: 1,
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
};
