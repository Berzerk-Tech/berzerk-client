import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { applyStoredTheme } from "./lib/theme";

applyStoredTheme();

// Chave da preferência do antigo filtro BLACK (removido na 0.10.15): limpa uma vez, sem efeito se já não existir.
try {
  localStorage.removeItem("berzerk_black_v1");
} catch {
  /* storage indisponível: nada a limpar */
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
