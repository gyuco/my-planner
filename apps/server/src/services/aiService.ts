import {
  AI_ASK_LIMITS,
  AI_ASK_MAX_ROUNDS,
  AI_LOCK_EXPIRED_REASON,
  AI_MAX_REJECTS,
  AI_MAX_REJECTS_REASON,
  AI_RUN_TTL_MS,
  AI_STEP_RUN_STATUS,
  AI_STEP_STATUS,
  AI_STEP_TARGET,
  AI_STEPS,
  ApiErrorException,
  GITHUB_PR_URL_PATTERN,
  aiBranchName,
  normalizeAiSteps,
  type AiAnswer,
  type AiAnswerSet,
  type AiQuestion,
  type AiQuestionSet,
  type AiBlockCause,
  type AiSessionOutcome,
  type AiStep,
  type TaskPriority,
} from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { emitEvent } from "./activityService.js";
import { addComment, computeBlockedByOpenCount, getTask, moveTask, taskAiPipeline, updateTask } from "./taskService.js";
import { SYSTEM_ACTOR, type Actor } from "./notificationService.js";

/**
 * Esecuzione dei passi AI di un task (tool MCP ai_*). Il server decide le
 * transizioni, non l'agente:
 *  - triage:   resta in Draft mentre lavora, poi -> TODO
 *  - coder:    ai_start_step sposta TODO -> In progress (solo task senza
 *              blocchi aperti), poi -> Testing
 *  - reviewer: resta in Testing mentre lavora, poi -> Done, oppure di nuovo
 *              TODO (rimando); al rimando numero AI_MAX_REJECTS resta in
 *              Testing, bloccato (max_rejects)
 * Un passo preso in carico blocca il task per AI_RUN_TTL_MS, rinnovabile con
 * ai_heartbeat; se non viene rinnovato il task diventa bloccato
 * (lock_expired). Un task bloccato (ai_fail, lock_expired, max_rejects,
 * no_repo) resta nella colonna in cui si trova: un task in In progress non
 * torna mai in TODO per un'azione automatica. Lo sblocca un umano: Rilancia,
 * Prendo io, spostamento del task o salvataggio della gestione AI.
 */

const STEP_LABEL: Record<AiStep, string> = { triage: "Triage", coder: "Coder", reviewer: "Reviewer" };
const PRIORITY_ORDER: Record<TaskPriority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
const MAX_TEXT = 20_000;
/** Motivo per cui un task in attesa delle risposte al triage non si lavora. */
export const WAITING_MESSAGE = "Il task e' in attesa di risposta alle domande del triage";

type AiTaskRow = NonNullable<Awaited<ReturnType<typeof loadTask>>>;

async function loadTask(taskId: string) {
  return prisma.task.findUnique({ where: { id: taskId } });
}

function stepsOf(task: AiTaskRow): AiStep[] {
  return normalizeAiSteps(task.aiSteps.split(","));
}

function isRunFresh(task: AiTaskRow, now = Date.now()) {
  return Boolean(task.aiRunStep && task.aiRunStartedAt && now - task.aiRunStartedAt.getTime() < AI_RUN_TTL_MS);
}

/** Passo che parte dalla colonna corrente, se scelto (ignora blocco e fallimento). */
function stepForStatus(task: AiTaskRow): AiStep | null {
  return stepsOf(task).find((s) => AI_STEP_STATUS[s] === task.status) ?? null;
}

/**
 * Passo coder rilanciato su un task gia' in In progress (Rilancia dopo un
 * blocco): si puo' prendere in carico solo se c'e' la sessione aperta del
 * rilancio, cosi' uno spostamento umano in In progress non avvia l'AI.
 */
async function resumableInProgressStep(task: AiTaskRow): Promise<AiStep | null> {
  if (task.status !== AI_STEP_RUN_STATUS.coder || !stepsOf(task).includes("coder")) return null;
  const open = await prisma.aiSession.findFirst({ where: { taskId: task.id, step: "coder", outcome: null }, select: { id: true } });
  return open ? "coder" : null;
}

/** Passo bloccato del task: quello registrato, il reviewer per max_rejects, altrimenti quello della colonna. */
export function blockedStepOf(task: {
  aiFailStep: string | null;
  aiFailCause: string | null;
  aiSteps: string;
  status: string;
}): AiStep | null {
  if (task.aiFailCause === "max_rejects") return "reviewer";
  if (task.aiFailStep && (AI_STEPS as readonly string[]).includes(task.aiFailStep)) return task.aiFailStep as AiStep;
  const steps = normalizeAiSteps(task.aiSteps.split(","));
  return (
    steps.find((s) => AI_STEP_STATUS[s] === task.status) ??
    steps.find((s) => AI_STEP_RUN_STATUS[s] === task.status) ??
    null
  );
}

