import { useEffect, useRef, useState } from "react";
import { saveToken, saveUser } from "../auth";
import { useI18n } from "../i18n";
import { LanguageSwitcher } from "../components/LanguageSwitcher";

/**
 * Marchio del prodotto: tre colonne kanban stilizzate con altezze crescenti,
 * disegnate inline in SVG per evitare asset esterni (l'app gira anche offline).
 */
function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <rect x="0" y="0" width="48" height="48" rx="11" fill="#2f5d4a" />
      <g fill="#f7f4ee">
        <rect x="10" y="26" width="7" height="12" rx="3.5" opacity="0.65" />
        <rect x="20.5" y="18" width="7" height="20" rx="3.5" opacity="0.85" />
        <rect x="31" y="10" width="7" height="28" rx="3.5" />
      </g>
    </svg>
  );
}

/** Script del widget Cloudflare Turnstile (render esplicito nel contenitore). */
export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js";

interface TurnstileApi {
  render(
    el: HTMLElement,
    opts: { sitekey: string; callback: (token: string) => void; "expired-callback"?: () => void; "error-callback"?: () => void },
  ): string;
  reset(widgetId?: string): void;
}

function turnstileApi(): TurnstileApi | undefined {
  return (window as unknown as { turnstile?: TurnstileApi }).turnstile;
}

/**
 * Turnstile facoltativo: la site key arriva da GET /api/auth/login-config
 * (null o endpoint assente = nessun widget, form come sempre).
 */
function useTurnstile() {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/login-config", { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as { turnstileSiteKey?: unknown }) : null))
      .then((data) => {
        if (!cancelled && typeof data?.turnstileSiteKey === "string" && data.turnstileSiteKey) {
          setSiteKey(data.turnstileSiteKey);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    const renderWidget = () => {
      const api = turnstileApi();
      if (cancelled || !api || !containerRef.current || widgetIdRef.current) return;
      widgetIdRef.current = api.render(containerRef.current, {
        sitekey: siteKey,
        callback: (value) => setToken(value),
        "expired-callback": () => setToken(null),
        "error-callback": () => setToken(null),
      });
    };
    if (turnstileApi()) {
      renderWidget();
    } else {
      let script = document.querySelector<HTMLScriptElement>(`script[src^="${TURNSTILE_SCRIPT_URL}"]`);
      if (!script) {
        script = document.createElement("script");
        script.src = `${TURNSTILE_SCRIPT_URL}?render=explicit`;
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      script.addEventListener("load", renderWidget);
    }
    return () => {
      cancelled = true;
    };
  }, [siteKey]);

  function reset() {
    setToken(null);
    if (widgetIdRef.current) turnstileApi()?.reset(widgetIdRef.current);
  }

  return { siteKey, token, containerRef, reset };
}

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const turnstile = useTurnstile();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          turnstile.siteKey ? { email, password, turnstileToken: turnstile.token ?? "" } : { email, password },
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? t.login.invalidCredentials);
        // Un token Turnstile vale una sola verifica: dopo un errore serve un nuovo widget.
        if (turnstile.siteKey) turnstile.reset();
        return;
      }
      saveToken(data.token);
      if (data.user) saveUser(data.user);
      onLoggedIn();
    } catch {
      setError(t.login.cannotReachServer);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-language">
        <LanguageSwitcher />
      </div>
      <form className="login-form" onSubmit={handleSubmit}>
        <div className="login-brand">
          <BrandMark />
          <h1>my-planner</h1>
          <p className="login-tagline">{t.login.tagline}</p>
        </div>
        <label>
          {t.login.email}
          {/* type="text" (non "email"): gli utenti migrati da username possono
              avere un valore non in formato email e devono poter accedere. */}
          <input
            type="text"
            inputMode="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
            required
          />
        </label>
        <label>
          {t.login.password}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {turnstile.siteKey && (
          <div className="login-turnstile" data-testid="turnstile-widget" ref={turnstile.containerRef} />
        )}
        {error && <p className="login-error">{error}</p>}
        <button type="submit" disabled={loading}>
          {loading ? t.login.signingIn : t.login.signIn}
        </button>
      </form>
    </div>
  );
}
