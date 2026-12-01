import { useEffect, useState, type CSSProperties } from "react";
import { getOperadorEmail, getOperadorNome, onOperadorChange } from "../lib/operador";

/**
 * Identificação discreta de quem está operando (pedido do Victor): primeiro
 * nome da conta Google logada no Nexus, no header das telas de operação. Hover
 * mostra o e-mail completo.
 */
export function OperatorChip() {
  const ler = () => getOperadorEmail() ?? getOperadorNome();
  const [email, setEmail] = useState<string | null>(ler);

  useEffect(() => onOperadorChange(() => setEmail(ler())), []);

  if (!email) return null;

  return (
    <span style={chip} title={email}>
      {nomeDaOperadora(email)}
    </span>
  );
}

/** Primeiro nome a partir do e-mail (`ana.silva@…` → "Ana"). Também é o nome
 *  que assina a folha do Picking Geral. */
export function nomeDaOperadora(email: string | null): string {
  if (!email) return "operadora";
  const local = email.split("@")[0] ?? email;
  const first = local.split(/[.\s]/)[0] || local;
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

const chip: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--text-muted)",
};
