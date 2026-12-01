// Contingência: o rosto da pessoa não foi reconhecido e um SUPERVISOR a libera. Três passos: quem é a pessoa
// (busca no Nexus, mínimo 3 letras), o motivo e como o supervisor se identifica — pelo rosto dele (prova de
// vida) ou pelo Google dele (quando o reconhecimento está fora do ar). A sessão que nasce é a da PESSOA.
import { useEffect, useRef, useState } from "react";
import { cognitoConfigurado, obterIdTokenAvulso } from "../../lib/cognito";
import {
  aceitarSessao,
  BUSCA_USUARIO_MIN,
  buscarUsuariosParaLiberar,
  liberarComGoogle,
  liberarComRosto,
  mensagemDeErroRosto,
  MOTIVO_LIBERACAO_MAX,
  MOTIVO_LIBERACAO_MIN,
  type UsuarioParaLiberar,
} from "../../lib/authRosto";
import { ProvaDeVida } from "./ProvaDeVida";
import {
  botaoDiscreto,
  botaoPrimario,
  botaoSecundario,
  campo,
  caixaErro,
  painel,
  texto,
  titulo,
} from "./estilos";

type Passo = "pessoa" | "motivo" | "supervisor-rosto" | "supervisor-google";

type Props = {
  onCancelar: () => void;
  onDesligado?: () => void;
};

const DEBOUNCE_MS = 350;

export function LiberarComSupervisor({ onCancelar, onDesligado }: Props) {
  const [passo, setPasso] = useState<Passo>("pessoa");
  const [busca, setBusca] = useState("");
  const [achados, setAchados] = useState<UsuarioParaLiberar[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [pessoa, setPessoa] = useState<UsuarioParaLiberar | null>(null);
  const [motivo, setMotivo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [esperandoGoogle, setEsperandoGoogle] = useState(false);
  const seq = useRef(0);

  // Busca com debounce (mín. 3 letras). Resposta atrasada de uma busca antiga é descartada.
  useEffect(() => {
    if (passo !== "pessoa") return;
    const termo = busca.trim();
    if (termo.length < BUSCA_USUARIO_MIN) {
      setAchados([]);
      setBuscando(false);
      return;
    }
    const minha = ++seq.current;
    setBuscando(true);
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      buscarUsuariosParaLiberar(termo, ctrl.signal)
        .then((r) => {
          if (seq.current !== minha) return;
          setAchados(r.itens);
          setErro(null);
        })
        .catch((e: unknown) => {
          if (seq.current !== minha || ctrl.signal.aborted) return;
          setErro(mensagemDeErroRosto(e));
          setAchados([]);
        })
        .finally(() => {
          if (seq.current === minha) setBuscando(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [busca, passo]);

  const motivoOk = motivo.trim().length >= MOTIVO_LIBERACAO_MIN && motivo.trim().length <= MOTIVO_LIBERACAO_MAX;

  async function liberarPeloGoogle() {
    if (!pessoa) return;
    setErro(null);
    setEsperandoGoogle(true);
    try {
      const idToken = await obterIdTokenAvulso();
      const r = await liberarComGoogle({ usuarioId: pessoa.id, motivo: motivo.trim(), idTokenDoSupervisor: idToken });
      aceitarSessao(r);
    } catch (e) {
      setErro(mensagemDeErroRosto(e));
      setEsperandoGoogle(false);
    }
  }

  if (passo === "supervisor-rosto" && pessoa) {
    return (
      <div style={painel}>
        <p style={titulo}>Rosto do supervisor</p>
        <p style={texto}>
          O supervisor olha para a câmera. Libera: <strong>{pessoa.nome}</strong>.
        </p>
        <ProvaDeVida
          finalidade="liberar"
          confirmar={async (id) => {
            const r = await liberarComRosto({ livenessSessionId: id, usuarioId: pessoa.id, motivo: motivo.trim() });
            aceitarSessao(r);
          }}
          onCancelar={() => setPasso("motivo")}
          onDesligado={onDesligado}
          cancelarRotulo="Voltar"
        />
      </div>
    );
  }

  if (passo === "motivo" && pessoa) {
    return (
      <div style={painel}>
        <p style={titulo}>Liberar {pessoa.nome}</p>
        <p style={texto}>Diga por que o rosto não serviu. Fica registrado.</p>
        {erro && <div style={caixaErro}>{erro}</div>}
        <textarea
          value={motivo}
          onChange={(e) => setMotivo(e.target.value.slice(0, MOTIVO_LIBERACAO_MAX))}
          placeholder="Ex.: máscara, boné, câmera suja…"
          aria-label="Motivo da liberação"
          rows={3}
          style={{ ...campo, resize: "none", fontFamily: "inherit" }}
        />
        <p style={texto}>Agora o supervisor se identifica:</p>
        {esperandoGoogle ? (
          <p style={texto}>Continue o login do supervisor no navegador. Esta janela voltará sozinha.</p>
        ) : (
          <>
            <button
              type="button"
              style={{ ...botaoPrimario, opacity: motivoOk ? 1 : 0.5 }}
              disabled={!motivoOk}
              onClick={() => {
                setErro(null);
                setPasso("supervisor-rosto");
              }}
            >
              Com o rosto do supervisor
            </button>
            {cognitoConfigurado() && (
              <button
                type="button"
                style={{ ...botaoSecundario, opacity: motivoOk ? 1 : 0.5 }}
                disabled={!motivoOk}
                onClick={() => void liberarPeloGoogle()}
              >
                Com o Google do supervisor
              </button>
            )}
          </>
        )}
        <button
          type="button"
          style={botaoDiscreto}
          disabled={esperandoGoogle}
          onClick={() => {
            setErro(null);
            setPasso("pessoa");
          }}
        >
          Voltar
        </button>
      </div>
    );
  }

  return (
    <div style={painel}>
      <p style={titulo}>Liberar com supervisor</p>
      <p style={texto}>Busque a pessoa que precisa entrar (pelo menos 3 letras do nome).</p>
      {erro && <div style={caixaErro}>{erro}</div>}
      <input
        value={busca}
        onChange={(e) => setBusca(e.target.value)}
        placeholder="Nome da pessoa"
        aria-label="Nome da pessoa"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        style={campo}
      />
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {buscando && <p style={texto}>Buscando…</p>}
        {!buscando && busca.trim().length >= BUSCA_USUARIO_MIN && achados.length === 0 && !erro && (
          <p style={texto}>Ninguém encontrado.</p>
        )}
        {achados.map((u) => (
          <button
            key={u.id}
            type="button"
            style={{ ...botaoSecundario, textAlign: "left" }}
            onClick={() => {
              setPessoa(u);
              setErro(null);
              setPasso("motivo");
            }}
          >
            {u.nome}
          </button>
        ))}
      </div>
      <button type="button" style={botaoDiscreto} onClick={onCancelar}>
        Voltar
      </button>
    </div>
  );
}
