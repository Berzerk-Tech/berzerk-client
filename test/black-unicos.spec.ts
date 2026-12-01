import { beforeEach, describe, expect, it, vi } from "vitest";
import { definirBlack } from "../src/lib/blackPreferencia";
import { _resetBlack, carregarBlack } from "../src/services/black";
import { getUnicos, getUnicosPedidos, reservarImpressaoManual, separarUnico } from "../src/services/expedicao";

type Opts = { query?: Record<string, string | undefined>; body?: Record<string, unknown> };
const chamadas: Array<{ path: string; opts?: Opts }> = [];
let ativo = true;

vi.mock("../src/lib/api", async () => {
  const real = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...real,
    apiRequest: (path: string, opts?: Opts) => {
      chamadas.push({ path, opts });
      if (path === "/separacao/black") {
        return Promise.resolve({ ativo, validoAte: null, calculadoEm: null, totais: { itens: 0, pecas: 0, pedidos: 0 }, itens: [], podeVerLotes: false });
      }
      if (path === "/expedicao/unicos/pedidos") return Promise.resolve({ pedidos: [] });
      return Promise.resolve({ grupos: [] });
    },
  };
});

const ultima = (path: string) => [...chamadas].reverse().find((c) => c.path === path)!;

describe("BLACK na fila Únicos", () => {
  beforeEach(() => {
    chamadas.length = 0;
    ativo = true;
    _resetBlack();
    definirBlack(false);
  });

  it("ligado e ativo no servidor: as 4 rotas levam black", async () => {
    definirBlack(true);
    await carregarBlack();
    await getUnicos();
    await getUnicosPedidos("Leg Day", "G", null);
    await separarUnico({ rfidTags: ["E1"] });
    await reservarImpressaoManual({ estampa: "Leg Day", tamanho: "G", cor: null });
    expect(ultima("/expedicao/unicos").opts?.query?.black).toBe("1");
    expect(ultima("/expedicao/unicos/pedidos").opts?.query?.black).toBe("1");
    expect(ultima("/expedicao/unicos/separar").opts?.body?.black).toBe(true);
    expect(ultima("/expedicao/unicos/impressao-manual/reservar").opts?.body?.black).toBe(true);
  });

  it("desligado na estação ou desligado pela gestão: nada muda", async () => {
    await carregarBlack();
    await getUnicos();
    expect(ultima("/expedicao/unicos").opts).toBeUndefined();

    definirBlack(true);
    ativo = false;
    _resetBlack();
    await carregarBlack();
    await separarUnico({ rfidTags: ["E1"] });
    expect(ultima("/expedicao/unicos/separar").opts?.body?.black).toBeUndefined();
  });
});
