import { afterEach, describe, expect, it, vi } from "vitest";
import { isTurnstileEnabled, turnstileSiteKey, verifyTurnstile, TURNSTILE_VERIFY_URL } from "./turnstile.js";
import type { CfEnv } from "./env.js";

/** Turnstile: attivo solo con entrambe le chiavi, verifica fail-closed. */

const ENV = { TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: "secret-key" } as CfEnv;

afterEach(() => vi.unstubAllGlobals());

describe("turnstile config", () => {
  it("attivo solo con site key e secret valorizzate", () => {
    expect(isTurnstileEnabled(ENV)).toBe(true);
    expect(turnstileSiteKey(ENV)).toBe("site-key");
    for (const env of [
      {},
      { TURNSTILE_SITE_KEY: "site-key" },
      { TURNSTILE_SECRET_KEY: "secret-key" },
      { TURNSTILE_SITE_KEY: " ", TURNSTILE_SECRET_KEY: "secret-key" },
    ]) {
      expect(isTurnstileEnabled(env as CfEnv)).toBe(false);
      expect(turnstileSiteKey(env as CfEnv)).toBeNull();
    }
    expect(isTurnstileEnabled(undefined)).toBe(false);
  });
});

describe("verifyTurnstile", () => {
  it("invia secret, response e remoteip a siteverify e restituisce success", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ success: true })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyTurnstile(ENV, "tok-1", "203.0.113.7")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    expect(init.method).toBe("POST");
    const body = init.body as FormData;
    expect(body.get("secret")).toBe("secret-key");
    expect(body.get("response")).toBe("tok-1");
    expect(body.get("remoteip")).toBe("203.0.113.7");
  });

  it("token rifiutato -> false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }))));
    expect(await verifyTurnstile(ENV, "tok-1", "1.2.3.4")).toBe(false);
  });

  it("token mancante -> false senza chiamare siteverify", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyTurnstile(ENV, "", "1.2.3.4")).toBe(false);
    expect(await verifyTurnstile(ENV, undefined, "1.2.3.4")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fail-closed su errore di rete o risposta non ok", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down"); }));
    expect(await verifyTurnstile(ENV, "tok-1", "1.2.3.4")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    expect(await verifyTurnstile(ENV, "tok-1", "1.2.3.4")).toBe(false);
  });
});
