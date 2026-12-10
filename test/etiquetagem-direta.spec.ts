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
  liberarDireto,
  reservarDireto,
  descricaoDaEtiqueta,
  validarAlocacao,
  estadoDireto,
  recusaCancelarJobDireto,
  interromperImpressaoDireta,
  type DiretoDeps,
} from "../src/lib/etiquetagemDireta";
import { encodeSgtin96, serialNexus } from "../src/lib/sgtin";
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

const EAN = "7896077967424";
const epcDe = (n: number) =>
  encodeSgtin96({ ean13: EAN, serial: serialNexus({ digito13: 4, seq: n }) });

function etiquetas(n: number, jaImpressas = 0): EtiquetaAlocada[] {
  return Array.from({ length: n }, (_, i) => ({
    ordem: i + 1,
    epc: epcDe(i + 1),
    ean13: EAN,
    sku: "SKU",
    tamanho: i % 2 === 0 ? "P" : "M",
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
    expect(enviados[0]).toBe(`enviar:${epcDe(1)}`);
    expect(enviados[59]).toBe(`enviar:${epcDe(60)}`);
    expect(log.filter((l) => l.startsWith("confirmar:"))).toEqual([
      `confirmar:${CONFIRMAR_A_CADA}`,
      `confirmar:${CONFIRMAR_A_CADA}`,
      "confirmar:10",
    ]);
    // confirmação dos 25 vem logo depois do 25º envio
    expect(log[25 + 1]).toBe(`confirmar:${CONFIRMAR_A_CADA}`);
    expect(progresso.at(-1)).toBe(60);
  });

  it("trunca a descrição a 80 (e manda confirmar:false)", async () => {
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

  it("erro de impressão: SEM nova tentativa, para, registra a que falhou e diz o que faltou", async () => {
    const { deps, log } = montar(5);
    let chamadas = 0;
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async (_d, et) => {
      chamadas++;
      if (et.epcHex === epcDe(3)) throw new Error("sem papel");
      log.push(`enviar:${et.epcHex}`);
    });
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    expect(chamadas).toBe(3); // 1, 2 e 3 (falhou): nada de reenvio
    expect(deps.esperar).not.toHaveBeenCalled();
    // a 3 (falhou) pode ter saído: fica marcada e é registrada
    expect(r).toMatchObject({ parada: "erro_impressao", impressas: 3, total: 5 });
    expect(r.erro).toContain("sem papel");
    expect(r.erro).toContain("Confira se a última etiqueta saiu");
    expect(log.at(-1)).toBe("confirmar:3");
    expect(r.faltaram).toEqual({ M: 1, P: 1 });
    expect(contarPresos()).toBe(0);
  });

  it("interromper para depois da etiqueta em curso e confirma", async () => {
    const { deps, log } = montar(10);
    const sinal = { interrompido: false };
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async (_d, et) => {
      log.push(`enviar:${et.epcHex}`);
      if (et.epcHex === epcDe(3)) sinal.interrompido = true;
    });
    const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal }, deps);
    expect(r).toMatchObject({ parada: "interrompido", impressas: 3, total: 10 });
    expect(log.filter((l) => l.startsWith("enviar:"))).toHaveLength(3);
    expect(log.at(-1)).toBe("confirmar:3");
    expect(r.faltaram).toEqual({ M: 4, P: 3 });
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
    expect((r as { error: string }).error).toContain("Faltaram: M 2, P 1.");
  });

  it("uma impressão direta por vez: a reserva é tomada antes do 1º await", () => {
    expect(reservarDireto()).toBe(true);
    expect(reservarDireto()).toBe(false);
    liberarDireto();
    expect(reservarDireto()).toBe(true);
    liberarDireto();
  });
});

