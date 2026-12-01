// `apiRequest` com e sem sessão por rosto: assinatura do dispositivo, hash do corpo, relógio e o tratamento
// global dos 401/409 do login por rosto. Sem sessão por rosto o pedido continua exatamente como era.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (cmd === "dispositivo_assinar") return "ASSINATURA_DER_B64";
  return undefined;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.10.6" }));
const getIdToken = vi.fn(async (): Promise<string | null> => null);
vi.mock("../src/lib/cognito", () => ({ getIdToken: () => getIdToken(), sair: vi.fn(), getSessaoSync: () => null, onSessaoChange: () => () => {} }));

import { ApiError, apiRequest, ehSessaoBloqueada } from "../src/lib/api";
import { sha256Hex } from "../src/lib/assinatura";
import { getDispositivo, guardarDispositivo } from "../src/lib/chaveDispositivo";
import { __zerarRelogio, deslocamentoAtualMs } from "../src/lib/relogio";
import { __religarRosto, rostoDesligado } from "../src/lib/rostoDesligado";
import {
  bloquearSessaoRosto,
  getEstadoSessaoRosto,
  iniciarSessaoRosto,
  limparSessaoRosto,
  sessaoRostoBloqueada,
} from "../src/lib/sessaoRosto";
import { takeLogoutReason } from "../src/lib/idleSession";

type Chamada = { url: string; init: RequestInit; headers: Record<string, string> };
let chamadas: Chamada[] = [];
let respostas: Array<Response | Error> = [];

function resposta(status: number, corpo: unknown, headers: Record<string, string> = {}): Response {
  return new Response(corpo === null ? null : JSON.stringify(corpo), { status, headers });
}

beforeEach(() => {
  chamadas = [];
  respostas = [];
  invoke.mockClear();
  getIdToken.mockReset();
  getIdToken.mockResolvedValue(null);
  vi.stubEnv("VITE_SEPARACAO_API_URL", "https://api.test/api");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      chamadas.push({ url, init, headers: init.headers as Record<string, string> });
      const r = respostas.shift() ?? resposta(200, {});
      if (r instanceof Error) throw r;
      return r;
    }),
  );
  limparSessaoRosto();
  __zerarRelogio();
  __religarRosto();
  localStorage.clear();
  guardarDispositivo({ dispositivoId: "dev-1", tipo: "bancada", nome: "Bancada 3" });
  takeLogoutReason();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const sessao = (token = "bzr_tok") => ({
  token,
  expiraEm: new Date(Date.now() + 3600_000).toISOString(),
  usuario: { id: "u1", nome: "Maria" },
  inatividadeMinutos: 10,
  tipoDispositivo: "bancada" as const,
});

function mensagemAssinada(): string {
  const c = invoke.mock.calls.find((x) => x[0] === "dispositivo_assinar");
  return (c![1] as { mensagem: string }).mensagem;
}

describe("sem sessão por rosto (Google): igual a antes", () => {
  it("rota comum não leva headers de dispositivo; Bearer é o id token", async () => {
    getIdToken.mockResolvedValue("google-id-token");
    respostas.push(resposta(200, { ok: true }));
    await apiRequest("/separacao/me");
    const h = chamadas[0]!.headers;
    expect(h.Authorization).toBe("Bearer google-id-token");
    expect(h["X-Berzerk-Client-Version"]).toBe("0.10.6");
    expect(Object.keys(h).some((k) => k.toLowerCase().startsWith("x-berzerk-dispositivo"))).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith("dispositivo_assinar", expect.anything());
  });

  it("POST comum continua JSON sem assinatura", async () => {
    getIdToken.mockResolvedValue("g");
    await apiRequest("/separacao/claim", { method: "POST", body: { a: 1 } });
    expect(chamadas[0]!.init.body).toBe('{"a":1}');
    expect(chamadas[0]!.headers["Content-Type"]).toBe("application/json");
    expect(chamadas[0]!.headers["x-berzerk-dispositivo-assinatura"]).toBeUndefined();
  });
});

