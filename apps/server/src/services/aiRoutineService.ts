import {
  AI_ROUTINE_STEPS,
  AI_STEP_RUN_STATUS,
  AI_STEP_STATUS,
  AI_RUN_TTL_MS,
  ApiErrorException,
  normalizeAiSteps,
  toSessionUrl,
  type AiDispatchResult,
  type AiRoutineConfig,
  type AiRoutineStep,
  type AiStep,
} from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { decryptSecret, encryptSecret } from "../lib/secretBox.js";
import { runInBackground } from "../lib/email/provider.js";
import { blockedStepOf, markAiStepFailed, WAITING_MESSAGE } from "./aiService.js";
import { computeBlockedByOpenCount, normalizeAiNote, prFromAiCoder, taskAiPipeline } from "./taskService.js";
import { parseProjectRepos } from "./projectSerializer.js";
import { publishBoardChange } from "../lib/realtime.js";
import { ROUTINE_PROMPTS } from "./routinePrompts.js";
import { SYSTEM_ACTOR, type RecordTaskEventInput } from "./notificationService.js";

/**
 * Avvio dei passi AI con le routine globali di Claude Code (trigger API, sul
 * abbonamento dell'utente). Una routine per passo (triage, coder, reviewer)
 * piu' quella della sessione interattiva, configurate dagli admin in
 * Impostazioni > Routine AI. Ogni avvio riguarda UN task e UN passo:
 * `POST https://api.anthropic.com/v1/claude_code/routines/{id}/fire` con un
 * payload di testo (prima riga col passo, poi un blocco JSON). Ogni avvio
 * riuscito resta nello storico del task (AiSession), chiuso dai tool
 * ai_complete_step / ai_reject / ai_fail. Nessun riavvio automatico a tempo.
 *
 * Il token del trigger e' cifrato in DB (secretBox) e non esce mai dal server.
 */

const FIRE_URL = (routineId: string) => `https://api.anthropic.com/v1/claude_code/routines/${routineId}/fire`;
const ROUTINE_ID_PATTERN = /^trig_[A-Za-z0-9]{8,64}$/;
/** Fire URL mostrato da claude.ai: se incollato al posto dell'id, se ne estrae l'id. */
const FIRE_URL_PATTERN = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/(trig_[A-Za-z0-9]{8,64})\/fire\/?$/;

/** Branch base di tutti i repository nei payload. */
const BASE_BRANCH = "develop";

/** Motivo del fallimento di coder e reviewer su un progetto senza repository. */
export const NO_REPO_FAIL_REASON = "Il progetto non ha un repository GitHub: impostalo nelle impostazioni del progetto";
/** Errore della sessione interattiva senza routine configurata. */
export const INTERACTIVE_NOT_CONFIGURED_MESSAGE =
  "Routine Sessione interattiva non configurata: configurala in Impostazioni > Routine AI";
/** Prima riga del payload di una sessione interattiva. */
export const INTERACTIVE_SESSION_MARKER = "My Planner: sessione interattiva.";

const STEP_LABEL: Record<AiRoutineStep, string> = {
  triage: "Triage",
  coder: "Coder",
  reviewer: "Reviewer",
  interactive: "Sessione interattiva",
};

function assertRoutineStep(step: string): asserts step is AiRoutineStep {
  if (!(AI_ROUTINE_STEPS as readonly string[]).includes(step)) {
    throw new ApiErrorException("VALIDATION_ERROR", "Passo della routine non valido: triage, coder, reviewer o interactive");
  }
}

type RoutineRow = NonNullable<Awaited<ReturnType<typeof prisma.aiRoutine.findUnique>>>;

function toView(step: AiRoutineStep, row: RoutineRow | null): AiRoutineConfig {
  return {
    step,
    configured: Boolean(row?.routineId && row?.tokenEncrypted),
    routineId: row?.routineId ?? null,
    lastFiredAt: row?.lastFiredAt ? row.lastFiredAt.toISOString() : null,
    lastError: row?.lastError ?? null,
    lastSessionUrl: toSessionUrl(row?.lastSessionUrl),
    prompt: ROUTINE_PROMPTS[step],
  };
}

/** Le 4 routine nell'ordine triage, coder, reviewer, interactive (configurate o no). */
export async function listRoutineConfigs(): Promise<AiRoutineConfig[]> {
  const rows = await prisma.aiRoutine.findMany();
  const byStep = new Map(rows.map((r) => [r.step, r]));
  return AI_ROUTINE_STEPS.map((step) => toView(step, byStep.get(step) ?? null));
}

