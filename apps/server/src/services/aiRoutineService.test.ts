import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner } from "../lib/email/provider.js";
import {
  addDependency,
  archiveProject,
  createProject,
  createTask,
  getTask,
  listProjects,
  moveTask,
  setTaskAi,
  updateProject,
} from "./taskService.js";
import { createUser, listProjectsForUser, getAuthUser } from "./userService.js";
import { completeAiStep, failAiStep, rejectAiStep, startAiStep } from "./aiService.js";
import {
  clearRoutineConfig,
  dispatchTask,
  getRoutineConfig,
  listRoutineConfigs,
  NO_REPO_FAIL_REASON,
  setRoutineConfig,
  startInteractiveSession,
} from "./aiRoutineService.js";
import { ROUTINE_PROMPTS } from "./routinePrompts.js";

/** Routine AI globali (una per passo): configurazione, un avvio per task, storico sessioni (fetch simulato). */

const TOKEN = "sk-ant-oat01-test-token-0123456789";
const ROUTINES = {
  triage: "trig_01TRIAGEAAAA",
  coder: "trig_01CODERBBBBB",
  reviewer: "trig_01REVIEWCCC",
  interactive: "trig_01INTERACTDD",
} as const;
const MCP = { type: "mcp" } as const;

let fires: { url: string; headers: Record<string, string>; body: any }[] = [];
let nextStatus = 200;
/** Prefisso dell'id nella risposta fire: le routine reali rispondono con `cse_`. */
let sessionPrefix = "session_";
let pending: Promise<unknown>[] = [];

/** Attende gli avvii in background gia' partiti. */
async function flush() {
  while (pending.length) {
    const batch = pending;
    pending = [];
    await Promise.all(batch);
  }
}

beforeEach(() => {
  fires = [];
  nextStatus = 200;
  sessionPrefix = "session_";
  pending = [];
  setBackgroundRunner((task) => {
    pending.push(task);
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    fires.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    if (nextStatus !== 200) {
      return new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }), {
        status: nextStatus,
        headers: { "retry-after": "120" },
      });
    }
    return Response.json({
      type: "routine_fire",
      claude_code_session_id: `session_${fires.length}`,
      claude_code_session_url: `https://claude.ai/code/${sessionPrefix}${fires.length}`,
    });
  });
});

afterEach(async () => {
  await flush();
  vi.unstubAllGlobals();
});

/** Testo dell'avvio -> prima riga e JSON. */
function parsePayload(text: string): { header: string; json: any } {
  const [header, ...rest] = text.split("\n");
  return { header, json: JSON.parse(rest.join("\n")) };
}

async function configureAll(steps: (keyof typeof ROUTINES)[] = ["triage", "coder", "reviewer", "interactive"]) {
  for (const step of steps) await setRoutineConfig(step, { routineId: ROUTINES[step], token: TOKEN });
}