function assertNotBlocked(task: AiTaskRow) {
  if (task.aiFailedAt) {
    throw new ApiErrorException("CONFLICT", `Task AI bloccato: ${task.aiFailReason ?? ""}`.trim());
  }
}

function assertAiEnabled(task: AiTaskRow | null): asserts task is AiTaskRow {
  if (!task) throw new ApiErrorException("NOT_FOUND", "Task non trovato");
  if (!task.aiEnabled) throw new ApiErrorException("VALIDATION_ERROR", "Il task non e' gestito da AI");
}

function cleanText(value: string, field: string): string {
  const text = (value ?? "").trim();
  if (!text) throw new ApiErrorException("VALIDATION_ERROR", `${field} obbligatorio`);
  return text.slice(0, MAX_TEXT);
}

/** Destinatario della notifica di fallimento: l'admin che segue l'AI, se vuole avvisi e non e' l'autore. */
function watcherRecipient(task: { aiWatcherId: string | null; aiNotify: string }, actor: Actor): string | null {
  if (!task.aiWatcherId || task.aiNotify === "none") return null;
  if (actor.type === "user" && actor.id === task.aiWatcherId) return null;
  return task.aiWatcherId;
}

export interface AiQueueItem {
  taskId: string;
  projectId: string;
  projectName: string;
  /** Repository GitHub del progetto (dove lavorano coder e reviewer), se impostato. */
  repoUrl: string | null;
  title: string;
  status: string;
  step: AiStep;
  priority: TaskPriority;
  type: string;
  rejectCount: number;
  /** Nota dell'admin per l'agente (da seguire in tutti i passi), null se assente. */
  note: string | null;
  /** Branch del lavoro del coder (claude/<taskId>), se registrato. */
  branch: string | null;
  /** Pull request del task, se registrata. */
  prUrl: string | null;
}

/**
 * Coda di lavoro: task AI con un passo in attesa (non fermati, non presi in
 * carico da un altro agente, coder solo senza blocchi aperti), dal piu'
 * urgente. `projectIds` undefined = tutti i progetti non archiviati.
 */
export async function listAiQueue(projectIds: string[] | undefined, step?: AiStep): Promise<AiQueueItem[]> {
  await expireStaleAiRuns(projectIds ? { projectIds } : {});
  const statuses = step ? [AI_STEP_STATUS[step]] : ["draft", "todo", "testing"];
  const tasks = await prisma.task.findMany({
    where: {
      aiEnabled: true,
      aiFailedAt: null,
      // In attesa delle risposte al triage: non lavorabile finche' un umano non risponde.
      aiWaitingCommentId: null,
      status: { in: statuses },
      project: projectIds ? { id: { in: projectIds }, archived: false } : { archived: false },
    },
    include: { project: { select: { name: true, repoUrl: true } } },
    orderBy: { createdAt: "asc" },
  });
  const now = Date.now();
  const all = tasks
    .filter((t) => !isRunFresh(t, now))
    .map((t) => ({ task: t, step: stepForStatus(t) }))
    .filter((c): c is { task: (typeof tasks)[number]; step: AiStep } => c.step !== null && (!step || c.step === step));
  // Un passo manual entra in coda solo dopo Avvia (sessione aperta di quel passo).
  const manual = all.filter((c) => taskAiPipeline(c.task)[c.step] === "manual");
  const started = manual.length
    ? await prisma.aiSession.findMany({
        where: { taskId: { in: manual.map((c) => c.task.id) }, outcome: null },
        select: { taskId: true, step: true },
      })
    : [];
  const startedKeys = new Set(started.map((s) => `${s.taskId}:${s.step}`));
  const candidates = all.filter(
    (c) => taskAiPipeline(c.task)[c.step] !== "manual" || startedKeys.has(`${c.task.id}:${c.step}`),
  );

  const blocked = await computeBlockedByOpenCount(candidates.filter((c) => c.step === "coder").map((c) => c.task.id));
  return candidates
    .filter((c) => c.step !== "coder" || (blocked.get(c.task.id) ?? 0) === 0)
    .sort((a, b) => PRIORITY_ORDER[a.task.priority as TaskPriority] - PRIORITY_ORDER[b.task.priority as TaskPriority])
    .map(({ task, step }) => ({
      taskId: task.id,
      projectId: task.projectId,
      projectName: task.project.name,
      repoUrl: task.project.repoUrl ?? null,
      title: task.title,
      status: task.status,
      step,
      priority: task.priority as TaskPriority,
      type: task.type,
      rejectCount: task.aiRejectCount,
      note: task.aiNote ?? null,
      branch: task.aiBranch ?? null,
      prUrl: task.aiPrUrl ?? null,
    }));
}

