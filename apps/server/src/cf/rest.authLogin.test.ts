import { afterEach, describe, expect, it, vi } from "vitest";

// Il trasporto SMTP del Worker importa `cloudflare:sockets`, non disponibile in Node.
vi.mock("./smtpSocket.js", () => ({
  cfSmtpSocketFactory: async () => {
    throw new Error("non usato nei test");
  },
}));

const spies = vi.hoisted(() => ({ loginUser: vi.fn() }));
vi.mock("./authService.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./authService.js")>();
  spies.loginUser.mockImplementation(actual.loginUser);
  return { ...actual, loginUser: spies.loginUser };
});

import { buildRestApp } from "./rest.js";
import { createUser } from "../services/userService.js";
import { TURNSTILE_VERIFY_URL } from "./turnstile.js";

/**
 * POST /auth/login sul Worker: rate limit (AUTH_RATE_LIMITER) e Turnstile
 * facoltativo, nell'ordine rate limit -> Turnstile -> credenziali.
 * GET /auth/login-config espone la site key Turnstile (o null).
 */

const BASE_ENV = { JWT_SECRET: process.env.JWT_SECRET! };

function limiter(success: boolean) {
  return { limit: vi.fn(async (_opts: { key: string }) => ({ success })) };
}

function login(app: ReturnType<typeof buildRestApp>, env: object, body: unknown, ip = "203.0.113.7") {
  return app.request(
    "/auth/login",
    {
      method: "POST",
      headers: { "content-type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify(body),
    },
    env,
  );
}

afterEach(() => {
  spies.loginUser.mockClear();
  vi.unstubAllGlobals();
  // Non restoreAllMocks: azzererebbe l'implementazione delle spy dei vi.mock.
  vi.mocked(console.warn).mockRestore?.();
});

describe("POST /auth/login rate limit", () => {
  it("limite superato: 429 RATE_LIMITED con Retry-After, senza loginUser", async () => {
    const app = buildRestApp();
    const rl = limiter(false);
    const res = await login(app, { ...BASE_ENV, AUTH_RATE_LIMITER: rl }, { email: "a@b.c", password: "x" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    const body = await res.json();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.message).toContain("Troppi tentativi");
    expect(rl.limit).toHaveBeenCalledWith({ key: "login:203.0.113.7" });
    expect(spies.loginUser).not.toHaveBeenCalled();
  });

  it("limite non superato: 200 con credenziali valide, 401 con credenziali errate", async () => {
    await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
    const app = buildRestApp();
    const rl = limiter(true);
    const env = { ...BASE_ENV, AUTH_RATE_LIMITER: rl };
    const ok = await login(app, env, { email: "admin@example.com", password: "password-123" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).token).toBeTruthy();
    const ko = await login(app, env, { email: "admin@example.com", password: "sbagliata" });
    expect(ko.status).toBe(401);
    expect(rl.limit).toHaveBeenCalledTimes(2);
  });

  it("senza binding il login funziona come prima", async () => {
    await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
    const app = buildRestApp();
    const ok = await login(app, BASE_ENV, { email: "admin@example.com", password: "password-123" });
    expect(ok.status).toBe(200);
  });

  it("fail-open se il binding lancia un errore", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
    const app = buildRestApp();
    const broken = { limit: vi.fn(async () => { throw new Error("giu'"); }) };
    const ok = await login(app, { ...BASE_ENV, AUTH_RATE_LIMITER: broken }, { email: "admin@example.com", password: "password-123" });
    expect(ok.status).toBe(200);
  });
});

describe("GET /auth/login-config", () => {
  it("senza chiavi Turnstile restituisce turnstileSiteKey null", async () => {
    const app = buildRestApp();
    for (const env of [BASE_ENV, { ...BASE_ENV, TURNSTILE_SITE_KEY: "site" }, { ...BASE_ENV, TURNSTILE_SECRET_KEY: "s" }]) {
      const res = await app.request("/auth/login-config", {}, env);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ turnstileSiteKey: null });
    }
  });

  it("con Turnstile configurato restituisce la site key, senza autenticazione", async () => {
    const app = buildRestApp();
    const res = await app.request("/auth/login-config", {}, { ...BASE_ENV, TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(await res.json()).toEqual({ turnstileSiteKey: "site" });
  });
});

describe("POST /auth/login con Turnstile", () => {
  const TS_ENV = { ...BASE_ENV, TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" };

  function siteverify(success: boolean) {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ success })));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("senza token risponde 400 senza verificare la password", async () => {
    siteverify(true);
    const app = buildRestApp();
    const res = await login(app, TS_ENV, { email: "admin@example.com", password: "password-123" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
    expect(spies.loginUser).not.toHaveBeenCalled();
  });

  it("token rifiutato da siteverify: 400 senza verificare la password", async () => {
    const fetchMock = siteverify(false);
    const app = buildRestApp();
    const res = await login(app, TS_ENV, { email: "admin@example.com", password: "password-123", turnstileToken: "bad" });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toContain("anti-bot");
    expect(fetchMock).toHaveBeenCalledWith(TURNSTILE_VERIFY_URL, expect.anything());
    expect(spies.loginUser).not.toHaveBeenCalled();
  });

  it("token accettato: il login procede", async () => {
    await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
    const fetchMock = siteverify(true);
    const app = buildRestApp();
    const res = await login(app, TS_ENV, { email: "admin@example.com", password: "password-123", turnstileToken: "good" });
    expect(res.status).toBe(200);
    const form = fetchMock.mock.calls[0]![1]!.body as FormData;
    expect(form.get("response")).toBe("good");
    expect(form.get("remoteip")).toBe("203.0.113.7");
  });

  it("errore di rete su siteverify: 400 (fail-closed)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    const app = buildRestApp();
    const res = await login(app, TS_ENV, { email: "admin@example.com", password: "password-123", turnstileToken: "good" });
    expect(res.status).toBe(400);
    expect(spies.loginUser).not.toHaveBeenCalled();
  });

  it("rate limit superato: siteverify non viene chiamato", async () => {
    const fetchMock = siteverify(true);
    const app = buildRestApp();
    const res = await login(app, { ...TS_ENV, AUTH_RATE_LIMITER: limiter(false) }, { email: "a@b.c", password: "x", turnstileToken: "good" });
    expect(res.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
