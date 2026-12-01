// Desbloqueio pelo rosto: o mesmo usuário só volta a `ativa`; OUTRA pessoa troca a sessão, mas ANTES disso os
// hooks de saída rodam (o lote da anterior volta pra fila) ainda com o token ANTIGO.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.10.6" }));
vi.mock("../src/lib/cognito", () => ({ getIdToken: async () => null, sair: vi.fn(), getSessaoSync: () => null, onSessaoChange: () => () => {} }));

import { concluirDesbloqueio, encerrarSessaoAtual } from "../src/lib/authRosto";
import { guardarDispositivo } from "../src/lib/chaveDispositivo";
import { onBeforeForcedLogout } from "../src/lib/idleSession";
import {
  bloquearSessaoRosto,
  getEstadoSessaoRosto,
  getSessaoRostoSync,
  iniciarSessaoRosto,
  limparSessaoRosto,
} from "../src/lib/sessaoRosto";

const antiga = {
  token: "bzr_antiga",
  expiraEm: new Date(Date.now() + 3600_000).toISOString(),
  usuario: { id: "u1", nome: "Maria" },
  inatividadeMinutos: 10,
  tipoDispositivo: "bancada" as const,
};

let rotas: Array<{ rota: string; auth: string | undefined }> = [];
let respostaDesbloqueio: unknown;

beforeEach(() => {
  rotas = [];
  vi.stubEnv("VITE_SEPARACAO_API_URL", "https://api.test/api");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const rota = new URL(url).pathname.replace("/api", "");
      rotas.push({ rota, auth: (init.headers as Record<string, string>).Authorization });
      if (rota === "/auth/rosto/desbloquear") return new Response(JSON.stringify(respostaDesbloqueio), { status: 200 });
      return new Response(null, { status: 204 });
    }),
  );
  limparSessaoRosto();
  guardarDispositivo({ dispositivoId: "dev-1", tipo: "bancada", nome: "B" });
  iniciarSessaoRosto(antiga);
  bloquearSessaoRosto();
});

describe("concluirDesbloqueio", () => {
  it("mesmo usuário: volta a ativa, mesmo token, nenhum hook de saída", async () => {
    const hook = vi.fn();
    const sai = onBeforeForcedLogout(hook);
    respostaDesbloqueio = { mesmoUsuario: true, expiraEm: "2099-01-01T00:00:00.000Z" };
    const r = await concluirDesbloqueio("ab12cd34ef");
    sai();
    expect(r.trocouDeUsuario).toBe(false);
    expect(hook).not.toHaveBeenCalled();
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
    expect(getSessaoRostoSync()?.token).toBe("bzr_antiga");
  });

  it("outra pessoa: hooks rodam ANTES da troca, com o token ANTIGO; depois assume a sessão nova", async () => {
    let tokenNoHook: string | undefined;
    let estadoNoHook: string | undefined;
    const sai = onBeforeForcedLogout(async () => {
      tokenNoHook = getSessaoRostoSync()?.token;
      estadoNoHook = getEstadoSessaoRosto().estado;
      // O hook real (SeparacaoRunner) devolve o lote por esta rota, que aceita sessão bloqueada.
      const { apiRequest } = await import("../src/lib/api");
      await apiRequest("/separacao/lote/devolver", { method: "POST", body: {} });
    });
    respostaDesbloqueio = {
      mesmoUsuario: false,
      token: "bzr_nova",
      expiraEm: new Date(Date.now() + 3600_000).toISOString(),
      usuario: { id: "u2", nome: "João" },
      inatividadeMinutos: 10,
      tipoDispositivo: "bancada",
    };
    const r = await concluirDesbloqueio("ab12cd34ef");
    sai();
    expect(r.trocouDeUsuario).toBe(true);
    expect(tokenNoHook).toBe("bzr_antiga");
    expect(estadoNoHook).toBe("bloqueada");
    const devolver = rotas.find((x) => x.rota === "/separacao/lote/devolver");
    expect(devolver?.auth).toBe("Bearer bzr_antiga");
    // Depois da devolução, a sessão ANTIGA é encerrada no servidor (token antigo) antes da troca.
    expect(rotas.map((x) => x.rota)).toEqual(["/auth/rosto/desbloquear", "/separacao/lote/devolver", "/auth/rosto/sair"]);
    expect(rotas.find((x) => x.rota === "/auth/rosto/sair")?.auth).toBe("Bearer bzr_antiga");
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
    expect(getSessaoRostoSync()).toMatchObject({ token: "bzr_nova", usuario: { nome: "João" } });
  });
});

describe("encerrarSessaoAtual com sessão por rosto", () => {
  it("POST /auth/rosto/sair e limpa a sessão; não chama o logout do Cognito", async () => {
    await encerrarSessaoAtual();
    expect(rotas.map((x) => x.rota)).toEqual(["/auth/rosto/sair"]);
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    const { sair } = await import("../src/lib/cognito");
    expect(sair).not.toHaveBeenCalled();
  });
});
