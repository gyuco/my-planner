import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { LoginPage, TURNSTILE_SCRIPT_URL } from "./LoginPage";

/**
 * Login con Turnstile facoltativo: la site key arriva da GET /api/auth/login-config.
 * Senza chiave il form resta quello di sempre; con la chiave mostra il widget e
 * invia turnstileToken. Gli errori del server (es. 429) sono mostrati cosi' come sono.
 */

type TurnstileStub = {
  render: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function mockFetch(siteKey: string | null, loginResponse: () => Response) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === "/api/auth/login-config") return jsonResponse({ turnstileSiteKey: siteKey });
    if (url === "/api/auth/login") return loginResponse();
    throw new Error(`fetch inattesa: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPage(onLoggedIn = vi.fn()) {
  const { container } = render(
    <LanguageProvider>
      <LoginPage onLoggedIn={onLoggedIn} />
    </LanguageProvider>,
  );
  return { container, onLoggedIn };
}

function fillAndSubmit(container: HTMLElement) {
  const email = container.querySelector('input[autocomplete="email"]') as HTMLInputElement;
  const password = container.querySelector('input[type="password"]') as HTMLInputElement;
  fireEvent.change(email, { target: { value: "admin@example.com" } });
  fireEvent.change(password, { target: { value: "password-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Accedi" }));
}

function loginCall(fetchMock: ReturnType<typeof mockFetch>) {
  const call = fetchMock.mock.calls.find(([url]) => url === "/api/auth/login");
  return call ? JSON.parse(String(call[1]!.body)) : null;
}

describe("LoginPage", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    delete (window as unknown as { turnstile?: TurnstileStub }).turnstile;
    document.head.querySelectorAll("script").forEach((s) => s.remove());
  });

  it("senza site key: nessun widget, body solo con email e password", async () => {
    const fetchMock = mockFetch(null, () => jsonResponse({ token: "jwt", user: null }));
    const { container, onLoggedIn } = renderPage();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/auth/login-config", expect.anything()));
    expect(container.querySelector("[data-testid=turnstile-widget]")).toBeNull();
    expect(document.querySelector(`script[src^="${TURNSTILE_SCRIPT_URL}"]`)).toBeNull();

    fillAndSubmit(container);
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalled());
    expect(loginCall(fetchMock)).toEqual({ email: "admin@example.com", password: "password-123" });
  });

  it("se login-config non risponde il form funziona come oggi", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/auth/login-config") return new Response("Not found", { status: 404 });
      return jsonResponse({ token: "jwt", user: null });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { container, onLoggedIn } = renderPage();
    fillAndSubmit(container);
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=turnstile-widget]")).toBeNull();
  });

  it("con site key: carica lo script, mostra il widget e invia turnstileToken", async () => {
    const fetchMock = mockFetch("site-key-xyz", () => jsonResponse({ token: "jwt", user: null }));
    const { container, onLoggedIn } = renderPage();

    const script = await waitFor(() => {
      const s = document.querySelector(`script[src^="${TURNSTILE_SCRIPT_URL}"]`) as HTMLScriptElement | null;
      expect(s).not.toBeNull();
      return s!;
    });
    const stub: TurnstileStub = {
      render: vi.fn((_el: HTMLElement, opts: { sitekey: string; callback: (t: string) => void }) => {
        opts.callback("ts-token-1");
        return "widget-1";
      }),
      reset: vi.fn(),
    };
    (window as unknown as { turnstile: TurnstileStub }).turnstile = stub;
    script.dispatchEvent(new Event("load"));

    await waitFor(() => expect(stub.render).toHaveBeenCalled());
    const widget = container.querySelector("[data-testid=turnstile-widget]");
    expect(widget).not.toBeNull();
    expect(stub.render.mock.calls[0]![0]).toBe(widget);
    expect(stub.render.mock.calls[0]![1]).toMatchObject({ sitekey: "site-key-xyz" });

    fillAndSubmit(container);
    await waitFor(() => expect(onLoggedIn).toHaveBeenCalled());
    expect(loginCall(fetchMock)).toEqual({ email: "admin@example.com", password: "password-123", turnstileToken: "ts-token-1" });
  });

  it("errore dopo il widget: mostra il messaggio del server e resetta il widget", async () => {
    const stub: TurnstileStub = {
      render: vi.fn((_el: HTMLElement, opts: { callback: (t: string) => void }) => {
        opts.callback("ts-token-1");
        return "widget-1";
      }),
      reset: vi.fn(),
    };
    // Script gia' caricato (es. secondo mount): render immediato.
    (window as unknown as { turnstile: TurnstileStub }).turnstile = stub;
    mockFetch("site-key-xyz", () =>
      jsonResponse({ error: { code: "VALIDATION_ERROR", message: "Verifica anti-bot non superata, riprova" } }, 400),
    );
    const { container, onLoggedIn } = renderPage();
    await waitFor(() => expect(stub.render).toHaveBeenCalled());
    fillAndSubmit(container);
    expect(await screen.findByText("Verifica anti-bot non superata, riprova")).toBeTruthy();
    expect(stub.reset).toHaveBeenCalledWith("widget-1");
    expect(onLoggedIn).not.toHaveBeenCalled();
  });

  it("429: mostra il messaggio del server", async () => {
    mockFetch(null, () =>
      jsonResponse({ error: { code: "RATE_LIMITED", message: "Troppi tentativi di accesso, riprova tra un minuto" } }, 429),
    );
    const { container, onLoggedIn } = renderPage();
    fillAndSubmit(container);
    expect(await screen.findByText("Troppi tentativi di accesso, riprova tra un minuto")).toBeTruthy();
    expect(onLoggedIn).not.toHaveBeenCalled();
  });
});
