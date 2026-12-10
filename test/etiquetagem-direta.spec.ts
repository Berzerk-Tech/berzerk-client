import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../src/lib/api", async (orig) => {
  const real = await orig<typeof import("../src/lib/api")>();
  return { ...real, apiRequest: vi.fn(async () => ({ id: "job-1" })) };
});

import { apiRequest, ApiError } from "../src/lib/api";
import {
  CONFIRMAR_A_CADA,
  destinoDireto,
  executarImpressaoDireta,
  imprimirDireto,
  mensagemErroDireta,
  type DiretoDeps,
} from "../src/lib/etiquetagemDireta";
import { getDeviceConfig, setEtiquetagemDireta } from "../src/lib/devices";
import {
  contarPresos,
  definirDesfecho,
  marcarEnviando,
  presosDoJob,
  registrarPendentes,
  temPendencia,
  type FlushDeps,
} from "../src/lib/etiquetagemDiretaPendentes";
import { createPrintJob } from "../src/services/printJobs";
import type { EtiquetaAlocada } from "../src/services/printJobs";

beforeEach(() => {
  localStorage.clear();
});

function etiquetas(n: number, jaImpressas = 0): EtiquetaAlocada[] {
  return Array.from({ length: n }, (_, i) => ({
    ordem: i + 1,
    epc: (i + 1).toString(16).toUpperCase().padStart(24, "0"),
    ean13: "7896077967424",
    sku: "SKU",
    tamanho: "M",
    descricao: "x".repeat(100),
    impressoEm: i < jaImpressas ? "2026-12-10T10:00:00Z" : null,
  }));
}

function montar(n: number, opts: { jaImpressas?: number } = {}) {
  const log: string[] = [];
  const deps: DiretoDeps = {
    alocar: vi.fn(async () => {
      log.push("alocar");
      return etiquetas(n, opts.jaImpressas ?? 0);
    }),
    enviar: vi.fn(async (_d, et) => {
      log.push(`enviar:${et.epcHex}`);
    }),
    confirmar: vi.fn(async (_j, epcs) => {
      log.push(`confirmar:${epcs.length}`);
    }),
    esperar: vi.fn(async () => {}),
  };
  return { deps, log };
}

describe("executarImpressaoDireta", () => {
  it("aloca, imprime em série na ordem, confirma a cada 25 e no fim", async () => {
    const { deps, log } = montar(60);
    const progresso: number[] = [];
    const r = await executarImpressaoDireta(
      { jobId: "j", destino: "fila:T820", sinal: { interrompido: false }, onProgresso: (f) => progresso.push(f) },
      deps,
    );
    expect(r).toMatchObject({ parada: "completo", impressas: 60, total: 60, semRegistro: 0 });
    expect(log[0]).toBe("alocar");
    const enviados = log.filter((l) => l.startsWith("enviar:"));
    expect(enviados[0]).toBe("enviar:000000000000000000000001");
    expect(enviados[59]).toBe("enviar:00000000000000000000003C");
    expect(log.filter((l) => l.startsWith("confirmar:"))).toEqual([
      `confirmar:${CONFIRMAR_A_CADA}`,
      `confirmar:${CONFIRMAR_A_CADA}`,
      "confirmar:10",
    ]);
    // confirmação dos 25 vem logo depois do 25º envio
    expect(log[25 + 1]).toBe(`confirmar:${CONFIRMAR_A_CADA}`);
    expect(progresso.at(-1)).toBe(60);
  });

  it("trunca a descrição a 80 e manda confirmar:false", async () => {
    const { deps } = montar(1);
    await executarImpressaoDireta({ jobId: "j", destino: "tcp:h", sinal: { interrompido: false } }, deps);
    const [destino, et] = (deps.enviar as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(destino).toBe("tcp:h");
    expect(et).toMatchObject({ ean: "7896077967424", confirmar: false });
    expect(et.descricao).toHaveLength(80);
  });

  it("retomada pula as etiquetas com impressoEm", async () => {
    const { deps, log } = montar(10, { jaImpressas: 4 });
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(log.filter((l) => l.startsWith("enviar:"))).toHaveLength(6);
    expect(r).toMatchObject({ parada: "completo", impressas: 10, total: 10 });
  });

  it("erro de impressão: 1 nova tentativa, depois para e confirma o que saiu", async () => {
    const { deps, log } = montar(5);
    let chamadas = 0;
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async (_d, et) => {
      chamadas++;
      if (et.epcHex.endsWith("3")) throw new Error("sem papel");
      log.push(`enviar:${et.epcHex}`);
    });
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(chamadas).toBe(4); // 1, 2, 3 (falha) e a nova tentativa do 3
    expect(deps.esperar).toHaveBeenCalledWith(1000);
    // a etiqueta 3 (falhou 2x) fica marcada e é registrada: não dá pra saber se saiu
    expect(r).toMatchObject({ parada: "erro_impressao", impressas: 3, total: 5, erro: "sem papel" });
    expect(log.at(-1)).toBe("confirmar:3");
    expect(contarPresos()).toBe(0);
  });

  it("tentativa única que funciona na segunda não para o job", async () => {
    const { deps } = montar(2);
    let primeira = true;
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      if (primeira) {
        primeira = false;
        throw new Error("engasgou");
      }
    });
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(r.parada).toBe("completo");
  });

  it("interromper para depois da etiqueta em curso e confirma", async () => {
    const { deps, log } = montar(10);
    const sinal = { interrompido: false };
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async (_d, et) => {
      log.push(`enviar:${et.epcHex}`);
      if (et.epcHex.endsWith("3")) sinal.interrompido = true;
    });
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal }, deps);
    expect(r).toMatchObject({ parada: "interrompido", impressas: 3, total: 10 });
    expect(log.filter((l) => l.startsWith("enviar:"))).toHaveLength(3);
    expect(log.at(-1)).toBe("confirmar:3");
  });

  it("falha de rede no impressos: 3 tentativas e para de imprimir", async () => {
    const { deps } = montar(60);
    (deps.confirmar as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("offline"));
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(deps.confirmar).toHaveBeenCalledTimes(3);
    expect(deps.enviar).toHaveBeenCalledTimes(CONFIRMAR_A_CADA);
    expect(r).toMatchObject({ parada: "erro_registro", impressas: 0, semRegistro: CONFIRMAR_A_CADA, erro: "offline" });
  });

  it("impressos que falha uma vez e passa na segunda segue normal", async () => {
    const { deps } = montar(25);
    (deps.confirmar as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValue(undefined);
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(r).toMatchObject({ parada: "completo", impressas: 25 });
  });
});

