import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import { CheckIcon, LinkIcon, SparkleIcon, SparklesIcon, SubtaskIcon, TrashIcon, XIcon } from "./Icons";
import { absoluteUrl, taskPath } from "../lib/routes";
import { FIBONACCI_COMPLEXITY, TASK_STATUSES, isBaseStatus } from "@my-planner/core";
import { statusLabel } from "../lib/statuses";
import type { Attachment, Comment, ProjectStatus, Task, TaskAssignee, TaskComplexity, TaskPriority, TaskStatusKey, TaskType } from "@my-planner/core";
import { renderMarkdown } from "../lib/markdown";
import {
  ApiRequestError,
  addComment,
  addDependency,
  createSubtasks,
  deleteAttachment,
  deleteTask,
  downloadAttachment,
  getPretriageStatus,
  getTask,
  listAttachments,
  listComments,
  listTasks,
  moveTask,
  removeDependency,
  runPretriage,
  updateTask,
  uploadAttachment,
  listProjectStatuses,
} from "../api";
import { useI18n } from "../i18n";
import { useToast } from "../lib/toast";
import { VoiceNoteButton } from "./VoiceNoteButton";
import { useActivityFeed } from "../lib/activity";
import { ActivityList } from "./ActivityList";
import { AttachmentThumb, MediaLightbox } from "./AttachmentPreview";
import { previewKind } from "../lib/attachmentPreview";
import { TaskTypePicker } from "./TaskTypePicker";
import { AssigneeSelect } from "./AssigneeSelect";
import { TaskAiSection } from "./TaskAiSection";
import { AiQuestionForm, questionSetOf } from "./AiQuestionForm";
import { AiSessionLink } from "./AiSessionLink";
import { TaskAiModal } from "./TaskAiModal";

const PRIORITIES: TaskPriority[] = ["low", "medium", "high", "urgent"];
const ACTIVITY_POLL_INTERVAL_MS = 10_000;

interface TaskDrawerProps {
  taskId: string;
  projectId: string;
  onClose: () => void;
  /** Chiamato dopo modifiche rilevanti (stato task, dipendenze) per rifare il refresh della board. */
  onChanged: () => void;
  /** Naviga il drawer su un altro task (sotto-task o parent), sostituendo quello mostrato. */
  onOpenTask: (taskId: string) => void;
  /** Solo gli admin modificano la gestione AI (gli altri la vedono in sola lettura). */
  isAdmin?: boolean;
  /** Progetto del task: mostra "Apri sessione Claude su questa task" (solo admin, routine globale). */
  claudeSessionProjectId?: string | null;
}

interface CollapsibleSectionProps {
  title: string;
  /** Mostrato accanto al titolo, utile a sezione chiusa (es. numero di elementi). */
  count?: number;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: React.ReactNode;
}

/**
 * Sezione del drawer richiudibile. Lo stato aperto/chiuso e' controllato dal
 * drawer: `load()` smonta il corpo durante il refresh e un <details> non
 * controllato si richiuderebbe dopo ogni azione (es. aggiunta dipendenza).
 */
function CollapsibleSection({ title, count, open, onToggle, children }: CollapsibleSectionProps) {
  return (
    <details
      className="drawer-section drawer-collapsible"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next !== open) onToggle(next);
      }}
    >
      <summary>
        <svg className="drawer-collapsible-chevron" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M7 5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <h3>{title}</h3>
        {count !== undefined && count > 0 && <span className="drawer-collapsible-count">{count}</span>}
      </summary>
      <div className="drawer-collapsible-body">{children}</div>
    </details>
  );
}

type DrawerSection = "dependencies" | "subtasks" | "attachments" | "activity";