describe("mensagens de erro", () => {
  it("emissao_nexus_desligada, job_grande_demais e 400", () => {
    expect(mensagemErroDireta(new ApiError(409, "x", { error: "emissao_nexus_desligada" }))).toContain(
      "A impressão direta está desligada no Nexus.",
    );
    expect(mensagemErroDireta(new ApiError(422, "x", { error: "job_grande_demais", maximo: 5000 }))).toContain("5000");
    expect(
      mensagemErroDireta(new ApiError(400, "validation", { message: ["property emissor should not exist"] })),
    ).toContain("ainda não tem a impressão direta");
    // 400 sem relação com o campo: mostra o erro do servidor
    expect(mensagemErroDireta(new ApiError(400, "itens inválidos", { message: "itens inválidos" }))).toBe(
      "itens inválidos",
    );
    expect(
      mensagemErroDireta(new ApiError(409, "x", { error: "job_aberto_outro_emissor", jobId: "a", emissor: "itag" })),
    ).toContain("impressão em aberto pelo outro caminho");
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
      if (et.epcHex === epcDe(1)) viuNoStorage = presosDoJob("j") >= 1;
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


describe("revisão: cancelar, descartes, storage, validação, estado", () => {
  it("descarte definitivo no job nunca é sucesso: erro próprio, nada de markDone, EPCs no log", async () => {
    const { deps } = montar(3);
    deps.confirmar = vi.fn(async () => {
      throw new ApiError(409, "job_fechado", { error: "job_fechado" });
    });
    const r = await imprimirDireto({ jobId: "j", destino: "d" }, deps);
    expect(r.success).toBe(false);
    expect((r as { error: string }).error).toContain("3 etiquetas impressas não puderam ser registradas no Nexus");
    expect((r as { error: string }).error).toContain("Avise a T.I. antes de usar essas etiquetas.");
    expect((r as { jobAberto?: boolean }).jobAberto).toBeUndefined();
    expect(contarPresos()).toBe(0);
    const logs = vi.mocked(apiRequest).mock.calls.filter((c) => c[0] === "/etiquetagem/log");
    expect(logs.length).toBeGreaterThan(0);
    const body = logs.at(-1)![1]?.body as { details?: { total?: number; epcs?: string[] } };
    expect(JSON.stringify(body)).toContain("pendencia_descartada");
  });

  it("flush devolve por job subiram/presos/descartados; desfecho 'concluir' com descarte vira falhar", async () => {
    marcarEnviando("a", "AA");
    marcarEnviando("b", "BB");
    definirDesfecho("b", { tipo: "concluir", impressas: 1 });
    const f: FlushDeps = {
      confirmar: vi.fn(async (j: string) => {
        if (j === "b") throw new ApiError(422, "epc_fora_do_job", { error: "epc_fora_do_job" });
      }),
      concluir: vi.fn(async () => {}),
      falhar: vi.fn(async () => {}),
    };
    const r = await registrarPendentes(f);
    expect(r.jobs.a).toMatchObject({ subiram: 1, presos: 0, descartados: [] });
    expect(r.jobs.b).toMatchObject({ subiram: 0, descartados: ["BB"] });
    expect(f.concluir).not.toHaveBeenCalled();
    expect(f.falhar).toHaveBeenCalledWith("b", expect.stringContaining("não puderam ser registradas"));
  });

  it("storage que não grava: marcarEnviando lança e NENHUMA etiqueta é enviada", async () => {
    const { deps } = montar(3);
    const spy = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      const r = await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
      expect(deps.enviar).not.toHaveBeenCalled();
      expect(r.parada).toBe("erro_impressao");
      expect(r.erro).toContain("Sem espaço pra guardar o controle da impressão neste PC");
    } finally {
      spy.mockRestore();
    }
  });

  it("a confirmação usa a lista em memória dos enviados (mesmo se o storage for apagado no meio)", async () => {
    const { deps } = montar(3);
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      localStorage.clear();
    });
    await executarImpressaoDireta({ jobId: "j", destino: "d", sinal: { interrompido: false } }, deps);
    const confirmados = (deps.confirmar as ReturnType<typeof vi.fn>).mock.calls.flatMap((c) => c[1]);
    expect(confirmados).toEqual([epcDe(1), epcDe(2), epcDe(3)]);
  });

  describe("validarAlocacao", () => {
    const boas = () => etiquetas(3);
    it("aceita alocação boa", () => {
      expect(() => validarAlocacao(boas(), 3)).not.toThrow();
    });
    it.each([
      ["EPC malformado", (e: EtiquetaAlocada[]) => void (e[0].epc = "XYZ")],
      ["EPC minúsculo", (e: EtiquetaAlocada[]) => void (e[0].epc = e[0].epc.toLowerCase())],
      ["EAN malformado", (e: EtiquetaAlocada[]) => void (e[1].ean13 = "123")],
      ["EAN diferente do EPC", (e: EtiquetaAlocada[]) => void (e[1].ean13 = "7896077967422")],
      ["EPC fora do layout Nexus", (e: EtiquetaAlocada[]) => void (e[2].epc = "3035E2057C230E800000306C")],
      ["EPC repetido", (e: EtiquetaAlocada[]) => void (e[1] = { ...e[1], epc: e[0].epc })],
      ["ordem repetida", (e: EtiquetaAlocada[]) => void (e[1].ordem = e[0].ordem)],
    ])("recusa: %s", (_n, mexer) => {
      const e = boas();
      mexer(e);
      expect(() => validarAlocacao(e, 3)).toThrow(/Alocação do Nexus inválida/);
    });
    it("recusa quantidade diferente do total do job", () => {
      expect(() => validarAlocacao(boas(), 5)).toThrow(/vieram 3/);
    });
    it("alocação inválida: ZERO etiquetas enviadas", async () => {
      const { deps } = montar(3);
      (deps.alocar as ReturnType<typeof vi.fn>).mockResolvedValue(
        etiquetas(3).map((e, i) => (i === 1 ? { ...e, epc: "ZZ" } : e)),
      );
      const r = await imprimirDireto({ jobId: "j", destino: "d", totalEsperado: 3 }, deps);
      expect(deps.enviar).not.toHaveBeenCalled();
      expect(r).toMatchObject({ success: false });
      expect((r as { jobAberto?: boolean }).jobAberto).toBeUndefined();
    });
  });

  it("descrição: code points, sem ^ e ~, sku se vazia", () => {
    const base = { sku: "SKU-9", ean13: EAN };
    expect(descricaoDaEtiqueta({ ...base, descricao: "a^b~c" })).toBe("abc");
    expect(descricaoDaEtiqueta({ ...base, descricao: "^~" })).toBe("SKU-9");
    const emoji = "😀".repeat(100);
    const d = descricaoDaEtiqueta({ ...base, descricao: emoji });
    expect(Array.from(d)).toHaveLength(80);
    expect(d.includes("\uFFFD")).toBe(false);
  });

  it("estado da impressão vive no módulo: progresso e interrompendo, limpo no fim", async () => {
    const { deps } = montar(3);
    let visto: ReturnType<typeof estadoDireto> = null;
    (deps.enviar as ReturnType<typeof vi.fn>).mockImplementation(async (_d, et) => {
      if (et.epcHex === epcDe(2)) {
        // ✕ do job que está imprimindo aqui é recusado; o de outro job não
        expect(recusaCancelarJobDireto("j")).toBe("Interrompa a impressão antes de cancelar.");
        expect(recusaCancelarJobDireto("outro")).toBeNull();
        interromperImpressaoDireta();
        visto = estadoDireto();
      }
    });
    const r = await imprimirDireto({ jobId: "j", destino: "d", rotulo: "lote 1", totalEsperado: 3 }, deps);
    expect(visto).toMatchObject({ jobId: "j", rotulo: "lote 1", interrompendo: true, total: 3 });
    expect(r).toMatchObject({ success: false });
    expect((r as { error: string }).error).toContain("interrompido pelo operador");
    expect(estadoDireto()).toBeNull();
  });
});
