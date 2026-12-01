// Que ação principal a tela de login oferece. Parear a bancada é o que liga o fluxo novo NAQUELA bancada:
// - não registrada: tudo como sempre (Google); só uma ação discreta "Registrar esta bancada";
// - registrada: "Entrar com o rosto" vira a principal e o Google fica como alternativa;
// - registrada, mas o servidor respondeu 409 `auth_rosto_desligado` nesta execução: só o Google, com aviso.

export type TelaInicial = "google" | "rosto" | "google-rosto-desligado";

export function decidirTelaInicial(input: { registrada: boolean; rostoDesligado: boolean }): TelaInicial {
  if (!input.registrada) return "google";
  return input.rostoDesligado ? "google-rosto-desligado" : "rosto";
}
