import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  resolveProjectFromToken: vi.fn(async (token: string) => {
    if (token === "good-token") return "project-1";
    throw new Error("Token MCP non valido o revocato");
  }),
  compare: vi.fn(),
}));

vi.mock("../mcp/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp/auth.js")>()),
  resolveProjectFromToken: spies.resolveProjectFromToken,
}));

vi.mock("bcryptjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bcryptjs")>();
  const real = (actual as unknown as { default?: typeof actual }).default ?? actual;
  spies.compare.mockImplementation(real.compare as never);
  const patched = { ...real, compare: spies.compare };
  return { ...patched, default: patched };
});

import { handleOAuthRequest } from "./oauth.js";
import { setSecretKeyProvider } from "../lib/secretBox.js";
import { createUser } from "../services/userService.js";
import { TURNSTILE_VERIFY_URL } from "./turnstile.js";
import type { CfEnv } from "./env.js";

/**
 * Rate limit (AUTH_RATE_LIMITER) e Turnstile facoltativo sulla pagina OAuth
 * /authorize e /global/authorize: solo sul POST, ordine
 * rate limit -> Turnstile -> credenziali/token.
 */

const BASE = "https://planner.test";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const IP = "203.0.113.7";

function limiter(success: boolean) {
  return { limit: vi.fn(async (_opts: { key: string }) => ({ success })) };
}

function baseFields(): Record<string, string> {
  return {
    client_id: "client-1",
    redirect_uri: REDIRECT,
    state: "st-1",
    code_challenge: "challenge-abc",
    code_challenge_method: "S256",
  };
}

function post(path: string, fields: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...baseFields(), ...fields })) form.set(k, v);
  return new Request(`${BASE}${path}`, { method: "POST", body: form, headers: { "CF-Connecting-IP": IP } });
}

function getPage(path: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({ response_type: "code", ...baseFields(), ...extra });
  return new Request(`${BASE}${path}?${q}`, { headers: { "CF-Connecting-IP": IP } });
}

const TS_ENV = { TURNSTILE_SITE_KEY: "site-key-xyz", TURNSTILE_SECRET_KEY: "secret" } as unknown as CfEnv;

beforeAll(() => setSecretKeyProvider(() => "test-secret"));

afterEach(() => {
  spies.resolveProjectFromToken.mockClear();
  spies.compare.mockClear();
  vi.unstubAllGlobals();
  // Non restoreAllMocks: azzererebbe l'implementazione delle spy dei vi.mock.
  vi.mocked(console.warn).mockRestore?.();
});

describe("oauth /authorize rate limit", () => {
  const cases: [string, string, Record<string, string>][] = [
    ["POST /authorize mode project", "/authorize", { token: "good-token" }],
    ["POST /authorize mode user", "/authorize", { mode: "user", email: "u@test.dev", password: "password-123" }],
    ["POST /global/authorize", "/global/authorize", { email: "u@test.dev", password: "password-123" }],
  ];

  for (const [name, path, fields] of cases) {
    it(`${name}: limite superato -> 429 con "Troppi tentativi", senza verificare credenziali o token`, async () => {
      await createUser({ email: "u@test.dev", password: "password-123", role: "admin" });
      const rl = limiter(false);
      const res = (await handleOAuthRequest(post(path, fields), { AUTH_RATE_LIMITER: rl } as unknown as CfEnv))!;
      expect(res.status).toBe(429);
      expect(res.headers.get("Content-Type")).toContain("text/html");
      expect(res.headers.get("Retry-After")).toBe("60");
      expect(await res.text()).toContain("Troppi tentativi");
      expect(rl.limit).toHaveBeenCalledWith({ key: `authorize:${IP}` });
      expect(spies.resolveProjectFromToken).not.toHaveBeenCalled();
      expect(spies.compare).not.toHaveBeenCalled();
    });
  }

  it("limite non superato: il flusso procede (302)", async () => {
    const rl = limiter(true);
    const res = (await handleOAuthRequest(post("/authorize", { token: "good-token" }), { AUTH_RATE_LIMITER: rl } as unknown as CfEnv))!;
    expect(res.status).toBe(302);
    expect(rl.limit).toHaveBeenCalledTimes(1);
  });

  it("senza binding (env assente o vuoto) funziona come prima", async () => {
    expect((await handleOAuthRequest(post("/authorize", { token: "good-token" })))!.status).toBe(302);
    expect((await handleOAuthRequest(post("/authorize", { token: "good-token" }), {} as CfEnv))!.status).toBe(302);
  });

  it("fail-open se limit() lancia", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = { limit: vi.fn(async () => { throw new Error("giu'"); }) };
    const res = (await handleOAuthRequest(post("/authorize", { token: "good-token" }), { AUTH_RATE_LIMITER: broken } as unknown as CfEnv))!;
    expect(res.status).toBe(302);
  });

  it("GET /authorize, /token, /register e i metadata non chiamano il limiter", async () => {
    const rl = limiter(false);
    const env = { AUTH_RATE_LIMITER: rl } as unknown as CfEnv;
    expect((await handleOAuthRequest(getPage("/authorize"), env))!.status).toBe(200);
    expect((await handleOAuthRequest(getPage("/global/authorize"), env))!.status).toBe(200);
    for (const path of ["/token", "/global/token"]) {
      await handleOAuthRequest(
        new Request(`${BASE}${path}`, { method: "POST", body: "grant_type=authorization_code&code=x", headers: { "content-type": "application/x-www-form-urlencoded" } }),
        env,
      );
    }
    for (const path of ["/register", "/global/register"]) {
      await handleOAuthRequest(new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify({ redirect_uris: [REDIRECT] }) }), env);
    }
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/mcp/global",
      "/.well-known/oauth-authorization-server/global",
    ]) {
      await handleOAuthRequest(new Request(`${BASE}${path}`), env);
    }
    expect(rl.limit).not.toHaveBeenCalled();
  });
});

