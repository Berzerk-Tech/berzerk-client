// ProvaDeVida: o aviso de luzes piscando (que a tela inicial da AWS trazia) vem antes da câmera quando o
// desafio é `luz` ou ausente; `movimento` vai direto pra câmera.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const abrirLiveness = vi.fn();
vi.mock("../src/lib/authRosto", async (orig) => {
  const real = await orig<typeof import("../src/lib/authRosto")>();
  return { ...real, abrirLiveness: (f: string) => abrirLiveness(f) };
});
vi.mock("../src/components/rosto/LivenessDetector", () => ({ default: () => <div>CAMERA</div> }));

import { ProvaDeVida } from "../src/components/rosto/ProvaDeVida";
import { desafioDaSessao } from "../src/lib/authRosto";

const base = {
  sessionId: "s1",
  regiao: "us-east-1",
  credenciais: { accessKeyId: "a", secretAccessKey: "b", sessionToken: "c", expiraEm: "2030-01-01T00:00:00Z" },
};

function montar(onCancelar = vi.fn()) {
  render(<ProvaDeVida finalidade="identificar" confirmar={async () => {}} onCancelar={onCancelar} />);
  return onCancelar;
}

beforeEach(() => abrirLiveness.mockReset());
afterEach(cleanup);

describe("desafioDaSessao", () => {
  it("só 'movimento' dispensa o aviso; ausente e desconhecido valem 'luz'", () => {
    expect(desafioDaSessao("movimento")).toBe("movimento");
    expect(desafioDaSessao("luz")).toBe("luz");
    expect(desafioDaSessao(undefined)).toBe("luz");
    expect(desafioDaSessao("outro")).toBe("luz");
  });
});

describe("ProvaDeVida e o desafio da sessão", () => {
  it("luz: mostra o aviso e só abre a câmera depois de Continuar", async () => {
    abrirLiveness.mockResolvedValue({ ...base, desafio: "luz" });
    montar();
    expect(await screen.findByText("A tela vai piscar em cores por alguns segundos.")).toBeTruthy();
    expect(screen.queryByText("CAMERA")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    expect(await screen.findByText("CAMERA")).toBeTruthy();
  });

  it("luz: Cancelar no aviso sai sem abrir a câmera", async () => {
    abrirLiveness.mockResolvedValue({ ...base, desafio: "luz" });
    const onCancelar = montar();
    await screen.findByText("A tela vai piscar em cores por alguns segundos.");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onCancelar).toHaveBeenCalled();
    expect(screen.queryByText("CAMERA")).toBeNull();
  });

  it("movimento: vai direto pra câmera, sem aviso", async () => {
    abrirLiveness.mockResolvedValue({ ...base, desafio: "movimento" });
    montar();
    expect(await screen.findByText("CAMERA")).toBeTruthy();
    expect(screen.queryByText("A tela vai piscar em cores por alguns segundos.")).toBeNull();
  });

  it("sem o campo (API antiga): trata como luz", async () => {
    abrirLiveness.mockResolvedValue({ ...base });
    montar();
    await waitFor(() => expect(screen.getByRole("button", { name: "Continuar" })).toBeTruthy());
    expect(screen.queryByText("CAMERA")).toBeNull();
  });
});
