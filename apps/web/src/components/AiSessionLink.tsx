import { aiRunningStep, claudeSessionHref } from "@my-planner/core";
import type { TaskAi } from "@my-planner/core";
import { useI18n } from "../i18n";

interface AiSessionLinkProps {
  ai: TaskAi | null | undefined;
}

/**
 * Link alla sessione Claude Code dell'ultimo avvio di una routine sul task
 * (prima voce di `ai.sessions`), con passo e orario dell'avvio e
 * l'indicazione "in corso" mentre un passo e' preso in carico. Diventa un link solo una URL https://claude.ai/code/...
 * (gli id `cse_` sono normalizzati in `session_`); altrimenti non mostra nulla.
 */
export function AiSessionLink({ ai }: AiSessionLinkProps) {
  const { t, dateLocale } = useI18n();
  const last = ai?.sessions?.[0];
  const href = claudeSessionHref(last?.sessionUrl);
  if (!last || !href) return null;

  const running = ai ? aiRunningStep({ ai }) : null;
  const when = new Date(last.firedAt).toLocaleString(dateLocale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const meta = [t.taskAi.sessionStep[last.step], when].filter(Boolean).join(" · ");

  return (
    <p className="ai-session-link">
      <a href={href} target="_blank" rel="noopener noreferrer" title={t.taskAi.openSessionTitle}>
        🤖 {t.taskAi.openSession}
      </a>
      <span className="ai-hint">{meta}</span>
      {running && <span className="badge badge-ai badge-ai-running">{t.taskAi.sessionRunning}</span>}
    </p>
  );
}