describe("oauth /authorize Turnstile", () => {
  function siteverify(success: boolean) {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ success })));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("senza chiavi la pagina non contiene Turnstile e la CSP non cambia", async () => {
    for (const env of [undefined, {} as CfEnv, { TURNSTILE_SITE_KEY: "site-key-xyz" } as unknown as CfEnv]) {
      const res = (await handleOAuthRequest(getPage("/authorize"), env))!;
      const text = await res.text();
      expect(text).not.toContain("challenges.cloudflare.com");
      expect(text).not.toContain("cf-turnstile");
      expect(res.headers.get("Content-Security-Policy")).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai; frame-ancestors 'none'",
      );
    }
  });

  it("con Turnstile configurato la pagina contiene il widget e la CSP lo ammette", async () => {
    for (const [path, extra] of [["/authorize", {}], ["/authorize", { mode: "user" }], ["/global/authorize", {}]] as const) {
      const res = (await handleOAuthRequest(getPage(path, extra), TS_ENV))!;
      const text = await res.text();
      expect(text).toContain('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>');
      expect(text).toContain('<div class="cf-turnstile" data-sitekey="site-key-xyz"');
      const csp = res.headers.get("Content-Security-Policy")!;
      expect(csp).toContain("script-src https://challenges.cloudflare.com");
      expect(csp).toContain("frame-src https://challenges.cloudflare.com");
      expect(csp).toContain("form-action 'self' https://claude.ai");
    }
  });

  it("POST con cf-turnstile-response rifiutato: pagina con errore (400), token non verificato", async () => {
    const fetchMock = siteverify(false);
    const res = (await handleOAuthRequest(post("/authorize", { token: "good-token", "cf-turnstile-response": "bad" }), TS_ENV))!;
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("Verifica anti-bot non superata");
    expect(text).toContain("cf-turnstile");
    expect(fetchMock).toHaveBeenCalledWith(TURNSTILE_VERIFY_URL, expect.anything());
    expect(spies.resolveProjectFromToken).not.toHaveBeenCalled();
  });

  it("POST senza cf-turnstile-response: 400 senza verificare le credenziali", async () => {
    siteverify(true);
    const res = (await handleOAuthRequest(post("/global/authorize", { email: "u@test.dev", password: "password-123" }), TS_ENV))!;
    expect(res.status).toBe(400);
    expect(spies.compare).not.toHaveBeenCalled();
  });

  it("POST con token accettato prosegue con il redirect 302", async () => {
    const fetchMock = siteverify(true);
    const res = (await handleOAuthRequest(post("/authorize", { token: "good-token", "cf-turnstile-response": "ok" }), TS_ENV))!;
    expect(res.status).toBe(302);
    const form = fetchMock.mock.calls[0]![1]!.body as FormData;
    expect(form.get("response")).toBe("ok");
    expect(form.get("remoteip")).toBe(IP);
  });

  it("errore di rete su siteverify: fail-closed (400)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    const res = (await handleOAuthRequest(post("/authorize", { token: "good-token", "cf-turnstile-response": "ok" }), TS_ENV))!;
    expect(res.status).toBe(400);
    expect(spies.resolveProjectFromToken).not.toHaveBeenCalled();
  });

  it("rate limit superato: siteverify non viene chiamato", async () => {
    const fetchMock = siteverify(true);
    const env = { ...TS_ENV, AUTH_RATE_LIMITER: limiter(false) } as unknown as CfEnv;
    const res = (await handleOAuthRequest(post("/authorize", { token: "good-token", "cf-turnstile-response": "ok" }), env))!;
    expect(res.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