function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export function TaskDrawer({
  taskId,
  projectId,
  onClose,
  onChanged,
  onOpenTask,
  isAdmin = false,
  claudeSessionProjectId = null,
}: TaskDrawerProps) {
  const { t, formatDateTime } = useI18n();
  const toast = useToast();
  // Stati del progetto (base + personalizzati); finche' non arrivano si
  // mostrano quelli di base.
  const [projectStatuses, setProjectStatuses] = useState<ProjectStatus[]>(() =>
    TASK_STATUSES.map((key) => ({ key, label: key, builtIn: true })),
  );
  useEffect(() => {
    let cancelled = false;
    listProjectStatuses(projectId)
      .then((list) => {
        if (!cancelled) setProjectStatuses(list);
      })
      .catch(() => {
        /* restano gli stati di base */
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  const customLabels = useMemo(
    () => Object.fromEntries(projectStatuses.filter((s) => !s.builtIn).map((s) => [s.key, s.label])),
    [projectStatuses],
  );
  const [task, setTask] = useState<Task | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // form fields
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [type, setType] = useState<TaskType>("feature");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [complexity, setComplexity] = useState<TaskComplexity | "">("");
  const [tagsInput, setTagsInput] = useState("");
  const [dueDate, setDueDate] = useState("");

  const [comments, setComments] = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [projectTasks, setProjectTasks] = useState<Task[]>([]);
  const [selectedBlocker, setSelectedBlocker] = useState("");
  const [statusError, setStatusError] = useState<string | null>(null);
  const [changingStatus, setChangingStatus] = useState(false);
  const [editingDescription, setEditingDescription] = useState(false);
  const [newSubtaskTitles, setNewSubtaskTitles] = useState("");
  const [addingSubtasks, setAddingSubtasks] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  // Blocco sincrono contro salvataggi concorrenti (doppio click su Salva, o
  // blur + click insieme). Se arriva una richiesta mentre una e' in corso,
  // la si ripete a fine salvataggio con lo stato piu' recente del form.
  const savingRef = useRef(false);
  const saveQueuedRef = useRef(false);
  // Ultima modifica dell'assegnatario in corso: le risposte superate vengono ignorate.
  const assigneeRequestRef = useRef(0);
  // Feedback del salvataggio assegnatario: spinner durante la PATCH, spunta
  // "Salvato" per ~1.5s dopo la risposta.
  const [assigneeSaving, setAssigneeSaving] = useState(false);
  const [assigneeSaved, setAssigneeSaved] = useState(false);
  const assigneeSavedTimerRef = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(assigneeSavedTimerRef.current), []);
  const saveFieldsRef = useRef<(overrides?: { type?: TaskType; explicit?: boolean }) => Promise<void>>();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [openSections, setOpenSections] = useState<Set<DrawerSection>>(() => new Set());
  // Pre-triage con Gemini: pulsante visibile solo se attivato dall'admin.
  const [pretriageAvailable, setPretriageAvailable] = useState(false);
  const [pretriageRunning, setPretriageRunning] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getPretriageStatus()
      .then((s) => {
        if (!cancelled) setPretriageAvailable(s.available);
      })
      .catch(() => {
        /* resta nascosto */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCopyLink() {
    if (await copyText(absoluteUrl(taskPath(projectId, taskId)))) {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 1800);
    }
  }

  function sectionProps(section: DrawerSection) {
    return {
      open: openSections.has(section),
      onToggle: (open: boolean) =>
        setOpenSections((prev) => {
          const next = new Set(prev);
          if (open) next.add(section);
          else next.delete(section);
          return next;
        }),
    };
  }

  // Log attivita' del solo task mostrato. Con il drawer aperto si aggiorna
  // da solo (polling) e subito dopo ogni azione fatta qui (vedi effetto sotto).
  const activityQuery = useMemo(() => ({ taskId }), [taskId]);
  const activity = useActivityFeed(activityQuery, {
    live: true,
    intervalMs: ACTIVITY_POLL_INTERVAL_MS,
    pageSize: 20,
    errorMessage: t.activity.loadError,
  });
  const { pollNow: pollActivity } = activity;

  useEffect(() => {
    pollActivity();
  }, [task, comments, attachments, pollActivity]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, c, a, tasks] = await Promise.all([
        getTask(taskId),
        listComments(taskId),
        listAttachments(taskId),
        listTasks(projectId),
      ]);
      setTask(t);
      setTitle(t.title);
      setDescription(t.description);
      setType(t.type);
      setPriority(t.priority);
      setComplexity(t.complexity ?? "");
      setTagsInput(t.tags.join(", "));
      setDueDate(toDateInputValue(t.dueDate));
      setEditingDescription(!t.description.trim());
      setComments(c);
      setAttachments(a);
      setProjectTasks(tasks.filter((pt) => pt.id !== taskId));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.loadError);
    } finally {
      setLoading(false);
    }
  }, [taskId, projectId]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Salva i campi del form. I campi salvano anche su blur: senza confronto col
   * task corrente ogni uscita da un input farebbe una PATCH (e un toast) a vuoto.
   * `explicit` = click su "Salva": conferma anche se non c'e' nulla da salvare.
   */
  async function saveFields(overrides: { type?: TaskType; explicit?: boolean } = {}) {
    if (!task) return;
    const tags = tagsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const nextType = overrides.type ?? type;
    const nextComplexity = complexity === "" ? null : complexity;
    const changed =
      title !== task.title ||
      description !== task.description ||
      nextType !== task.type ||
      priority !== task.priority ||
      nextComplexity !== (task.complexity ?? null) ||
      tags.join(",") !== task.tags.join(",") ||
      dueDate !== toDateInputValue(task.dueDate);
    if (!changed) {
      if (overrides.explicit) toast.success(t.taskDrawer.saved);
      return;
    }
    if (savingRef.current) {
      saveQueuedRef.current = true;
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const updated = await updateTask(taskId, {
        title,
        description,
        type: nextType,
        priority,
        complexity: nextComplexity,
        tags,
        dueDate: dueDate ? new Date(dueDate).toISOString() : null,
      });
      setTask((prev) => (prev ? { ...prev, ...updated } : updated));
      onChanged();
      toast.success(t.taskDrawer.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.saveError);
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (saveQueuedRef.current) {
        saveQueuedRef.current = false;
        // Prossimo tick: lascia applicare setTask prima del confronto "changed".
        setTimeout(() => saveFieldsRef.current?.());
      }
    }
  }
  saveFieldsRef.current = saveFields;

  async function handleChangeAssignee(assigneeId: string | null, assignee: TaskAssignee | null) {
    if (!task || assigneeId === task.assigneeId) return;
    // Aggiornamento ottimistico: il picker mostra subito il nuovo nome, la
    // PATCH conferma (o fa rollback) in seguito.
    const previous = { assigneeId: task.assigneeId, assigneeName: task.assigneeName };
    const requestId = ++assigneeRequestRef.current;
    setTask((prev) => (prev ? { ...prev, assigneeId, assigneeName: assignee?.name ?? null } : prev));
    clearTimeout(assigneeSavedTimerRef.current);
    setAssigneeSaved(false);
    setAssigneeSaving(true);
    try {
      const updated = await updateTask(taskId, { assigneeId });
      if (requestId !== assigneeRequestRef.current) return;
      // Sblocca subito il campo alla risposta della PATCH: il refresh della
      // board (onChanged) parte in background e non viene atteso.
      setTask((prev) => (prev ? { ...prev, ...updated } : updated));
      setAssigneeSaving(false);
      setAssigneeSaved(true);
      assigneeSavedTimerRef.current = setTimeout(() => setAssigneeSaved(false), 1500);
      toast.success(t.taskDrawer.saved);
      onChanged();
    } catch (err) {
      if (requestId !== assigneeRequestRef.current) return;
      setAssigneeSaving(false);
      setTask((prev) => (prev ? { ...prev, ...previous } : prev));
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.saveError);
    }
  }

  async function handleChangeStatus(status: TaskStatusKey) {
    if (!task || status === task.status) return;
    setStatusError(null);
    setChangingStatus(true);
    try {
      const updated = await moveTask(taskId, status);
      setTask((prev) => (prev ? { ...prev, ...updated } : updated));
      onChanged();
      toast.success(t.taskDrawer.statusChanged);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "DEPENDENCY_BLOCKED") {
        setStatusError(err.message);
      } else {
        setStatusError(
          err instanceof ApiRequestError ? err.message : t.taskDrawer.statusChangeError,
        );
      }
    } finally {
      setChangingStatus(false);
    }
  }

  async function handleAddDependency() {
    if (!selectedBlocker) return;
    try {
      await addDependency(taskId, selectedBlocker);
      setSelectedBlocker("");
      await load();
      onChanged();
      toast.success(t.taskDrawer.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.addDependencyError);
    }
  }

  async function handleRemoveDependency(blockedByTaskId: string) {
    try {
      await removeDependency(taskId, blockedByTaskId);
      await load();
      onChanged();
      toast.success(t.taskDrawer.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.removeDependencyError);
    }
  }

  /**
   * Una riga = una sotto-task: cosi' lo stesso form copre sia "aggiungi una
   * sotto-task" sia "crea un gruppo di sotto-task" incollando piu' righe,
   * senza due UI separate (vedi discussione su task grandi con 13+ elementi).
   */
  async function handleAddSubtasks(e: React.FormEvent) {
    e.preventDefault();
    const titles = newSubtaskTitles
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (titles.length === 0) return;
    setAddingSubtasks(true);
    try {
      await createSubtasks(
        taskId,
        titles.map((title) => ({ title })),
      );
      setNewSubtaskTitles("");
      await load();
      onChanged();
      toast.success(t.taskDrawer.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.addSubtaskError);
    } finally {
      setAddingSubtasks(false);
    }
  }

  async function handleToggleSubtaskDone(subtaskId: string, done: boolean) {
    try {
      await moveTask(subtaskId, done ? "done" : "draft");
      await load();
      onChanged();
      toast.success(t.taskDrawer.statusChanged);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.statusChangeError);
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!newComment.trim()) return;
    try {
      const c = await addComment(taskId, newComment.trim());
      setComments((prev) => [...prev, c]);
      setNewComment("");
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.commentError);
    }
  }

  /** Risposta alle domande del triage (modulo o "Rilancia analisi"): nuovo commento ai_answer e task non piu' in attesa. */
  function handleAiAnswered(updated: Task) {
    setTask((prev) => (prev ? { ...prev, ai: updated.ai } : prev));
    listComments(taskId).then(setComments).catch(() => undefined);
    onChanged();
  }

  /** Pre-triage: l'esito arriva come commento (il task non viene modificato). */
  async function handlePretriage() {
    if (pretriageRunning) return;
    setPretriageRunning(true);
    try {
      await runPretriage(taskId);
      setComments(await listComments(taskId));
      toast.success(t.taskDrawer.pretriageDone);
    } catch (err) {
      toast.error(err instanceof ApiRequestError ? err.message : t.taskDrawer.pretriageError);
    } finally {
      setPretriageRunning(false);
    }
  }

  /** I link ai task nei commenti (es. duplicati del pre-triage) aprono il task nel drawer. */
  function handleCommentsClick(e: React.MouseEvent<HTMLElement>) {
    const anchor = (e.target as HTMLElement).closest("a");
    if (!anchor || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    const url = new URL(anchor.href, window.location.href);
    const linkedTaskId = url.searchParams.get("task");
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/projects/") || !linkedTaskId) return;
    e.preventDefault();
    onOpenTask(linkedTaskId);
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const attachment = await uploadAttachment(taskId, file);
      setAttachments((prev) => [...prev, attachment]);
      toast.success(t.taskDrawer.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.uploadError);
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  async function handleDownload(attachment: Attachment) {
    try {
      await downloadAttachment(attachment.id, attachment.fileName);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.downloadError);
    }
  }

  async function handleDeleteAttachment(attachmentId: string) {
    try {
      await deleteAttachment(attachmentId);
      setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
      toast.success(t.taskDrawer.saved);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.taskDrawer.deleteAttachmentError);
    }
  }

  async function handleDeleteTask() {
    if (!task) return;
    if (!window.confirm(t.taskDrawer.deleteConfirm.replace("{title}", task.title))) return;
    setDeleting(true);
    try {
      await deleteTask(taskId);
      toast.success(t.taskDrawer.deleted);
      onChanged();
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiRequestError ? err.message : t.taskDrawer.deleteError);
      setDeleting(false);
    }
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  const mediaAttachments = useMemo(() => attachments.filter((a) => previewKind(a) !== null), [attachments]);

  function openPreview(attachmentId: string) {
    const idx = mediaAttachments.findIndex((a) => a.id === attachmentId);
    if (idx !== -1) setLightboxIndex(idx);
  }

  const availableBlockers = projectTasks.filter(
    (pt) => !(task?.blockedBy ?? []).some((d) => d.blockedByTaskId === pt.id)
  );

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <aside className={`drawer drawer-type-${type}`} onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div className="drawer-header-title">
            <h2>{t.taskDrawer.details}</h2>
            {task && <span className={`badge badge-type task-type-${type}`}>{t.taskType[type]}</span>}
          </div>
          <div className="drawer-header-actions">
            <button type="button" className="drawer-copy-link" onClick={handleCopyLink}>
              {linkCopied ? (
                <>
                  <CheckIcon /> {t.taskDrawer.linkCopied}
                </>
              ) : (
                <>
                  <LinkIcon /> {t.taskDrawer.copyLink}
                </>
              )}
            </button>
            <button className="icon-button" onClick={onClose} title={t.taskDrawer.closeTitle} aria-label={t.taskDrawer.closeTitle}>
              <XIcon />
            </button>
          </div>
        </div>

        {loading && <p>{t.taskDrawer.loading}</p>}
        {error && (
          <div className="board-error" role="alert">
            {error}
            <button onClick={() => setError(null)}>&times;</button>
          </div>
        )}

        {!loading && task && (
          <div className="drawer-body">
            {task.parentId && (
              <div className="drawer-parent-link">
                {t.taskDrawer.parentOf}{" "}
                <button type="button" className="link-button" onClick={() => onOpenTask(task.parentId as string)}>
                  {projectTasks.find((pt) => pt.id === task.parentId)?.title ?? task.parentId}
                </button>
              </div>
            )}
            {isAdmin ? (
              <section className="drawer-section drawer-ai-bar" aria-label={t.taskAi.title}>
                <div className="drawer-ai-bar-text">
                  <h3>{t.taskAi.title}</h3>
                  <span className="ai-hint">
                    {task.ai?.enabled
                      ? `${task.ai.steps.map((s) => t.taskAi.step[s]).join(" → ")}${task.ai.failure ? ` · ${t.taskAi.failedBadge}` : ""}`
                      : t.taskAi.disabled}
                    {task.ai?.note && (
                      <span className="ai-note-badge" title={t.taskAi.noteBadgeTitle}>
                        {" · 📝 "}
                        {t.taskAi.noteBadge}
                      </span>
                    )}
                  </span>
                  {task.ai?.enabled && <AiSessionLink ai={task.ai} />}
                </div>
                <button type="button" className="ai-manage-button" onClick={() => setAiModalOpen(true)}>
                  <SparkleIcon /> {t.taskAi.manage}
                </button>
              </section>
            ) : (
              <TaskAiSection task={task} isAdmin={false} onSaved={handleAiAnswered} />
            )}

            <section className="drawer-section">
              <label>
                {t.taskDrawer.statusLabel}
                <select
                  value={task.status}
                  disabled={changingStatus}
                  onChange={(e) => handleChangeStatus(e.target.value)}
                  aria-label={t.taskDrawer.changeStatusAria}
                >
                  {projectStatuses.map((s) => (
                    <option key={s.key} value={s.key}>
                      {statusLabel(t, s.key, customLabels)}
                    </option>
                  ))}
                  {!projectStatuses.some((s) => s.key === task.status) && (
                    <option value={task.status}>{statusLabel(t, task.status, customLabels)}</option>
                  )}
                </select>
              </label>
              {statusError && (
                <div className="board-error" role="alert">
                  {statusError}
                  <button onClick={() => setStatusError(null)}>&times;</button>
                </div>
              )}
              <div className="field">
                <span className="field-label">{t.taskType.label}</span>
                <TaskTypePicker
                  value={type}
                  onChange={(next) => {
                    setType(next);
                    saveFields({ type: next });
                  }}
                />
              </div>
              <label>
                {t.taskDrawer.titleLabel}
                <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => saveFields()} maxLength={300} />
              </label>
              <div className="drawer-description">
                <div className="drawer-description-head">
                  <span className="field-label">{t.taskDrawer.descriptionLabel}</span>
                  <span className="drawer-description-actions">
                    {pretriageAvailable && (
                      <button
                        type="button"
                        className="drawer-pretriage-button"
                        onClick={handlePretriage}
                        disabled={pretriageRunning}
                        aria-busy={pretriageRunning}
                        title={t.taskDrawer.pretriageTitle}
                      >
                        {pretriageRunning ? (
                          <>
                            <span className="spinner" aria-hidden="true" /> {t.taskDrawer.pretriageRunning}
                          </>
                        ) : (
                          <>
                            <SparklesIcon /> {t.taskDrawer.pretriage}
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => {
                        if (editingDescription) saveFields();
                        setEditingDescription((v) => !v);
                      }}
                    >
                      {editingDescription ? t.taskDrawer.preview : t.taskDrawer.edit}
                    </button>
                  </span>
                </div>
                {editingDescription ? (
                  <textarea
                    className="drawer-description-editor"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    onBlur={() => saveFields()}
                    rows={10}
                    placeholder={t.taskDrawer.descriptionPlaceholder}
                    autoFocus
                  />
                ) : description.trim() ? (
                  <div
                    className="drawer-description-preview"
                    onClick={() => setEditingDescription(true)}
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(description) }}
                  />
                ) : (
                  <div className="drawer-description-preview drawer-description-empty" onClick={() => setEditingDescription(true)}>
                    {t.taskDrawer.noDescription}
                  </div>
                )}
              </div>
              <div className="modal-row">
                <AssigneeSelect
                  projectId={projectId}
                  value={task.assigneeId}
                  valueName={task.assigneeName}
                  onChange={handleChangeAssignee}
                  saving={assigneeSaving}
                  saved={assigneeSaved}
                />
                <label>
                  {t.taskDrawer.ownerLabel}
                  <input value={task.ownerName ?? t.taskDrawer.ownerUnknown} readOnly disabled />
                </label>
              </div>
              <div className="modal-row">
                <label>
                  {t.taskDrawer.priorityLabel}
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as TaskPriority)}
                    onBlur={() => saveFields()}
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t.taskDrawer.complexityLabel}
                  <select
                    value={complexity}
                    onChange={(e) =>
                      setComplexity(e.target.value === "" ? "" : (Number(e.target.value) as TaskComplexity))
                    }
                    onBlur={() => saveFields()}
                  >
                    <option value="">—</option>
                    {FIBONACCI_COMPLEXITY.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="modal-row">
                <label>
                  {t.taskDrawer.tagsLabel}
                  <input value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} onBlur={() => saveFields()} />
                </label>
                <label>
                  {t.taskDrawer.dueDateLabel}
                  <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} onBlur={() => saveFields()} />
                </label>
              </div>
              <button
                type="button"
                className="drawer-save-button"
                onClick={() => saveFields({ explicit: true })}
                disabled={saving}
                aria-busy={saving}
              >
                {saving ? t.taskDrawer.saving : t.taskDrawer.save}
              </button>
            </section>

            <CollapsibleSection
              {...sectionProps("dependencies")}
              title={t.taskDrawer.dependencies}
              count={(task.blockedBy ?? []).length + (task.blocking ?? []).length}
            >
              <h4>{t.taskDrawer.blockedBy}</h4>
              <ul className="drawer-list">
                {(task.blockedBy ?? []).map((d) => {
                  const blockerTask = projectTasks.find((t) => t.id === d.blockedByTaskId);
                  const resolved = blockerTask?.status === "done";
                  return (
                    <li key={d.blockedByTaskId}>
                      <span className={resolved ? "dep-resolved" : "dep-open"}>
                        {resolved ? "✓" : "●"} {blockerTask?.title ?? d.blockedByTaskId}
                      </span>
                      <button type="button" onClick={() => handleRemoveDependency(d.blockedByTaskId)}>
                        {t.taskDrawer.remove}
                      </button>
                    </li>
                  );
                })}
                {(task.blockedBy ?? []).length === 0 && <li className="drawer-empty">{t.taskDrawer.noBlockers}</li>}
              </ul>
              <div className="drawer-inline-form">
                <select value={selectedBlocker} onChange={(e) => setSelectedBlocker(e.target.value)}>
                  <option value="">{t.taskDrawer.selectBlockerPlaceholder}</option>
                  {availableBlockers.map((bt) => (
                    <option key={bt.id} value={bt.id}>
                      {bt.title}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={handleAddDependency} disabled={!selectedBlocker}>
                  {t.taskDrawer.add}
                </button>
              </div>

              <h4>{t.taskDrawer.blocking}</h4>
              <ul className="drawer-list">
                {(task.blocking ?? []).map((d) => (
                  <li key={d.taskId}>{projectTasks.find((t) => t.id === d.taskId)?.title ?? d.taskId}</li>
                ))}
                {(task.blocking ?? []).length === 0 && <li className="drawer-empty">{t.taskDrawer.notBlocking}</li>}
              </ul>
            </CollapsibleSection>

            {!task.parentId && (
              <CollapsibleSection {...sectionProps("subtasks")} title={t.taskDrawer.subtasks} count={(task.subtasks ?? []).length}>
                {(task.subtasks ?? []).length > 0 && (() => {
                  const subtasks = task.subtasks ?? [];
                  const doneCount = subtasks.filter((s) => s.status === "done").length;
                  const pct = Math.round((doneCount / subtasks.length) * 100);
                  return (
                    <div className="subtask-progress">
                      <div className="subtask-progress-head">
                        <span className="subtask-progress-label">
                          <SubtaskIcon className="subtask-progress-icon" />
                          {t.taskDrawer.subtasksProgress
                            .replace("{done}", String(doneCount))
                            .replace("{total}", String(subtasks.length))}
                        </span>
                        <span className="subtask-progress-pct">{pct}%</span>
                      </div>
                      <div
                        className="subtask-progress-track"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct}
                      >
                        <div
                          className={`subtask-progress-fill${pct === 100 ? " subtask-progress-fill-done" : ""}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })()}
                <ul className="drawer-list subtask-list">
                  {(task.subtasks ?? []).map((s) => {
                    const done = s.status === "done";
                    const tone = isBaseStatus(s.status) ? s.status : "custom";
                    return (
                      <li key={s.id} className={`subtask-row${done ? " is-done" : ""}`}>
                        <label className="drawer-subtask-item">
                          <input
                            type="checkbox"
                            className="subtask-check"
                            checked={done}
                            aria-label={t.taskDrawer.subtaskToggleDone.replace("{title}", s.title)}
                            onChange={(e) => handleToggleSubtaskDone(s.id, e.target.checked)}
                          />
                          <button
                            type="button"
                            className="link-button subtask-title"
                            title={s.title}
                            onClick={() => onOpenTask(s.id)}
                          >
                            {s.title}
                          </button>
                        </label>
                        <span className={`subtask-status subtask-status-${tone}`}>
                          <span className="subtask-status-dot" aria-hidden="true" />
                          {statusLabel(t, s.status, customLabels)}
                        </span>
                      </li>
                    );
                  })}
                  {(task.subtasks ?? []).length === 0 && (
                    <li className="drawer-empty">{t.taskDrawer.noSubtasks}</li>
                  )}
                </ul>
                <form onSubmit={handleAddSubtasks} className="drawer-inline-form drawer-inline-form-column subtask-add-form">
                  <textarea
                    placeholder={t.taskDrawer.addSubtaskPlaceholder}
                    value={newSubtaskTitles}
                    onChange={(e) => setNewSubtaskTitles(e.target.value)}
                    rows={2}
                  />
                  <button type="submit" disabled={addingSubtasks || !newSubtaskTitles.trim()}>
                    {t.taskDrawer.add}
                  </button>
                </form>
              </CollapsibleSection>
            )}

            <section className="drawer-section">
              <h3>{t.taskDrawer.comments}</h3>
              <ul className="drawer-list drawer-comments" onClick={handleCommentsClick}>
                {comments.map((c) => (
                  <li key={c.id} className={c.kind === "ai_question" ? "comment-ai-question" : undefined}>
                    <div className="comment-date">{formatDateTime(c.createdAt)}</div>
                    {c.kind === "ai_question" && task.ai?.enabled && task.ai.waiting?.commentId === c.id && questionSetOf(c) ? (
                      <AiQuestionForm taskId={taskId} comment={c} onAnswered={(res) => handleAiAnswered(res.task)} />
                    ) : (
                      <div
                        className="comment-body"
                        dangerouslySetInnerHTML={{ __html: renderMarkdown(c.body) }}
                      />
                    )}
                  </li>
                ))}
                {comments.length === 0 && <li className="drawer-empty">{t.taskDrawer.noComments}</li>}
              </ul>
              <form onSubmit={handleAddComment} className="drawer-inline-form">
                <input
                  placeholder={t.taskDrawer.commentPlaceholder}
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                />
                <button type="submit">{t.taskDrawer.send}</button>
              </form>
              <VoiceNoteButton taskId={taskId} onSaved={(c) => setComments((prev) => [...prev, c])} />
            </section>

            <CollapsibleSection {...sectionProps("attachments")} title={t.taskDrawer.attachments} count={attachments.length}>
              <ul className="drawer-list">
                {attachments.map((a) => (
                  <li key={a.id}>
                    <span className="attachment-row-main">
                      {previewKind(a) && <AttachmentThumb attachment={a} onOpen={() => openPreview(a.id)} />}
                      <span>
                        {a.fileName} <span className="attachment-size">({formatSize(a.size)})</span>
                      </span>
                    </span>
                    <span className="drawer-list-actions">
                      <button type="button" onClick={() => handleDownload(a)}>
                        {t.taskDrawer.download}
                      </button>
                      <button type="button" onClick={() => handleDeleteAttachment(a.id)}>
                        {t.taskDrawer.delete}
                      </button>
                    </span>
                  </li>
                ))}
                {attachments.length === 0 && <li className="drawer-empty">{t.taskDrawer.noAttachments}</li>}
              </ul>
              <input type="file" onChange={handleUpload} disabled={uploading} />
            </CollapsibleSection>

            <CollapsibleSection {...sectionProps("activity")} title={t.activity.taskSection}>
              {activity.error && <p className="activity-error">{activity.error}</p>}
              {activity.loading ? (
                <p className="drawer-empty">{t.taskDrawer.loading}</p>
              ) : activity.items.length === 0 ? (
                <p className="drawer-empty">{t.activity.empty}</p>
              ) : (
                <ActivityList items={activity.items} />
              )}
              {activity.hasMore && (
                <button
                  type="button"
                  className="activity-load-more"
                  onClick={activity.loadMore}
                  disabled={activity.loadingMore}
                >
                  {t.activity.loadMore}
                </button>
              )}
            </CollapsibleSection>

            <section className="drawer-section drawer-danger-zone">
              <button
                type="button"
                className="drawer-delete-task"
                onClick={handleDeleteTask}
                disabled={deleting}
                title={t.taskDrawer.deleteTask}
              >
                {deleting ? (
                  t.taskDrawer.deleting
                ) : (
                  <>
                    <TrashIcon /> {t.taskDrawer.deleteTask}
                  </>
                )}
              </button>
            </section>
          </div>
        )}
      </aside>
      {aiModalOpen && isAdmin && task && (
        <div onClick={(e) => e.stopPropagation()}>
          <TaskAiModal
            taskId={task.id}
            taskTitle={task.title}
            claudeSessionProjectId={claudeSessionProjectId}
            onClose={() => setAiModalOpen(false)}
            onSaved={(updated) => {
              setTask((prev) => (prev ? { ...prev, ai: updated.ai } : prev));
              // "Rilancia analisi" aggiunge un commento ai_answer.
              listComments(taskId).then(setComments).catch(() => undefined);
              onChanged();
            }}
          />
        </div>
      )}
      {lightboxIndex !== null && mediaAttachments[lightboxIndex] && (
        <div onClick={(e) => e.stopPropagation()}>
          <MediaLightbox
            items={mediaAttachments}
            index={lightboxIndex}
            onIndexChange={setLightboxIndex}
            onClose={() => setLightboxIndex(null)}
            onDownload={handleDownload}
          />
        </div>
      )}
    </div>
  );
}