/**
 * Prende in carico il passo in attesa del task (blocco per AI_RUN_TTL_MS,
 * rinnovabile con ai_heartbeat). Il coder sposta il task da TODO a In
 * progress, dove resta finche' il passo non si chiude.
 */
export async function startAiStep(taskId: string, actor: Actor, expectedStep?: AiStep) {
  await expireStaleAiRuns({ taskId });
  const task = await loadTask(taskId);
  assertAiEnabled(task);
  assertNotBlocked(task);
  if (isRunFresh(task)) {
    throw new ApiErrorException("CONFLICT", `Passo ${task.aiRunStep} gia' in corso su questo task`);
  }
  if (task.aiWaitingCommentId) throw new ApiErrorException("CONFLICT", WAITING_MESSAGE);
  const step = stepForStatus(task) ?? (await resumableInProgressStep(task));
  if (!step) throw new ApiErrorException("VALIDATION_ERROR", "Nessun passo AI in attesa nella colonna corrente");
  if (expectedStep && expectedStep !== step) {
    throw new ApiErrorException("VALIDATION_ERROR", `Il passo in attesa e' ${step}, non ${expectedStep}`);
  }
  if (step === "coder") {
    const blocked = (await computeBlockedByOpenCount([taskId])).get(taskId) ?? 0;
    if (blocked > 0) throw new ApiErrorException("DEPENDENCY_BLOCKED", `Task bloccato da ${blocked} task non completati`);
  }

  // Il coder lavora in In progress (lo spostamento non avvia routine).
  if (task.status !== AI_STEP_RUN_STATUS[step]) await moveTask(taskId, AI_STEP_RUN_STATUS[step], undefined, actor);
  await prisma.task.update({
    where: { id: taskId },
    data: { aiRunStep: step, aiRunStartedAt: new Date(), aiRunRevokedAt: null },
  });
  await emitEvent({
    projectId: task.projectId,
    taskId,
    type: "ai.step_started",
    actor,
    data: { title: task.title, parentId: task.parentId, aiStep: step },
  });
  return getTask(taskId);
}

/**
 * Rinnova il blocco del passo in corso per altri AI_RUN_TTL_MS (ai_heartbeat).
 * CONFLICT se non c'e' un passo in corso (mai preso, revocato da uno
 * spostamento, chiuso), se e' scaduto o se il task e' bloccato o spostato.
 */
export async function heartbeatAiStep(taskId: string, _actor: Actor) {
  await expireStaleAiRuns({ taskId });
  const task = await loadTask(taskId);
  assertAiEnabled(task);
  assertNotBlocked(task);
  const step = task.aiRunStep as AiStep | null;
  if (!step || !task.aiRunStartedAt) {
    throw new ApiErrorException(
      "CONFLICT",
      "Nessun passo AI in corso su questo task (non preso, revocato da uno spostamento o gia' chiuso): termina",
    );
  }
  if (task.status !== AI_STEP_RUN_STATUS[step]) {
    throw new ApiErrorException("CONFLICT", `Il task non e' piu' nella colonna del passo ${step} (ora e' in ${task.status}): termina`);
  }
  await prisma.task.update({ where: { id: taskId }, data: { aiRunStartedAt: new Date() } });
  return getTask(taskId);
}

/**
 * Passo su cui l'agente sta lavorando: quello preso in carico, oppure (senza
 * ai_start_step) quello in attesa nella colonna. CONFLICT se il task e'
 * bloccato, se il blocco e' scaduto, se il task e' stato spostato o se il
 * passo e' stato revocato da uno spostamento umano. Con `allowNone` (ai_fail)
 * un task senza passo restituisce null invece di un errore.
 */
