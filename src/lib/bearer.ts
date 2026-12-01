// De onde vem o Bearer da API e do WebSocket: UM ponto só. A sessão por rosto tem prioridade sobre a do
// Google quando existe (ativa ou bloqueada — a bloqueada ainda precisa falar com a API pra desbloquear, sair
// e devolver o lote).

import { getIdToken } from "./cognito";
import { getSessaoRostoSync } from "./sessaoRosto";

export type Bearer = { tipo: "rosto" | "google"; token: string };

export async function getBearer(): Promise<Bearer | null> {
  const rosto = getSessaoRostoSync();
  if (rosto) return { tipo: "rosto", token: rosto.token };
  try {
    const token = await getIdToken();
    return token ? { tipo: "google", token } : null;
  } catch {
    return null;
  }
}