describe("com sessão por rosto", () => {
  it("assina TODA request: Bearer bzr_, 3 headers e mensagem METODO/caminho/ts/hash do corpo exato", async () => {
    iniciarSessaoRosto(sessao());
    const corpo = { livenessSessionId: "ab12cd34ef", obs: "José" };
    await apiRequest("/separacao/lote/devolver", { method: "POST", body: corpo });
    const c = chamadas[0]!;
    expect(c.headers.Authorization).toBe("Bearer bzr_tok");
    expect(c.headers["x-berzerk-dispositivo"]).toBe("dev-1");
    expect(c.headers["x-berzerk-dispositivo-assinatura"]).toBe("ASSINATURA_DER_B64");
    const ts = c.headers["x-berzerk-dispositivo-ts"]!;
    expect(Number(ts)).toBeGreaterThan(1_700_000_000_000);
    // O hash é dos bytes EXATOS enviados no fetch.
    const enviado = c.init.body as string;
    expect(mensagemAssinada()).toBe(`POST\n/api/separacao/lote/devolver\n${ts}\n${await sha256Hex(enviado)}`);
  });

  it("GET com query assina o caminho COM a query e corpo vazio no último campo", async () => {
    iniciarSessaoRosto(sessao());
    await apiRequest("/separacao/queues", { query: { dateFrom: "2026-12-01", x: undefined } });
    expect(chamadas[0]!.url).toBe("https://api.test/api/separacao/queues?dateFrom=2026-12-01");
    const ts = chamadas[0]!.headers["x-berzerk-dispositivo-ts"]!;
    expect(mensagemAssinada()).toBe(`GET\n/api/separacao/queues?dateFrom=2026-12-01\n${ts}\n`);
  });

  it("rota assinada SEM sessão (liveness): headers de dispositivo, sem Bearer bzr_", async () => {
    getIdToken.mockResolvedValue(null);
    respostas.push(resposta(201, { sessionId: "s" }));
    await apiRequest("/auth/rosto/liveness", { method: "POST", body: { finalidade: "identificar" } });
    const h = chamadas[0]!.headers;
    expect(h["x-berzerk-dispositivo"]).toBe("dev-1");
    expect(h.Authorization).toBeUndefined();
    expect(mensagemAssinada()).toMatch(/^POST\n\/api\/auth\/rosto\/liveness\n\d+\n[0-9a-f]{64}$/);
  });

  it("Bearer avulso (liberar-sso): usa o token do supervisor e ainda assina", async () => {
    await apiRequest("/auth/rosto/liberar-sso", { method: "POST", body: { usuarioId: "u", motivo: "teste" }, bearer: "id-token-supervisor" });
    expect(chamadas[0]!.headers.Authorization).toBe("Bearer id-token-supervisor");
    expect(chamadas[0]!.headers["x-berzerk-dispositivo-assinatura"]).toBe("ASSINATURA_DER_B64");
  });

  it("relógio: 401 motivo relogio com date no servidor recalcula e repete UMA vez", async () => {
    iniciarSessaoRosto(sessao());
    const servidor = new Date(Date.now() + 600_000).toUTCString(); // servidor 10 min à frente
    respostas.push(resposta(401, { code: "dispositivo_nao_autorizado", motivo: "relogio" }, { date: servidor }));
    respostas.push(resposta(200, { ok: 1 }));
    await expect(apiRequest("/separacao/me")).resolves.toEqual({ ok: 1 });
    expect(chamadas).toHaveLength(2);
    expect(deslocamentoAtualMs()).toBeGreaterThan(590_000);
    const ts1 = Number(chamadas[0]!.headers["x-berzerk-dispositivo-ts"]);
    const ts2 = Number(chamadas[1]!.headers["x-berzerk-dispositivo-ts"]);
    expect(ts2 - ts1).toBeGreaterThan(590_000);
  });

  it("relógio errado que continua errado: mensagem clara e sem terceira tentativa", async () => {
    iniciarSessaoRosto(sessao());
    const date = new Date().toUTCString();
    const r = () => resposta(401, { code: "dispositivo_nao_autorizado", motivo: "relogio" }, { date });
    respostas.push(r(), r(), r());
    const erro = await apiRequest("/separacao/me").catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ApiError);
    expect((erro as ApiError).message).toMatch(/relógio deste computador/);
    expect(chamadas).toHaveLength(2);
  });

  it("relógio sem header date (CORS ainda não expõe): não repete, só avisa", async () => {
    iniciarSessaoRosto(sessao());
    respostas.push(resposta(401, { code: "dispositivo_nao_autorizado", motivo: "relogio" }));
    const erro = await apiRequest("/separacao/me").catch((e: unknown) => e);
    expect((erro as ApiError).message).toMatch(/relógio/);
    expect(chamadas).toHaveLength(1);
  });

  it("401 sessao_rosto_bloqueada → estado bloqueada; depois só desbloquear/sair/devolver passam", async () => {
    iniciarSessaoRosto(sessao());
    respostas.push(resposta(401, { code: "sessao_rosto_bloqueada" }));
    const erro = await apiRequest("/separacao/queues").catch((e: unknown) => e);
    expect(ehSessaoBloqueada(erro)).toBe(true);
    expect(sessaoRostoBloqueada()).toBe(true);

    // Polling em segundo plano: rejeitado localmente, sem rede, sem toast, sem logout.
    const antes = chamadas.length;
    const poll = await apiRequest("/separacao/queues").catch((e: unknown) => e);
    expect(ehSessaoBloqueada(poll)).toBe(true);
    expect(chamadas).toHaveLength(antes);
    expect(getEstadoSessaoRosto().estado).toBe("bloqueada");

    for (const rota of ["/auth/rosto/desbloquear", "/auth/rosto/sair", "/separacao/lote/devolver"]) {
      await apiRequest(rota, { method: "POST", body: {} });
    }
    expect(chamadas).toHaveLength(antes + 3);
    // Ainda bloqueada, assinando com o token da sessão bloqueada.
    expect(chamadas.at(-1)!.headers.Authorization).toBe("Bearer bzr_tok");
  });

  it("401 sessao_rosto_invalida limpa a sessão e deixa o aviso pro Login", async () => {
    iniciarSessaoRosto(sessao());
    respostas.push(resposta(401, { code: "sessao_rosto_invalida" }));
    await apiRequest("/separacao/me").catch(() => undefined);
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    expect(takeLogoutReason()).toMatchObject({ kind: "aviso" });
  });

  it("resposta atrasada de uma sessão antiga não derruba a sessão nova", async () => {
    iniciarSessaoRosto(sessao("bzr_velha"));
    respostas.push(resposta(401, { code: "sessao_rosto_invalida" }));
    // A sessão muda entre o envio e a resposta.
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      iniciarSessaoRosto(sessao("bzr_nova"));
      return resposta(401, { code: "sessao_rosto_invalida" });
    });
    await apiRequest("/separacao/me").catch(() => undefined);
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
  });

  it("dispositivo revogado/desconhecido: apaga a chave, o registro e a sessão, com aviso", async () => {
    iniciarSessaoRosto(sessao());
    respostas.push(resposta(401, { code: "dispositivo_nao_autorizado", motivo: "revogado" }));
    const erro = await apiRequest("/separacao/me").catch((e: unknown) => e);
    expect((erro as ApiError).message).toMatch(/desvinculada/);
    expect(invoke).toHaveBeenCalledWith("dispositivo_apagar", undefined);
    expect(getDispositivo()).toBeNull();
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    expect(takeLogoutReason()).toMatchObject({ kind: "aviso", message: expect.stringMatching(/desvinculada/) });
  });

  it("409 auth_rosto_desligado marca o rosto como desligado nesta execução", async () => {
    respostas.push(resposta(409, { code: "auth_rosto_desligado" }));
    await apiRequest("/auth/rosto/liveness", { method: "POST", body: { finalidade: "identificar" } }).catch(() => undefined);
    expect(rostoDesligado()).toBe(true);
  });

  it("409 desligado com sessão por rosto (bloqueada) limpa a sessão e deixa o aviso pro Login", async () => {
    iniciarSessaoRosto(sessao());
    bloquearSessaoRosto();
    respostas.push(resposta(409, { code: "auth_rosto_desligado" }));
    await apiRequest("/auth/rosto/liveness", { method: "POST", body: { finalidade: "desbloquear" } }).catch(() => undefined);
    expect(rostoDesligado()).toBe(true);
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    expect(takeLogoutReason()).toMatchObject({ kind: "aviso", message: expect.stringMatching(/não está ligado/) });
  });

  it("rotas assinadas sem sessão NUNCA levam o Bearer bzr_ e passam pelo bloqueio local", async () => {
    iniciarSessaoRosto(sessao());
    bloquearSessaoRosto();
    for (const rota of ["/auth/rosto/liveness", "/auth/rosto/identificar", "/auth/rosto/liberar"]) {
      await apiRequest(rota, { method: "POST", body: { livenessSessionId: "ab12cd34ef", finalidade: "liberar" } });
    }
    await apiRequest("/auth/rosto/usuarios", { query: { busca: "ana" } });
    expect(chamadas).toHaveLength(4);
    for (const c of chamadas) {
      expect(c.headers.Authorization).toBeUndefined();
      expect(c.headers["x-berzerk-dispositivo-assinatura"]).toBe("ASSINATURA_DER_B64");
    }
    // liberar-sso leva o JWT do supervisor, nunca o bzr_.
    await apiRequest("/auth/rosto/liberar-sso", { method: "POST", body: {}, bearer: "jwt-supervisor" });
    expect(chamadas.at(-1)!.headers.Authorization).toBe("Bearer jwt-supervisor");
  });

  it("403 sessao_rosto_fora_do_escopo é erro comum: nada muda na sessão", async () => {
    iniciarSessaoRosto(sessao());
    respostas.push(resposta(403, { code: "sessao_rosto_fora_do_escopo" }));
    const erro = await apiRequest("/qualquer").catch((e: unknown) => e);
    expect((erro as ApiError).status).toBe(403);
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
  });

  it("o token e a assinatura nunca vão pro console", async () => {
    const espiao = vi.spyOn(console, "warn");
    const log = vi.spyOn(console, "log");
    iniciarSessaoRosto(sessao("bzr_segredo"));
    await apiRequest("/separacao/me");
    for (const c of [...espiao.mock.calls, ...log.mock.calls]) {
      expect(JSON.stringify(c)).not.toContain("bzr_segredo");
      expect(JSON.stringify(c)).not.toContain("ASSINATURA_DER_B64");
    }
  });
});