async function currentStep(task: AiTaskRow, options: { allowNone?: boolean } = {}): Promise<AiStep | null> {
  assertNotBlocked(task);
  const running = task.aiRunStep as AiStep | null;
  if (running && stepsOf(task).includes(running)) {
    if (!isRunFresh(task)) {
      await expireStaleAiRuns({ taskId: task.id });
      throw new ApiErrorException("CONFLICT", "Blocco del passo scaduto: il task e' bloccato, termina");
    }
    if (AI_STEP_RUN_STATUS[running] !== task.status) {
      throw new ApiErrorException(
        "CONFLICT",
        `Il task non e' piu' nella colonna del passo ${running} (ora e' in ${task.status}): ricomincia da list_ai_tasks`,
      );
    }
    return running;
  }
  if (task.aiRunRevokedAt) {
    throw new ApiErrorException("CONFLICT", "Il passo AI e' stato revocato da uno spostamento del task: termina");
  }
  const step = stepForStatus(task);
  if (!step && !options.allowNone) {
    throw new ApiErrorException("VALIDATION_ERROR", "Nessun passo AI in corso o in attesa su questo task");
  }
  return step;
}

/** Branch e PR del lavoro del coder, passati da ai_complete_step / ai_fail. */
export interface AiWorkRefs {
  branch?: string | null;
  prUrl?: string | null;
}

function validBranch(taskId: string, branch: string | null | undefined): string | null {
  const value = branch?.trim();
  return value && value === aiBranchName(taskId) ? value : null;
}

function validPrUrl(prUrl: string | null | undefined): string | null {
  const value = prUrl?.trim();
  return value && GITHUB_PR_URL_PATTERN.test(value) ? value : null;
}

