// Configurações → Bancada: estado do registro (login por rosto) e, com sessão por rosto, a elevação a
// administrador por 15 minutos (reautenticação Google que NÃO substitui a sessão por rosto).
import { useEffect, useState, type CSSProperties } from "react";
import { elevar, mensagemDeErroRosto } from "../../lib/authRosto";
import { getDispositivo, onDispositivoChange } from "../../lib/chaveDispositivo";
import { cognitoConfigurado, obterIdTokenAvulso } from "../../lib/cognito";
import { getSessaoRostoSync, onSessaoRostoChange } from "../../lib/sessaoRosto";
import { getMe } from "../../services/orders";
import { RegistrarBancada } from "./RegistrarBancada";

/** Minutos e segundos que faltam até `ate` (ISO); `null` quando já passou ou não há data. */
export function tempoRestante(ate: string | null | undefined, agora: number = Date.now()): string | null {
  if (!ate) return null;
  const ms = Date.parse(ate) - agora;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function BancadaCard() {
  const [dispositivo, setDispositivo] = useState(() => getDispositivo());
  const [rosto, setRosto] = useState(() => getSessaoRostoSync());
  const [registrando, setRegistrando] = useState(false);
  const [elevadaAte, setElevadaAte] = useState<string | null>(null);
  const [agora, setAgora] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => onDispositivoChange(setDispositivo), []);
  useEffect(() => onSessaoRostoChange(() => setRosto(getSessaoRostoSync())), []);

  // Elevação já vigente (outra tela, ou antes de abrir as Configurações).
  useEffect(() => {
    if (!rosto) return;
    let vivo = true;
    getMe()
      .then((me) => {
        if (vivo) setElevadaAte(me.sessaoRosto?.elevadaAte ?? null);
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [rosto?.token]); // eslint-disable-line react-hooks/exhaustive-deps

  // Relógio da contagem regressiva, só enquanto há elevação.
  const restante = tempoRestante(elevadaAte, agora);
  useEffect(() => {
    if (!restante) return;
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [restante]);

  async function entrarComoAdmin() {
    setErro(null);
    setBusy(true);
    try {
      // Login Google RECENTE (o servidor exige `auth_time` de até 5 min), sem trocar a sessão por rosto.
      const idToken = await obterIdTokenAvulso({ recente: true });
      const r = await elevar(idToken);
      setElevadaAte(r.elevadaAte);
      setAgora(Date.now());
    } catch (e) {
      setErro(mensagemDeErroRosto(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={card}>
      <div style={linha}>
        <span style={rotulo}>Login por rosto</span>
        <span style={valor}>
          {dispositivo ? `Bancada registrada: ${dispositivo.nome}` : "Não registrada"}
        </span>
      </div>
      {dispositivo && (
        <div style={linha}>
          <span style={rotulo}>Dispositivo</span>
          <code style={mono}>{dispositivo.dispositivoId.slice(0, 8)}</code>
        </div>
      )}

      {!dispositivo && !registrando && (
        <div style={acoes}>
          <button type="button" style={botao} onClick={() => setRegistrando(true)}>
            Registrar esta bancada
          </button>
        </div>
      )}
      {!dispositivo && registrando && (
        <RegistrarBancada onConcluido={() => setRegistrando(false)} onCancelar={() => setRegistrando(false)} />
      )}

      {rosto && (
        <>
          <div style={linha}>
            <span style={rotulo}>Administrador</span>
            <span style={valor}>{restante ? `Elevado, faltam ${restante}` : "Não elevado"}</span>
          </div>
          {erro && <div style={caixaErro}>{erro}</div>}
          {cognitoConfigurado() && (
            <div style={acoes}>
              <button type="button" style={botao} disabled={busy} onClick={() => void entrarComoAdmin()}>
                {busy ? "Aguardando o login no navegador…" : "Entrar como administrador (15 min)"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const card: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: 16,
  background: "var(--bg-card)",
  border: "1px solid var(--border)",
  borderRadius: 12,
};
const linha: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 };
const rotulo: CSSProperties = { fontSize: 12, color: "var(--text-muted)" };
const valor: CSSProperties = { fontSize: 13, color: "var(--text)" };
const mono: CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--text)" };
const acoes: CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap" };
const botao: CSSProperties = {
  padding: "8px 14px",
  fontSize: 12,
  fontWeight: 600,
  background: "transparent",
  color: "var(--text)",
  border: "1px solid var(--border-strong)",
  borderRadius: 8,
  cursor: "pointer",
};
const caixaErro: CSSProperties = {
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  padding: "8px 12px",
  borderRadius: 8,
  fontSize: 12,
  lineHeight: 1.5,
};
