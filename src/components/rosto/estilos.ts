import type { CSSProperties } from "react";

// Estilos compartilhados das telas do login por rosto (mesma linguagem visual do `Login`).

export const painel: CSSProperties = {
  width: 420,
  maxWidth: "100%",
  display: "flex",
  flexDirection: "column",
  gap: 12,
  textAlign: "center",
};

export const titulo: CSSProperties = {
  margin: 0,
  fontSize: 15,
  fontWeight: 600,
  color: "var(--text)",
};

export const texto: CSSProperties = {
  margin: 0,
  fontSize: 12,
  lineHeight: 1.6,
  color: "var(--text-muted)",
};

export const botaoPrimario: CSSProperties = {
  width: "100%",
  padding: "14px 20px",
  fontSize: 14,
  fontWeight: 600,
  border: "1px solid var(--accent)",
  borderRadius: 12,
  background: "var(--accent)",
  color: "var(--accent-text)",
  cursor: "pointer",
};

export const botaoSecundario: CSSProperties = {
  width: "100%",
  padding: "12px 20px",
  fontSize: 13,
  fontWeight: 600,
  border: "1px solid var(--border-strong)",
  borderRadius: 12,
  background: "var(--bg-card)",
  color: "var(--text)",
  cursor: "pointer",
};

export const botaoDiscreto: CSSProperties = {
  padding: "8px 10px",
  fontSize: 12,
  fontWeight: 500,
  background: "transparent",
  color: "var(--text-secondary)",
  border: "none",
  cursor: "pointer",
  textDecoration: "underline",
  textUnderlineOffset: 3,
};

export const caixaErro: CSSProperties = {
  background: "var(--danger-bg)",
  color: "var(--danger-text)",
  border: "1px solid var(--danger-border)",
  padding: "10px 14px",
  borderRadius: 10,
  fontSize: 12,
  lineHeight: 1.5,
  textAlign: "left",
};

export const caixaAviso: CSSProperties = {
  background: "var(--warning-bg)",
  color: "var(--warning-text)",
  border: "1px solid var(--warning-border)",
  padding: "10px 14px",
  borderRadius: 10,
  fontSize: 12,
  lineHeight: 1.5,
  textAlign: "left",
};

export const campo: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "11px 14px",
  fontSize: 14,
  background: "var(--bg-input)",
  color: "var(--text)",
  border: "1px solid var(--border-strong)",
  borderRadius: 10,
  outline: "none",
};

/** Moldura da câmera: mesma superfície e borda dos cartões do app; até 520 de largura, altura pelo vídeo (sem faixa vazia embaixo). */
export const cartaoDoDetector: CSSProperties = {
  width: "min(92vw, 520px)",
  minHeight: 360,
  maxHeight: "min(86vh, 640px)",
  display: "flex",
  flexDirection: "column",
  background: "var(--bg-card)",
  color: "var(--text)",
  border: "1px solid var(--border-strong)",
  borderRadius: 14,
  overflow: "hidden",
  textAlign: "left",
};