/** Chiude l'ultima sessione aperta del task (storico degli avvii delle routine) con l'esito. */
export async function closeOpenAiSession(taskId: string, outcome: AiSessionOutcome) {
  const open = await prisma.aiSession.findFirst({
    where: { taskId, outcome: null },
    orderBy: [{ firedAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  if (open) await prisma.aiSession.update({ where: { id: open.id }, data: { outcome, closedAt: new Date() } });
}

/**
 * Chiude il passo con successo: commento col riepilogo e spostamento alla
 * colonna successiva. Il coder deve passare branch (`claude/<taskId>`) e
 * prUrl (PR GitHub), salvati sul task; negli altri passi sono ignorati.
 */
export async function completeAiStep(taskId: string, summary: string, actor: Actor, refs: AiWorkRefs = {}) {
  const task = await loadTask(taskId);
  assertAiEnabled(task);
  const step = (await currentStep(task))!;
  const text = cleanText(summary, "summary");
  const work: { aiBranch?: string; aiPrUrl?: string } = {};
  if (step === "coder") {
    const branch = validBranch(taskId, refs.branch);
    if (!branch) {
      throw new ApiErrorException("VALIDATION_ERROR", `Il coder deve chiudere con branch "${aiBranchName(taskId)}"`);
    }
    const prUrl = validPrUrl(refs.prUrl);
    if (!prUrl) {
      throw new ApiErrorException(
        "VALIDATION_ERROR",
        "Il coder deve chiudere con prUrl della pull request (https://github.com/<owner>/<repo>/pull/<numero>)",
      );
    }
    Object.assign(work, { aiBranch: branch, aiPrUrl: prUrl });
  }

  await addComment(taskId, `**🤖 ${STEP_LABEL[step]} completato**\n\n${text}`, actor, { kind: "ai_complete" });
  await prisma.task.update({
    where: { id: taskId },
    data: { aiRunStep: null, aiRunStartedAt: null, ...work, ...(step === "reviewer" ? { aiRejectCount: 0 } : {}) },
  });
  await closeOpenAiSession(taskId, "completed");
  await moveTask(taskId, AI_STEP_TARGET[step], undefined, actor);
  if (stepsOf(task).at(-1) === step) {
    // Ultimo passo del percorso: avvisa chi segue l'AI con il link alla PR.
    await emitEvent({
      projectId: task.projectId,
      taskId,
      type: "ai.completed",
      actor,
      recipientId: watcherRecipient(task, actor),
      data: {
        title: task.title,
        parentId: task.parentId,
        aiStep: step,
        prUrl: work.aiPrUrl ?? task.aiPrUrl ?? null,
        excerpt: text.slice(0, 300),
      },
    });
  }
  return getTask(taskId);
}

/**
 * Il reviewer rimanda in TODO. Al rimando numero AI_MAX_REJECTS il task non si
 * sposta: resta in Testing, bloccato con causa max_rejects.
 */
export async function rejectAiStep(taskId: string, reason: string, actor: Actor) {
  const task = await loadTask(taskId);
  assertAiEnabled(task);
  const step = await currentStep(task);
  if (step !== "reviewer") throw new ApiErrorException("VALIDATION_ERROR", "Solo il passo reviewer puo' rimandare il task");
  const text = cleanText(reason, "reason");
  const count = task.aiRejectCount + 1;
  const stop = count >= AI_MAX_REJECTS;

  await addComment(
    taskId,
    stop
      ? `**🤖 Review: modifiche richieste, task bloccato** (giro ${count}/${AI_MAX_REJECTS})\n\n${text}`
      : `**🤖 Review: rimandato in TODO** (giro ${count}/${AI_MAX_REJECTS})\n\n${text}`,
    actor,
    { kind: "ai_reject" },
  );
  await prisma.task.update({
    where: { id: taskId },
    data: { aiRunStep: null, aiRunStartedAt: null, aiRejectCount: count },
  });
  await closeOpenAiSession(taskId, "rejected");
  if (stop) {
    await markAiStepFailed(
      task,
      "reviewer",
      `${AI_MAX_REJECTS_REASON}. Rimandato ${count} volte dal reviewer. Ultimo motivo: ${text}`,
      actor,
      "max_rejects",
    );
    return getTask(taskId);
  }
  await moveTask(taskId, "todo", undefined, actor);
  return getTask(taskId);
}

/**
 * Il passo non si puo' completare: il task non si sposta mai, resta bloccato
 * nella colonna in cui si trova (Draft, In progress o Testing) e l'admin
 * viene avvisato. branch e prUrl facoltativi (lavoro incompleto del coder):
 * salvati solo se validi.
 */
export async function failAiStep(taskId: string, reason: string, actor: Actor, refs: AiWorkRefs = {}) {
  const task = await loadTask(taskId);
  assertAiEnabled(task);
  const step = await currentStep(task, { allowNone: true });
  const text = cleanText(reason, "reason");
  const branch = validBranch(taskId, refs.branch);
  const prUrl = validPrUrl(refs.prUrl);
  if (branch || prUrl) {
    await prisma.task.update({
      where: { id: taskId },
      data: { ...(branch ? { aiBranch: branch } : {}), ...(prUrl ? { aiPrUrl: prUrl } : {}) },
    });
  }
  await addComment(taskId, `**🤖 ${step ? STEP_LABEL[step] : "AI"}: passo non completato**\n\n${text}`, actor, { kind: "ai_fail" });
  await markAiStepFailed(task, step, text, actor, "ai_fail");
  await closeOpenAiSession(taskId, "failed");
  return getTask(taskId);
}

/**
 * Blocca il task AI (il task resta dov'e') con passo, causa e motivo, e avvisa
 * chi segue l'AI.
 */
export async function markAiStepFailed(
  task: { id: string; projectId: string; title: string; parentId: string | null; aiWatcherId: string | null; aiNotify: string },
  step: AiStep | null,
  reason: string,
  actor: Actor,
  cause: AiBlockCause = "ai_fail",
) {
  await prisma.task.update({
    where: { id: task.id },
    data: {
      aiFailedAt: new Date(),
      aiFailReason: reason.slice(0, 2000),
      aiFailStep: step,
      aiFailCause: cause,
      aiRunStep: null,
      aiRunStartedAt: null,
    },
  });
  await emitEvent({
    projectId: task.projectId,
    taskId: task.id,
    type: "ai.failed",
    actor,
    recipientId: watcherRecipient(task, actor),
    data: { title: task.title, parentId: task.parentId, excerpt: reason.slice(0, 300), ...(step ? { aiStep: step } : {}) },
  });
}

// ---------------------------------------------------------------------------
// Domande del triage (ai_ask) e risposte
// ---------------------------------------------------------------------------

export interface AiAskInput {
  summary: string;
  questions: Array<Omit<AiQuestion, "allowFreeText"> & { allowFreeText?: boolean }>;
}

function askText(value: unknown, field: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new ApiErrorException("VALIDATION_ERROR", `${field} obbligatorio`);
  if (text.length > max) throw new ApiErrorException("VALIDATION_ERROR", `${field}: massimo ${max} caratteri`);
  return text;
}

function assertUnique(ids: string[], what: string) {
  if (new Set(ids).size !== ids.length) throw new ApiErrorException("VALIDATION_ERROR", `${what}: id duplicati`);
}

/** Valida e normalizza l'input di ai_ask (VALIDATION_ERROR, niente salvato). */
function validateAsk(input: AiAskInput): { summary: string; questions: AiQuestion[] } {
  const L = AI_ASK_LIMITS;
  const summary = askText(input?.summary, "summary", L.summary);
  const raw = Array.isArray(input?.questions) ? input.questions : [];
  if (raw.length < L.minQuestions || raw.length > L.maxQuestions) {
    throw new ApiErrorException("VALIDATION_ERROR", `Servono da ${L.minQuestions} a ${L.maxQuestions} domande`);
  }
  const questions = raw.map((q, i): AiQuestion => {
    const label = `Domanda ${i + 1}`;
    const options = Array.isArray(q?.options) ? q.options : [];
    if (options.length < L.minOptions || options.length > L.maxOptions) {
      throw new ApiErrorException("VALIDATION_ERROR", `${label}: servono da ${L.minOptions} a ${L.maxOptions} opzioni`);
    }
    const normalized = options.map((o) => ({
      id: askText(o?.id, `${label}: id dell'opzione`, L.id),
      label: askText(o?.label, `${label}: label dell'opzione`, L.label),
      consequence: askText(o?.consequence, `${label}: consequence dell'opzione`, L.consequence),
    }));
    assertUnique(normalized.map((o) => o.id), `${label}: opzioni`);
    const recommended = typeof q?.recommended === "string" ? q.recommended.trim() : "";
    if (!normalized.some((o) => o.id === recommended)) {
      throw new ApiErrorException("VALIDATION_ERROR", `${label}: recommended deve essere l'id di una delle opzioni`);
    }
    return {
      id: askText(q?.id, `${label}: id`, L.id),
      text: askText(q?.text, `${label}: text`, L.text),
      context: askText(q?.context, `${label}: context`, L.context),
      options: normalized,
      recommended,
      recommendationReason: askText(q?.recommendationReason, `${label}: recommendationReason`, L.recommendationReason),
      allowFreeText: q?.allowFreeText !== false,
    };
  });
  assertUnique(questions.map((q) => q.id), "Domande");
  return { summary, questions };
}

/** Body markdown del commento ai_question, leggibile anche senza il modulo della UI. */
function questionBody(set: AiQuestionSet): string {
  const lines = [`**Domande del triage (round ${set.round} di ${AI_ASK_MAX_ROUNDS})**`, "", set.summary, ""];
  set.questions.forEach((q, i) => {
    lines.push(`**${i + 1}. ${q.text}**`, q.context);
    for (const o of q.options) {
      if (o.id === q.recommended) {
        lines.push(`- **${o.id}. ${o.label}** — ${o.consequence}. ⭐ *Consigliata: ${q.recommendationReason}*`);
      } else {
        lines.push(`- ${o.id}. ${o.label} — ${o.consequence}`);
      }
    }
    lines.push("");
  });
  lines.push('Rispondi dal modulo, oppure con un commento (per esempio "1B, 2A" o "tutte ok").');
  return lines.join("\n");
}

/** Chi riceve l'avviso delle domande: l'admin che segue l'AI, altrimenti chi ha creato il task. */
function askRecipient(task: { aiWatcherId: string | null; ownerId: string | null }): string | null {
  return task.aiWatcherId ?? task.ownerId ?? null;
}

/**
 * ai_ask: il triage fa domande bloccanti all'umano. Il passo si chiude (blocco
 * rilasciato, sessione chiusa con esito `asked`), il task resta in Draft in
 * attesa di risposta (non fermato) e riparte da solo alla risposta.
 */
export async function askAiQuestions(taskId: string, input: AiAskInput, actor: Actor) {
  const task = await loadTask(taskId);
  assertAiEnabled(task);
  const { summary, questions } = validateAsk(input);
  if (task.aiFailedAt) throw new ApiErrorException("CONFLICT", "Percorso AI fermato: riprendilo prima di continuare");
  if (task.aiWaitingCommentId) throw new ApiErrorException("CONFLICT", "C'e' gia' una domanda in attesa di risposta su questo task");
  if (!isRunFresh(task)) {
    throw new ApiErrorException("CONFLICT", "Nessun passo preso in carico: chiama ai_start_step prima di ai_ask");
  }
  if (task.aiRunStep !== "triage") {
    throw new ApiErrorException("VALIDATION_ERROR", "Solo il passo triage puo' fare domande con ai_ask");
  }
  await currentStep(task);
  if (task.aiAskRounds >= AI_ASK_MAX_ROUNDS) {
    throw new ApiErrorException(
      "MAX_ROUNDS",
      `Gia' fatti ${AI_ASK_MAX_ROUNDS} round di domande: chiudi il passo con ai_fail spiegando cosa manca`,
    );
  }

  const round = task.aiAskRounds + 1;
  const set: AiQuestionSet = { summary, questions, round };
  const comment = await addComment(taskId, questionBody(set), actor, { kind: "ai_question", structured: set });
  await prisma.task.update({
    where: { id: taskId },
    data: {
      aiWaitingCommentId: comment.id,
      aiWaitingRound: round,
      aiAskedAt: new Date(),
      aiAskRounds: round,
      aiRunStep: null,
      aiRunStartedAt: null,
    },
  });
  await closeOpenAiSession(taskId, "asked");
  const n = questions.length;
  await emitEvent({
    projectId: task.projectId,
    taskId,
    type: "ai.asked",
    actor,
    recipientId: askRecipient(task),
    data: {
      title: task.title,
      parentId: task.parentId,
      aiStep: "triage",
      excerpt: `Il triage di "${task.title}" ha ${n} ${n === 1 ? "domanda" : "domande"}`,
    },
  });
  return { ok: true as const, commentId: comment.id, round };
}

/** Body del commento ai_answer: le risposte in chiaro (q1: B – label). */
function answerBody(set: AiQuestionSet, answers: AiAnswer[]): string {
  const byId = new Map(answers.map((a) => [a.questionId, a]));
  const lines = [`**Risposte alle domande del triage (round ${set.round})**`, ""];
  for (const q of set.questions) {
    const a = byId.get(q.id);
    if (!a) {
      lines.push(`- ${q.id}: nessuna risposta (vale la consigliata)`);
    } else if (a.optionId === null) {
      lines.push(`- ${q.id}: Altro – ${a.freeText}`);
    } else {
      const option = q.options.find((o) => o.id === a.optionId)!;
      lines.push(`- ${q.id}: ${option.id} – ${option.label}${a.freeText ? ` (${a.freeText})` : ""}`);
    }
  }
  if (answers.length === 0) lines.push("", "Analisi rilanciata senza risposte: valgono le opzioni consigliate.");
  return lines.join("\n");
}

function validateAnswers(set: AiQuestionSet, raw: unknown): AiAnswer[] {
  if (!Array.isArray(raw)) throw new ApiErrorException("VALIDATION_ERROR", "answers deve essere un elenco");
  const answers = raw.map((a: any): AiAnswer => {
    const question = set.questions.find((q) => q.id === a?.questionId);
    if (!question) throw new ApiErrorException("VALIDATION_ERROR", `Domanda sconosciuta: ${String(a?.questionId)}`);
    const freeText = typeof a?.freeText === "string" ? a.freeText.trim() : "";
    if (freeText.length > AI_ASK_LIMITS.freeText) {
      throw new ApiErrorException("VALIDATION_ERROR", `${question.id}: massimo ${AI_ASK_LIMITS.freeText} caratteri`);
    }
    const optionId = a?.optionId ?? null;
    if (optionId === null) {
      if (!question.allowFreeText) throw new ApiErrorException("VALIDATION_ERROR", `${question.id}: scegli una delle opzioni`);
      if (!freeText) throw new ApiErrorException("VALIDATION_ERROR", `${question.id}: scrivi la risposta in "Altro"`);
      return { questionId: question.id, optionId: null, freeText };
    }
    if (!question.options.some((o) => o.id === optionId)) {
      throw new ApiErrorException("VALIDATION_ERROR", `${question.id}: opzione sconosciuta ${String(optionId)}`);
    }
    return freeText ? { questionId: question.id, optionId, freeText } : { questionId: question.id, optionId };
  });
  assertUnique(answers.map((a) => a.questionId), "Risposte");
  return answers;
}

/**
 * Risposta dell'umano alle domande in attesa (POST /tasks/:taskId/ai/answer):
 * commento ai_answer. Come ogni commento di un utente su un task in attesa,
 * azzera l'attesa e riavvia il triage (vedi resumeAfterAnswer). `answers`
 * vuoto = "Rilancia analisi": valgono le consigliate.
 */
export async function answerAiQuestions(taskId: string, rawAnswers: unknown, actor: Actor) {
  const task = await loadTask(taskId);
  if (!task) throw new ApiErrorException("NOT_FOUND", "Task non trovato");
  if (!task.aiWaitingCommentId) throw new ApiErrorException("CONFLICT", "Nessuna domanda del triage in attesa di risposta");
  const question = await prisma.comment.findUnique({ where: { id: task.aiWaitingCommentId } });
  let set: AiQuestionSet | null = null;
  try {
    set = question?.structured ? (JSON.parse(question.structured) as AiQuestionSet) : null;
  } catch {
    set = null;
  }
  if (!set) set = { summary: "", questions: [], round: task.aiWaitingRound ?? 1 };
  const answers = validateAnswers(set, rawAnswers);
  const structured: AiAnswerSet = { questionCommentId: task.aiWaitingCommentId, round: set.round, answers };
  const comment = await addComment(taskId, answerBody(set, answers), actor, { kind: "ai_answer", structured });
  return { comment, task: await getTask(taskId) };
}

/**
 * Blocca i passi presi in carico e non rinnovati entro AI_RUN_TTL_MS (causa
 * lock_expired): la sessione aperta si chiude con esito `expired`, chi segue
 * l'AI viene avvisato, nessun riavvio. Chiamata periodicamente (cron del
 * Worker, timer del server Node) e prima delle letture (coda, task, board).
 * Restituisce quanti task ha bloccato.
 */
export async function expireStaleAiRuns(
  filter: { taskId?: string; projectId?: string; projectIds?: string[] } = {},
): Promise<number> {
  const cutoff = new Date(Date.now() - AI_RUN_TTL_MS);
  const stale = await prisma.task.findMany({
    where: {
      aiRunStep: { not: null },
      aiRunStartedAt: { lte: cutoff },
      aiFailedAt: null,
      ...(filter.taskId ? { id: filter.taskId } : {}),
      ...(filter.projectId ? { projectId: filter.projectId } : {}),
      ...(filter.projectIds ? { projectId: { in: filter.projectIds } } : {}),
    },
    select: {
      id: true,
      projectId: true,
      title: true,
      parentId: true,
      aiWatcherId: true,
      aiNotify: true,
      aiRunStep: true,
    },
  });
  for (const task of stale) {
    const step = (AI_STEPS as readonly string[]).includes(task.aiRunStep ?? "") ? (task.aiRunStep as AiStep) : null;
    await markAiStepFailed(task, step, AI_LOCK_EXPIRED_REASON, SYSTEM_ACTOR, "lock_expired");
    await closeOpenAiSession(task.id, "expired");
  }
  return stale.length;
}

/** Valori della gestione AI per il log attivita' (come in setTaskAi). */
function aiSummary(enabled: boolean, steps: AiStep[], notify: string): string | null {
  return enabled ? `${steps.join(",")}|${notify}` : null;
}

/**
 * "Prendo io" (solo admin, controllo nelle route): sblocca il task, toglie il
 * passo bloccato dai passi AI del task (se era l'unico la gestione AI si
 * spegne) e assegna il task all'utente. Il task resta nella sua colonna.
 */
export async function takeOverAiTask(taskId: string, userId: string, actor: Actor) {
  const task = await loadTask(taskId);
  if (!task) throw new ApiErrorException("NOT_FOUND", "Task non trovato");
  if (!task.aiFailedAt) throw new ApiErrorException("VALIDATION_ERROR", "Il task non e' bloccato");
  const step = blockedStepOf(task);
  const steps = stepsOf(task);
  const remaining = steps.filter((s) => s !== step);
  const enabled = task.aiEnabled && remaining.length > 0;
  // Il passo bloccato passa a off (lo fa l'umano); gli altri tengono la modalita'.
  const pipeline = { ...taskAiPipeline(task), ...(step ? { [step]: "off" as const } : {}) };

  await prisma.task.update({
    where: { id: taskId },
    data: {
      aiEnabled: enabled,
      aiSteps: remaining.join(","),
      aiPipeline: JSON.stringify(pipeline),
      aiFailedAt: null,
      aiFailReason: null,
      aiFailStep: null,
      aiFailCause: null,
      aiRunStep: null,
      aiRunStartedAt: null,
      aiRunRevokedAt: null,
      aiWaitingCommentId: null,
      aiWaitingRound: null,
      aiAskedAt: null,
    },
  });
  const from = aiSummary(task.aiEnabled, steps, task.aiNotify);
  const to = aiSummary(enabled, remaining, task.aiNotify);
  if (from !== to) {
    await emitEvent({
      projectId: task.projectId,
      taskId,
      type: "task.updated",
      actor,
      data: { title: task.title, parentId: task.parentId, changes: [{ field: "ai", from, to }] },
    });
  }
  if (task.assigneeId !== userId) await updateTask(taskId, { assigneeId: userId }, actor);
  return getTask(taskId);
}
