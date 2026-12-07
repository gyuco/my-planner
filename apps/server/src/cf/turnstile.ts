import type { CfEnv } from "./env.js";

/**
 * Cloudflare Turnstile (captcha invisibile) sul login della SPA e sulla
 * pagina OAuth /authorize. Facoltativo: attivo solo quando sono configurate
 * sia TURNSTILE_SITE_KEY (var pubblica) sia TURNSTILE_SECRET_KEY (secret).
 * La verifica e' fail-closed: errore di rete o risposta non ok = non superata.
 */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
export const TURNSTILE_SCRIPT_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js`;

type TurnstileEnv = Pick<CfEnv, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET_KEY"> | undefined;

/** Site key pubblica se Turnstile e' attivo (entrambe le chiavi valorizzate), altrimenti null. */
export function turnstileSiteKey(env: TurnstileEnv): string | null {
  const site = env?.TURNSTILE_SITE_KEY?.trim();
  const secret = env?.TURNSTILE_SECRET_KEY?.trim();
  return site && secret ? site : null;
}

export function isTurnstileEnabled(env: TurnstileEnv): boolean {
  return turnstileSiteKey(env) !== null;
}

/** Verifica il token del widget con siteverify; false se manca, e' rifiutato o la chiamata fallisce. */
export async function verifyTurnstile(env: TurnstileEnv, token: string | null | undefined, ip: string): Promise<boolean> {
  const secret = env?.TURNSTILE_SECRET_KEY?.trim();
  if (!secret || !token) return false;
  const form = new FormData();
  form.set("secret", secret);
  form.set("response", token);
  if (ip && ip !== "unknown") form.set("remoteip", ip);
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body: form });
    if (!res.ok) {
      console.warn(`[my-planner] Turnstile siteverify ha risposto ${res.status}`);
      return false;
    }
    const data = (await res.json()) as { success?: unknown };
    return data.success === true;
  } catch (err) {
    console.warn("[my-planner] Turnstile siteverify non raggiungibile", err);
    return false;
  }
}
