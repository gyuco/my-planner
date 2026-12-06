import { useEffect, useId, useState } from "react";
import {
  AI_ASK_MAX_ROUNDS,
  AI_MAX_REJECTS,
  AI_NOTE_MAX_LENGTH,
  AI_NOTIFY_MODES,
  AI_PRESETS,
  AI_PRESET_PIPELINES,
  AI_STEP_MODES,
  AI_STEPS,
  GITHUB_PR_URL_PATTERN,
  aiPendingStep,
  aiPipelineFromSteps,
  aiPipelineSteps,
  aiPresetOf,
  aiRunningStep,
  claudeSessionHref,
} from "@my-planner/core";
import type { AiNotifyMode, AiPipeline, AiPreset, AiStepMode, Task, TaskAi } from "@my-planner/core";
import { ApiRequestError, answerAiQuestions, dispatchAiTask, getTask, retryAiTask, setTaskAi, takeOverAiTask } from "../api";
import { useI18n } from "../i18n";
import { useToast } from "../lib/toast";
import { Link } from "react-router-dom";
import { ClaudeSessionModal } from "./ClaudeSessionModal";
import { AiSessionLink } from "./AiSessionLink";

interface TaskAiSectionProps {
  task: Task;
  isAdmin: boolean;
  /** Progetto del task: l'admin puo' aprire una sessione Claude (routine globale) su questo task. */
  claudeSessionProjectId?: string | null;
  /** Nella modal il titolo e' gia' nell'intestazione. */
  hideTitle?: boolean;
  onSaved: (task: Task) => void;
}

/**
 * Lavoro dell'AI sul task: branch e PR del coder, storico degli avvii delle
 * routine (passo, data, esito, link alla sessione). Uguale per admin e manager.
 */
