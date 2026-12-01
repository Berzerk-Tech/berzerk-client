// Login: a bancada NÃO registrada fica igual a antes (Google + link discreto "Registrar esta bancada");
// registrada vira "Entrar com o rosto" como ação principal; registrada com o rosto desligado no servidor
// volta só ao Google, com aviso.

import { cleanup, render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (cmd: string, _a?: unknown): Promise<unknown> => {
  if (cmd === "dispositivo_gerar_chave") return "SPKI_B64";
  return undefined;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.10.6" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../src/components/rosto/ProvaDeVida", () => ({ ProvaDeVida: () => <div>PROVA</div> }));

import { Login } from "../src/components/Login";
import { apagarDispositivo, getDispositivo, guardarDispositivo } from "../src/lib/chaveDispositivo";
import { __religarRosto, marcarRostoDesligado } from "../src/lib/rostoDesligado";

beforeEach(async () => {
  localStorage.clear();
  await apagarDispositivo();
  __religarRosto();
  invoke.mockClear();
  vi.stubEnv("VITE_SEPARACAO_API_URL", "https://api.test/api");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("tela de login", () => {
  it("não registrada: só Google + 'Registrar esta bancada' (nada de rosto)", () => {
    render(<Login />);
    expect(screen.getByText("Entrar com Google")).toBeTruthy();
    expect(screen.getByText("Registrar esta bancada")).toBeTruthy();
    expect(screen.queryByText("Entrar com o rosto")).toBeNull();
  });

  it("registrada: 'Entrar com o rosto' é a principal e o Google segue como alternativa", () => {
    guardarDispositivo({ dispositivoId: "d", tipo: "bancada", nome: "B1" });
    render(<Login />);
    expect(screen.getByText("Entrar com o rosto")).toBeTruthy();
    expect(screen.getByText("Entrar com Google")).toBeTruthy();
    expect(screen.getByText(/Liberar com supervisor/)).toBeTruthy();
    expect(screen.queryByText("Registrar esta bancada")).toBeNull();
    fireEvent.click(screen.getByText("Entrar com o rosto"));
    expect(screen.getByText("PROVA")).toBeTruthy();
  });

  it("registrada mas o servidor disse auth_rosto_desligado: só Google e aviso", () => {
    guardarDispositivo({ dispositivoId: "d", tipo: "bancada", nome: "B1" });
    render(<Login />);
    act(() => marcarRostoDesligado());
    expect(screen.queryByText("Entrar com o rosto")).toBeNull();
    expect(screen.getByText("Login por rosto ainda não está ligado.")).toBeTruthy();
    expect(screen.getByText("Entrar com Google")).toBeTruthy();
  });

  it("registrar: código com espaço/hífen/minúsculas é normalizado e a chave só nasce no cofre ao enviar", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        const corpo = JSON.parse(init.body as string);
        expect(corpo.codigo).toBe("ABCD2345");
        expect(corpo.chavePublica).toBe("SPKI_B64");
        expect(corpo.plataforma).toBeTruthy();
        return new Response(JSON.stringify({ dispositivoId: "novo-id", tipo: "bancada", nome: "Bancada 7" }), { status: 201 });
      }),
    );
    render(<Login />);
    fireEvent.click(screen.getByText("Registrar esta bancada"));
    const campo = screen.getByLabelText("Código de registro") as HTMLInputElement;
    fireEvent.change(campo, { target: { value: "abcd-23 45" } });
    expect(campo.value).toBe("ABCD 2345");
    expect(invoke).not.toHaveBeenCalledWith("dispositivo_gerar_chave", undefined);
    fireEvent.click(screen.getByText("Registrar"));
    await waitFor(() => expect(getDispositivo()?.dispositivoId).toBe("novo-id"));
    expect(screen.getByText("Entrar com o rosto")).toBeTruthy();
  });

  it("registro que falha apaga a chave gerada e explica (404 pareamento_invalido)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ code: "pareamento_invalido" }), { status: 404 })),
    );
    render(<Login />);
    fireEvent.click(screen.getByText("Registrar esta bancada"));
    fireEvent.change(screen.getByLabelText("Código de registro"), { target: { value: "ABCD2345" } });
    fireEvent.click(screen.getByText("Registrar"));
    await waitFor(() => expect(screen.getByText(/Código inválido, expirado ou já usado/)).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith("dispositivo_gerar_chave", undefined);
    expect(invoke).toHaveBeenCalledWith("dispositivo_apagar", undefined);
    expect(getDispositivo()).toBeNull();
  });

  it("código fora do alfabeto (com 0/O/1/I) não gera chave nenhuma", async () => {
    render(<Login />);
    fireEvent.click(screen.getByText("Registrar esta bancada"));
    fireEvent.change(screen.getByLabelText("Código de registro"), { target: { value: "ABCD1O01" } });
    fireEvent.click(screen.getByText("Registrar"));
    await waitFor(() => expect(screen.getByText(/O código tem 8 letras e números/)).toBeTruthy());
    expect(invoke).not.toHaveBeenCalledWith("dispositivo_gerar_chave", undefined);
  });
});
