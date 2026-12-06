import { aiPendingStep, aiRunningStep, claudeSessionHref, isBaseStatus, suggestParentStatus, type Task, type TaskPriority, type TaskStatusKey } from "@my-planner/core";
import { useI18n } from "../i18n";
import { AlertIcon, CheckIcon, LinkIcon, ListChecksIcon, LockIcon, MoreIcon, SparkleIcon, SubtaskIcon, UndoIcon } from "./Icons";
import { UserAvatarContent } from "../lib/avatar";
import { baseStatusLabels } from "../lib/statuses";

/** Task come restituito dalla board: include i campi calcolati dal service layer. */
export interface BoardTask extends Task {
  blockedByOpenCount?: number;
  projectId: string;
  projectName?: string;
  /** Titolo del parent, valorizzato lato client quando il task e' una sotto-task. */
  parentTitle?: string;
}

/**
 * Ordine dei segmenti nella barra delle sotto-task: dal piu' avanzato al meno.
 * "custom" raggruppa le sotto-task in stati personalizzati del progetto.
 */
const SUBTASK_SEGMENT_ORDER = ["done", "testing", "custom", "in_progress", "todo", "draft"] as const;

const PROJECT_COLOR_PALETTE = [
  "#2f5d4a",
  "#5f7f99",
  "#c2902f",
  "#a35a3c",
  "#8a6496",
  "#4e8a5f",
  "#9a6418",
  "#3d6585",
];

/** Colore stabile per progetto, derivato da un hash del suo id (F8). */
function colorForProject(projectId: string): string {
  let hash = 0;
  for (let i = 0; i < projectId.length; i++) {
    hash = (hash * 31 + projectId.charCodeAt(i)) >>> 0;
  }
  return PROJECT_COLOR_PALETTE[hash % PROJECT_COLOR_PALETTE.length];
}