function AiWorkInfo({ ai }: { ai: TaskAi }) {
  const { t, formatDateTime } = useI18n();
  const prHref = ai.prUrl && GITHUB_PR_URL_PATTERN.test(ai.prUrl) ? ai.prUrl : null;
  const sessions = ai.sessions ?? [];
  const sessionsTitleId = useId();
  return (
    <>
      {(ai.branch || ai.prUrl) && (
        <dl className="ai-work">
          {ai.branch && (
            <>
              <dt>{t.taskAi.branch}</dt>
              <dd>
                <code>{ai.branch}</code>
              </dd>
            </>
          )}
          {ai.prUrl && (
            <>
              <dt>{t.taskAi.pr}</dt>
              <dd>
                {prHref ? (
                  <a href={prHref} target="_blank" rel="noopener noreferrer">
                    {prHref.replace(/^https:\/\/github\.com\//, "")}
                  </a>
                ) : (
                  <span>{ai.prUrl}</span>
                )}
              </dd>
            </>
          )}
        </dl>
      )}
      {sessions.length > 0 && (
        <div className="ai-sessions">
          <span className="field-label" id={sessionsTitleId}>
            {t.taskAi.sessions}
          </span>
          <ul className="ai-sessions-list" aria-labelledby={sessionsTitleId}>
            {sessions.map((session, i) => {
              const href = claudeSessionHref(session.sessionUrl);
              return (
                <li key={`${session.firedAt}-${i}`}>
                  <strong>{t.taskAi.sessionStep[session.step]}</strong>
                  <span className="ai-hint">{formatDateTime(session.firedAt)}</span>
                  <span className={`ai-session-outcome ai-session-outcome-${session.outcome ?? "open"}`}>
                    {t.taskAi.outcome[session.outcome ?? "open"]}
                  </span>
                  {href && (
                    <a href={href} target="_blank" rel="noopener noreferrer" title={t.taskAi.openSessionTitle}>
                      {t.taskAi.sessionOpen}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

/** Modalita' dei passi del task: ai.pipeline, o dai passi per le risposte senza pipeline. */
function pipelineOf(ai: TaskAi | undefined): AiPipeline {
  return ai?.pipeline ?? aiPipelineFromSteps(ai?.steps ?? []);
}

/** Valore del selettore preset: un preset, "custom" (personalizzata) o "project" (preset del progetto). */
type PresetChoice = AiPreset | "custom" | "project";

/**
 * Task in attesa delle risposte alle domande del triage: messaggio e
 * pulsante "Rilancia analisi" (stessa ripresa di una risposta vuota: valgono
 * le consigliate). Per tutti quelli che vedono il task (membri e admin).
 */
function AiWaitingInfo({ task, onSaved }: { task: Task; onSaved: (task: Task) => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [relaunching, setRelaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = task.ai?.enabled ? task.ai.waiting : null;
  if (!waiting) return null;

  async function handleRelaunch() {
    setRelaunching(true);
    setError(null);
    try {
      const res = await answerAiQuestions(task.id, []);
      toast.success(t.taskAi.relaunched);
      onSaved(res.task);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskAi.relaunchError);
    } finally {
      setRelaunching(false);
    }
  }

  return (
    <div className="ai-waiting" role="status">
      <p className="ai-waiting-text">
        {t.taskAi.waiting.replace("{round}", String(waiting.round)).replace("{max}", String(AI_ASK_MAX_ROUNDS))}
      </p>
      <button type="button" onClick={handleRelaunch} disabled={relaunching} aria-busy={relaunching} title={t.taskAi.relaunchTitle}>
        {t.taskAi.relaunch}
      </button>
      {error && (
        <p className="login-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Gestione AI del task nel drawer. L'admin la attiva, sceglie un preset o la
 * modalita' di ogni passo (auto, manual con Avvia, off: triage da Draft a
 * TODO, coder da TODO a Testing, reviewer da Testing a Done) e quando essere
 * avvisato. Gli altri utenti vedono solo lo stato, e solo se la gestione AI
 * e' attiva.
 */
export function TaskAiSection({ task, isAdmin, claudeSessionProjectId = null, hideTitle = false, onSaved }: TaskAiSectionProps) {
  const { t } = useI18n();
  const toast = useToast();
  const ai = task.ai;
  const [enabled, setEnabled] = useState(ai?.enabled ?? false);
  const [pipeline, setPipeline] = useState<AiPipeline>(pipelineOf(ai));
  // Task mai configurato attivato senza scegliere: si salva senza modalita' e
  // il server applica il preset predefinito del progetto.
  const [useProjectPreset, setUseProjectPreset] = useState(false);
  const [notify, setNotify] = useState<AiNotifyMode>(ai?.notify ?? "end");
  // Nota per l'agente: resta nello stato anche se si spegne la checkbox, e si
  // salva comunque (pronta per quando la gestione AI si riattiva).
  const [note, setNote] = useState(ai?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [claudeSessionOpen, setClaudeSessionOpen] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  // Sblocco di un task bloccato: nota per il solo rilancio, azione in corso.
  const [retryNote, setRetryNote] = useState("");
  const [unblocking, setUnblocking] = useState<"retry" | "takeOver" | null>(null);

  useEffect(() => {
    setEnabled(task.ai?.enabled ?? false);
    setPipeline(pipelineOf(task.ai));
    setUseProjectPreset(false);
    setNotify(task.ai?.notify ?? "end");
    setNote(task.ai?.note ?? "");
    setError(null);
  }, [task.id, task.ai?.enabled, task.ai?.steps.join(","), JSON.stringify(task.ai?.pipeline ?? null), task.ai?.notify, task.ai?.note]);

  const pending = aiPendingStep(task);
  const savedPipeline = pipelineOf(ai);
  const pendingManual = pending !== null && savedPipeline[pending] === "manual";
  const pendingText = pending ? t.taskAi.pending.replace("{step}", t.taskAi.step[pending]) : t.taskAi.noPending;
  const running = aiRunningStep(task);
  const runningText =
    running && ai?.running
      ? t.taskAi.running
          .replace("{step}", t.taskAi.step[running])
          .replace("{minutes}", String(Math.max(1, Math.round((Date.now() - new Date(ai.running.startedAt).getTime()) / 60000))))
      : null;
  const failure = ai?.enabled ? ai.failure : null;
  const blocked = failure ? ai?.blocked ?? null : null;
  const rejectCount = ai?.rejectCount ?? 0;
  const failureText = blocked
    ? (blocked.step ? t.taskAi.blocked.replace("{step}", t.taskAi.step[blocked.step]) : t.taskAi.blockedUnknownStep)
        .replace("{cause}", t.taskAi.blockedCause[blocked.cause])
        .replace("{reason}", blocked.reason)
    : failure
      ? t.taskAi.failed.replace("{reason}", failure.reason)
      : null;

  // Stato dell'esecuzione (passo in corso, rimandi, percorso fermato): uguale per admin e manager.
  const runState = (
    <>
      {runningText && <p className="ai-running">🤖 {runningText}</p>}
      {rejectCount > 0 && (
        <p className="ai-hint">{t.taskAi.rejects.replace("{count}", String(rejectCount)).replace("{max}", String(AI_MAX_REJECTS))}</p>
      )}
      {failureText && (
        <p className="ai-failure" role="status">
          {failureText}
        </p>
      )}
    </>
  );

  if (!isAdmin) {
    if (!ai?.enabled) return null;
    return (
      <section className="drawer-section ai-section" aria-label={t.taskAi.title}>
        <h3>{t.taskAi.title}</h3>
        <p className="ai-summary">
          {ai.steps
            .map((s) => (savedPipeline[s] === "manual" ? `${t.taskAi.step[s]} (${t.taskAi.modeShort.manual})` : t.taskAi.step[s]))
            .join(" → ")}{" "}
          · {t.taskAi.notifyMode[ai.notify]}
        </p>
        {!failure && !runningText && <p className="ai-pending">{pendingText}</p>}
        {runState}
        <AiWaitingInfo task={task} onSaved={onSaved} />
        <AiSessionLink ai={ai} />
        <AiWorkInfo ai={ai} />
        {ai.note && (
          <div className="ai-note-readonly">
            <span className="field-label">{t.taskAi.noteLabel}</span>
            <p className="ai-note-text">{ai.note}</p>
          </div>
        )}
        <p className="ai-hint">{t.taskAi.readOnly}</p>
      </section>
    );
  }

  const unchanged =
    enabled === (ai?.enabled ?? false) &&
    !useProjectPreset &&
    JSON.stringify(pipeline) === JSON.stringify(savedPipeline) &&
    notify === (ai?.notify ?? "end") &&
    note.trim() === (ai?.note ?? "");
  const noteTooLong = note.trim().length > AI_NOTE_MAX_LENGTH;

  const presetChoice: PresetChoice = useProjectPreset ? "project" : aiPresetOf(pipeline) ?? "custom";

  function choosePreset(value: PresetChoice) {
    setError(null);
    if (value === "project") {
      setUseProjectPreset(true);
      return;
    }
    setUseProjectPreset(false);
    if (value !== "custom") setPipeline({ ...AI_PRESET_PIPELINES[value] });
  }

  function chooseMode(step: (typeof AI_STEPS)[number], mode: AiStepMode) {
    setUseProjectPreset(false);
    setPipeline((prev) => ({ ...prev, [step]: mode }));
    setError(null);
  }

  // Avvio manuale della routine del passo in attesa: "Avvia ora" anche con
  // una sessione gia' aperta (force), "Avvia" di un passo manual senza force.
  async function handleDispatch(force = true) {
    setDispatching(true);
    setError(null);
    try {
      const res = force ? await dispatchAiTask(task.id) : await dispatchAiTask(task.id, { force: false });
      if (res.fired) toast.success(t.taskAi.dispatched);
      else toast.error(t.taskAi.notDispatched.replace("{reason}", res.reason ?? "?"));
      onSaved(await getTask(task.id));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskAi.dispatchError);
    } finally {
      setDispatching(false);
    }
  }

  // Rilancia: stesso passo, nella stessa colonna, con la nota per questo avvio.
  async function handleRetry() {
    setUnblocking("retry");
    setError(null);
    try {
      const res = await retryAiTask(task.id, retryNote.trim() || null);
      if (res.fired) {
        toast.success(t.taskAi.retried);
        setRetryNote("");
      } else {
        toast.error(t.taskAi.notRetried.replace("{reason}", res.reason ?? "?"));
      }
      onSaved(await getTask(task.id));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskAi.retryError);
    } finally {
      setUnblocking(null);
    }
  }

  // Prendo io: il passo bloccato esce dalla gestione AI e il task passa all'utente.
  async function handleTakeOver() {
    setUnblocking("takeOver");
    setError(null);
    try {
      onSaved(await takeOverAiTask(task.id));
      toast.success(t.taskAi.tookOver);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskAi.takeOverError);
    } finally {
      setUnblocking(null);
    }
  }

  async function handleSave() {
    if (enabled && !useProjectPreset && aiPipelineSteps(pipeline).length === 0) {
      setError(t.taskAi.needStep);
      return;
    }
    if (noteTooLong) {
      setError(t.taskAi.noteTooLong.replace("{max}", String(AI_NOTE_MAX_LENGTH)));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await setTaskAi(
        task.id,
        useProjectPreset ? { enabled, notify, note: note.trim() || null } : { enabled, pipeline, notify, note: note.trim() || null },
      );
      onSaved(updated);
      toast.success(t.taskAi.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskAi.saveError);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="drawer-section ai-section" aria-label={t.taskAi.title}>
      {hideTitle ? (
        <Link className="guide-link" to="/guide#guide-use">
          {t.guide.open}
        </Link>
      ) : (
        <h3>
          {t.taskAi.title}{" "}
          <Link className="guide-link" to="/guide#guide-use">
            {t.guide.open}
          </Link>
        </h3>
      )}
      <label className="ai-option ai-toggle">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            setEnabled(e.target.checked);
            // Task mai configurato: si propone il preset predefinito del progetto.
            if (e.target.checked && aiPipelineSteps(pipeline).length === 0) setUseProjectPreset(true);
            setError(null);
          }}
        />
        <span>{t.taskAi.enable}</span>
      </label>

      {enabled && (
        <>
          <fieldset className="ai-fieldset ai-pipeline">
            <legend className="field-label">{t.taskAi.modes}</legend>
            <label className="ai-mode-row">
              <span className="ai-mode-name">{t.taskAi.preset}</span>
              <select aria-label={t.taskAi.preset} value={presetChoice} onChange={(e) => choosePreset(e.target.value as PresetChoice)}>
                {useProjectPreset && <option value="project">{t.taskAi.presetProject}</option>}
                {AI_PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {t.taskAi.presetName[preset]}
                  </option>
                ))}
                {presetChoice === "custom" && <option value="custom">{t.taskAi.presetCustom}</option>}
              </select>
            </label>
            {!useProjectPreset &&
              AI_STEPS.map((step) => (
                <label key={step} className="ai-mode-row">
                  <span className="ai-mode-name">
                    <strong>{t.taskAi.step[step]}</strong> <span className="ai-hint">{t.taskAi.stepHint[step]}</span>
                  </span>
                  <select
                    aria-label={t.taskAi.modeLabel.replace("{step}", t.taskAi.step[step])}
                    value={pipeline[step]}
                    onChange={(e) => chooseMode(step, e.target.value as AiStepMode)}
                  >
                    {AI_STEP_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {t.taskAi.mode[mode]}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            <p className="ai-hint">{t.taskAi.modesHint}</p>
          </fieldset>

          <fieldset className="ai-fieldset">
            <legend className="field-label">{t.taskAi.notify}</legend>
            {AI_NOTIFY_MODES.map((mode) => (
              <label key={mode} className="ai-option">
                <input
                  type="radio"
                  name={`ai-notify-${task.id}`}
                  value={mode}
                  checked={notify === mode}
                  onChange={() => setNotify(mode)}
                />
                <span>{t.taskAi.notifyMode[mode]}</span>
              </label>
            ))}
          </fieldset>

          <div className="ai-note-field">
            <label className="field-label" htmlFor={`ai-note-${task.id}`}>
              {t.taskAi.noteLabel}
            </label>
            <textarea
              id={`ai-note-${task.id}`}
              value={note}
              rows={5}
              maxLength={AI_NOTE_MAX_LENGTH}
              placeholder={t.taskAi.notePlaceholder}
              aria-describedby={`ai-note-hint-${task.id}`}
              onChange={(e) => {
                setNote(e.target.value);
                setError(null);
              }}
            />
            <span className="ai-note-meta">
              <span id={`ai-note-hint-${task.id}`} className="ai-hint">
                {t.taskAi.noteHint}
              </span>
              <span className={`ai-hint ai-note-count${noteTooLong ? " ai-note-count-over" : ""}`}>
                {t.taskAi.noteCount.replace("{count}", String(note.length)).replace("{max}", String(AI_NOTE_MAX_LENGTH))}
              </span>
            </span>
          </div>
        </>
      )}

      {ai?.enabled && (
        <p className="ai-pending">
          {failure || runningText ? null : <>{pendingText} · </>}
          {ai.watcherName && t.taskAi.watcher.replace("{name}", ai.watcherName)}
        </p>
      )}
      {ai?.enabled && runState}
      <AiWaitingInfo task={task} onSaved={onSaved} />
      {ai?.enabled && <AiSessionLink ai={ai} />}
      {ai && <AiWorkInfo ai={ai} />}
      {ai?.enabled && !failure && !ai.waiting && pendingManual && pending && (
        <div className="ai-manual-start">
          <p className="ai-hint">{t.taskAi.manualPending.replace("{step}", t.taskAi.step[pending])}</p>
          <button
            type="button"
            onClick={() => handleDispatch(false)}
            disabled={dispatching}
            title={t.taskAi.startTitle}
            aria-busy={dispatching}
          >
            {dispatching ? t.taskAi.dispatching : t.taskAi.start.replace("{step}", t.taskAi.step[pending])}
          </button>
        </div>
      )}
      {ai?.enabled && !failure && !ai.waiting && !pendingManual && (
        <button type="button" onClick={() => handleDispatch()} disabled={dispatching} title={t.taskAi.dispatchTitle} aria-busy={dispatching}>
          {dispatching ? t.taskAi.dispatching : t.taskAi.dispatch}
        </button>
      )}
      {failure && (
        <div className="ai-unblock">
          <label className="field-label" htmlFor={`ai-retry-note-${task.id}`}>
            {t.taskAi.retryNoteLabel}
          </label>
          <textarea
            id={`ai-retry-note-${task.id}`}
            value={retryNote}
            rows={3}
            maxLength={AI_NOTE_MAX_LENGTH}
            placeholder={t.taskAi.retryNotePlaceholder}
            onChange={(e) => setRetryNote(e.target.value)}
          />
          <div className="ai-unblock-actions">
            <button
              type="button"
              onClick={handleRetry}
              disabled={unblocking !== null}
              aria-busy={unblocking === "retry"}
              title={t.taskAi.retryTitle}
            >
              {unblocking === "retry" ? t.taskAi.retrying : t.taskAi.retry}
            </button>
            <button
              type="button"
              onClick={handleTakeOver}
              disabled={unblocking !== null}
              aria-busy={unblocking === "takeOver"}
              title={t.taskAi.takeOverTitle}
            >
              {t.taskAi.takeOver}
            </button>
          </div>
        </div>
      )}
      {!enabled && !ai?.enabled && <p className="ai-hint">{t.taskAi.disabled}</p>}
      {error && <p className="login-error" role="alert">{error}</p>}

      <button type="button" onClick={handleSave} disabled={saving || unchanged} aria-busy={saving}>
        {saving ? t.taskAi.saving : t.taskAi.save}
      </button>

      {claudeSessionProjectId && (
        <>
          <button
            type="button"
            className="ai-session-button"
            onClick={() => setClaudeSessionOpen(true)}
            title={t.claudeSession.openTitle}
          >
            {t.claudeSession.openForTask}
          </button>
          {claudeSessionOpen && (
            <ClaudeSessionModal
              projectId={claudeSessionProjectId}
              taskId={task.id}
              taskTitle={task.title}
              onClose={() => setClaudeSessionOpen(false)}
            />
          )}
        </>
      )}
    </section>
  );
}
