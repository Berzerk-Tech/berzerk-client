// Fase 2: a resolução EPC→peça não consulta mais a nuvem da iTAG; EPC sem
// resposta confiável do nexus é reperguntado em 20 s, 40 s, 80 s…
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";

const invoke = vi.fn(async () => ({ ok: true, host: "nativo", message: null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => (invoke as any)(...a) }));

const epcLookup = vi.fn();
vi.mock("../src/services/orders", async () => {
  const real = await vi.importActual<typeof import("../src/services/orders")>("../src/services/orders");
  return { ...real, epcLookup: (...a: unknown[]) => epcLookup(...a) };
});

const { RfidProvider, useRfid } = await import("../src/contexts/RfidContext");
const EPC = "3034257BF7194E4000000001";

function montar() {
  const wrapper = ({ children }: { children: ReactNode }) => <RfidProvider>{children}</RfidProvider>;
  return renderHook(() => useRfid(), { wrapper });
}

describe("resolveEpcs sem a nuvem da iTAG", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    localStorage.clear();
    invoke.mockClear();
    epcLookup.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("repergunta o provisório depois de 20 s e nunca chama itag_epc_details", async () => {
    epcLookup.mockResolvedValueOnce({
      items: [{ epc: EPC, ean13: "7890005373841", sku: null, size: "P", batchCode: null, fonte: "nexus" }],
    });
    const { result } = montar();

    let r = await act(() => result.current.resolveEpcs([EPC]));
    expect(r.get(EPC)?.fonte).toBe("nexus");
    expect(epcLookup).toHaveBeenCalledTimes(1);

    // dentro da janela: não pergunta de novo, segue provisório
    await vi.advanceTimersByTimeAsync(10_000);
    r = await act(() => result.current.resolveEpcs([EPC]));
    expect(r.get(EPC)?.fonte).toBe("nexus");
    expect(epcLookup).toHaveBeenCalledTimes(1);

    // passou de 20 s: repergunta e agora vem do espelho
    epcLookup.mockResolvedValueOnce({
      items: [{ epc: EPC, ean13: "7890005373842", sku: "X-M", size: "M", batchCode: null, fonte: "itag_espelho" }],
    });
    await vi.advanceTimersByTimeAsync(11_000);
    r = await act(() => result.current.resolveEpcs([EPC]));
    expect(epcLookup).toHaveBeenCalledTimes(2);
    expect(r.get(EPC)?.fonte).toBe("itag_espelho");

    // confiável vai pro cache: não pergunta mais
    await vi.advanceTimersByTimeAsync(600_000);
    await act(() => result.current.resolveEpcs([EPC]));
    expect(epcLookup).toHaveBeenCalledTimes(2);

    expect(invoke.mock.calls.some((c) => c[0] === "itag_epc_details")).toBe(false);
  });
});
