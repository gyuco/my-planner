import { AsyncLocalStorage } from "node:async_hooks";
import type { ExecutionContext, ScheduledEvent } from "@cloudflare/workers-types";
import { buildRestApp, bootstrapUserOnWorker } from "./rest.js";
import { withRequestPrisma } from "./db.js";
import { setAttachmentStorageFactory } from "../lib/attachmentStorage/provider.js";
import { createR2AttachmentStorage } from "./storage/r2.js";
import { handleMcpRequest, handleMcpAttachmentDownload } from "./mcp.js";
import { handleOAuthRequest } from "./oauth.js";
import { buildStandupReport, renderStandupHtml, renderStandupText } from "./standup.js";
import { expireStaleAiRuns } from "../services/aiService.js";
import { sendStandupEmail } from "./email.js";
import { cfSmtpSocketFactory } from "./smtpSocket.js";
import { setBackgroundRunner, setSmtpSocketFactory } from "../lib/email/provider.js";
import { setSecretKeyProvider } from "../lib/secretBox.js";
import { setRealtimePublisher } from "../lib/realtime.js";
import { setAiRuntimeProvider } from "../lib/workersAi.js";
import { summarizeStandup } from "./standup.js";
import { handleRealtimeUpgrade, matchRealtimePath, sendToProjectRealtime } from "./realtime.js";
import type { CfEnv } from "./env.js";

// Il Durable Object della board in tempo reale va esportato dall'entry point
// (binding PROJECT_REALTIME in wrangler.toml).
export { ProjectRealtime } from "./realtime.js";

/**
 * Entry point del Worker Cloudflare (CF1/CF3).
 * Routing:
 *   GET  /realtime/projects/:id       -> WebSocket della board in tempo reale (Durable Object)
 *   GET  /mcp/attachments/:id/download -> stream R2 autenticato col token MCP
 *   *    /mcp                         -> MCP Streamable HTTP (CF9/CF10)
 *   *    /.well-known/oauth-*, /authorize, /token, /register -> OAuth connector Claude
 *   *    tutto il resto               -> REST API Hono (CF5/CF6/CF8)
 *
 * Ogni invocazione (fetch e scheduled) gira dentro `withRequestPrisma`, che le
 * assegna un client Prisma/D1 dedicato: su workerd le promise sono legate
 * all'I/O context della richiesta che le ha create, quindi client e code di
 * query NON sono condivisibili tra richieste (vedi lib/prisma.ts).
 */

const rest = buildRestApp();

// `env` e `ctx` dell'invocazione corrente, letti dai provider condivisi:
// globali di modulo sarebbero condivisi tra richieste concorrenti
// dell'isolate (stesso problema descritto in lib/prisma.ts).
const invocation = new AsyncLocalStorage<{ env: CfEnv; ctx: ExecutionContext }>();

setSmtpSocketFactory(cfSmtpSocketFactory);
setSecretKeyProvider(() => {
  const env = invocation.getStore()?.env;
  return env?.SETTINGS_ENCRYPTION_KEY?.trim() || env?.JWT_SECRET?.trim() || null;
});
// Le email di notifica partono dopo la risposta: senza waitUntil workerd
// interromperebbe l'invio a fine richiesta. La promise nasce dentro lo scope
// della richiesta, quindi usa il suo client Prisma.
setBackgroundRunner((task) => invocation.getStore()?.ctx.waitUntil(task));
// Board in tempo reale: l'avviso al Durable Object del progetto parte dopo la
// risposta, nello stesso waitUntil delle email.
setRealtimePublisher((message) => {
  const store = invocation.getStore();
  const namespace = store?.env.PROJECT_REALTIME;
  if (!store || !namespace) return;
  store.ctx.waitUntil(
    sendToProjectRealtime(namespace, message).catch((err) => {
      console.error("[my-planner] avviso realtime non consegnato", err);
    }),
  );
});

