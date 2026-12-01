// Ausência: overlay de tela cheia POR CIMA de tudo, sem desmontar a árvore (a mesa, o lote e o estado das
// telas continuam como estavam por baixo; o App marca a árvore como `inert`, então nada abaixo recebe clique,
// teclado nem foco). Mostra quem estava, e só deixa desbloquear com o rosto ou sair.
//
// - O mesmo rosto desbloqueia e tudo segue.
// - OUTRO rosto desbloqueia e a pessoa nova assume: o lote da anterior volta pra fila (hooks de saída, ainda
//   com o token antigo) e o app recomeça na Home (o App remonta a árvore pela troca de token).
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ATRIBUTO_TECLADO_LIVRE, limparSessaoRosto } from "../../lib/sessaoRosto";
import { concluirDesbloqueio, encerrarSessaoAtual } from "../../lib/authRosto";
import { executarHooksDeSaida } from "../../lib/idleSession";
import { ProvaDeVida } from "./ProvaDeVida";
import { botaoPrimario, botaoSecundario, painel, texto, titulo } from "./estilos";
import { BerzerkLogo } from "../BerzerkLogo";

export function BloqueioOverlay({ nome }: { nome: string }) {
  const [verificando, setVerificando] = useState(false);
  const [saindo, setSaindo] = useState(false);
  const raiz = useRef<HTMLDivElement>(null);

  // O foco vai pro overlay: com o teclado fora da árvore de baixo, é daqui que Enter/Espaço funcionam.
  useEffect(() => {
    if (!verificando) raiz.current?.querySelector("button")?.focus();
  }, [verificando]);

  async function sair() {
    setSaindo(true);
    // Mesmo caminho do logout forçado: devolve o lote da pessoa e depois encerra a sessão.
    await executarHooksDeSaida();
    await encerrarSessaoAtual();
  }

  return (
    <div
      ref={raiz}
      role="dialog"
      aria-modal="true"
      aria-label="Sessão bloqueada por ausência"
      style={fundo}
      {...{ [ATRIBUTO_TECLADO_LIVRE]: "" }}
    >
      <div style={{ ...painel, alignItems: "center" }}>
        <BerzerkLogo style={{ width: 40, height: 43, color: "var(--text)" }} />
        {verificando ? (
          <ProvaDeVida
            finalidade="desbloquear"
            confirmar={async (id) => {
              await concluirDesbloqueio(id);
            }}
            onCancelar={() => setVerificando(false)}
            onDesligado={() => {
              // Trava desligada no servidor: a sessão por rosto não vale mais. Vai pro Login (a `api.ts` já
              // limpou e marcou o aviso); nenhuma outra prova de vida é aberta.
              limparSessaoRosto();
            }}
            cancelarRotulo="Voltar"
          />
        ) : (
          <>
            <p style={{ ...titulo, fontSize: 18 }}>Sessão bloqueada por ausência</p>
            {nome && (
              <p style={texto}>
                Sessão de <strong style={{ color: "var(--text)" }}>{nome}</strong>. A mesa e o que estava aberto
                continuam como estavam.
              </p>
            )}
            <button type="button" style={botaoPrimario} disabled={saindo} onClick={() => setVerificando(true)}>
              Desbloquear com o rosto
            </button>
            <button type="button" style={botaoSecundario} disabled={saindo} onClick={() => void sair()}>
              {saindo ? "Saindo…" : "Sair"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const fundo: CSSProperties = {
  position: "fixed",
  inset: 0,
  // Acima de qualquer modal/portal do app.
  zIndex: 2147483000,
  background: "var(--bg)",
  display: "grid",
  placeItems: "center",
  padding: 32,
};
