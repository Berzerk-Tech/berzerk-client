// Correções da revisão: o desbloqueio de ponta a ponta (overlay → prova de vida → `concluirDesbloqueio`) com o
// `apiRequest` REAL e o `fetch` mockado, o deep link durante o bloqueio, a trava de versão fora do `inert`,
// mensagens de erro, cofre indisponível no boot e identidade do `/me`.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";

const invoke = vi.fn(async (cmd: string, _a?: unknown): Promise<unknown> => {
  if (cmd === "dispositivo_assinar") return "SIG";
  if (cmd === "dispositivo_tem_chave") return true;
  return undefined;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.10.6" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const getIdToken = vi.fn(async (): Promise<string | null> => null);
const iniciarLogin = vi.fn(async () => ({ error: null }));
vi.mock("../src/lib/cognito", () => ({
  getIdToken: () => getIdToken(),
  getSessao: async () => null,
  getSessaoSync: () => null,
  onSessaoChange: () => () => {},
  iniciarLogin: () => iniciarLogin(),
  sair: vi.fn(),
  cognitoConfigurado: () => true,
  CONFIG_AUSENTE_MSG: "",
}));

// Detector: um botão que "termina a análise" (o Rekognition de verdade não roda aqui).
vi.mock("../src/components/rosto/LivenessDetector", () => ({
  default: ({ onConcluida }: { onConcluida: () => void }) => <button onClick={() => void onConcluida()}>analisar</button>,
}));

let bloqueioDeVersao: { kind: "servidor"; versaoMinima: string; versaoAtual: string | null; mensagem: string } | null = null;
let ouvintesBloqueio: Array<(b: typeof bloqueioDeVersao) => void> = [];
vi.mock("../src/lib/updateGate", () => ({
  bloqueioAtual: () => bloqueioDeVersao,
  onBloqueioChange: (fn: (b: typeof bloqueioDeVersao) => void) => {
    ouvintesBloqueio.push(fn);
    return () => {
      ouvintesBloqueio = ouvintesBloqueio.filter((x) => x !== fn);
    };
  },
  verificarAtualizacao: async () => {},
  onAntesDeBloquear: () => () => {},
  bloquear: async () => {},
}));

let handlersDoDeepLink: { onAuthResult?: (r: { kind: "success"; email: string }) => void } = {};
vi.mock("../src/lib/deep-link", () => ({
  initDeepLinks: (h: typeof handlersDoDeepLink) => {
    handlersDoDeepLink = h;
    return () => {};
  },
  liberarLoginDoHandoff: () => {},
}));
vi.mock("../src/lib/memoriaWatchdog", () => ({ iniciarWatchdogMemoria: () => () => {}, tomarMotivoDeRecarregamento: () => null }));
vi.mock("../src/services/orders", () => ({ getMe: async () => ({ sessaoInatividadeMinutos: null, actorId: "a", email: null }) }));
vi.mock("../src/contexts/RfidContext", () => ({ RfidProvider: ({ children }: { children: unknown }) => <>{children as never}</> }));

const montagens = vi.fn();
const desmontagens = vi.fn();
vi.mock("../src/components/HomeMenu", () => ({
  HomeMenu: () => {
    useEffect(() => {
      montagens();
      return () => desmontagens();
    }, []);
    return <button>Home</button>;
  },
}));
vi.mock("../src/components/UpdateRequired", () => ({ UpdateRequired: () => <button>Instalar</button> }));
for (const m of ["BatchBrowser", "Devolucao", "Expedicao", "PieceTrace", "Separacao", "SettingsPlaceholder"]) {
  vi.doMock(`../src/components/${m}`, () => ({ [m]: () => <div>{m}</div> }));
}

import App from "../src/App";
import { BloqueioOverlay } from "../src/components/rosto/BloqueioOverlay";
import { mensagemDeErroRosto } from "../src/lib/authRosto";
import { ApiError } from "../src/lib/api";
import { conferirDispositivoNoBoot, getDispositivo, guardarDispositivo } from "../src/lib/chaveDispositivo";
import { onBeforeForcedLogout, takeLogoutReason } from "../src/lib/idleSession";
import { getOperadorSub, registrarIdentidadeDoMe } from "../src/lib/operador";
import { __religarRosto, motivoRostoDesligado, rostoDesligado } from "../src/lib/rostoDesligado";
import {
  bloquearSessaoRosto,
  getEstadoSessaoRosto,
  getSessaoRostoSync,
  iniciarSessaoRosto,
  limparSessaoRosto,
} from "../src/lib/sessaoRosto";

type Req = { rota: string; auth?: string; assinado: boolean };
let reqs: Req[] = [];
let respostas: Record<string, Array<{ status: number; corpo?: unknown }>> = {};

const sessao = (token: string, nome = "Maria") => ({
  token,
  expiraEm: new Date(Date.now() + 3600_000).toISOString(),
  usuario: { id: nome, nome },
  inatividadeMinutos: null,
  tipoDispositivo: "bancada" as const,
});
const novaSessaoJson = (token: string, nome: string) => ({ ...sessao(token, nome), mesmoUsuario: false });

beforeEach(async () => {
  reqs = [];
  respostas = {
    "/auth/rosto/liveness": [{ status: 201, corpo: { sessionId: "sess-12345678", regiao: "us-east-1", credenciais: { accessKeyId: "a", secretAccessKey: "b", sessionToken: "c", expiraEm: "2099-01-01T00:00:00Z" }, desafio: "movimento" } }],
  };
  vi.stubEnv("VITE_SEPARACAO_API_URL", "https://api.test/api");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const rota = new URL(url).pathname.replace("/api", "");
      const h = init.headers as Record<string, string>;
      reqs.push({ rota, auth: h.Authorization, assinado: !!h["x-berzerk-dispositivo-assinatura"] });
      const r = respostas[rota]?.shift() ?? { status: 204 };
      return new Response(r.corpo === undefined ? null : JSON.stringify(r.corpo), { status: r.status });
    }),
  );
  invoke.mockClear();
  limparSessaoRosto();
  __religarRosto();
  localStorage.clear();
  bloqueioDeVersao = null;
  ouvintesBloqueio = [];
  montagens.mockClear();
  desmontagens.mockClear();
  takeLogoutReason();
  guardarDispositivo({ dispositivoId: "dev-1", tipo: "bancada", nome: "Bancada" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function abrirProvaNoOverlay() {
  render(<BloqueioOverlay nome="Maria" />);
  fireEvent.click(screen.getByText("Desbloquear com o rosto"));
  fireEvent.click(await screen.findByText("analisar"));
}

describe("desbloqueio ponta a ponta pelo overlay (apiRequest real)", () => {
  it("a prova de vida abre COM a sessão bloqueada, sem Bearer bzr_; mesmo rosto: volta a ativa e nada mais muda", async () => {
    iniciarSessaoRosto(sessao("bzr_a"));
    bloquearSessaoRosto();
    respostas["/auth/rosto/desbloquear"] = [{ status: 200, corpo: { mesmoUsuario: true, expiraEm: "2099-01-01T00:00:00.000Z" } }];
    await abrirProvaNoOverlay();
    await waitFor(() => expect(getEstadoSessaoRosto().estado).toBe("ativa"));
    expect(getSessaoRostoSync()?.token).toBe("bzr_a");
    const liveness = reqs.find((r) => r.rota === "/auth/rosto/liveness")!;
    expect(liveness.auth).toBeUndefined();
    expect(liveness.assinado).toBe(true);
    expect(reqs.find((r) => r.rota === "/auth/rosto/desbloquear")?.auth).toBe("Bearer bzr_a");
  });

  it("outro rosto: hooks de devolução com o token antigo, sair com o token antigo, e a sessão nova assume", async () => {
    iniciarSessaoRosto(sessao("bzr_a"));
    bloquearSessaoRosto();
    const hook = vi.fn(async () => {
      const { apiRequest } = await import("../src/lib/api");
      await apiRequest("/separacao/lote/devolver", { method: "POST", body: {} });
    });
    const sai = onBeforeForcedLogout(hook);
    respostas["/auth/rosto/desbloquear"] = [{ status: 200, corpo: novaSessaoJson("bzr_b", "João") }];
    await abrirProvaNoOverlay();
    await waitFor(() => expect(getSessaoRostoSync()?.token).toBe("bzr_b"));
    sai();
    expect(hook).toHaveBeenCalledTimes(1);
    expect(reqs.map((r) => r.rota)).toEqual([
      "/auth/rosto/liveness",
      "/auth/rosto/desbloquear",
      "/separacao/lote/devolver",
      "/auth/rosto/sair",
    ]);
    expect(reqs[2]!.auth).toBe("Bearer bzr_a");
    expect(reqs[3]!.auth).toBe("Bearer bzr_a");
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
  });

  it("409 desligado na abertura da prova de vida: não abre o detector, limpa a sessão e vai pro Login (sem 2ª prova)", async () => {
    iniciarSessaoRosto(sessao("bzr_a"));
    bloquearSessaoRosto();
    respostas["/auth/rosto/liveness"] = [{ status: 409, corpo: { code: "auth_rosto_desligado" } }];
    render(<BloqueioOverlay nome="Maria" />);
    fireEvent.click(screen.getByText("Desbloquear com o rosto"));
    await waitFor(() => expect(getEstadoSessaoRosto().estado).toBe("nenhuma"));
    expect(screen.queryByText("analisar")).toBeNull();
    expect(rostoDesligado()).toBe(true);
    expect(reqs.filter((r) => r.rota === "/auth/rosto/liveness")).toHaveLength(1);
    expect(takeLogoutReason()).toMatchObject({ kind: "aviso" });
  });

  it("401 sessao_rosto_invalida no desbloquear: limpa a sessão, aviso pro Login e nenhuma outra prova de vida", async () => {
    iniciarSessaoRosto(sessao("bzr_a"));
    bloquearSessaoRosto();
    respostas["/auth/rosto/desbloquear"] = [{ status: 401, corpo: { code: "sessao_rosto_invalida" } }];
    await abrirProvaNoOverlay();
    await waitFor(() => expect(getEstadoSessaoRosto().estado).toBe("nenhuma"));
    expect(reqs.filter((r) => r.rota === "/auth/rosto/liveness")).toHaveLength(1);
    expect(takeLogoutReason()).toMatchObject({ kind: "aviso", message: expect.stringMatching(/sessão por rosto terminou/) });
  });
});

describe("App com a trava de versão e o deep link durante o bloqueio", () => {
  async function appBloqueado() {
    iniciarSessaoRosto(sessao("bzr_a"));
    render(<App />);
    await screen.findByText("Home");
    act(() => bloquearSessaoRosto());
    await screen.findByRole("dialog", { name: "Sessão bloqueada por ausência" });
  }

  it("atualização obrigatória com sessão bloqueada: Instalar fora do inert, teclado livre, mesa continua montada", async () => {
    await appBloqueado();
    bloqueioDeVersao = { kind: "servidor", versaoMinima: "9.9.9", versaoAtual: "0.10.6", mensagem: "x" };
    act(() => ouvintesBloqueio.forEach((f) => f(bloqueioDeVersao)));
    const instalar = await screen.findByText("Instalar");
    expect(instalar.closest("[inert]")).toBeNull();
    expect(instalar.closest("[data-berzerk-teclado-livre]")).not.toBeNull();
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    instalar.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    // A árvore da mesa NÃO foi desmontada (desmontar devolveria o lote de quem está ausente).
    expect(screen.getByText("Home").closest("[inert]")).not.toBeNull();
    expect(montagens).toHaveBeenCalledTimes(1);
    expect(desmontagens).not.toHaveBeenCalled();
  });

  it("deep link com sessão bloqueada: nada navega nem desmonta", async () => {
    await appBloqueado();
    act(() => handlersDoDeepLink.onAuthResult?.({ kind: "success", email: "x@berzerk.com.br" }));
    expect(screen.getByText("Home")).toBeTruthy();
    expect(desmontagens).not.toHaveBeenCalled();
    expect(montagens).toHaveBeenCalledTimes(1);
  });
});

describe("deep link (lib) com sessão por rosto", () => {
  it("login/auth/open só focam a janela: sem login Google, sem callbacks", async () => {
    vi.resetModules();
    const captura: { aoAbrir: ((urls: string[]) => void) | null } = { aoAbrir: null };
    vi.doMock("@tauri-apps/plugin-deep-link", () => ({
      getCurrent: async () => null,
      onOpenUrl: async (fn: (u: string[]) => void) => {
        captura.aoAbrir = fn;
        return () => {};
      },
    }));
    vi.doMock("@tauri-apps/api/window", () => ({
      getCurrentWindow: () => ({ unminimize: async () => {}, show: async () => {}, setFocus: async () => {} }),
    }));
    const dl = await vi.importActual<typeof import("../src/lib/deep-link")>("../src/lib/deep-link");
    const sr = await import("../src/lib/sessaoRosto");
    sr.iniciarSessaoRosto(sessao("bzr_a"));
    sr.bloquearSessaoRosto();
    const h = { onAuthResult: vi.fn(), onLoginIniciado: vi.fn() };
    dl.initDeepLinks(h);
    await vi.waitFor(() => expect(captura.aoAbrir).not.toBeNull());
    for (const u of ["berzerk://login", "berzerk://auth?email=a@b.com", "berzerk://open"]) captura.aoAbrir!([u]);
    await new Promise((r) => setTimeout(r, 30));
    expect(h.onAuthResult).not.toHaveBeenCalled();
    expect(h.onLoginIniciado).not.toHaveBeenCalled();
    expect(iniciarLogin).not.toHaveBeenCalled();
    vi.doUnmock("@tauri-apps/plugin-deep-link");
    vi.doUnmock("@tauri-apps/api/window");
  });
});

describe("mensagens do login por rosto", () => {
  it("rosto_nao_reconhecido (404) e operador_inativo (403) têm texto próprio", () => {
    expect(mensagemDeErroRosto(new ApiError(404, "HTTP 404", { code: "rosto_nao_reconhecido" }))).toMatch(/Rosto não reconhecido/);
    expect(mensagemDeErroRosto(new ApiError(403, "HTTP 403", { code: "operador_inativo" }))).toMatch(/cadastro está inativo/);
    expect(mensagemDeErroRosto(new ApiError(404, "HTTP 404", { code: "outro" }))).toBe("Recurso não encontrado no servidor.");
  });
});

describe("cofre no boot", () => {
  it("erro passageiro do cofre NÃO apaga o registro: só desliga o rosto em memória, com motivo", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "dispositivo_tem_chave") throw new Error("cofre trancado");
      return undefined;
    });
    await conferirDispositivoNoBoot();
    expect(getDispositivo()?.dispositivoId).toBe("dev-1");
    expect(localStorage.getItem("berzerk_dispositivo_v1")).toContain("dev-1");
    expect(rostoDesligado()).toBe(true);
    expect(motivoRostoDesligado()).toBe("cofre");
  });

  it("cofre que responde 'não tem a chave' apaga o registro (não está mais registrada)", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "dispositivo_tem_chave" ? false : undefined));
    await conferirDispositivoNoBoot();
    expect(getDispositivo()).toBeNull();
    expect(rostoDesligado()).toBe(false);
  });
});

describe("identidade do /me", () => {
  it("resposta de uma sessão que já foi trocada não vale", () => {
    iniciarSessaoRosto(sessao("bzr_nova", "João"));
    registrarIdentidadeDoMe({ actorId: "ator-da-maria", email: "m@b.com" }, "bzr_velha");
    expect(getOperadorSub()).toBe("João"); // cai no id do usuário da sessão atual
    registrarIdentidadeDoMe({ actorId: "ator-do-joao", email: "j@b.com" }, "bzr_nova");
    expect(getOperadorSub()).toBe("ator-do-joao");
  });
});