// Workers AI e Vectorize dell'invocazione corrente (ricerca semantica, note
// vocali, riassunto dello standup).
setAiRuntimeProvider(() => {
  const env = invocation.getStore()?.env;
  return env ? { ai: env.AI ?? null, vectorize: env.VECTORIZE ?? null } : null;
});

// Devono restare allineati a [triggers].crons in wrangler.toml.
const STANDUP_CRON = "0 6 * * *";
/** Scadenza dei passi AI non rinnovati con ai_heartbeat (blocco lock_expired). */
const AI_EXPIRY_CRON = "*/5 * * * *";

// Il bootstrap dell'utente unico va fatto una volta sola per isolate, ma NON
// puo' essere memoizzato come promise condivisa: una promise creata in una
// richiesta e attesa da un'altra non si risolve mai su workerd e manda in hang
// il Worker (vedi setPrismaResolver in lib/prisma.ts). Memoizziamo quindi solo
// l'esito, con un booleano: finche' non riesce, ogni richiesta ritenta nel
// proprio I/O context.
let bootstrapDone = false;

async function prepareRequest(env: CfEnv): Promise<void> {
  // Riassegnata ad ogni richiesta per non catturare l'`env` di una precedente.
  const base = env.MCP_HTTP_BASE_URL ?? "http://localhost:3100";
  setAttachmentStorageFactory(async () => createR2AttachmentStorage({ bucket: env.ATTACHMENTS, mcpBaseUrl: base }));

  if (!bootstrapDone) {
    await bootstrapUserOnWorker(env);
    bootstrapDone = true;
  }
}

export default {
  async fetch(request: Request, env: CfEnv, ctx: ExecutionContext): Promise<Response> {
    return invocation.run({ env, ctx }, () => withRequestPrisma(env, async () => {
      await prepareRequest(env);

      // OAuth per i custom connector di Claude (src/cf/oauth.ts).
      const oauth = await handleOAuthRequest(request, env);
      if (oauth) return oauth;

      const url = new URL(request.url);
      const realtimeProjectId = matchRealtimePath(url.pathname);
      if (realtimeProjectId) return handleRealtimeUpgrade(request, env, realtimeProjectId);
      if (request.method === "GET" && url.pathname.startsWith("/mcp/attachments/")) {
        return handleMcpAttachmentDownload(request, env);
      }
      if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
        return handleMcpRequest(request, env);
      }
      return rest.fetch(request, env, ctx as never);
    }));
  },

  // Cron Trigger (vedi wrangler.toml [triggers]): standup giornaliero e
  // scadenza dei passi AI ogni 5 minuti. Lo standup legge direttamente D1
  // (tutti i progetti, non scoped come un token MCP) e invia il riepilogo via
  // SMTP Gmail (src/cf/email.ts).
  async scheduled(event: ScheduledEvent, env: CfEnv, ctx: ExecutionContext): Promise<void> {
    // Cloudflare può continuare a consegnare cron trigger rimossi dalla config
    // (visto in produzione: un "* * * * *" di test ha inviato una mail al minuto
    // per un'ora, sopravvivendo sia al deploy corretto sia alla cancellazione
    // via API). L'handler risponde solo agli schedule attesi.
    if (event.cron === AI_EXPIRY_CRON) {
      ctx.waitUntil(
        invocation.run({ env, ctx }, () => withRequestPrisma(env, async () => {
          await prepareRequest(env);
          await expireStaleAiRuns();
        }))
      );
      return;
    }
    if (event.cron !== STANDUP_CRON) return;

    ctx.waitUntil(
      invocation.run({ env, ctx }, () => withRequestPrisma(env, async () => {
        await prepareRequest(env);
        const report = await buildStandupReport();
        const summary = await summarizeStandup(report, env.AI);
        await sendStandupEmail(
          env,
          `Standup my-planner — ${report.todayLabel}`,
          renderStandupText(report, summary),
          renderStandupHtml(report, summary)
        );
      }))
    );
  },
};