/** Iniziali per l'avatar dell'assegnatario: nome e cognome, oppure l'email. */
function initials(name: string): string {
  const parts = name.split(/[\s@.]+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");
}

interface TaskCardProps {
  task: BoardTask;
  showProject?: boolean;
  onClick?: () => void;
  /** Ref/attributi/listener dnd-kit, iniettati dal wrapper sortable in KanbanBoard. */
  dragRef?: (element: HTMLElement | null) => void;
  dragAttributes?: React.HTMLAttributes<HTMLDivElement>;
  dragListeners?: Record<string, unknown>;
  style?: React.CSSProperties;
  isDragging?: boolean;
  /** Se presente, mostra l'azione per allineare lo stato del parent a quello suggerito dalle sotto-task. */
  onAlignStatus?: (status: TaskStatusKey) => void;
  /** Solo in Testing: chiude il task (Done). */
  onComplete?: () => void;
  /** Solo in Testing: lo rimanda in In progress con un messaggio. */
  onSendBack?: () => void;
  /** Card in uscita (animazione dopo "Done"). */
  leaving?: boolean;
  /**
   * Board senza drag (mobile/touch): colonne di destinazione proposte dal
   * menu "Sposta in…" della card.
   */
  moveTargets?: { status: TaskStatusKey; label: string }[];
  onMove?: (status: TaskStatusKey) => void;
  /** Solo admin: apre la gestione AI in una modal senza aprire il task. */
  onOpenAi?: () => void;
}

export function TaskCard({
  task,
  showProject,
  onClick,
  dragRef,
  dragAttributes,
  dragListeners,
  style,
  isDragging,
  onAlignStatus,
  onComplete,
  onSendBack,
  leaving,
  moveTargets,
  onMove,
  onOpenAi,
}: TaskCardProps) {
  const { t, dateLocale } = useI18n();
  const PRIORITY_LABEL: Record<TaskPriority, string> = {
    low: t.taskCard.priorityLow,
    medium: t.taskCard.priorityMedium,
    high: t.taskCard.priorityHigh,
    urgent: t.taskCard.priorityUrgent,
  };
  const blocked = (task.blockedByOpenCount ?? 0) > 0;
  const subtaskCount = task.subtaskCount ?? 0;
  const doneSubtasks = subtaskCount - (task.openSubtaskCount ?? 0);
  const subtaskProgress = subtaskCount > 0 ? Math.round((doneSubtasks / subtaskCount) * 100) : 0;
  const statusCounts = task.subtaskStatusCounts;
  const STATUS_LABEL: Record<(typeof SUBTASK_SEGMENT_ORDER)[number], string> = {
    ...baseStatusLabels(t),
    custom: t.board.otherStatuses,
  };
  const subtaskSummary = statusCounts
    ? SUBTASK_SEGMENT_ORDER.filter((s) => (statusCounts[s] ?? 0) > 0)
        .map((s) => `${statusCounts[s]} ${STATUS_LABEL[s]}`)
        .join(" · ")
    : t.taskCard.subtasksTitle;
  const suggestedStatus = statusCounts ? suggestParentStatus(statusCounts) : null;
  // Un parent in uno stato personalizzato (es. bloqueante) e' una scelta
  // esplicita: nessun suggerimento di allineamento.
  // Link alla sessione Claude solo mentre un passo AI e' in corso (e solo verso https://claude.ai/code/...).
  const runningStep = aiRunningStep(task);
  const runningSessionHref = runningStep
    ? claudeSessionHref(task.ai?.sessions?.find((s) => s.step === runningStep)?.sessionUrl)
    : null;
  const statusMismatch = suggestedStatus !== null && isBaseStatus(task.status) && suggestedStatus !== task.status;

  return (
    <div
      className={`task-card${isDragging ? " task-card-dragging" : ""}${leaving ? " task-card-leaving" : ""}${
        onMove ? " task-card-static" : ""
      }`}
      ref={dragRef}
      style={style}
      onClick={onClick}
      role="button"
      tabIndex={0}
      {...dragAttributes}
      {...dragListeners}
    >
      {onMove && moveTargets && moveTargets.length > 0 && (
        // Select nativo sopra l'icona "⋯": su mobile apre il picker del sistema.
        <span
          className="task-card-move"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <MoreIcon aria-hidden="true" />
          <select
            aria-label={t.board.moveTo}
            value=""
            disabled={leaving}
            onChange={(e) => {
              const next = e.target.value;
              if (next) onMove(next);
            }}
          >
            <option value="" disabled>
              {t.board.moveTo}
            </option>
            {moveTargets.map((target) => (
              <option key={target.status} value={target.status}>
                {target.label}
              </option>
            ))}
          </select>
        </span>
      )}

      <div className="task-card-badges">
        <span className={`badge badge-type task-type-${task.type}`}>{t.taskType[task.type]}</span>
        <span className={`badge badge-priority badge-priority-${task.priority}`}>
          {PRIORITY_LABEL[task.priority]}
        </span>
        {task.complexity != null && <span className="badge badge-complexity">{task.complexity}</span>}
        {task.ai?.enabled && <AiBadge task={task} />}
        {task.parentId && (
          <span
            className="badge badge-parent"
            title={task.parentTitle ? t.taskCard.subtaskOf.replace("{title}", task.parentTitle) : t.taskCard.subtask}
          >
            <SubtaskIcon /> {task.parentTitle ?? t.taskCard.subtask}
          </span>
        )}
        {showProject && task.projectName && (
          <span
            className="badge badge-project"
            style={{ ["--project-color" as string]: colorForProject(task.projectId) }}
          >
            {task.projectName}
          </span>
        )}
      </div>

      <div className="task-card-title">{task.title}</div>

      {subtaskCount > 0 && (
        <div className="task-card-progress" title={subtaskSummary}>
          <div className="task-card-progress-head">
            <span className="task-card-progress-count">
              <ListChecksIcon /> {doneSubtasks}/{subtaskCount}
            </span>
            <span className="task-card-progress-pct">{subtaskProgress}%</span>
          </div>
          <div
            className="task-card-progress-track"
            role="progressbar"
            aria-valuenow={subtaskProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t.taskCard.subtasksTitle}
            aria-valuetext={subtaskSummary}
          >
            {statusCounts ? (
              SUBTASK_SEGMENT_ORDER.filter((s) => (statusCounts[s] ?? 0) > 0).map((s) => (
                <div
                  key={s}
                  className={`task-card-progress-seg task-card-progress-seg-${s}`}
                  style={{ width: `${(statusCounts[s] / subtaskCount) * 100}%` }}
                />
              ))
            ) : (
              <div
                className={`task-card-progress-fill${subtaskProgress === 100 ? " task-card-progress-fill-done" : ""}`}
                style={{ width: `${subtaskProgress}%` }}
              />
            )}
          </div>
          {statusCounts && (
            <div className="task-card-progress-legend">
              {SUBTASK_SEGMENT_ORDER.filter((s) => s !== "done" && (statusCounts[s] ?? 0) > 0).map((s) => (
                <span key={s} className="task-card-progress-legend-item" title={STATUS_LABEL[s]}>
                  <span className={`task-card-progress-dot task-card-progress-seg-${s}`} />
                  {statusCounts[s]} {STATUS_LABEL[s]}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {statusMismatch && suggestedStatus && onAlignStatus && (
        <button
          type="button"
          className="task-card-status-mismatch"
          title={t.taskCard.statusMismatch.replace("{status}", STATUS_LABEL[suggestedStatus])}
          // Evita che click/tastiera sul bottone avviino il drag o aprano il drawer.
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onAlignStatus(suggestedStatus);
          }}
        >
          <AlertIcon /> {STATUS_LABEL[suggestedStatus]}
        </button>
      )}

      {(onComplete || onSendBack) && (
        <div
          className="task-card-review"
          // Click/tastiera sui bottoni non devono avviare il drag ne' aprire il drawer.
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {onComplete && (
            <button type="button" className="task-card-done" onClick={onComplete} disabled={leaving}>
              <CheckIcon /> {t.board.markDone}
            </button>
          )}
          {onSendBack && (
            <button
              type="button"
              className="task-card-send-back"
              onClick={onSendBack}
              disabled={leaving}
              title={t.board.sendBack}
            >
              <UndoIcon /> {t.board.sendBack}
            </button>
          )}
        </div>
      )}

      <div className="task-card-footer">
        {onOpenAi && (
          <button
            type="button"
            className="task-card-ai"
            title={t.taskAi.manageTitle}
            aria-label={t.taskAi.manageTitle}
            // Click/tastiera sul bottone non devono avviare il drag ne' aprire il drawer.
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenAi();
            }}
          >
            <SparkleIcon />
          </button>
        )}
        {runningSessionHref && (
          <a
            className="task-card-session"
            href={runningSessionHref}
            target="_blank"
            rel="noopener noreferrer"
            title={t.taskAi.openSessionTitle}
            aria-label={t.taskAi.openSession}
            // Il link non deve avviare il drag ne' aprire il drawer.
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <LinkIcon aria-hidden="true" />
          </a>
        )}
        {blocked && (
          <span className="task-card-blocked" title={t.taskCard.blockedTitle}>
            <LockIcon /> {task.blockedByOpenCount}
          </span>
        )}
        {task.dueDate && (
          <span className="task-card-due">{new Date(task.dueDate).toLocaleDateString(dateLocale)}</span>
        )}
        {task.assigneeName && (
          <span
            className="task-card-assignee"
            title={t.assignee.assignedTo.replace("{name}", task.assigneeName)}
            aria-label={t.assignee.assignedTo.replace("{name}", task.assigneeName)}
          >
            <UserAvatarContent
              userId={task.assigneeId}
              version={task.assigneeAvatarVersion}
              fallback={initials(task.assigneeName)}
            />
          </span>
        )}
      </div>
    </div>
  );
}

/** Lunghezza massima del motivo del blocco nel badge (il testo completo e' nel titolo). */
const BLOCKED_BADGE_MAX = 48;

/**
 * Badge "AI" sulla card: task bloccato ("⛔ Bloccato: <motivo>"), passo in
 * corso ("🤖 <Passo> AI al lavoro") o passo in attesa sulla colonna corrente.
 */
function AiBadge({ task }: { task: Task }) {
  const { t } = useI18n();
  const running = aiRunningStep(task);
  const pending = aiPendingStep(task);
  const failure = task.ai?.failure;
  let label: string | null = null;
  let tone = "";
  let title = t.taskAi.badgeIdle;
  if (failure) {
    const reason = task.ai?.blocked?.reason ?? failure.reason;
    const short = reason.length > BLOCKED_BADGE_MAX ? `${reason.slice(0, BLOCKED_BADGE_MAX - 1).trimEnd()}…` : reason;
    label = t.taskAi.blockedBadge.replace("{reason}", short);
    tone = " badge-ai-blocked";
    title = t.taskAi.blockedBadge.replace("{reason}", reason);
  } else if (task.ai?.enabled && task.ai.waiting) {
    // Domande del triage in attesa di risposta (ai_ask).
    label = t.taskAi.waitingBadge;
    tone = " badge-ai-waiting";
    title = label;
  } else if (running) {
    label = t.taskAi.runningBadge.replace("{step}", t.taskAi.step[running]);
    tone = " badge-ai-running";
    title = label;
  } else if (pending) {
    label = t.taskAi.step[pending];
    tone = " badge-ai-pending";
    title = t.taskAi.badgeTitle.replace("{step}", label);
  }
  return (
    <span className={`badge badge-ai${tone}`} title={title} aria-label={title}>
      <svg viewBox="0 0 16 16" aria-hidden="true" width="11" height="11">
        <path
          d="M8 1.5l1.4 3.6 3.6 1.4-3.6 1.4L8 11.5 6.6 7.9 3 6.5l3.6-1.4L8 1.5zM12.5 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6.6-1.4z"
          fill="currentColor"
        />
      </svg>
      {t.taskAi.badge}
      {label && <span className="badge-ai-step">· {label}</span>}
    </span>
  );
}
