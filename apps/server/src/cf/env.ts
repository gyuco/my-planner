import type { D1Database, DurableObjectNamespace, R2Bucket } from "@cloudflare/workers-types";
import type { AiBinding, VectorIndexBinding } from "../lib/workersAi.js";

/**
 * Binding del Worker Cloudflare (CF1). Passato come `env` a fetch e ai Durable
 * Objects. `DB` = D1, `ATTACHMENTS` = R2; i valori sensibili (JWT_SECRET,
 * BOOTSTRAP_*) arrivano come vars/secrets definiti in wrangler.toml.
 */
export interface CfEnv {
  DB: D1Database;
  ATTACHMENTS: R2Bucket;
  // Durable Object della board in tempo reale (un'istanza per progetto, vedi
  // src/cf/realtime.ts). Opzionale: senza binding la board non si aggiorna da sola.
  PROJECT_REALTIME?: DurableObjectNamespace;
  // Workers AI (ricerca semantica, note vocali, riassunto dello standup) e
  // indice Vectorize dei task (vedi services/semanticService.ts). Opzionali:
  // senza binding le funzioni AI spariscono dalla UI.
  AI?: AiBinding;
  VECTORIZE?: VectorIndexBinding;
  // Rate Limiting binding sui POST che verificano credenziali (/auth/login,
  // /authorize, /global/authorize), vedi src/cf/rateLimit.ts. Opzionale:
  // senza binding nessun limite.
  AUTH_RATE_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
  // Turnstile (src/cf/turnstile.ts): attivo solo se entrambe sono valorizzate.
  // TURNSTILE_SITE_KEY e' pubblica ([vars]), TURNSTILE_SECRET_KEY e' un secret.
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  JWT_SECRET: string;
  BOOTSTRAP_EMAIL?: string;
  BOOTSTRAP_PASSWORD?: string;
  MCP_HTTP_BASE_URL?: string;
  // Chiave per cifrare i segreti salvati in DB (password SMTP, vedi
  // lib/secretBox.ts). Opzionale: senza, la chiave e' derivata da JWT_SECRET.
  SETTINGS_ENCRYPTION_KEY?: string;
  // Var statiche optionale (vedi wrangler.toml [vars])
  PORT?: string;

  // Standup giornaliero via Cron Trigger (vedi wrangler.toml [triggers] e
  // src/cf/standup.ts). Invio via SMTP Gmail (smtp.gmail.com:465) con App
  // Password (Account Google → Sicurezza → Password per le app) — non la
  // password dell'account.
  GMAIL_USER: string;
  GMAIL_APP_PASSWORD: string;
  STANDUP_RECIPIENT: string;
}