export async function getRoutineConfig(step: AiRoutineStep): Promise<AiRoutineConfig> {
  assertRoutineStep(step);
  return toView(step, await prisma.aiRoutine.findUnique({ where: { step } }));
}

/** Id della routine da un id `trig_...` o dal Fire URL completo; null se non valido. */
export function parseRoutineId(input: string): string | null {
  const value = (input ?? "").trim();
  if (ROUTINE_ID_PATTERN.test(value)) return value;
  return value.match(FIRE_URL_PATTERN)?.[1] ?? null;
}

/** Configura la routine di un passo. `token` facoltativo se ce n'e' gia' uno salvato (cambio solo dell'id). */
export async function setRoutineConfig(step: AiRoutineStep, input: { routineId: string; token?: string | null }) {
  assertRoutineStep(step);
  const routineId = parseRoutineId(input.routineId);
  if (!routineId) {
    throw new ApiErrorException(
      "VALIDATION_ERROR",
      "ID routine non valido: incolla l'id trig_... oppure il Fire URL della routine",
    );
  }
  const existing = await prisma.aiRoutine.findUnique({ where: { step } });
  const token = input.token?.trim();
  if (!token && !existing?.tokenEncrypted) {
    throw new ApiErrorException("VALIDATION_ERROR", "Serve il token del trigger API della routine");
  }
  if (token && (token.length < 20 || /\s/.test(token))) {
    throw new ApiErrorException("VALIDATION_ERROR", "Token del trigger non valido");
  }
  const tokenEncrypted = token ? await encryptSecret(token) : existing!.tokenEncrypted;
  await prisma.aiRoutine.upsert({
    where: { step },
    create: { step, routineId, tokenEncrypted },
    update: { routineId, tokenEncrypted, lastError: null },
  });
  return getRoutineConfig(step);
}

export async function clearRoutineConfig(step: AiRoutineStep) {
  assertRoutineStep(step);
  await prisma.aiRoutine.deleteMany({ where: { step } });
  return getRoutineConfig(step);
}

function errorMessage(status: number, body: any, retryAfter: string | null): string {
  const detail = body?.error?.message ? `: ${String(body.error.message).slice(0, 200)}` : "";
  if (status === 401 || status === 403) return `Token del trigger rifiutato (HTTP ${status})${detail}`;
  if (status === 404) return `Routine non trovata (HTTP 404)${detail}`;
  if (status === 429) return `Limite di avvii raggiunto${retryAfter ? `, riprova tra ${retryAfter}s` : ""}`;
  return `Avvio della routine fallito (HTTP ${status})${detail}`;
}

type FireResult = { ok: true; sessionUrl: string | null; firedAt: Date } | { ok: false; reason: string };

/**
 * Chiama il trigger della routine con `text` come payload e aggiorna lo stato
 * della routine (ultimo avvio, link alla sessione, ultimo errore). Non lancia:
 * in caso di errore restituisce il motivo.
 */
