import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_PRESET_PIPELINES, aiPipelineFromSteps, aiPresetOf } from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner } from "../lib/email/provider.js";
import { createProject, createTask, getTask, moveTask, setTaskAi, updateProject } from "./taskService.js";
import { createUser } from "./userService.js";
import { answerAiQuestions, askAiQuestions, completeAiStep, failAiStep, listAiQueue, startAiStep, takeOverAiTask } from "./aiService.js";
import { dispatchTask, setRoutineConfig, startInteractiveSession } from "./aiRoutineService.js";
import { taskAiInputSchema, projectUpdateInputSchema } from "../lib/validation.js";

/**
 * Lotto D: modalita' dei passi (auto | manual | off), preset, preset
 * predefinito del progetto, regola di avvio, pipeline nel payload, piu'
 * repository per progetto, PR del coder AI.
 */

const MCP = { type: "mcp" } as const;
const TOKEN = "sk-ant-oat01-test-token-0123456789";
const ROUTINES = {
  triage: "trig_01TRIAGEAAAA",
  coder: "trig_01CODERBBBBB",
  reviewer: "trig_01REVIEWCCC",
  interactive: "trig_01INTERACTDD",
} as const;
const user = (id: string) => ({ type: "user" as const, id });

let fires: { url: string; body: any }[] = [];
let pending: Promise<unknown>[] = [];

async function flush() {
  while (pending.length) {
    const batch = pending;
    pending = [];
    await Promise.all(batch);
  }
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
  vi.unstubAllGlobals();
});

function payload(fire: { body: any }) {
  const [header, ...rest] = String(fire.body.text).split("\n");
  return { header, json: JSON.parse(rest.join("\n")) };
}

async function configureRoutines() {
  for (const step of ["triage", "coder", "reviewer", "interactive"] as const) {
    await setRoutineConfig(step, { routineId: ROUTINES[step], token: TOKEN });
  }
}