describe("imprimirDireto (formato do caminho iTAG)", () => {
  it("completo vira sucesso com a contagem", async () => {
    const { deps } = montar(3);
    const r = await imprimirDireto({ jobId: "j", destino: "d" }, deps);
    expect(r).toMatchObject({ success: true, count: 3, requestedCount: 3, partial: false });
  });

  it("parcial vira falha com 'X de N impressas'", async () => {
    const { deps } = montar(4);
    (deps.enviar as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("ruim"));
    const r = await imprimirDireto({ jobId: "j", destino: "d" }, deps);
    expect(r).toMatchObject({ success: false });
    expect((r as { error: string }).error).toContain("1 de 4 impressas");
  });

  it("recusa dois jobs diretos ao mesmo tempo", async () => {
    const { deps } = montar(2);
    let solta!: () => void;
    (deps.alocar as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((res) => (solta = () => res(etiquetas(2)))),
    );
    const a = imprimirDireto({ jobId: "j", destino: "d" }, deps);
    const b = await imprimirDireto({ jobId: "k", destino: "d" }, deps);
    expect(b).toMatchObject({ success: false });
    solta();
    expect(await a).toMatchObject({ success: true });
  });
});

describe("mensagens de erro", () => {
  it("emissao_nexus_desligada, job_grande_demais e 400", () => {
    expect(mensagemErroDireta(new ApiError(409, "x", { error: "emissao_nexus_desligada" }))).toContain(
      "A impressão direta está desligada no Nexus.",
    );
    expect(mensagemErroDireta(new ApiError(422, "x", { error: "job_grande_demais", maximo: 5000 }))).toContain("5000");
    expect(mensagemErroDireta(new ApiError(400, "validation"))).toContain("ainda não tem a impressão direta");
  });
});

describe("flag desligada: caminho da iTAG intacto", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(apiRequest).mockClear();
  });

  it("padrão desligado, JSON antigo sem o campo migra pra desligado", () => {
    localStorage.setItem(
      "berzerk_devices_v1",
      JSON.stringify({ printer: null, reader: { name: "x", itagHost: "nativo", mode: "itag-rest" } }),
    );
    expect(getDeviceConfig().etiquetagemDireta).toEqual({ ativo: false, destino: "" });
    expect(destinoDireto()).toBeNull();
  });

  it("ligada sem destino também não usa o caminho direto", () => {
    setEtiquetagemDireta({ ativo: true, destino: "  " });
    expect(destinoDireto()).toBeNull();
    setEtiquetagemDireta({ ativo: true, destino: "fila:T820" });
    expect(destinoDireto()).toBe("fila:T820");
  });

  it("createPrintJob sem emissor manda o mesmo corpo de sempre (sem o campo)", async () => {
    await createPrintJob({ batchId: "b", items: [], stationId: "s" });
    const corpo = vi.mocked(apiRequest).mock.calls[0][1]?.body as Record<string, unknown>;
    expect("emissor" in corpo).toBe(false);
    await createPrintJob({ batchId: "b", items: [], stationId: "s", emissor: "nexus" });
    expect((vi.mocked(apiRequest).mock.calls[1][1]?.body as Record<string, unknown>).emissor).toBe("nexus");
  });
});


