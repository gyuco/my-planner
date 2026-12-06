import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AI_LOCK_EXPIRED_REASON, AI_MAX_REJECTS_REASON, AI_RUN_TTL_MS, aiPendingStep, aiRunningStep } from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner } from "../lib/email/provider.js";
import { createProject, createTask, getBoard, getTask, moveTask, setTaskAi, updateProject } from "./taskService.js";
import { createUser } from "./userService.js";
import {
  completeAiStep,
  expireStaleAiRuns,
  failAiStep,
  heartbeatAiStep,
  listAiQueue,
  rejectAiStep,
  startAiStep,
  takeOverAiTask,
} from "./aiService.js";
import { dispatchTask, NO_REPO_FAIL_REASON, retryAiTask, setRoutineConfig } from "./aiRoutineService.js";
import { createGlobalMcpServer } from "../mcp/server.js";

/**
 * Lotto B: coder in In progress, task bloccati che restano nella loro
 * colonna (ai_fail, blocco scaduto, troppi rifiuti, progetto senza repo),
 * heartbeat del blocco, revoca da spostamento umano, sblocco (Rilancia,
 * Prendo io).
 */

const MCP = { type: "mcp" } as const;
const TOKEN = "sk-ant-oat01-test-token-0123456789";
const ROUTINES = { triage: "trig_01TRIAGEAAAA", coder: "trig_01CODERBBBBB", reviewer: "trig_01REVIEWCCC" } as const;
const user = (id: string) => ({ type: "user" as const, id });
const coderDone = (taskId: string, n = 12) => ({ branch: `claude/${taskId}`, prUrl: `https://github.com/gyuco/clinica/pull/${n}` });

let fires: { url: string; body: any }[] = [];
let pending: Promise<unknown>[] = [];

async function flush() {
  while (pending.length) {
    const batch = pending;
    pending = [];
    await Promise.all(batch);
  }
}

function payload(fire: { body: any }): { header: string; json: any } {
  const [header, ...rest] = String(fire.body.text).split("\n");
  return { header, json: JSON.parse(rest.join("\n")) };
}

beforeEach(() => {
  fires = [];
  pending = [];
  setBackgroundRunner((task) => {
    pending.push(task);
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    fires.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ type: "routine_fire", claude_code_session_url: `https://claude.ai/code/session_${fires.length}` });
  });
});