async function setup() {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const admin = await createUser({ email: "admin@test.it", password: "password123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  return { project, admin, task };
}

describe("preset e modalita' (core)", () => {
  it("6 preset con le modalita' della specifica; preset riconosciuto da una pipeline", () => {
    expect(AI_PRESET_PIPELINES).toEqual({
      full: { triage: "auto", coder: "auto", reviewer: "auto" },
      full_approval: { triage: "auto", coder: "manual", reviewer: "auto" },
      triage_only: { triage: "auto", coder: "off", reviewer: "off" },
      coder_only: { triage: "off", coder: "auto", reviewer: "off" },
      reviewer_only: { triage: "off", coder: "off", reviewer: "auto" },
      triage_review: { triage: "auto", coder: "off", reviewer: "auto" },
    });
    expect(aiPresetOf({ triage: "auto", coder: "manual", reviewer: "auto" })).toBe("full_approval");
    expect(aiPresetOf({ triage: "manual", coder: "manual", reviewer: "auto" })).toBeNull();
  });

  it("passi legacy -> modalita': presenti auto (o la modalita' gia' scelta), assenti off", () => {
    expect(aiPipelineFromSteps(["triage", "reviewer"])).toEqual({ triage: "auto", coder: "off", reviewer: "auto" });
    expect(aiPipelineFromSteps(["coder", "reviewer"], { triage: "auto", coder: "manual", reviewer: "auto" })).toEqual({
      triage: "off",
      coder: "manual",
      reviewer: "auto",
    });
  });
});

describe("gestione AI del task con le modalita'", () => {
  it("salva la pipeline; steps = passi non off; ai.pipeline esposto", async () => {
    const { admin, task } = await setup();
    const t = await setTaskAi(task.id, { enabled: true, pipeline: { triage: "auto", coder: "manual", reviewer: "off" } }, admin.id);
    expect(t.ai.pipeline).toEqual({ triage: "auto", coder: "manual", reviewer: "off" });
    expect(t.ai.steps).toEqual(["triage", "coder"]);
    expect((await getTask(task.id)).ai.pipeline).toEqual({ triage: "auto", coder: "manual", reviewer: "off" });
  });

  it("input con steps (legacy): presenti auto, assenti off; una modalita' manual gia' scelta resta", async () => {
    const { admin, task } = await setup();
    await setTaskAi(task.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.full_approval }, admin.id);
    const t = await setTaskAi(task.id, { enabled: true, steps: ["coder", "reviewer"] }, admin.id);
    expect(t.ai.pipeline).toEqual({ triage: "off", coder: "manual", reviewer: "auto" });
  });

  it("tutti off non si puo' attivare (servizio e schema)", async () => {
    const { admin, task } = await setup();
    const off = { triage: "off", coder: "off", reviewer: "off" } as const;
    await expect(setTaskAi(task.id, { enabled: true, pipeline: off }, admin.id)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(taskAiInputSchema.safeParse({ enabled: true, pipeline: off }).success).toBe(false);
    expect(taskAiInputSchema.safeParse({ enabled: true, pipeline: { triage: "sempre", coder: "off", reviewer: "off" } }).success).toBe(false);
    expect(taskAiInputSchema.safeParse({ enabled: true, pipeline: AI_PRESET_PIPELINES.coder_only }).success).toBe(true);
  });

  it("attivazione senza passi ne' pipeline: il task eredita il preset predefinito del progetto", async () => {
    const { project, admin, task } = await setup();
    expect((await updateProject(project.id, { aiPreset: "triage_review" })).aiPreset).toBe("triage_review");
    expect(taskAiInputSchema.safeParse({ enabled: true }).success).toBe(true);
    const t = await setTaskAi(task.id, { enabled: true }, admin.id);
    expect(t.ai.pipeline).toEqual(AI_PRESET_PIPELINES.triage_review);
    expect(t.ai.steps).toEqual(["triage", "reviewer"]);

    // Senza preset scelto vale "Completo fino a Done".
    const other = await createTask(project.id, { title: "Altro" });
    await updateProject(project.id, { aiPreset: null });
    expect((await setTaskAi(other.id, { enabled: true }, admin.id)).ai.pipeline).toEqual(AI_PRESET_PIPELINES.full);
  });

  it("riattivare un task gia' configurato ripropone la sua pipeline, non il preset del progetto", async () => {
    const { project, admin, task } = await setup();
    await setTaskAi(task.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.coder_only }, admin.id);
    await setTaskAi(task.id, { enabled: false }, admin.id);
    await updateProject(project.id, { aiPreset: "full" });
    expect((await setTaskAi(task.id, { enabled: true }, admin.id)).ai.pipeline).toEqual(AI_PRESET_PIPELINES.coder_only);
  });

  it("preset del progetto non valido: VALIDATION_ERROR", async () => {
    const { project } = await setup();
    await expect(updateProject(project.id, { aiPreset: "tutto" as any })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(projectUpdateInputSchema.safeParse({ aiPreset: "tutto" }).success).toBe(false);
    expect(projectUpdateInputSchema.safeParse({ aiPreset: "solo" }).success).toBe(false);
    expect(projectUpdateInputSchema.safeParse({ aiPreset: "coder_only" }).success).toBe(true);
  });
});

describe("regola di avvio: auto parte da solo, manual con Avvia, off mai", () => {
  it("un task che entra nella colonna di un passo manual non avvia nulla; Avvia (manual) lo avvia", async () => {
    const { admin, task } = await setup();
    await configureRoutines();
    await setTaskAi(task.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.full_approval }, admin.id);
    await flush();
    expect(fires.map((f) => payload(f).json.step)).toEqual(["TRIAGE"]);
    fires = [];

    await startAiStep(task.id, MCP);
    await completeAiStep(task.id, "analisi fatta", MCP);
    await flush();
    expect(fires).toHaveLength(0);

    const auto = await dispatchTask(task.id);
    expect(auto).toMatchObject({ fired: false, step: "coder" });
    expect(auto.reason).toMatch(/manuale/);
    expect(fires).toHaveLength(0);

    const manual = await dispatchTask(task.id, { manual: true });
    expect(manual).toMatchObject({ fired: true, step: "coder" });
    expect(payload(fires[0]).json.pipeline).toEqual(AI_PRESET_PIPELINES.full_approval);

    // Avvia di nuovo: la sessione e' gia' aperta (serve force).
    expect(await dispatchTask(task.id, { manual: true })).toMatchObject({ fired: false });
    expect(await dispatchTask(task.id, { force: true })).toMatchObject({ fired: true, step: "coder" });
  });

  it("force ignora la modalita' (gancio per la risposta ad ai_ask che riavvia il triage manual)", async () => {
    const { admin, task } = await setup();
    await configureRoutines();
    await setTaskAi(task.id, { enabled: true, pipeline: { triage: "manual", coder: "auto", reviewer: "auto" } }, admin.id);
    await flush();
    expect(fires).toHaveLength(0);
    expect(await dispatchTask(task.id, { force: true })).toMatchObject({ fired: true, step: "triage" });
  });

  it("un passo off non parte mai, nemmeno con Avvia", async () => {
    const { admin, task } = await setup();
    await configureRoutines();
    await setTaskAi(task.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.coder_only }, admin.id);
    await flush();
    expect(fires).toHaveLength(0);
    expect(await dispatchTask(task.id, { manual: true })).toMatchObject({ fired: false, step: null });

    // In TODO il coder auto parte da solo.
    await moveTask(task.id, "todo", undefined, user(admin.id));
    await flush();
    expect(fires.map((f) => payload(f).json.step)).toEqual(["CODER"]);
  });

  it("la coda AI (list_ai_tasks) non mostra i passi manual non avviati con Avvia", async () => {
    const { project, admin, task } = await setup();
    await setTaskAi(task.id, { enabled: true, pipeline: { triage: "manual", coder: "auto", reviewer: "auto" } }, admin.id);
    expect(await listAiQueue([project.id])).toHaveLength(0);
    await configureRoutines();
    await dispatchTask(task.id, { manual: true });
    expect((await listAiQueue([project.id])).map((i) => i.step)).toEqual(["triage"]);
  });

  it("Prendo io imposta su off il passo bloccato", async () => {
    const { admin, task } = await setup();
    await setTaskAi(task.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.full_approval }, admin.id);
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "vago", MCP);
    const t = await takeOverAiTask(task.id, admin.id, user(admin.id));
    expect(t.ai.pipeline).toEqual({ triage: "off", coder: "manual", reviewer: "auto" });
    expect(t.ai.steps).toEqual(["coder", "reviewer"]);
  });
});

