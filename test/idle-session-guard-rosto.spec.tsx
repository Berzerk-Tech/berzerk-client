// `IdleSessionGuard` nos dois modos: sessão por ROSTO bloqueia a tela (nada é devolvido nem deslogado) e manda
// heartbeat; sessão GOOGLE continua derrubando a sessão como sempre.

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

const getMe = vi.fn(async (): Promise<{ sessaoInatividadeMinutos?: number | null }> => ({ sessaoInatividadeMinutos: 5 }));
vi.mock("../src/services/orders", () => ({ getMe: () => getMe() }));

const enviarAtividade = vi.fn(async () => undefined);
vi.mock("../src/lib/authRosto", () => ({ enviarAtividade: () => enviarAtividade(), encerrarSessaoAtual: vi.fn() }));

const forceLogout = vi.fn(async () => undefined);
vi.mock("../src/lib/idleSession", async () => {
  let ultima = Date.now();
  return {
    forceLogout: (r: unknown) => forceLogout(r as never),
    touchActivity: () => {
      ultima = Date.now();
    },
    lastActivityAt: () => ultima,
  };
});

import { IdleSessionGuard, HEARTBEAT_MS, limiteDeAusenciaMinutos } from "../src/components/IdleSessionGuard";
import { getEstadoSessaoRosto, iniciarSessaoRosto, limparSessaoRosto } from "../src/lib/sessaoRosto";

const sessao = {
  token: "bzr_t",
  expiraEm: new Date(Date.now() + 86400_000).toISOString(),
  usuario: { id: "u1", nome: "Maria" },
  inatividadeMinutos: 5,
  tipoDispositivo: "bancada" as const,
};

beforeEach(() => {
  vi.useFakeTimers();
  forceLogout.mockClear();
  enviarAtividade.mockClear();
  getMe.mockResolvedValue({ sessaoInatividadeMinutos: 5 });
  limparSessaoRosto();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function avancar(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("limiteDeAusenciaMinutos", () => {
  it("o /me manda; sem resposta (undefined) cai no limite da sessão por rosto; 0 e null = sem limite", () => {
    expect(limiteDeAusenciaMinutos(7, 10)).toBe(7);
    expect(limiteDeAusenciaMinutos(undefined, 10)).toBe(10);
    expect(limiteDeAusenciaMinutos(null, 10)).toBeNull();
    expect(limiteDeAusenciaMinutos(undefined, null)).toBeNull();
    expect(limiteDeAusenciaMinutos(0, 10)).toBeNull();
    expect(limiteDeAusenciaMinutos(undefined, undefined)).toBeNull();
  });
});

describe("sessão por rosto", () => {
  it("estourar o limite BLOQUEIA (não faz logout, não devolve nada)", async () => {
    iniciarSessaoRosto(sessao);
    render(<IdleSessionGuard />);
    await avancar(5 * 60_000 + 10_000);
    expect(getEstadoSessaoRosto().estado).toBe("bloqueada");
    expect(forceLogout).not.toHaveBeenCalled();
  });

  it("atividade local adia o bloqueio", async () => {
    iniciarSessaoRosto(sessao);
    render(<IdleSessionGuard />);
    await avancar(4 * 60_000);
    window.dispatchEvent(new Event("pointerdown"));
    await avancar(4 * 60_000);
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
  });

  it("heartbeat: no máximo 1 por minuto e só com atividade desde o último", async () => {
    iniciarSessaoRosto(sessao);
    render(<IdleSessionGuard />);
    // Sem atividade nenhuma: nada de heartbeat.
    await avancar(HEARTBEAT_MS + 5_000);
    expect(enviarAtividade).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("keydown"));
    await avancar(HEARTBEAT_MS);
    expect(enviarAtividade).toHaveBeenCalledTimes(1);
    // Atividade contínua: ainda 1 por minuto.
    for (let i = 0; i < 6; i++) {
      window.dispatchEvent(new Event("pointermove"));
      await avancar(10_000);
    }
    expect(enviarAtividade.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("bloqueada: nada de heartbeat nem de atividade contada", async () => {
    iniciarSessaoRosto(sessao);
    render(<IdleSessionGuard />);
    await avancar(5 * 60_000 + 10_000);
    expect(getEstadoSessaoRosto().estado).toBe("bloqueada");
    enviarAtividade.mockClear();
    window.dispatchEvent(new Event("pointerdown"));
    await avancar(3 * HEARTBEAT_MS);
    expect(enviarAtividade).not.toHaveBeenCalled();
  });
});

describe("sessão Google (sem rosto)", () => {
  it("estourar o limite derruba a sessão (logout forçado), como sempre", async () => {
    render(<IdleSessionGuard />);
    await avancar(5 * 60_000 + 10_000);
    expect(forceLogout).toHaveBeenCalledWith({ kind: "idle", minutes: 5 });
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    expect(enviarAtividade).not.toHaveBeenCalled();
  });

  it("sem limite configurado não faz nada", async () => {
    getMe.mockResolvedValue({ sessaoInatividadeMinutos: null });
    render(<IdleSessionGuard />);
    await avancar(60 * 60_000);
    expect(forceLogout).not.toHaveBeenCalled();
  });
});