async function fireRoutine(routine: RoutineRow, text: string): Promise<FireResult> {
  const fail = async (reason: string): Promise<FireResult> => {
    await prisma.aiRoutine.update({ where: { step: routine.step }, data: { lastError: reason } });
    return { ok: false, reason };
  };

  let token: string;
  try {
    token = await decryptSecret(routine.tokenEncrypted);
  } catch {
    return fail("Token del trigger non leggibile (chiave di cifratura cambiata?): salvalo di nuovo");
  }

  let res: Response;
  try {
    res = await fetch(FIRE_URL(routine.routineId), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "experimental-cc-routine-2026-04-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    });
  } catch (err) {
    return fail(`Routine non raggiungibile: ${(err as Error)?.message ?? "errore di rete"}`);
  }

  const body = (await res.json().catch(() => null)) as any;
  if (!res.ok) return fail(errorMessage(res.status, body, res.headers.get("retry-after")));

  // La fire risponde con l'id `cse_…`: claude.ai apre la sessione come `session_…`.
  const sessionUrl = toSessionUrl(typeof body?.claude_code_session_url === "string" ? body.claude_code_session_url : null);
  const firedAt = new Date();
  await prisma.aiRoutine.update({
    where: { step: routine.step },
    data: { lastFiredAt: firedAt, lastError: null, lastSessionUrl: sessionUrl },
  });
  return { ok: true, sessionUrl, firedAt };
}

/**
 * Repository del payload: tutti quelli del progetto (Project.repos, o il
 * repoUrl se la colonna e' vuota), il primary per primo, base develop. I non
 * primary gli agenti li leggono soltanto.
 */
function payloadRepos(project: { repos?: string | null; repoUrl: string | null }) {
  return parseProjectRepos(project.repos, project.repoUrl)
    .sort((a, b) => Number(b.primary) - Number(a.primary))
    .map((r) => ({ repo: r.repo, url: `https://github.com/${r.repo}`, baseBranch: BASE_BRANCH, primary: r.primary }));
}

function payloadText(header: string, data: unknown): string {
  return `${header}\n${JSON.stringify(data, null, 2)}`;
}

type TaskWithProject = NonNullable<Awaited<ReturnType<typeof loadTask>>>;

async function loadTask(taskId: string) {
  return prisma.task.findUnique({
    where: { id: taskId },
    include: { project: { select: { id: true, name: true, repoUrl: true, repos: true, archived: true } } },
  });
}

/**
 * Payload dell'avvio di un passo: "My Planner: <passo>." e il JSON del task.
 * `resume` true = rilancio di un task bloccato (Rilancia) o ripresa del triage
 * dopo le risposte alle sue domande (ai_ask); `note` sostituisce
 * per questo solo avvio la nota dell'admin (ai.note).
 */
export function buildStepPayload(
  task: TaskWithProject,
  step: AiStep,
  options: { resume?: boolean; note?: string | null } = {},
): string {
  return payloadText(`My Planner: ${step}.`, {
    projectId: task.projectId,
    projectName: task.project.name,
    taskId: task.id,
    step: step.toUpperCase(),
    attempt: task.aiRejectCount + 1,
    resume: options.resume ?? false,
    note: options.note ?? task.aiNote ?? null,
    branch: task.aiBranch ?? null,
    prUrl: task.aiPrUrl ?? null,
    pipeline: taskAiPipeline(task),
    prFromAiCoder: prFromAiCoder(task, taskAiPipeline(task)),
    repos: payloadRepos(task.project),
  });
}

/**
 * Avvia la routine del passo in attesa di un task (un avvio per task e per
 * passo). Senza `force` non riavvia un passo che ha gia' una sessione aperta.
 * Non avvia nulla (e lo dice in `reason`) se il task non e' lavorabile o se
 * la routine del passo non e' configurata. Coder e reviewer su un progetto
 * senza repository fermano il passo con NO_REPO_FAIL_REASON.
 *
 * Modalita' del passo (ai.pipeline):
 *  - senza opzioni (avvio automatico, queueAiDispatch): solo i passi `auto`;
 *  - `manual: true` (pulsante Avvia): passi `auto` e `manual`;
 *  - `force: true`: ignora la modalita' (auto o manual) e la sessione gia'
 *    aperta. Gancio per i riavvii decisi dal server su azione umana, per
 *    esempio la risposta a una domanda del triage, che riavvia il triage
 *    anche se e' `manual`.
 * Un passo `off` non e' un passo AI del task e non parte mai.
 */
export async function dispatchTask(
  taskId: string,
  options: { force?: boolean; manual?: boolean; resume?: boolean } = {},
): Promise<AiDispatchResult> {
  const task = await loadTask(taskId);
  if (!task) throw new ApiErrorException("NOT_FOUND", "Task non trovato");
  const result = (step: AiStep | null, reason: string): AiDispatchResult => ({
    fired: false,
    taskId,
    step,
    sessionUrl: null,
    reason,
  });

  if (!task.aiEnabled) return result(null, "Il task non e' gestito da AI");
  if (task.project.archived) return result(null, "Il progetto e' archiviato");
  if (task.aiFailedAt) return result(null, `Percorso AI fermato: ${task.aiFailReason ?? ""}`.trim());
  if (task.aiWaitingCommentId && !options.resume) return result("triage", WAITING_MESSAGE);
  const step = normalizeAiSteps(task.aiSteps.split(",")).find((s) => AI_STEP_STATUS[s] === task.status) ?? null;
  if (!step) return result(null, "Nessun passo AI in attesa nella colonna corrente");
  if (taskAiPipeline(task)[step] === "manual" && !options.manual && !options.force) {
    return result(step, `Passo ${STEP_LABEL[step]} in modalita' manuale: avvialo con Avvia`);
  }
  if (task.aiRunStep && task.aiRunStartedAt && Date.now() - task.aiRunStartedAt.getTime() < AI_RUN_TTL_MS) {
    return result(step, `Passo ${task.aiRunStep} gia' in corso su questo task`);
  }
  if (step === "coder") {
    const blocked = (await computeBlockedByOpenCount([taskId])).get(taskId) ?? 0;
    if (blocked > 0) return result(step, `Task bloccato da ${blocked} task non completati`);
  }

  const routine = await prisma.aiRoutine.findUnique({ where: { step } });
  if (!routine) return result(step, `Routine ${STEP_LABEL[step]} non configurata`);

  if (!options.force) {
    const open = await prisma.aiSession.findFirst({ where: { taskId, step, outcome: null }, select: { id: true } });
    if (open) return result(step, `Sessione ${STEP_LABEL[step]} gia' aperta per questo task`);
  }

  if (step !== "triage" && !task.project.repoUrl) {
    await markAiStepFailed(task, step, NO_REPO_FAIL_REASON, SYSTEM_ACTOR, "no_repo");
    return result(step, NO_REPO_FAIL_REASON);
  }

  const fired = await fireRoutine(routine, buildStepPayload(task, step, { resume: Boolean(options.resume) }));
  if (!fired.ok) return result(step, fired.reason);

  await prisma.aiSession.create({
    data: { taskId, projectId: task.projectId, step, sessionUrl: fired.sessionUrl, firedAt: fired.firedAt },
  });
  return { fired: true, taskId, step, sessionUrl: fired.sessionUrl, reason: null };
}

/**
 * "Rilancia" (solo admin, controllo nelle route): riavvia lo stesso passo del
 * task bloccato, nella stessa colonna, con `resume: true` e la nota del
 * rilancio (se data) al posto di ai.note per questo solo avvio. Per
 * max_rejects riavvia il reviewer. Il blocco si azzera solo se l'avvio
 * riesce: con la routine non configurata, senza repository o con un errore
 * della routine il task resta bloccato.
 */
export async function retryAiTask(taskId: string, input: { note?: string | null } = {}): Promise<AiDispatchResult> {
  const task = await loadTask(taskId);
  if (!task) throw new ApiErrorException("NOT_FOUND", "Task non trovato");
  if (!task.aiEnabled) throw new ApiErrorException("VALIDATION_ERROR", "Il task non e' gestito da AI");
  if (!task.aiFailedAt) throw new ApiErrorException("VALIDATION_ERROR", "Il task non e' bloccato");
  if (task.project.archived) throw new ApiErrorException("VALIDATION_ERROR", "Il progetto e' archiviato");
  const note = normalizeAiNote(input.note);

  const step = blockedStepOf(task);
  if (!step || !normalizeAiSteps(task.aiSteps.split(",")).includes(step)) {
    throw new ApiErrorException("VALIDATION_ERROR", "Nessun passo AI da rilanciare: sposta il task o usa Prendo io");
  }
  if (task.status !== AI_STEP_STATUS[step] && task.status !== AI_STEP_RUN_STATUS[step]) {
    throw new ApiErrorException(
      "VALIDATION_ERROR",
      `Il task non e' piu' nella colonna del passo ${STEP_LABEL[step]}: spostalo o usa Prendo io`,
    );
  }
  const routine = await prisma.aiRoutine.findUnique({ where: { step } });
  if (!routine) {
    throw new ApiErrorException("VALIDATION_ERROR", `Routine ${STEP_LABEL[step]} non configurata: configurala in Impostazioni > Routine AI`);
  }
  if (step !== "triage" && !task.project.repoUrl) throw new ApiErrorException("VALIDATION_ERROR", NO_REPO_FAIL_REASON);
  if (step === "coder" && task.status === AI_STEP_STATUS.coder) {
    const blocked = (await computeBlockedByOpenCount([taskId])).get(taskId) ?? 0;
    if (blocked > 0) throw new ApiErrorException("DEPENDENCY_BLOCKED", `Task bloccato da ${blocked} task non completati`);
  }

  const fired = await fireRoutine(routine, buildStepPayload(task, step, { resume: true, note }));
  if (!fired.ok) return { fired: false, taskId, step, sessionUrl: null, reason: fired.reason };

  await prisma.task.update({
    where: { id: taskId },
    data: {
      aiFailedAt: null,
      aiFailReason: null,
      aiFailStep: null,
      aiFailCause: null,
      aiRunStep: null,
      aiRunStartedAt: null,
      aiRunRevokedAt: null,
      // Un rilancio riparte da capo: niente piu' attesa delle risposte al triage.
      aiWaitingCommentId: null,
      aiWaitingRound: null,
      aiAskedAt: null,
    },
  });
  await prisma.aiSession.create({
    data: { taskId, projectId: task.projectId, step, sessionUrl: fired.sessionUrl, firedAt: fired.firedAt },
  });
  publishBoardChange({ type: "board.changed", projectId: task.projectId, taskId, event: "ai.retried", actorType: "user" });
  return { fired: true, taskId, step, sessionUrl: fired.sessionUrl, reason: null };
}

function isAiRelevant(input: RecordTaskEventInput): boolean {
  if (input.type === "task.status_changed") return true;
  if (input.type === "task.updated") return (input.data.changes ?? []).some((c) => c.field === "ai");
  return false;
}

/**
 * Dopo un cambio di stato o una modifica della gestione AI (di qualsiasi
 * attore, anche un agente MCP: ogni sessione lavora un solo task, quindi la
 * chiusura di un passo deve avviare il successivo) avvia in background la
 * routine per il task dell'evento. Non lancia mai.
 */
export async function queueAiDispatch(input: RecordTaskEventInput): Promise<void> {
  if (input.taskId && input.type === "comment.created" && input.actor.type === "user") {
    await resumeAfterAnswer(input.taskId);
    return;
  }
  if (!input.taskId || !isAiRelevant(input)) return;
  const configured = await prisma.aiRoutine.count({ where: { step: { in: ["triage", "coder", "reviewer"] } } });
  if (configured === 0) return;
  const taskId = input.taskId;
  runInBackground("avvio automatico della routine AI fallito", () => dispatchTask(taskId));
}

/**
 * Avvia una sessione interattiva di Claude Code con la routine globale
 * `interactive`: l'utente prosegue la conversazione su claude.ai. Con un
 * task, la sessione entra nello storico del task gia' chiusa (esito
 * `interactive`): non e' un passo e non blocca gli avvii dei passi.
 */
export async function startInteractiveSession(
  projectId: string,
  input: { message: string; taskId?: string | null },
): Promise<{ sessionUrl: string | null }> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new ApiErrorException("NOT_FOUND", "Progetto non trovato");
  const routine = await prisma.aiRoutine.findUnique({ where: { step: "interactive" } });
  if (!routine) throw new ApiErrorException("VALIDATION_ERROR", INTERACTIVE_NOT_CONFIGURED_MESSAGE);

  const taskId = input.taskId?.trim() || null;
  let task: { aiNote: string | null; aiBranch: string | null; aiPrUrl: string | null } | null = null;
  if (taskId) {
    const row = await prisma.task.findUnique({
      where: { id: taskId },
      select: { projectId: true, aiNote: true, aiBranch: true, aiPrUrl: true },
    });
    if (!row || row.projectId !== projectId) throw new ApiErrorException("NOT_FOUND", "Task non trovato");
    task = row;
  }

  const text = payloadText(INTERACTIVE_SESSION_MARKER, {
    projectId,
    projectName: project.name,
    taskId,
    note: task?.aiNote ?? null,
    branch: task?.aiBranch ?? null,
    prUrl: task?.aiPrUrl ?? null,
    repos: payloadRepos(project),
    request: input.message.trim(),
  });

  const fired = await fireRoutine(routine, text);
  if (!fired.ok) throw new ApiErrorException("VALIDATION_ERROR", fired.reason);
  if (taskId) {
    await prisma.aiSession.create({
      data: {
        taskId,
        projectId,
        step: "interactive",
        sessionUrl: fired.sessionUrl,
        firedAt: fired.firedAt,
        outcome: "interactive",
        closedAt: fired.firedAt,
      },
    });
  }
  return { sessionUrl: fired.sessionUrl };
}

/**
 * Un utente ha commentato (risposta dal modulo o commento libero) un task in
 * attesa delle risposte al triage, ancora in Draft: azzera l'attesa e
 * riavvia il triage in background con `resume: true`. L'azzeramento e'
 * condizionato, quindi con piu' commenti di fila la routine parte una volta
 * sola (la sessione li legge tutti con list_comments).
 */
export async function resumeAfterAnswer(taskId: string): Promise<boolean> {
  const cleared = await prisma.task.updateMany({
    where: { id: taskId, aiWaitingCommentId: { not: null }, status: "draft" },
    data: { aiWaitingCommentId: null, aiWaitingRound: null, aiAskedAt: null },
  });
  if (cleared.count === 0) return false;
  runInBackground("ripresa del triage dopo la risposta fallita", () => dispatchTask(taskId, { force: true, resume: true }));
  return true;
}