describe("piu' repository per progetto", () => {
  it("il repoUrl esistente diventa il primary; repos e repoUrl restano allineati", async () => {
    const { project } = await setup();
    expect((await getProject(project.id)).repos).toEqual([{ repo: "gyuco/clinica", primary: true }]);

    const updated = await updateProject(project.id, {
      repos: [
        { repo: "gyuco/clinica", primary: false },
        { repo: "https://github.com/gyuco/mia.git", primary: true },
      ],
    });
    expect(updated.repos).toEqual([
      { repo: "gyuco/clinica", primary: false },
      { repo: "gyuco/mia", primary: true },
    ]);
    expect(updated.repoUrl).toBe("https://github.com/gyuco/mia");

    // Cambio del solo repoUrl (API precedente): diventa il primary, gli altri restano.
    const legacy = await updateProject(project.id, { repoUrl: "gyuco/nuovo" });
    expect(legacy.repos).toEqual([
      { repo: "gyuco/nuovo", primary: true },
      { repo: "gyuco/clinica", primary: false },
    ]);
    expect((await updateProject(project.id, { repos: [] })).repoUrl).toBeNull();
    expect((await updateProject(project.id, { repoUrl: "gyuco/clinica" })).repos).toEqual([{ repo: "gyuco/clinica", primary: true }]);
    expect(await updateProject(project.id, { repoUrl: null })).toMatchObject({ repoUrl: null, repos: [] });
  });

  it("esattamente un primary, niente doppioni, repo validi", async () => {
    const { project } = await setup();
    for (const repos of [
      [{ repo: "gyuco/a", primary: false }],
      [
        { repo: "gyuco/a", primary: true },
        { repo: "gyuco/b", primary: true },
      ],
      [
        { repo: "gyuco/a", primary: true },
        { repo: "https://github.com/gyuco/a", primary: false },
      ],
      [{ repo: "non valido", primary: true }],
    ]) {
      await expect(updateProject(project.id, { repos })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect((await getProject(project.id)).repoUrl).toBe("https://github.com/gyuco/clinica");
  });

  it("il payload di un passo include tutti i repo (primary per primo, base develop), pipeline e prFromAiCoder", async () => {
    const { project, admin, task } = await setup();
    await updateProject(project.id, {
      repos: [
        { repo: "gyuco/docs", primary: false },
        { repo: "gyuco/clinica", primary: true },
      ],
    });
    await configureRoutines();
    await setTaskAi(task.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.full }, admin.id);
    await flush();
    const json = payload(fires[0]).json;
    expect(json.pipeline).toEqual(AI_PRESET_PIPELINES.full);
    expect(json.prFromAiCoder).toBe(false);
    expect(json.repos).toEqual([
      { repo: "gyuco/clinica", url: "https://github.com/gyuco/clinica", baseBranch: "develop", primary: true },
      { repo: "gyuco/docs", url: "https://github.com/gyuco/docs", baseBranch: "develop", primary: false },
    ]);

    fires = [];
    await startInteractiveSession(project.id, { message: "ciao" });
    expect(payload(fires[0]).json.repos.map((r: any) => r.repo)).toEqual(["gyuco/clinica", "gyuco/docs"]);
  });
});

describe("PR del coder AI o umana", () => {
  it("prFromAiCoder true solo con branch claude/<taskId> registrato dal coder e coder non off", async () => {
    const { admin, task } = await setup();
    await configureRoutines();
    await setTaskAi(task.id, { enabled: true, pipeline: { triage: "off", coder: "auto", reviewer: "auto" } }, admin.id);
    await moveTask(task.id, "todo", undefined, user(admin.id));
    await flush();
    expect((await getTask(task.id)).ai.prFromAiCoder).toBe(false);
    fires = [];

    await startAiStep(task.id, MCP);
    await completeAiStep(task.id, "fatto", MCP, { branch: `claude/${task.id}`, prUrl: "https://github.com/gyuco/clinica/pull/3" });
    await flush();
    expect((await getTask(task.id)).ai.prFromAiCoder).toBe(true);
    const json = payload(fires[0]).json;
    expect(json.step).toBe("REVIEWER");
    expect(json.prFromAiCoder).toBe(true);

    // PR inserita a mano con il coder off: umana.
    const human = await createTask(task.projectId, { title: "PR umana" });
    await setTaskAi(human.id, { enabled: true, pipeline: AI_PRESET_PIPELINES.reviewer_only }, admin.id);
    await prisma.task.update({ where: { id: human.id }, data: { aiPrUrl: "https://github.com/gyuco/clinica/pull/4" } });
    expect((await getTask(human.id)).ai.prFromAiCoder).toBe(false);
  });
});

describe("risposta alle domande del triage e modalita' (lotti C + D)", () => {
  const ASK = {
    summary: "Dove va il filtro?",
    questions: [
      {
        id: "q1",
        text: "Filtro anche per gli admin?",
        context: "Oggi gli admin vedono tutto.",
        options: [
          { id: "A", label: "Si'", consequence: "Filtro per tutti" },
          { id: "B", label: "No", consequence: "Opzione in piu'" },
        ],
        recommended: "B",
        recommendationReason: "Comportamento attuale",
      },
    ],
  };

  async function waitingTask(pipeline: { triage: "auto" | "manual"; coder: "auto" | "manual" | "off"; reviewer: "auto" | "manual" | "off" }) {
    const ctx = await setup();
    await setTaskAi(ctx.task.id, { enabled: true, pipeline }, ctx.admin.id);
    await configureRoutines();
    await startAiStep(ctx.task.id, MCP);
    await askAiQuestions(ctx.task.id, ASK, MCP);
    await flush();
    fires = [];
    return ctx;
  }

  it("con il triage manual la risposta riavvia comunque il triage (force + resume)", async () => {
    const { admin, task } = await waitingTask({ triage: "manual", coder: "auto", reviewer: "auto" });
    await answerAiQuestions(task.id, [], user(admin.id));
    await flush();
    expect(fires).toHaveLength(1);
    expect(payload(fires[0]).json).toMatchObject({ step: "TRIAGE", resume: true, pipeline: { triage: "manual" } });
    expect((await getTask(task.id)).ai.waiting).toBeNull();
  });

  it("con il triage diventato off la risposta azzera l'attesa ma non avvia nulla", async () => {
    const { admin, task } = await waitingTask({ triage: "auto", coder: "auto", reviewer: "auto" });
    await prisma.task.update({
      where: { id: task.id },
      data: { aiSteps: "coder,reviewer", aiPipeline: JSON.stringify({ triage: "off", coder: "auto", reviewer: "auto" }) },
    });
    await answerAiQuestions(task.id, [], user(admin.id));
    await flush();
    expect(fires).toHaveLength(0);
    const t = await getTask(task.id);
    expect(t.ai.waiting).toBeNull();
    expect(t.status).toBe("draft");
  });

  it("un task in attesa non parte con Avvia (manual) senza la risposta", async () => {
    const { task } = await waitingTask({ triage: "manual", coder: "auto", reviewer: "auto" });
    const res = await dispatchTask(task.id, { manual: true });
    expect(res.fired).toBe(false);
    expect(fires).toHaveLength(0);
  });
});

async function getProject(projectId: string) {
  const { listProjects } = await import("./taskService.js");
  return (await listProjects()).find((p: any) => p.id === projectId) as any;
}
