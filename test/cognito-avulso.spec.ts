import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { authTimeRecente } from "../src/lib/cognito";
import { tempoRestante } from "../src/components/rosto/BancadaCard";

function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${b64({ alg: "none" })}.${b64(claims)}.sig`;
}

describe("auth_time do id token (elevação a administrador)", () => {
  const agora = 1_800_000_000_000;
  it("aceita login de poucos minutos atrás", () => {
    expect(authTimeRecente(jwt({ auth_time: agora / 1000 - 30 }), agora)).toBe(true);
    expect(authTimeRecente(jwt({ auth_time: agora / 1000 - 239 }), agora)).toBe(true);
  });
  it("recusa login antigo (o servidor exige ≤ 5 min; o app é mais estrito pra não mandar à toa)", () => {
    expect(authTimeRecente(jwt({ auth_time: agora / 1000 - 241 }), agora)).toBe(false);
    expect(authTimeRecente(jwt({ auth_time: agora / 1000 - 3600 }), agora)).toBe(false);
  });
  it("sem auth_time não vale", () => {
    expect(authTimeRecente(jwt({ sub: "x" }), agora)).toBe(false);
    expect(authTimeRecente("lixo", agora)).toBe(false);
  });
});

describe("tempoRestante da elevação", () => {
  it("minutos:segundos até elevadaAte; vencida ou ausente = null", () => {
    const agora = Date.parse("2026-12-01T12:00:00Z");
    expect(tempoRestante("2026-12-01T12:14:30Z", agora)).toBe("14:30");
    expect(tempoRestante("2026-12-01T12:00:05Z", agora)).toBe("0:05");
    expect(tempoRestante("2026-12-01T11:59:00Z", agora)).toBeNull();
    expect(tempoRestante(null, agora)).toBeNull();
  });
});
