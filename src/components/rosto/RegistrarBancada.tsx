import { useState } from "react";
import { ApiError, codigoDoErro } from "../../lib/api";
import { mensagemDeErroRosto } from "../../lib/authRosto";
import type { DispositivoLocal } from "../../lib/chaveDispositivo";
import { formatarCodigoPareamento, registrarBancada } from "../../lib/registrarBancada";
import { botaoDiscreto, botaoPrimario, campo, caixaErro, painel, texto, titulo } from "./estilos";

type Props = {
  onConcluido: (d: DispositivoLocal) => void;
  onCancelar: () => void;
};

/** Tela "Registrar bancada": o código de 8 caracteres gerado no Nexus. */
export function RegistrarBancada({ onConcluido, onCancelar }: Props) {
  const [codigo, setCodigo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function enviar() {
    setErro(null);
    setBusy(true);
    try {
      onConcluido(await registrarBancada(codigo));
    } catch (e) {
      setErro(mensagemDoRegistro(e));
      setBusy(false);
    }
  }

  return (
    <div style={painel}>
      <p style={titulo}>Registrar esta bancada</p>
      <p style={texto}>
        Peça o código ao administrador: Nexus → Administração → Dispositivos. Ele vale por 10 minutos e só serve uma
        vez.
      </p>
      {erro && <div style={caixaErro}>{erro}</div>}
      <input
        value={codigo}
        onChange={(e) => setCodigo(formatarCodigoPareamento(e.target.value))}
        onPaste={(e) => {
          // Colar "abcd-efgh" ou com espaços: normaliza antes de entrar no campo.
          e.preventDefault();
          setCodigo(formatarCodigoPareamento(e.clipboardData.getData("text")));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !busy) void enviar();
        }}
        placeholder="ABCD EFGH"
        aria-label="Código de registro"
        autoFocus
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        style={{ ...campo, textAlign: "center", letterSpacing: 4, fontFamily: "var(--font-mono)", fontSize: 18 }}
      />
      <button
        type="button"
        style={{ ...botaoPrimario, opacity: busy || codigo.replace(/\s/g, "").length < 8 ? 0.6 : 1 }}
        disabled={busy || codigo.replace(/\s/g, "").length < 8}
        onClick={() => void enviar()}
      >
        {busy ? "Registrando…" : "Registrar"}
      </button>
      <button type="button" style={botaoDiscreto} onClick={onCancelar} disabled={busy}>
        Voltar
      </button>
    </div>
  );
}

function mensagemDoRegistro(e: unknown): string {
  if (e instanceof ApiError && codigoDoErro(e.body) === "pareamento_invalido") {
    return "Código inválido, expirado ou já usado. Peça um novo ao administrador.";
  }
  return mensagemDeErroRosto(e);
}
