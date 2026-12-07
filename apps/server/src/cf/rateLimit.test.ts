import { afterEach, describe, expect, it, vi } from "vitest";
import { HTTP_STATUS_BY_ERROR_CODE, type ErrorCode } from "@my-planner/core";
import { checkAuthRateLimit, clientIp } from "./rateLimit.js";
import type { CfEnv } from "./env.js";

/** Rate limiting dei punti che verificano credenziali (binding AUTH_RATE_LIMITER). */

function req(headers: Record<string, string> = {}) {
  return new Request("https://planner.test/auth/login", { method: "POST", headers });
}

function limiter(result: { success: boolean } | Error) {
  return {
    limit: vi.fn(async (_opts: { key: string }) => {
      if (result instanceof Error) throw result;
      return result;
    }),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("clientIp", () => {
  it("usa CF-Connecting-IP", () => {
    expect(clientIp(req({ "CF-Connecting-IP": "203.0.113.7", "X-Forwarded-For": "198.51.100.1" }))).toBe("203.0.113.7");
  });

  it("ripiega sulla prima voce di X-Forwarded-For", () => {
    expect(clientIp(req({ "X-Forwarded-For": " 198.51.100.1 , 10.0.0.1" }))).toBe("198.51.100.1");
  });

  it("senza header restituisce unknown", () => {
    expect(clientIp(req())).toBe("unknown");
  });
});

describe("checkAuthRateLimit", () => {
  it("senza binding lascia sempre passare", async () => {
    expect(await checkAuthRateLimit({} as CfEnv, req(), "login")).toBe(true);
    expect(await checkAuthRateLimit(undefined, req(), "authorize")).toBe(true);
  });

  it("usa la chiave <scope>:<ip> e rispetta l'esito del binding", async () => {
    const ok = limiter({ success: true });
    expect(await checkAuthRateLimit({ AUTH_RATE_LIMITER: ok } as unknown as CfEnv, req({ "CF-Connecting-IP": "203.0.113.7" }), "login")).toBe(true);
    expect(ok.limit).toHaveBeenCalledWith({ key: "login:203.0.113.7" });

    const ko = limiter({ success: false });
    expect(await checkAuthRateLimit({ AUTH_RATE_LIMITER: ko } as unknown as CfEnv, req({ "X-Forwarded-For": "198.51.100.1" }), "authorize")).toBe(false);
    expect(ko.limit).toHaveBeenCalledWith({ key: "authorize:198.51.100.1" });
  });

  it("chiave unknown senza header IP", async () => {
    const ok = limiter({ success: true });
    await checkAuthRateLimit({ AUTH_RATE_LIMITER: ok } as unknown as CfEnv, req(), "login");
    expect(ok.limit).toHaveBeenCalledWith({ key: "login:unknown" });
  });

  it("fail-open se limit() lancia un errore", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = limiter(new Error("binding giu'"));
    expect(await checkAuthRateLimit({ AUTH_RATE_LIMITER: broken } as unknown as CfEnv, req(), "login")).toBe(true);
    expect(warn).toHaveBeenCalled();
  });
});

describe("RATE_LIMITED", () => {
  it("corrisponde a 429", () => {
    const code: ErrorCode = "RATE_LIMITED";
    expect(HTTP_STATUS_BY_ERROR_CODE[code]).toBe(429);
  });
});
