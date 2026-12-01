// Quem está operando, venha a sessão do Google (Cognito) ou do rosto. As telas leem DAQUI, não de
// `getSessaoSync()`: com o rosto não há `sub`/e-mail de token, e o dono do claim de um pedido é o `actorId` que
// o Nexus devolve em `GET /separacao/me` (`cognito_sub` da pessoa, ou o id do usuário quando não tem).

import { getSessaoSync, onSessaoChange } from "./cognito";
import { getSessaoRostoSync, onSessaoRostoChange } from "./sessaoRosto";

let doMe: { token: string; actorId: string; email: string | null } | null = null;
const ouvintesDoMe = new Set<() => void>();

/**
 * Chamado por `getMe()`: guarda `actorId`/e-mail da sessão por rosto atual (ignora a sessão Google).
 * `tokenDaRequest` é o token vigente ANTES da request: se a sessão trocou enquanto o `/me` voltava (outra
 * pessoa desbloqueou), a resposta é da pessoa anterior e não vale.
 */
export function registrarIdentidadeDoMe(
  me: { actorId: string; email: string | null },
  tokenDaRequest: string | undefined,
): void {
  const rosto = getSessaoRostoSync();
  if (!rosto || rosto.token !== tokenDaRequest) return;
  const igual = doMe?.token === rosto.token && doMe.actorId === me.actorId && doMe.email === me.email;
  doMe = { token: rosto.token, actorId: me.actorId, email: me.email };
  if (!igual) for (const fn of ouvintesDoMe) fn();
}

function meAtual() {
  const rosto = getSessaoRostoSync();
  return rosto && doMe?.token === rosto.token ? doMe : null;
}

/** Id que o Nexus usa como dono de claims (`orders.claimed_by`). */
export function getOperadorSub(): string | null {
  const rosto = getSessaoRostoSync();
  if (rosto) return meAtual()?.actorId ?? rosto.usuario.id;
  return getSessaoSync()?.sub ?? null;
}

export function getOperadorEmail(): string | null {
  if (getSessaoRostoSync()) return meAtual()?.email ?? null;
  return getSessaoSync()?.email ?? null;
}

/** Nome de cadastro (só a sessão por rosto traz; no Google use o e-mail). */
export function getOperadorNome(): string | null {
  return getSessaoRostoSync()?.usuario.nome ?? null;
}

/** Avisa troca de operador (login, logout, troca de usuário no desbloqueio). */
export function onOperadorChange(fn: () => void): () => void {
  const a = onSessaoChange(() => fn());
  const b = onSessaoRostoChange(() => fn());
  ouvintesDoMe.add(fn);
  return () => {
    a();
    b();
    ouvintesDoMe.delete(fn);
  };
}
