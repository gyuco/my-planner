import type { CfEnv } from "./env.js";

/**
 * Rate limiting dei punti pubblici che verificano credenziali (POST
 * /auth/login, POST /authorize e /global/authorize) con il Rate Limiting
 * binding di Cloudflare (AUTH_RATE_LIMITER, vedi wrangler.toml).
 *
 * La chiave e' `<scope>:<ip>` e non l'email: un limite per email
 * permetterebbe a chiunque di bloccare l'accesso di un utente noto.
 * Senza binding (test, stack locale) ogni richiesta passa. Se il binding va in
 * errore la richiesta passa comunque (fail-open): un guasto del contatore non
 * deve chiudere fuori l'admin.
 */

export type AuthRateLimitScope = "login" | "authorize";

/** Secondi suggeriti nell'header Retry-After (= period del binding). */
export const AUTH_RATE_LIMIT_RETRY_AFTER = "60";

/** IP del client: CF-Connecting-IP, poi la prima voce di X-Forwarded-For, altrimenti "unknown". */
export function clientIp(request: Request): string {
  const cf = request.headers.get("CF-Connecting-IP")?.trim();
  if (cf) return cf;
  const forwarded = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}

/** true se la richiesta puo' proseguire. */
export async function checkAuthRateLimit(
  env: Pick<CfEnv, "AUTH_RATE_LIMITER"> | undefined,
  request: Request,
  scope: AuthRateLimitScope,
): Promise<boolean> {
  const limiter = env?.AUTH_RATE_LIMITER;
  if (!limiter) return true;
  const key = `${scope}:${clientIp(request)}`;
  try {
    const { success } = await limiter.limit({ key });
    return success;
  } catch (err) {
    console.warn(`[my-planner] rate limit non disponibile (${key}), richiesta lasciata passare`, err);
    return true;
  }
}
