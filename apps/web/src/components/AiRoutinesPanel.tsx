import { Fragment, useEffect, useState, type ReactNode } from "react";
import { claudeSessionHref, type AiRoutineConfig } from "@my-planner/core";
import { ApiRequestError, getAiRoutines, removeAiRoutine, saveAiRoutine } from "../api";
import { useI18n } from "../i18n";
import { useToast } from "../lib/toast";
import { copyText } from "../lib/clipboard";

/** Link della guida "Come creare le routine" (si aprono in una nuova scheda). */
const GUIDE_LINKS = {
  connectors: "https://claude.ai/customize/connectors",
  githubApp: "https://github.com/apps/claude/installations/select_target",
  routines: "https://claude.ai/code/routines",
  environments: "https://code.claude.com/docs/en/cloud-environments",
  docs: "https://code.claude.com/docs/en/routines",
} as const;
type GuideLink = keyof typeof GUIDE_LINKS;

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** Testo della guida: {link} diventa un link esterno, **testo** grassetto, `codice` <code>. */
function GuideText({ text, labels }: { text: string; labels: Record<GuideLink, string> }) {
  const parts = text.split(/(\{[a-zA-Z]+\}|\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) => {
        const link = part.match(/^\{([a-zA-Z]+)\}$/)?.[1] as GuideLink | undefined;
        if (link && link in GUIDE_LINKS) {
          return (
            <ExternalLink key={i} href={GUIDE_LINKS[link]}>
              {labels[link]}
            </ExternalLink>
          );
        }
        if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
        if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

/**
 * Scheda di una routine globale: stato, ID (o Fire URL) e token del trigger,
 * ultimo avvio/errore/sessione e prompt da copiare. Il token si scrive e
 * basta: il server non lo restituisce mai.
 */
function RoutineCard({ config, onChange }: { config: AiRoutineConfig; onChange: (c: AiRoutineConfig) => void }) {
  const { t, formatDateTime } = useI18n();
  const toast = useToast();
  const label = t.aiRoutines.step[config.step];
  const [routineId, setRoutineId] = useState(config.routineId ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const titleId = `ai-routine-${config.step}-title`;
  const sessionHref = claudeSessionHref(config.lastSessionUrl);

  async function run(fn: () => Promise<AiRoutineConfig>, message: string) {
    setBusy(true);
    setError(null);
    try {
      const updated = await fn();
      onChange(updated);
      setRoutineId(updated.routineId ?? "");
      setToken("");
      toast.success(message.replace("{step}", label));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.aiRoutines.error);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    if (await copyText(config.prompt)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  }

  return (
    <section className="drawer-section ai-routine-card" aria-labelledby={titleId}>
      <h3 id={titleId}>{label}</h3>
      <p className="ai-routine-card-status">
        <span className={`token-status ${config.configured ? "token-active" : "token-revoked"}`}>
          {config.configured ? t.aiRoutines.configured : t.aiRoutines.notConfigured}
        </span>
        <span className="ai-hint">{t.aiRoutines.stepHint[config.step]}</span>
      </p>

      <form
        className="ai-routine-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => saveAiRoutine(config.step, { routineId: routineId.trim(), token: token.trim() || null }), t.aiRoutines.saved);
        }}
      >
        <label>
          {t.aiRoutines.routineId}
          <input
            value={routineId}
            onChange={(e) => setRoutineId(e.target.value)}
            placeholder={t.aiRoutines.routineIdPlaceholder}
            autoComplete="off"
            maxLength={300}
            required
          />
        </label>
        <label>
          {t.aiRoutines.token}
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={config.configured ? t.aiRoutines.tokenKeep : t.aiRoutines.tokenPlaceholder}
            autoComplete="new-password"
            maxLength={500}
          />
        </label>
        <div className="drawer-list-actions">
          <button type="submit" disabled={busy || !routineId.trim()}>
            {busy ? t.aiRoutines.saving : t.aiRoutines.save}
          </button>
          {config.configured && (
            <button
              type="button"
              className="danger-button"
              disabled={busy}
              onClick={() => void run(() => removeAiRoutine(config.step), t.aiRoutines.removed)}
            >
              {t.aiRoutines.remove}
            </button>
          )}
        </div>
      </form>

      {config.lastFiredAt && (
        <p className="ai-hint">
          {t.aiRoutines.lastFired}: {formatDateTime(config.lastFiredAt)}
          {sessionHref && (
            <>
              {" · "}
              <ExternalLink href={sessionHref}>{t.aiRoutines.openSession}</ExternalLink>
            </>
          )}
        </p>
      )}
      {config.lastError && (
        <p className="ai-failure">
          {t.aiRoutines.lastError}: {config.lastError}
        </p>
      )}
      {error && (
        <p className="login-error" role="alert">
          {error}
        </p>
      )}

      <details className="ai-routine-prompt">
        <summary>{t.aiRoutines.prompt}</summary>
        <pre className="mcp-config-json">
          <code>{config.prompt}</code>
        </pre>
      </details>
      <div className="drawer-list-actions">
        <button type="button" onClick={handleCopy}>
          {copied ? t.aiRoutines.copied : t.aiRoutines.copy}
        </button>
      </div>
    </section>
  );
}

/**
 * Impostazioni > Routine AI (solo admin): le 4 routine globali di Claude Code
 * (Triage, Coder, Reviewer, Sessione interattiva) e la guida per crearle.
 */
export function AiRoutinesPanel() {
  const { t } = useI18n();
  const [configs, setConfigs] = useState<AiRoutineConfig[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    getAiRoutines()
      .then(setConfigs)
      .catch((err) => setLoadError(err instanceof ApiRequestError ? err.message : t.aiRoutines.loadError));
  }, [t]);

  function replace(updated: AiRoutineConfig) {
    setConfigs((prev) => prev?.map((c) => (c.step === updated.step ? updated : c)) ?? null);
  }

  return (
    <div className="settings-panel ai-routines-panel">
      <p className="ai-hint">{t.aiRoutines.intro}</p>

      <section className="drawer-section ai-routines-guide" aria-labelledby="ai-routines-guide-title">
        <h3 id="ai-routines-guide-title">{t.aiRoutines.guideTitle}</h3>
        <ol className="ai-routine-steps">
          {t.aiRoutines.guideSteps.map((step, i) => (
            <li key={i}>
              <GuideText text={step} labels={t.aiRoutines.links} />
            </li>
          ))}
        </ol>
        <p className="ai-hint">
          <GuideText text={t.aiRoutines.guideNote} labels={t.aiRoutines.links} />
        </p>
      </section>

      {loadError && <p className="login-error">{loadError}</p>}
      {configs?.map((config) => (
        <RoutineCard key={config.step} config={config} onChange={replace} />
      ))}
    </div>
  );
}