async function setup(steps: ("triage" | "coder" | "reviewer")[] = ["triage", "coder", "reviewer"]) {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const admin = await createUser({ email: "admin@test.it", password: "password123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  // Gestione AI attivata prima di configurare le routine: nessun avvio.
  await setTaskAi(task.id, { enabled: true, steps }, admin.id);
  await flush();
  return { project, admin, task };
}

const user = (id: string) => ({ type: "user" as const, id });
const coderDone = (taskId: string) => ({ branch: `claude/${taskId}`, prUrl: "https://github.com/gyuco/clinica/pull/12" });

describe("configurazione globale delle routine", () => {
  it("elenca i 4 passi in ordine, non configurati, ognuno con il suo prompt fisso", async () => {
    const list = await listRoutineConfigs();
    expect(list.map((c) => c.step)).toEqual(["triage", "coder", "reviewer", "interactive"]);
    for (const c of list) {
      expect(c).toMatchObject({ configured: false, routineId: null, lastFiredAt: null, lastError: null, lastSessionUrl: null });
      expect(c.prompt).toBe(ROUTINE_PROMPTS[c.step]);
    }
  });

  it("salva id e token cifrato; il token non esce mai; cambio del solo id; rimozione", async () => {
    await expect(setRoutineConfig("coder", { routineId: "abc", token: TOKEN })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(setRoutineConfig("coder", { routineId: ROUTINES.coder })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(setRoutineConfig("coder", { routineId: ROUTINES.coder, token: "corto" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(setRoutineConfig("deploy" as any, { routineId: ROUTINES.coder, token: TOKEN })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const cfg = await setRoutineConfig("coder", { routineId: ROUTINES.coder, token: TOKEN });
    expect(cfg).toMatchObject({ step: "coder", configured: true, routineId: ROUTINES.coder, lastError: null });
    expect(JSON.stringify(await listRoutineConfigs())).not.toContain(TOKEN);
    const row = await prisma.aiRoutine.findUniqueOrThrow({ where: { step: "coder" } });
    expect(row.tokenEncrypted.startsWith("v1:")).toBe(true);
    expect(row.tokenEncrypted).not.toContain(TOKEN);

    // Gli altri passi restano non configurati.
    expect((await getRoutineConfig("triage")).configured).toBe(false);

    // Cambio solo dell'id: il token resta.
    expect(await setRoutineConfig("coder", { routineId: "trig_02ZZZZZZZZZZ" })).toMatchObject({
      configured: true,
      routineId: "trig_02ZZZZZZZZZZ",
    });
    expect((await prisma.aiRoutine.findUniqueOrThrow({ where: { step: "coder" } })).tokenEncrypted).toBe(row.tokenEncrypted);

    expect(await clearRoutineConfig("coder")).toMatchObject({ configured: false, routineId: null });
    expect(await prisma.aiRoutine.count()).toBe(0);
  });

  it("accetta il Fire URL completo e ne estrae l'id", async () => {
    const cfg = await setRoutineConfig("reviewer", {
      routineId: ` https://api.anthropic.com/v1/claude_code/routines/${ROUTINES.reviewer}/fire `,
      token: TOKEN,
    });
    expect(cfg.routineId).toBe(ROUTINES.reviewer);
    await expect(
      setRoutineConfig("reviewer", { routineId: "https://evil.example/v1/claude_code/routines/trig_01ABCDEFGHJK/fire", token: TOKEN }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("i progetti non hanno piu' una routine: il repository si toglie liberamente e nessun campo routine nelle API", async () => {
    const { project, admin } = await setup();
    await configureAll();
    expect((await updateProject(project.id, { repoUrl: null })).repoUrl).toBeNull();
    const listed = await listProjectsForUser((await getAuthUser(admin.id))!);
    expect(listed[0]).not.toHaveProperty("aiRoutineConfigured");
    expect(JSON.stringify(await listProjects())).not.toContain("aiRoutine");
  });
});

describe("avvio di un task (dispatchTask)", () => {
  it("un avvio verso la routine del passo con header e payload attesi; sessione registrata e normalizzata", async () => {
    const { project, admin, task } = await setup();
    await configureAll();
    await setTaskAi(task.id, { enabled: true, steps: ["triage", "coder", "reviewer"], note: "Usa la libreria X" }, admin.id);
    await flush();
    fires = [];
    await prisma.aiSession.deleteMany();
    sessionPrefix = "cse_";

    const res = await dispatchTask(task.id);
    expect(res).toMatchObject({ fired: true, taskId: task.id, step: "triage", sessionUrl: "https://claude.ai/code/session_1", reason: null });
    expect(fires).toHaveLength(1);
    expect(fires[0].url).toBe(`https://api.anthropic.com/v1/claude_code/routines/${ROUTINES.triage}/fire`);
    expect(fires[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(fires[0].headers["anthropic-version"]).toBe("2023-06-01");
    expect(fires[0].headers["anthropic-beta"]).toBe("experimental-cc-routine-2026-04-01");

    const { header, json } = parsePayload(fires[0].body.text);
    expect(header).toBe("My Planner: triage.");
    expect(json).toEqual({
      projectId: project.id,
      projectName: "Clinica",
      taskId: task.id,
      step: "TRIAGE",
      attempt: 1,
      resume: false,
      note: "Usa la libreria X",
      branch: null,
      prUrl: null,
      pipeline: { triage: "auto", coder: "auto", reviewer: "auto" },
      prFromAiCoder: false,
      repos: [{ repo: "gyuco/clinica", url: "https://github.com/gyuco/clinica", baseBranch: "develop", primary: true }],
    });

    const sessions = await prisma.aiSession.findMany({ where: { taskId: task.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ projectId: project.id, step: "triage", sessionUrl: "https://claude.ai/code/session_1", outcome: null });
    expect((await getTask(task.id)).ai.sessions).toEqual([
      { step: "triage", sessionUrl: "https://claude.ai/code/session_1", firedAt: expect.any(String), outcome: null, closedAt: null },
    ]);
    const cfg = await getRoutineConfig("triage");
    expect(cfg.lastSessionUrl).toBe("https://claude.ai/code/session_1");
    expect(cfg.lastFiredAt).not.toBeNull();
  });

  it("niente secondo avvio con una sessione aperta per lo stesso passo; force riavvia", async () => {
    const { task } = await setup(["triage"]);
    await configureAll();
    expect((await dispatchTask(task.id)).fired).toBe(true);
    const again = await dispatchTask(task.id);
    expect(again.fired).toBe(false);
    expect(again.reason).toMatch(/sessione .*aperta/i);
    expect(fires).toHaveLength(1);
    expect((await dispatchTask(task.id, { force: true })).fired).toBe(true);
    expect(fires).toHaveLength(2);
    expect(await prisma.aiSession.count({ where: { taskId: task.id } })).toBe(2);
  });

  it("routine del passo non configurata: nessun avvio, nessun errore, il motivo nel risultato", async () => {
    const { task } = await setup();
    await configureAll(["coder", "reviewer"]);
    const res = await dispatchTask(task.id, { force: true });
    expect(res).toMatchObject({ fired: false, step: "triage" });
    expect(res.reason).toMatch(/non configurata/);
    expect(fires).toHaveLength(0);
    expect((await getTask(task.id)).ai.failure).toBeNull();
  });

  it("non avvia task non AI, fermati, in corso, senza passo nella colonna, coder bloccati o progetti archiviati", async () => {
    const { project, admin, task } = await setup(["triage", "coder"]);
    const other = await createTask(project.id, { title: "Archiviato" });
    await setTaskAi(other.id, { enabled: true, steps: ["triage"] }, admin.id);
    const plain = await createTask(project.id, { title: "Manuale" });
    await flush();
    await configureAll();

    expect((await dispatchTask(plain.id, { force: true })).reason).toMatch(/non e' gestito da AI/);

    await startAiStep(task.id, MCP);
    expect((await dispatchTask(task.id, { force: true })).reason).toMatch(/in corso/);

    await failAiStep(task.id, "boh", MCP);
    expect((await dispatchTask(task.id, { force: true })).reason).toMatch(/fermato/);

    await moveTask(task.id, "in_progress", undefined, user(admin.id));
    await flush();
    expect((await dispatchTask(task.id, { force: true })).reason).toMatch(/Nessun passo/);

    const blocker = await createTask(project.id, { title: "Prima questo" });
    await addDependency(task.id, blocker.id);
    await moveTask(task.id, "todo", undefined, user(admin.id));
    await flush();
    expect((await dispatchTask(task.id, { force: true })).reason).toMatch(/bloccato da 1/);

    await archiveProject(project.id);
    await flush();
    expect((await dispatchTask(other.id, { force: true })).reason).toMatch(/archiviato/);
    expect(fires).toHaveLength(0);
  });

  it("errore HTTP (429): ultimo errore della routine, nessuna sessione registrata", async () => {
    const { task } = await setup(["triage"]);
    await configureAll();
    nextStatus = 429;
    const res = await dispatchTask(task.id);
    expect(res).toMatchObject({ fired: false, reason: "Limite di avvii raggiunto, riprova tra 120s" });
    expect((await getRoutineConfig("triage")).lastError).toBe(res.reason);
    expect(await prisma.aiSession.count()).toBe(0);
  });

  it("coder e reviewer senza repository: nessun avvio e passo fermato; il triage parte con repos vuoto", async () => {
    const project = await createProject("Senza repo");
    const admin = await createUser({ email: "admin@test.it", password: "password123", role: "admin" });
    const a = await createTask(project.id, { title: "A" });
    const b = await createTask(project.id, { title: "B" });
    await configureAll();
    await setTaskAi(a.id, { enabled: true, steps: ["triage"] }, admin.id);
    await setTaskAi(b.id, { enabled: true, steps: ["coder"] }, admin.id);
    await flush();
    await moveTask(b.id, "todo");
    await flush();

    const triage = fires.find((f) => parsePayload(f.body.text).json.taskId === a.id);
    expect(parsePayload(triage!.body.text).json.repos).toEqual([]);
    expect(fires.some((f) => parsePayload(f.body.text).json.taskId === b.id)).toBe(false);

    const stopped = await getTask(b.id);
    expect(stopped.status).toBe("todo");
    expect(stopped.ai.failure.reason).toBe(NO_REPO_FAIL_REASON);
    expect(NO_REPO_FAIL_REASON).toBe("Il progetto non ha un repository GitHub: impostalo nelle impostazioni del progetto");
  });
});

describe("avvio automatico sugli eventi (un task alla volta, anche dagli agenti)", () => {
  it("triage -> coder -> reviewer: ogni chiusura avvia il passo successivo con branch e PR; sessioni chiuse con l'esito", async () => {
    const { project, admin, task } = await setup();
    await configureAll();
    const other = await createTask(project.id, { title: "Altro" });
    await setTaskAi(other.id, { enabled: true, steps: ["triage"] }, admin.id);
    await flush();
    fires = [];
    await prisma.aiSession.deleteMany();

    // Un admin salva la gestione AI del task: parte solo quel task.
    await setTaskAi(task.id, { enabled: true, steps: ["triage", "coder", "reviewer"], notify: "each" }, admin.id, user(admin.id));
    await flush();
    expect(fires).toHaveLength(1);
    expect(parsePayload(fires[0].body.text).json).toMatchObject({ taskId: task.id, step: "TRIAGE" });

    // L'agente chiude il triage: il task va in TODO e parte il coder.
    await startAiStep(task.id, MCP);
    await completeAiStep(task.id, "analisi", MCP);
    await flush();
    expect(fires).toHaveLength(2);
    expect(fires[1].url).toContain(ROUTINES.coder);
    expect(parsePayload(fires[1].body.text).header).toBe("My Planner: coder.");

    // Il coder chiude con branch e PR: parte il reviewer con branch e PR nel payload.
    await completeAiStep(task.id, "fatto", MCP, coderDone(task.id));
    await flush();
    expect(fires).toHaveLength(3);
    expect(parsePayload(fires[2].body.text)).toMatchObject({
      header: "My Planner: reviewer.",
      json: { step: "REVIEWER", attempt: 1, branch: `claude/${task.id}`, prUrl: "https://github.com/gyuco/clinica/pull/12" },
    });

    // Il reviewer rimanda: TODO, coder al giro 2.
    await rejectAiStep(task.id, "manca un test", MCP);
    await flush();
    expect(fires).toHaveLength(4);
    expect(parsePayload(fires[3].body.text).json).toMatchObject({ step: "CODER", attempt: 2 });

    await completeAiStep(task.id, "fatto 2", MCP, coderDone(task.id));
    await flush();
    await completeAiStep(task.id, "ok", MCP);
    await flush();
    // Done: nessun passo, nessun avvio oltre al reviewer del giro 2.
    expect(fires).toHaveLength(5);
    expect((await getTask(task.id)).status).toBe("done");

    const sessions = (await getTask(task.id)).ai.sessions;
    expect(sessions.map((s: any) => [s.step, s.outcome])).toEqual([
      ["reviewer", "completed"],
      ["coder", "completed"],
      ["reviewer", "rejected"],
      ["coder", "completed"],
      ["triage", "completed"],
    ]);
    expect(sessions.every((s: any) => s.closedAt)).toBe(true);
  });

  it("ai_fail chiude la sessione aperta con esito failed", async () => {
    const { task } = await setup(["triage"]);
    await configureAll();
    expect((await dispatchTask(task.id)).fired).toBe(true);
    await failAiStep(task.id, "non chiaro", MCP);
    const [session] = (await getTask(task.id)).ai.sessions;
    expect(session).toMatchObject({ step: "triage", outcome: "failed" });
    expect(session.closedAt).not.toBeNull();
  });

  it("nessuna routine configurata: nessuna chiamata", async () => {
    const { admin, task } = await setup(["triage"]);
    await setTaskAi(task.id, { enabled: true, steps: ["triage"], notify: "each" }, admin.id, user(admin.id));
    await flush();
    expect(fires).toHaveLength(0);
  });
});

describe("sessione interattiva (routine globale interactive)", () => {
  it("non configurata: VALIDATION_ERROR con il rimando alle impostazioni e nessuna chiamata", async () => {
    const { project } = await setup();
    await configureAll(["triage", "coder", "reviewer"]);
    await expect(startInteractiveSession(project.id, { message: "Ciao" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Routine Sessione interattiva non configurata: configurala in Impostazioni > Routine AI",
    });
    expect(fires).toHaveLength(0);
  });

  it("senza task: payload con marker e JSON, link della sessione, nessuno storico", async () => {
    const { project } = await setup();
    await configureAll(["interactive"]);
    const res = await startInteractiveSession(project.id, { message: "  Aggiorna il README  " });
    expect(res).toEqual({ sessionUrl: "https://claude.ai/code/session_1" });
    expect(fires).toHaveLength(1);
    expect(fires[0].url).toBe(`https://api.anthropic.com/v1/claude_code/routines/${ROUTINES.interactive}/fire`);
    const { header, json } = parsePayload(fires[0].body.text);
    expect(header).toBe("My Planner: sessione interattiva.");
    expect(json).toEqual({
      projectId: project.id,
      projectName: "Clinica",
      taskId: null,
      note: null,
      branch: null,
      prUrl: null,
      repos: [{ repo: "gyuco/clinica", url: "https://github.com/gyuco/clinica", baseBranch: "develop", primary: true }],
      request: "Aggiorna il README",
    });
    expect(await prisma.aiSession.count()).toBe(0);
    expect((await getRoutineConfig("interactive")).lastSessionUrl).toBe("https://claude.ai/code/session_1");
  });

  it("con task: nota, branch e PR nel payload; sessione nello storico gia' chiusa; non blocca l'avvio del passo", async () => {
    const { project, admin, task } = await setup(["triage"]);
    await setTaskAi(task.id, { enabled: true, steps: ["triage"], note: "Attenzione ai permessi" }, admin.id);
    await prisma.task.update({
      where: { id: task.id },
      data: { aiBranch: `claude/${task.id}`, aiPrUrl: "https://github.com/gyuco/clinica/pull/3" },
    });
    await flush();
    await configureAll();

    const res = await startInteractiveSession(project.id, { message: "Spiegami il bug", taskId: task.id });
    expect(res.sessionUrl).toBe("https://claude.ai/code/session_1");
    expect(parsePayload(fires[0].body.text).json).toMatchObject({
      taskId: task.id,
      note: "Attenzione ai permessi",
      branch: `claude/${task.id}`,
      prUrl: "https://github.com/gyuco/clinica/pull/3",
      request: "Spiegami il bug",
    });
    const [session] = (await getTask(task.id)).ai.sessions;
    expect(session).toMatchObject({ step: "interactive", outcome: "interactive", sessionUrl: "https://claude.ai/code/session_1" });
    expect(session.closedAt).not.toBeNull();

    expect((await dispatchTask(task.id)).fired).toBe(true);
  });

  it("task di un altro progetto o inesistente: NOT_FOUND senza chiamate", async () => {
    const { project } = await setup();
    await configureAll();
    const other = await createProject("Altro");
    const foreign = await createTask(other.id, { title: "X" });
    await expect(startInteractiveSession(project.id, { message: "Ciao", taskId: foreign.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(startInteractiveSession(project.id, { message: "Ciao", taskId: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fires).toHaveLength(0);
  });

  it("errore HTTP della routine (429): eccezione con il motivo, salvato come ultimo errore", async () => {
    const { project } = await setup();
    await configureAll(["interactive"]);
    nextStatus = 429;
    await expect(startInteractiveSession(project.id, { message: "Ciao" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Limite di avvii raggiunto, riprova tra 120s",
    });
    expect((await getRoutineConfig("interactive")).lastError).toBe("Limite di avvii raggiunto, riprova tra 120s");
  });
});