afterEach(async () => {
  await flush();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function configureRoutines() {
  for (const step of ["triage", "coder", "reviewer"] as const) {
    await setRoutineConfig(step, { routineId: ROUTINES[step], token: TOKEN });
  }
}

async function setup(
  steps: ("triage" | "coder" | "reviewer")[] = ["triage", "coder", "reviewer"],
  status: "draft" | "todo" | "testing" = "draft",
  notify: "end" | "each" | "none" = "each",
) {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const admin = await createUser({ email: "ai-admin@test.it", password: "password123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  await setTaskAi(task.id, { enabled: true, steps, notify }, admin.id);
  if (status !== "draft") await moveTask(task.id, status);
  await flush();
  return { project, admin, task };
}

/** Sposta l'orologio (solo Date) oltre la durata del blocco. */
function afterTtl(extraMs = 1000) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + AI_RUN_TTL_MS + extraMs);
}

describe("coder in In progress", () => {
  it("ai_start_step porta il task da TODO a In progress; il coder in corso vive li' e chiude in Testing", async () => {
    const { task } = await setup(["coder"], "todo");
    const started = await startAiStep(task.id, MCP);
    expect(started.status).toBe("in_progress");
    expect(aiRunningStep(started)).toBe("coder");
    // Il task in In progress non e' in coda e non si puo' prendere di nuovo.
    expect(await listAiQueue([task.projectId])).toHaveLength(0);
    await expect(startAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });

    const done = await completeAiStep(task.id, "PR pronta", MCP, coderDone(task.id));
    expect(done.status).toBe("testing");
    expect(done.ai.running).toBeNull();
  });

  it("il passaggio in In progress non avvia nessuna routine", async () => {
    const { task } = await setup(["coder", "reviewer"], "todo");
    await configureRoutines();
    await startAiStep(task.id, MCP);
    await flush();
    expect(fires).toHaveLength(0);
  });

  it("ai_fail del coder: il task resta in In progress, bloccato, e non torna mai in TODO", async () => {
    const { task } = await setup(["coder"], "todo");
    await startAiStep(task.id, MCP);
    const failed = await failAiStep(task.id, "La suite di integrazione fallisce", MCP, { branch: `claude/${task.id}` });
    expect(failed.status).toBe("in_progress");
    expect(failed.ai.blocked).toMatchObject({ step: "coder", cause: "ai_fail", reason: "La suite di integrazione fallisce" });
    expect(failed.ai.failure.reason).toBe("La suite di integrazione fallisce");
    expect(failed.ai.running).toBeNull();
    expect(await listAiQueue([task.projectId])).toHaveLength(0);
  });
});

describe("blocco: ai_fail non sposta il task", () => {
  it("triage resta in Draft, reviewer resta in Testing, con passo, causa, data e sessione", async () => {
    const { project, task } = await setup(["triage"]);
    await configureRoutines();
    expect((await dispatchTask(task.id)).fired).toBe(true);
    await startAiStep(task.id, MCP);
    const t = await failAiStep(task.id, "Descrizione incomprensibile", MCP);
    expect(t.status).toBe("draft");
    expect(t.ai.blocked).toMatchObject({
      step: "triage",
      cause: "ai_fail",
      reason: "Descrizione incomprensibile",
      sessionUrl: "https://claude.ai/code/session_1",
    });
    expect(new Date(t.ai.blocked.at).getTime()).toBeGreaterThan(0);

    const review = await createTask(project.id, { title: "Review" });
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "admin" } });
    await setTaskAi(review.id, { enabled: true, steps: ["reviewer"] }, admin.id);
    await moveTask(review.id, "testing");
    await flush();
    await startAiStep(review.id, MCP);
    const r = await failAiStep(review.id, "PR non accessibile", MCP);
    expect(r.status).toBe("testing");
    expect(r.ai.blocked).toMatchObject({ step: "reviewer", cause: "ai_fail" });
    // Un task bloccato non si prende e non si chiude.
    await expect(startAiStep(review.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(completeAiStep(review.id, "ok", MCP)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(failAiStep(review.id, "ancora", MCP)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("progetto senza repository: coder bloccato con causa no_repo nella sua colonna", async () => {
    const project = await createProject("Senza repo");
    const admin = await createUser({ email: "a@test.it", password: "password123", role: "admin" });
    const task = await createTask(project.id, { title: "A" });
    await configureRoutines();
    await setTaskAi(task.id, { enabled: true, steps: ["coder"] }, admin.id);
    await moveTask(task.id, "todo");
    await flush();
    const t = await getTask(task.id);
    expect(t.status).toBe("todo");
    expect(t.ai.blocked).toMatchObject({ step: "coder", cause: "no_repo", reason: NO_REPO_FAIL_REASON });
  });
});

describe("rifiuti del reviewer", () => {
  it("ai primi due rifiuti torna in TODO; al terzo resta in Testing bloccato con causa max_rejects", async () => {
    const { admin, task } = await setup(["coder", "reviewer"], "todo");
    for (let round = 1; round <= 3; round++) {
      await startAiStep(task.id, MCP);
      await completeAiStep(task.id, `PR v${round}`, MCP, coderDone(task.id, round));
      await startAiStep(task.id, MCP);
      const t = await rejectAiStep(task.id, `manca il test ${round}`, MCP);
      expect(t.ai.rejectCount).toBe(round);
      if (round < 3) {
        expect(t.status).toBe("todo");
        expect(t.ai.blocked).toBeNull();
      } else {
        expect(t.status).toBe("testing");
        expect(t.ai.blocked).toMatchObject({ step: "reviewer", cause: "max_rejects" });
        expect(t.ai.blocked.reason).toContain(AI_MAX_REJECTS_REASON);
        expect(aiPendingStep(t)).toBeNull();
      }
    }
    const events = await prisma.taskEvent.findMany({ where: { taskId: task.id, type: "ai.failed" } });
    expect(events).toHaveLength(1);
    expect(events[0].recipientId).toBe(admin.id);
  });
});

describe("heartbeat del blocco (ai_heartbeat)", () => {
  it("rinnova il blocco per altri 60 minuti", async () => {
    const { task } = await setup(["triage"]);
    await startAiStep(task.id, MCP);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 50 * 60 * 1000);
    const renewed = await heartbeatAiStep(task.id, MCP);
    expect(renewed.ai.running.step).toBe("triage");
    expect(new Date(renewed.ai.running.startedAt).getTime()).toBe(Date.now());
    // 50 minuti dopo il rinnovo (100 dall'inizio) il passo e' ancora valido.
    vi.setSystemTime(Date.now() + 50 * 60 * 1000);
    expect(await expireStaleAiRuns()).toBe(0);
    const t = await completeAiStep(task.id, "ok", MCP);
    expect(t.status).toBe("todo");
  });

  it("CONFLICT senza passo in corso, con passo scaduto, con task bloccato o spostato", async () => {
    const { admin, task } = await setup(["triage", "coder"]);
    await expect(heartbeatAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });

    await startAiStep(task.id, MCP);
    afterTtl();
    await expect(heartbeatAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await getTask(task.id)).ai.blocked).toMatchObject({ cause: "lock_expired" });
    vi.useRealTimers();

    await setTaskAi(task.id, { enabled: true, steps: ["triage", "coder"] }, admin.id);
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    await expect(heartbeatAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });

    await setTaskAi(task.id, { enabled: true, steps: ["triage", "coder"] }, admin.id);
    await startAiStep(task.id, MCP);
    await moveTask(task.id, "todo", undefined, user(admin.id));
    await expect(heartbeatAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("scadenza del blocco (lock_expired)", () => {
  it("un passo non rinnovato diventa blocco lock_expired: sessione expired, notifica, nessun riavvio", async () => {
    const { admin, task } = await setup(["coder"], "todo");
    await configureRoutines();
    expect((await dispatchTask(task.id)).fired).toBe(true);
    await startAiStep(task.id, MCP);
    expect(await expireStaleAiRuns()).toBe(0);

    afterTtl();
    expect(await expireStaleAiRuns()).toBe(1);
    await flush();
    const t = await getTask(task.id);
    expect(t.status).toBe("in_progress");
    expect(t.ai.running).toBeNull();
    expect(t.ai.blocked).toMatchObject({ step: "coder", cause: "lock_expired", reason: AI_LOCK_EXPIRED_REASON });
    expect(AI_LOCK_EXPIRED_REASON).toBe("Sessione interrotta senza chiusura");
    expect(t.ai.sessions[0]).toMatchObject({ step: "coder", outcome: "expired" });
    expect(t.ai.sessions[0].closedAt).not.toBeNull();

    const events = await prisma.taskEvent.findMany({ where: { taskId: task.id, type: "ai.failed" } });
    expect(events).toHaveLength(1);
    expect(events[0].recipientId).toBe(admin.id);
    expect(JSON.parse(events[0].data).aiStep).toBe("coder");

    // Nessun riavvio: un solo avvio, ne' a tempo ne' con un dispatch.
    expect((await dispatchTask(task.id)).fired).toBe(false);
    expect(fires).toHaveLength(1);
    expect(await expireStaleAiRuns()).toBe(0);
    // L'agente che si sveglia riceve CONFLICT.
    await expect(completeAiStep(task.id, "fatto", MCP, coderDone(task.id))).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("scadenza pigra prima delle letture: coda, get_task e board", async () => {
    const { project, admin, task } = await setup(["triage"]);
    const other = await createTask(project.id, { title: "Altro" });
    await setTaskAi(other.id, { enabled: true, steps: ["triage"] }, admin.id);
    const third = await createTask(project.id, { title: "Terzo" });
    await setTaskAi(third.id, { enabled: true, steps: ["triage"] }, admin.id);
    await startAiStep(task.id, MCP);
    await startAiStep(other.id, MCP);
    await startAiStep(third.id, MCP);
    afterTtl();

    // La coda non ripropone il task scaduto: e' bloccato.
    expect(await listAiQueue([project.id])).toHaveLength(0);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).aiFailCause).toBe("lock_expired");
    expect((await getTask(other.id)).ai.blocked).toMatchObject({ cause: "lock_expired" });
    const board = await getBoard(project.id);
    expect(board.draft.every((t: any) => t.ai.blocked?.cause === "lock_expired")).toBe(true);
  });
});

describe("spostamento umano durante un passo", () => {
  it("revoca il passo: sessione chiusa, la prossima chiamata dell'agente riceve CONFLICT, il nuovo passo parte", async () => {
    const { admin, task } = await setup(["coder", "reviewer"], "todo");
    await configureRoutines();
    expect((await dispatchTask(task.id)).fired).toBe(true);
    await startAiStep(task.id, MCP);
    fires = [];

    const moved = await moveTask(task.id, "testing", undefined, user(admin.id));
    expect(moved.status).toBe("testing");
    expect(moved.ai.running).toBeNull();
    await flush();
    // Il reviewer parte per la nuova colonna.
    expect(fires.map((f) => payload(f).json.step)).toEqual(["REVIEWER"]);
    const sessions = (await getTask(task.id)).ai.sessions;
    expect(sessions.map((s: any) => [s.step, s.outcome])).toEqual([
      ["reviewer", null],
      ["coder", "cancelled"],
    ]);

    // Il vecchio coder si sveglia: tutte le sue chiamate sono CONFLICT.
    await expect(heartbeatAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(completeAiStep(task.id, "fatto", MCP, coderDone(task.id))).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(failAiStep(task.id, "interrotto", MCP)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await getTask(task.id)).ai.blocked).toBeNull();

    // Il nuovo agente prende il passo e lo chiude normalmente.
    await startAiStep(task.id, MCP);
    expect((await completeAiStep(task.id, "ok", MCP)).status).toBe("done");
  });

  it("azzera il blocco; verso TODO azzera anche i rifiuti", async () => {
    const { admin, task } = await setup(["coder", "reviewer"], "todo");
    for (let round = 1; round <= 3; round++) {
      await completeAiStep(task.id, `PR v${round}`, MCP, coderDone(task.id, round));
      await rejectAiStep(task.id, `no ${round}`, MCP);
    }
    let t = await getTask(task.id);
    expect(t.ai.blocked.cause).toBe("max_rejects");

    t = await moveTask(task.id, "todo", undefined, user(admin.id));
    expect(t.ai.blocked).toBeNull();
    expect(t.ai.failure).toBeNull();
    expect(t.ai.rejectCount).toBe(0);
    expect(aiPendingStep(t)).toBe("coder");

    // Verso un'altra colonna i rifiuti restano.
    await completeAiStep(task.id, "PR v4", MCP, coderDone(task.id, 4));
    await rejectAiStep(task.id, "no 4", MCP);
    t = await moveTask(task.id, "in_progress", undefined, user(admin.id));
    expect(t.ai.rejectCount).toBe(1);
  });

  it("uno spostamento di un agente non revoca e non sblocca", async () => {
    const { task } = await setup(["triage"]);
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    await moveTask(task.id, "todo", undefined, MCP);
    expect((await getTask(task.id)).ai.blocked).not.toBeNull();
  });
});

describe("Rilancia (retryAiTask)", () => {
  it("coder bloccato in In progress: riavvia lo stesso passo con resume e la nota del rilancio, senza toccare la nota dell'admin", async () => {
    const { admin, task } = await setup(["coder", "reviewer"], "todo");
    await setTaskAi(task.id, { enabled: true, steps: ["coder", "reviewer"], note: "Nota admin" }, admin.id);
    await configureRoutines();
    await flush();
    fires = [];
    await prisma.aiSession.deleteMany();
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "test rossi", MCP, { branch: `claude/${task.id}` });

    const res = await retryAiTask(task.id, { note: "Usa il mock del DB" });
    expect(res).toMatchObject({ fired: true, step: "coder" });
    await flush();
    expect(fires).toHaveLength(1);
    expect(fires[0].url).toContain(ROUTINES.coder);
    expect(payload(fires[0])).toMatchObject({
      header: "My Planner: coder.",
      json: { step: "CODER", resume: true, note: "Usa il mock del DB", attempt: 1, branch: `claude/${task.id}` },
    });

    let t = await getTask(task.id);
    expect(t.status).toBe("in_progress");
    expect(t.ai.blocked).toBeNull();
    expect(t.ai.note).toBe("Nota admin");
    expect(t.ai.sessions[0]).toMatchObject({ step: "coder", outcome: null });

    // L'agente rilanciato riprende il passo in In progress e chiude in Testing.
    t = await startAiStep(task.id, MCP);
    expect(t.status).toBe("in_progress");
    expect(aiRunningStep(t)).toBe("coder");
    t = await completeAiStep(task.id, "fatto", MCP, coderDone(task.id));
    expect(t.status).toBe("testing");
  });

  it("senza nota usa la nota dell'admin; triage rilanciato in Draft", async () => {
    const { admin, task } = await setup(["triage"]);
    await setTaskAi(task.id, { enabled: true, steps: ["triage"], note: "Nota admin" }, admin.id);
    await configureRoutines();
    await flush();
    fires = [];
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    expect((await retryAiTask(task.id, {})).fired).toBe(true);
    expect(payload(fires[0]).json).toMatchObject({ step: "TRIAGE", resume: true, note: "Nota admin" });
    expect((await getTask(task.id)).status).toBe("draft");
  });

  it("max_rejects: riavvia il reviewer con attempt invariato", async () => {
    const { task } = await setup(["coder", "reviewer"], "todo");
    for (let round = 1; round <= 3; round++) {
      await completeAiStep(task.id, `PR v${round}`, MCP, coderDone(task.id, round));
      await rejectAiStep(task.id, `no ${round}`, MCP);
    }
    await configureRoutines();
    fires = [];
    const res = await retryAiTask(task.id, {});
    expect(res).toMatchObject({ fired: true, step: "reviewer" });
    expect(payload(fires[0]).json).toMatchObject({ step: "REVIEWER", resume: true, attempt: 4 });
    const t = await getTask(task.id);
    expect(t.status).toBe("testing");
    expect(t.ai.blocked).toBeNull();
    expect(t.ai.rejectCount).toBe(3);
  });

  it("lock_expired: rilancia lo stesso passo", async () => {
    const { task } = await setup(["triage"]);
    await startAiStep(task.id, MCP);
    afterTtl();
    await expireStaleAiRuns();
    vi.useRealTimers();
    await configureRoutines();
    fires = [];
    expect((await retryAiTask(task.id, { note: "riprova" })).step).toBe("triage");
    expect(payload(fires[0]).json).toMatchObject({ resume: true, note: "riprova" });
  });

  it("task non bloccato, routine non configurata o nota troppo lunga: VALIDATION_ERROR e il blocco resta", async () => {
    const { task } = await setup(["triage"]);
    await expect(retryAiTask(task.id, {})).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    await expect(retryAiTask(task.id, {})).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("non configurata") });
    expect((await getTask(task.id)).ai.blocked).not.toBeNull();

    await configureRoutines();
    await expect(retryAiTask(task.id, { note: "x".repeat(5000) })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fires).toHaveLength(0);
    expect((await getTask(task.id)).ai.blocked).not.toBeNull();
    await expect(retryAiTask("nope", {})).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("avvio fallito (HTTP): il blocco resta e il motivo torna nel risultato", async () => {
    const { task } = await setup(["triage"]);
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    await configureRoutines();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const res = await retryAiTask(task.id, {});
    expect(res.fired).toBe(false);
    expect(res.reason).toContain("HTTP 500");
    expect((await getTask(task.id)).ai.blocked).not.toBeNull();
  });
});

describe("Prendo io (takeOverAiTask)", () => {
  it("azzera il blocco, toglie il passo bloccato dal task, assegna all'utente; il task resta dov'e'", async () => {
    const { admin, task } = await setup(["coder", "reviewer"], "todo");
    await configureRoutines();
    await flush();
    fires = [];
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "non ci riesco", MCP);

    const t = await takeOverAiTask(task.id, admin.id, user(admin.id));
    expect(t.status).toBe("in_progress");
    expect(t.ai.blocked).toBeNull();
    expect(t.ai.steps).toEqual(["reviewer"]);
    expect(t.ai.enabled).toBe(true);
    expect(t.assigneeId).toBe(admin.id);
    await flush();
    expect(fires).toHaveLength(0);

    // Poi l'umano sposta in Testing: parte il reviewer.
    await moveTask(task.id, "testing", undefined, user(admin.id));
    await flush();
    expect(fires.map((f) => payload(f).json.step)).toEqual(["REVIEWER"]);
  });

  it("se il passo bloccato era l'unico, la gestione AI si spegne; task non bloccato: VALIDATION_ERROR", async () => {
    const { admin, task } = await setup(["triage"]);
    await expect(takeOverAiTask(task.id, admin.id, user(admin.id))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    const t = await takeOverAiTask(task.id, admin.id, user(admin.id));
    expect(t.status).toBe("draft");
    expect(t.ai.enabled).toBe(false);
    expect(t.ai.blocked).toBeNull();
    expect(t.assigneeId).toBe(admin.id);
  });

  it("max_rejects: toglie il reviewer", async () => {
    const { admin, task } = await setup(["coder", "reviewer"], "todo");
    for (let round = 1; round <= 3; round++) {
      await completeAiStep(task.id, `PR v${round}`, MCP, coderDone(task.id, round));
      await rejectAiStep(task.id, `no ${round}`, MCP);
    }
    const t = await takeOverAiTask(task.id, admin.id, user(admin.id));
    expect(t.status).toBe("testing");
    expect(t.ai.steps).toEqual(["coder"]);
  });
});

describe("tool MCP ai_heartbeat", () => {
  it("rinnova il blocco del passo in corso; CONFLICT senza passo in corso", async () => {
    const { admin, task } = await setup(["triage"]);
    const server = createGlobalMcpServer(admin.id);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([client.connect(ct), server.connect(st)]);

    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("ai_heartbeat");

    const none = await client.callTool({ name: "ai_heartbeat", arguments: { taskId: task.id } });
    expect(none.isError).toBe(true);
    expect(JSON.parse((none.content as any)[0].text).error.code).toBe("CONFLICT");

    await client.callTool({ name: "ai_start_step", arguments: { taskId: task.id } });
    const ok = await client.callTool({ name: "ai_heartbeat", arguments: { taskId: task.id } });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse((ok.content as any)[0].text).ai.running.step).toBe("triage");
  });

  it("get_task espone ai.blocked", async () => {
    const { admin, task } = await setup(["triage"]);
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "boh", MCP);
    const server = createGlobalMcpServer(admin.id);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([client.connect(ct), server.connect(st)]);
    const res = await client.callTool({ name: "get_task", arguments: { taskId: task.id } });
    expect(JSON.parse((res.content as any)[0].text).ai.blocked).toMatchObject({ step: "triage", cause: "ai_fail", reason: "boh" });
  });
});

describe("istruzioni work_ai_queue (lotto B)", () => {
  it("heartbeat, coder in In progress senza ritorno in TODO, ai_fail che lascia il task bloccato dov'e'", async () => {
    const { aiWorkerInstructions } = await import("./aiInstructions.js");
    const text = aiWorkerInstructions();
    expect(text).toContain("ai_heartbeat");
    expect(text).toMatch(/almeno ogni 20 minuti/);
    expect(text).toMatch(/In progress/);
    expect(text).toMatch(/non torna mai in TODO/);
    expect(text).toMatch(/ai_fail[^.]*bloccato/);
    expect(text).toMatch(/resume/);
  });
});
