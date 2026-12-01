// App com sessão por rosto: ausência BLOQUEIA por cima sem desmontar nada (`inert` + overlay), o mesmo rosto
// volta ao que estava, e outra pessoa (token novo) recomeça a árvore do zero. Sem sessão por rosto o App
// continua mostrando Login/Home como antes.

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";

const invoke = vi.fn(async (cmd: string, _a?: unknown): Promise<unknown> => {
  if (cmd === "dispositivo_tem_chave") return true;
  return undefined;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.10.6" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../src/lib/deep-link", () => ({ initDeepLinks: () => () => {}, liberarLoginDoHandoff: () => {} }));
vi.mock("../src/lib/memoriaWatchdog", () => ({ iniciarWatchdogMemoria: () => () => {}, tomarMotivoDeRecarregamento: () => null }));
vi.mock("../src/lib/updateGate", () => ({
  bloqueioAtual: () => null,
  onBloqueioChange: () => () => {},
  verificarAtualizacao: async () => {},
  onAntesDeBloquear: () => () => {},
  bloquear: async () => {},
}));
vi.mock("../src/services/orders", () => ({ getMe: async () => ({ sessaoInatividadeMinutos: null, actorId: "a", email: null }) }));
vi.mock("../src/contexts/RfidContext", () => ({ RfidProvider: ({ children }: { children: unknown }) => <>{children as never}</> }));
vi.mock("../src/components/rosto/ProvaDeVida", () => ({ ProvaDeVida: () => <div>PROVA</div> }));

const montagens = vi.fn();
vi.mock("../src/components/HomeMenu", () => ({
  HomeMenu: ({ email }: { email: string }) => {
    useEffect(() => {
      montagens();
    }, []);
    return <button>Home de {email}</button>;
  },
}));
vi.mock("../src/components/BatchBrowser", () => ({ BatchBrowser: () => <div>BatchBrowser</div> }));
vi.mock("../src/components/Devolucao", () => ({ Devolucao: () => <div>Devolucao</div> }));
vi.mock("../src/components/Expedicao", () => ({ Expedicao: () => <div>Expedicao</div> }));
vi.mock("../src/components/PieceTrace", () => ({ PieceTrace: () => <div>PieceTrace</div> }));
vi.mock("../src/components/Separacao", () => ({ Separacao: () => <div>Separacao</div> }));
vi.mock("../src/components/SettingsPlaceholder", () => ({ SettingsPlaceholder: () => <div>SettingsPlaceholder</div> }));
vi.mock("../src/components/UpdateRequired", () => ({ UpdateRequired: () => <div>UpdateRequired</div> }));

import App from "../src/App";
import { apagarDispositivo, guardarDispositivo } from "../src/lib/chaveDispositivo";
import { bloquearSessaoRosto, desbloquearSessaoRosto, iniciarSessaoRosto, limparSessaoRosto } from "../src/lib/sessaoRosto";

const sessao = (token: string, nome: string) => ({
  token,
  expiraEm: new Date(Date.now() + 3600_000).toISOString(),
  usuario: { id: nome, nome },
  inatividadeMinutos: null,
  tipoDispositivo: "bancada" as const,
});

beforeEach(async () => {
  localStorage.clear();
  montagens.mockClear();
  limparSessaoRosto();
  await apagarDispositivo();
  guardarDispositivo({ dispositivoId: "d", tipo: "bancada", nome: "B" });
});
afterEach(() => cleanup());

describe("App", () => {
  it("sem sessão nenhuma: tela de login (como antes)", async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByText("Entrar com o rosto")).toBeTruthy());
  });

  it("sessão por rosto ativa abre a Home; bloquear cobre sem desmontar; mesmo rosto volta igual", async () => {
    iniciarSessaoRosto(sessao("bzr_a", "Maria"));
    render(<App />);
    const home = await screen.findByText("Home de Maria");
    expect(montagens).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => bloquearSessaoRosto());
    const overlay = await screen.findByRole("dialog", { name: "Sessão bloqueada por ausência" });
    expect(overlay.textContent).toContain("Maria");
    expect(screen.getByText("Desbloquear com o rosto")).toBeTruthy();
    // A árvore continua MONTADA (mesmo nó), só `inert`.
    expect(screen.getByText("Home de Maria")).toBe(home);
    expect(home.closest("[inert]")).not.toBeNull();
    expect(montagens).toHaveBeenCalledTimes(1);

    act(() => desbloquearSessaoRosto());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Home de Maria")).toBe(home);
    expect(home.closest("[inert]")).toBeNull();
    expect(montagens).toHaveBeenCalledTimes(1);
  });

  it("outra pessoa desbloqueia (token novo): a árvore recomeça do zero, sem estado da anterior", async () => {
    iniciarSessaoRosto(sessao("bzr_a", "Maria"));
    render(<App />);
    const homeMaria = await screen.findByText("Home de Maria");
    act(() => bloquearSessaoRosto());
    act(() => iniciarSessaoRosto(sessao("bzr_b", "João")));
    const homeJoao = await screen.findByText("Home de João");
    expect(homeJoao).not.toBe(homeMaria);
    expect(montagens).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Home de Maria")).toBeNull();
  });
});
