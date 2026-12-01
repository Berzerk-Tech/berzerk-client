// URL do `$connect` do WebSocket: Google igual a antes; sessão por rosto leva token bzr_ + dispositivo, ts e
// assinatura de `WS\n$connect\n<ts>\n`, assinada a cada conexão.

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (cmd: string, _a?: unknown): Promise<unknown> => (cmd === "dispositivo_assinar" ? "SIG" : undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
const getIdToken = vi.fn(async (): Promise<string | null> => null);
vi.mock("../src/lib/cognito", () => ({ getIdToken: () => getIdToken() }));

import { guardarDispositivo } from "../src/lib/chaveDispositivo";
import { montarConexaoDoWs } from "../src/lib/realtime";
import { iniciarSessaoRosto, limparSessaoRosto } from "../src/lib/sessaoRosto";

const BASE = "wss://ws.test/prod";

beforeEach(() => {
  invoke.mockClear();
  getIdToken.mockReset();
  limparSessaoRosto();
  guardarDispositivo({ dispositivoId: "dev-9", tipo: "bancada", nome: "B" });
});

describe("montarConexaoDoWs", () => {
  it("Google: ?token=<id_token>, sem assinatura nem subprotocolo (igual a hoje)", async () => {
    getIdToken.mockResolvedValue("google-id");
    expect(await montarConexaoDoWs(BASE)).toEqual({ url: `${BASE}?token=google-id` });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("sem sessão nenhuma: a URL pura", async () => {
    expect(await montarConexaoDoWs(BASE)).toEqual({ url: BASE });
  });

  it("rosto: token bzr_ pelo subprotocolo (fora da URL); na query só dispositivo, ts e assinatura de WS/$connect", async () => {
    iniciarSessaoRosto(sessao());
    const c = await montarConexaoDoWs(BASE);
    expect(c.protocolos).toEqual(["bearer", "bzr_abc"]);
    expect(c.url).not.toContain("bzr_abc");
    const url = new URL(c.url);
    expect(url.searchParams.has("token")).toBe(false);
    expect(url.searchParams.get("dispositivo")).toBe("dev-9");
    expect(url.searchParams.get("assinatura")).toBe("SIG");
    const ts = url.searchParams.get("ts")!;
    expect(Number(ts)).toBeGreaterThan(1_700_000_000_000);
    const mensagem = (invoke.mock.calls.find((x) => x[0] === "dispositivo_assinar")![1] as { mensagem: string }).mensagem;
    expect(mensagem).toBe(`WS\n$connect\n${ts}\n`);
    // Reconexão assina de novo (ts novo, nunca reaproveita).
    await montarConexaoDoWs(BASE);
    expect(invoke.mock.calls.filter((x) => x[0] === "dispositivo_assinar")).toHaveLength(2);
  });
});

function sessao() {
  return {
    token: "bzr_abc",
    expiraEm: new Date(Date.now() + 3600_000).toISOString(),
    usuario: { id: "u", nome: "M" },
    inatividadeMinutos: null,
    tipoDispositivo: "bancada" as const,
  };
}

describe("subscribeEventos: pausa e retomada com a sessão bloqueada", () => {
  class FakeWs {
    static instancias: FakeWs[] = [];
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    fechado = false;
    constructor(
      public url: string,
      public protocolos?: string[],
    ) {
      FakeWs.instancias.push(this);
    }
    close() {
      this.fechado = true;
    }
  }

  async function carregar() {
    vi.resetModules();
    vi.stubEnv("VITE_SEPARACAO_WS_URL", BASE);
    vi.stubGlobal("WebSocket", FakeWs);
    FakeWs.instancias = [];
    const rt = await import("../src/lib/realtime");
    const sr = await import("../src/lib/sessaoRosto");
    const cd = await import("../src/lib/chaveDispositivo");
    cd.guardarDispositivo({ dispositivoId: "dev-9", tipo: "bancada", nome: "B" });
    return { rt, sr };
  }

  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
  };

  it("bloquear fecha o socket e NÃO reconecta em loop; desbloquear reconecta na hora com assinatura nova", async () => {
    vi.useFakeTimers();
    try {
      const { rt, sr } = await carregar();
      sr.iniciarSessaoRosto(sessao());
      const status: string[] = [];
      const parar = rt.subscribeEventos(["queue.changed"], () => {}, (s) => status.push(s));
      await tick();
      expect(FakeWs.instancias).toHaveLength(1);
      expect(FakeWs.instancias[0]!.protocolos).toEqual(["bearer", "bzr_abc"]);
      FakeWs.instancias[0]!.onopen?.();

      sr.bloquearSessaoRosto();
      expect(FakeWs.instancias[0]!.fechado).toBe(true);
      // Mesmo que o `onclose` do socket antigo dispare, nada de retry: passa muito mais que o backoff máximo.
      FakeWs.instancias[0]!.onclose?.();
      await tick(5 * 60_000);
      expect(FakeWs.instancias).toHaveLength(1);
      expect(status.at(-1)).toBe("disconnected");

      sr.desbloquearSessaoRosto();
      await tick();
      expect(FakeWs.instancias).toHaveLength(2);
      expect(new URL(FakeWs.instancias[1]!.url).searchParams.get("assinatura")).toBe("SIG");
      parar();
      expect(FakeWs.instancias[1]!.fechado).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("sessão que já nasce bloqueada não conecta até desbloquear", async () => {
    vi.useFakeTimers();
    try {
      const { rt, sr } = await carregar();
      sr.iniciarSessaoRosto(sessao());
      sr.bloquearSessaoRosto();
      const parar = rt.subscribeEventos(["queue.changed"], () => {});
      await tick(60_000);
      expect(FakeWs.instancias).toHaveLength(0);
      sr.desbloquearSessaoRosto();
      await tick();
      expect(FakeWs.instancias).toHaveLength(1);
      parar();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
