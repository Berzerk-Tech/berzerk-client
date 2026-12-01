// Máquina de estados da sessão por rosto: nenhuma → ativa → bloqueada → ativa (mesmo rosto) / outra sessão.

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async (..._a: unknown[]) => undefined as unknown);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import {
  bloquearSessaoRosto,
  carregarSessaoRosto,
  desbloquearSessaoRosto,
  getEstadoSessaoRosto,
  getSessaoRostoSync,
  iniciarSessaoRosto,
  interpretarSessaoGuardada,
  limparSessaoRosto,
  onSessaoRostoChange,
  sessaoRostoBloqueada,
  type DadosSessaoRosto,
} from "../src/lib/sessaoRosto";

const dados = (token = "bzr_abc", extra: Partial<DadosSessaoRosto> = {}): DadosSessaoRosto => ({
  token,
  expiraEm: new Date(Date.now() + 3600_000).toISOString(),
  usuario: { id: "u1", nome: "Maria" },
  inatividadeMinutos: 10,
  tipoDispositivo: "bancada",
  ...extra,
});

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  limparSessaoRosto();
});

describe("estados", () => {
  it("nenhuma → ativa → bloqueada → ativa, avisando cada mudança", () => {
    const vistos: string[] = [];
    const parar = onSessaoRostoChange((e) => vistos.push(e.estado));
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    iniciarSessaoRosto(dados());
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
    bloquearSessaoRosto();
    expect(sessaoRostoBloqueada()).toBe(true);
    // A sessão bloqueada continua tendo token (precisa pra desbloquear, sair e devolver o lote).
    expect(getSessaoRostoSync()?.token).toBe("bzr_abc");
    desbloquearSessaoRosto("2099-01-01T00:00:00.000Z");
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
    expect(getSessaoRostoSync()?.expiraEm).toBe("2099-01-01T00:00:00.000Z");
    limparSessaoRosto();
    parar();
    expect(vistos).toEqual(["ativa", "bloqueada", "ativa", "nenhuma"]);
  });

  it("bloquear é idempotente e sem sessão não faz nada", () => {
    bloquearSessaoRosto();
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    iniciarSessaoRosto(dados());
    bloquearSessaoRosto();
    const n = vi.fn();
    const parar = onSessaoRostoChange(n);
    bloquearSessaoRosto();
    parar();
    expect(n).not.toHaveBeenCalled();
  });

  it("persiste no cofre do SO (comandos Rust), nunca no localStorage", () => {
    iniciarSessaoRosto(dados("bzr_cofre"));
    const guardar = invoke.mock.calls.find((c) => c[0] === "sessao_rosto_guardar");
    expect(guardar).toBeTruthy();
    expect(JSON.parse((guardar![1] as { json: string }).json)).toMatchObject({ token: "bzr_cofre", bloqueada: false });
    expect(localStorage.length).toBe(0);
    bloquearSessaoRosto();
    const ultimo = invoke.mock.calls.filter((c) => c[0] === "sessao_rosto_guardar").at(-1)!;
    expect(JSON.parse((ultimo[1] as { json: string }).json).bloqueada).toBe(true);
    limparSessaoRosto();
    expect(invoke).toHaveBeenCalledWith("sessao_rosto_apagar");
  });

  it("troca de usuário: sessão nova entra como ativa com outro token", () => {
    iniciarSessaoRosto(dados("bzr_a"));
    bloquearSessaoRosto();
    iniciarSessaoRosto(dados("bzr_b", { usuario: { id: "u2", nome: "João" } }));
    expect(getEstadoSessaoRosto().estado).toBe("ativa");
    expect(getSessaoRostoSync()?.usuario.nome).toBe("João");
  });
});

describe("carregarSessaoRosto (boot)", () => {
  it("relê do cofre, inclusive o estado bloqueado", async () => {
    invoke.mockResolvedValueOnce(JSON.stringify({ ...dados("bzr_boot"), bloqueada: true }));
    await carregarSessaoRosto();
    expect(getEstadoSessaoRosto().estado).toBe("bloqueada");
  });

  it("sessão expirada ou ilegível some do cofre", async () => {
    invoke.mockResolvedValueOnce(JSON.stringify({ ...dados("bzr_velha"), expiraEm: "2020-01-01T00:00:00.000Z" }));
    await carregarSessaoRosto();
    expect(getEstadoSessaoRosto().estado).toBe("nenhuma");
    expect(invoke).toHaveBeenCalledWith("sessao_rosto_apagar");
  });

  it("interpretarSessaoGuardada recusa token sem o prefixo bzr_ e JSON quebrado", () => {
    expect(interpretarSessaoGuardada(JSON.stringify(dados("xyz")), Date.now())).toBeNull();
    expect(interpretarSessaoGuardada("{", Date.now())).toBeNull();
    expect(interpretarSessaoGuardada(JSON.stringify(dados("bzr_ok")), Date.now())?.estado).toBe("ativa");
  });
});

describe("guarda de teclado", () => {
  it("bloqueada: keydown não chega nos listeners da window; ativa: chega", () => {
    const ouvinte = vi.fn();
    window.addEventListener("keydown", ouvinte, true);
    iniciarSessaoRosto(dados());
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(ouvinte).toHaveBeenCalledTimes(1);
    bloquearSessaoRosto();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(ouvinte).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", ouvinte, true);
  });
});

describe("teclado e foco com a sessão bloqueada", () => {
  function montar() {
    const fora = document.createElement("button"); // ex.: item de popover em portal, fora da árvore `inert`
    fora.textContent = "item";
    document.body.appendChild(fora);
    const livre = document.createElement("div");
    livre.setAttribute("data-berzerk-teclado-livre", "");
    const dentro = document.createElement("button");
    livre.appendChild(dentro);
    document.body.appendChild(livre);
    return { fora, dentro, limpar: () => (fora.remove(), livre.remove()) };
  }

  it("ao bloquear tira o foco de quem o tinha", () => {
    const { fora, limpar } = montar();
    iniciarSessaoRosto(dados());
    fora.focus();
    expect(document.activeElement).toBe(fora);
    bloquearSessaoRosto();
    expect(document.activeElement).not.toBe(fora);
    limpar();
  });

  it("Enter/Tab/Espaço fora do overlay: sem ação padrão e sem chegar nos listeners da window", () => {
    const { fora, limpar } = montar();
    const aviso = vi.fn();
    window.addEventListener("keydown", aviso);
    window.addEventListener("keyup", aviso);
    iniciarSessaoRosto(dados());
    bloquearSessaoRosto();
    for (const [tipo, key] of [["keydown", "Enter"], ["keydown", "Tab"], ["keyup", " "], ["keydown", "Escape"]] as const) {
      const ev = new KeyboardEvent(tipo, { key, bubbles: true, cancelable: true });
      fora.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(aviso).not.toHaveBeenCalled();
    window.removeEventListener("keydown", aviso);
    window.removeEventListener("keyup", aviso);
    limpar();
  });

  it("dentro da zona livre (overlay/atualização) a ação padrão fica, mas a window continua sem receber", () => {
    const { dentro, limpar } = montar();
    const aviso = vi.fn();
    window.addEventListener("keydown", aviso);
    iniciarSessaoRosto(dados());
    bloquearSessaoRosto();
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    dentro.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(aviso).not.toHaveBeenCalled();
    window.removeEventListener("keydown", aviso);
    limpar();
  });

  it("sessão ativa: nada disso vale", () => {
    const { fora, limpar } = montar();
    iniciarSessaoRosto(dados());
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    fora.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    limpar();
  });
});