describe("pendências duráveis (EPC que saiu nunca é apagado)", () => {
  const flushOk = () => {
    const f: FlushDeps = {
      confirmar: vi.fn(async () => {}),
      concluir: vi.fn(async () => {}),
      falhar: vi.fn(async () => {}),
    };
    return f;
  };

  it("falha no impressos: NÃO fecha o job, deixa pendência e guarda o desfecho", async () => {
    const { deps } = montar(3);
    const falhar = vi.fn(async () => {});
    deps.confirmar = vi.fn(async () => {
      throw new ApiError(503, "indisponível");
    });
    deps.falhar = falhar;
    const r = await imprimirDireto({ jobId: "j1", destino: "d" }, deps);
    expect(r).toMatchObject({ success: false, jobAberto: true });
    expect((r as { error: string }).error).toContain("ainda não foram registradas no Nexus");
    expect(falhar).not.toHaveBeenCalled();
    expect(presosDoJob("j1")).toBe(3);
    expect(temPendencia("j1")).toBe(true);
  });

  it("flush posterior registra e só então fecha o job com o desfecho guardado", async () => {
    marcarEnviando("j1", "AA");
    marcarEnviando("j1", "BB");
    definirDesfecho("j1", { tipo: "falhar", mensagem: "2 de 5 impressas, x" });
    const f = flushOk();
    const r = await registrarPendentes(f);
    expect(f.confirmar).toHaveBeenCalledWith("j1", ["AA", "BB"]);
    expect(f.falhar).toHaveBeenCalledWith("j1", "2 de 5 impressas, x");
    expect(r).toMatchObject({ presos: 0, fechados: 1 });
    expect(temPendencia("j1")).toBe(false);
  });

  it("desfecho não é aplicado enquanto houver EPC por subir (rede/5xx mantém)", async () => {
    marcarEnviando("j1", "AA");
    definirDesfecho("j1", { tipo: "falhar", mensagem: "m" });
    const f = flushOk();
    f.confirmar = vi.fn(async () => {
      throw new ApiError(502, "bad gateway");
    });
    const r = await registrarPendentes(f);
    expect(f.falhar).not.toHaveBeenCalled();
    expect(r.presos).toBe(1);
    expect(temPendencia("j1")).toBe(true);
  });

  it("crash simulado: pendência no storage sem job em memória é registrada na abertura, em blocos de 500", async () => {
    for (let i = 0; i < 1200; i++) marcarEnviando("morto", i.toString(16).padStart(24, "0"));
    const f = flushOk();
    const r = await registrarPendentes(f);
    const tamanhos = (f.confirmar as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1].length);
    expect(tamanhos).toEqual([500, 500, 200]);
    expect(r.presos).toBe(0);
  });

  it("resposta definitiva (404/409/422) descarta a pendência; erro de rede não", async () => {
    for (const status of [404, 409, 422]) {
      localStorage.clear();
      marcarEnviando("j", "AA");
      const f = flushOk();
      f.confirmar = vi.fn(async () => {
        throw new ApiError(status, "fechado", { error: "job_fechado" });
      });
      const r = await registrarPendentes(f);
      expect(r.presos).toBe(0);
      expect(temPendencia("j")).toBe(false);
    }
    localStorage.clear();
    marcarEnviando("j", "AA");
    const f = flushOk();
    f.confirmar = vi.fn(async () => {
      throw new Error("Failed to fetch");
    });
    expect((await registrarPendentes(f)).presos).toBe(1);
  });

  it("EPC entra no storage ANTES de ir pra impressora", async () => {
    const { deps } = montar(2);
    let viuNoStorage = false;
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async (_d, et) => {
      if (et.epcHex.endsWith("1")) viuNoStorage = presosDoJob("j") >= 1;
    });
    await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(viuNoStorage).toBe(true);
  });

  it("job novo fica bloqueado com pendência presa; libera quando sobe", async () => {
    const { prepararDireto } = await import("../src/lib/etiquetagemDireta");
    marcarEnviando("preso", "AA");
    vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError(503, "fora"));
    const msg = await prepararDireto();
    expect(msg).toContain("1 etiquetas impressas ainda não foram registradas");
    vi.mocked(apiRequest).mockResolvedValue({ impressas: 1, total: 1 });
    expect(await prepararDireto()).toBeNull();
    expect(temPendencia("preso")).toBe(false);
  });
});
