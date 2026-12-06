import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { aiPendingStep } from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner } from "../lib/email/provider.js";
import { addComment, createProject, createTask, getTask, listComments, moveTask, setTaskAi, updateProject } from "./taskService.js";
import { createUser } from "./userService.js";
import {
  answerAiQuestions,
  askAiQuestions,
  completeAiStep,
  failAiStep,
  listAiQueue,
  rejectAiStep,
  startAiStep,
} from "./aiService.js";
import { dispatchTask, setRoutineConfig } from "./aiRoutineService.js";
import { createGlobalMcpServer } from "../mcp/server.js";

/** Domande del triage (ai_ask): commenti tipizzati, attesa della risposta, ripresa del triage. */

const MCP = { type: "mcp" } as const;
const TOKEN = "sk-ant-oat01-test-token-0123456789";

let fires: { url: string; text: string }[] = [];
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
    fires.push({ url, text: JSON.parse(String(init.body)).text });
    return Response.json({ type: "routine_fire", claude_code_session_url: `https://claude.ai/code/session_${fires.length}` });
  });
});

afterEach(async () => {
  await flush();
  vi.unstubAllGlobals();
});

function payloadJson(text: string) {
  return JSON.parse(text.split("\n").slice(1).join("\n"));
}

function question(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    text: `Domanda ${id}?`,
    context: "Oggi gli admin vedono tutte le sedi (`patients.service.ts`).",
    options: [
      { id: "A", label: "Si', anche gli admin", consequence: "Filtro obbligatorio per tutti" },
      { id: "B", label: "No, gli admin scelgono", consequence: "Serve un'opzione in piu'" },
    ],
    recommended: "B",
    recommendationReason: "E' il comportamento attuale",
    ...overrides,
  };
}

const ASK = { summary: "Il filtro per sede va nella lista pazienti.", questions: [question("q1"), question("q2", { allowFreeText: false })] };

async function setup(opts: { configure?: boolean } = {}) {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const admin = await createUser({ email: "ask-admin@test.it", password: "password123", role: "admin" });
  const member = await createUser({ email: "ask-member@test.it", password: "password123", role: "manager", projectIds: [project.id] });
  const task = await createTask(project.id, { title: "Filtro sede" });
  await setTaskAi(task.id, { enabled: true, steps: ["triage", "coder"] }, admin.id);
  if (opts.configure) await setRoutineConfig("triage", { routineId: "trig_01TRIAGEAAAA", token: TOKEN });
  await flush();
  fires = [];
  return { project, admin, member, task };
}

/** Triage avviato e preso in carico, poi ai_ask. */
async function askedTask(opts: { configure?: boolean } = {}) {
  const ctx = await setup(opts);
  if (opts.configure) {
    expect((await dispatchTask(ctx.task.id)).fired).toBe(true);
    fires = [];
  }
  await startAiStep(ctx.task.id, MCP);
  const res = await askAiQuestions(ctx.task.id, ASK, MCP);
  return { ...ctx, ...res };
}

describe("ai_ask: effetti", () => {
  it("commento ai_question con structured e body markdown, task in attesa in Draft, run rilasciato, sessione chiusa 'asked'", async () => {
    const { task, admin, commentId, round } = await askedTask({ configure: true });
    expect(round).toBe(1);

    const comments = await listComments(task.id);
    const q = comments.find((c: any) => c.id === commentId)!;
    expect(q.kind).toBe("ai_question");
    expect(q.authorRole).toBe("agent");
    expect(q.structured).toMatchObject({ round: 1, summary: ASK.summary });
    expect((q.structured as any).questions[0]).toMatchObject({ id: "q1", recommended: "B", allowFreeText: true });
    expect((q.structured as any).questions[1].allowFreeText).toBe(false);
    expect(q.body).toContain("**Domande del triage (round 1 di 3)**");
    expect(q.body).toContain(ASK.summary);
    expect(q.body).toContain("**1. Domanda q1?**");
    expect(q.body).toContain("- A. Si', anche gli admin — Filtro obbligatorio per tutti");
    expect(q.body).toMatch(/\*\*B\. No, gli admin scelgono\*\* — Serve un'opzione in piu'\. ⭐ \*Consigliata: E' il comportamento attuale\*/);

    const full = await getTask(task.id);
    expect(full.status).toBe("draft");
    expect(full.ai.waiting).toMatchObject({ commentId, round: 1 });
    expect(typeof full.ai.waiting.askedAt).toBe("string");
    expect(full.ai.askRounds).toBe(1);
    expect(full.ai.running).toBeNull();
    expect(full.ai.failure).toBeNull();
    expect(full.ai.sessions[0]).toMatchObject({ step: "triage", outcome: "asked" });
    expect(aiPendingStep(full)).toBeNull();

    const ev = await prisma.taskEvent.findFirstOrThrow({ where: { taskId: task.id, type: "ai.asked" } });
    expect(ev.recipientId).toBe(admin.id);
    expect(JSON.parse(ev.data)).toMatchObject({ title: "Filtro sede", excerpt: "Il triage di \"Filtro sede\" ha 2 domande" });
  });

  it("il task in attesa non e' in coda, non si prende in carico e non si avvia senza risposta", async () => {
    const { project, task } = await askedTask({ configure: true });
    expect(await listAiQueue([project.id])).toHaveLength(0);
    await expect(startAiStep(task.id, MCP)).rejects.toMatchObject({ code: "CONFLICT" });
    const res = await dispatchTask(task.id, { force: true });
    expect(res.fired).toBe(false);
    expect(res.reason).toMatch(/attesa di risposta/);
    expect(fires).toHaveLength(0);
  });
});

describe("ai_ask: validazione (niente salvato)", () => {
  const invalid: [string, unknown][] = [
    ["nessuna domanda", { ...ASK, questions: [] }],
    ["sei domande", { ...ASK, questions: ["q1", "q2", "q3", "q4", "q5", "q6"].map((id) => question(id)) }],
    ["id domanda doppi", { ...ASK, questions: [question("q1"), question("q1")] }],
    ["una sola opzione", { ...ASK, questions: [question("q1", { options: [{ id: "A", label: "a", consequence: "c" }], recommended: "A" })] }],
    [
      "cinque opzioni",
      {
        ...ASK,
        questions: [question("q1", { options: ["A", "B", "C", "D", "E"].map((id) => ({ id, label: id, consequence: id })), recommended: "A" })],
      },
    ],
    ["id opzione doppi", { ...ASK, questions: [question("q1", { options: [{ id: "A", label: "a", consequence: "c" }, { id: "A", label: "b", consequence: "d" }], recommended: "A" })] }],
    ["consigliata inesistente", { ...ASK, questions: [question("q1", { recommended: "Z" })] }],
    ["testo vuoto", { ...ASK, questions: [question("q1", { text: "  " })] }],
    ["testo troppo lungo", { ...ASK, questions: [question("q1", { text: "x".repeat(301) })] }],
    ["contesto troppo lungo", { ...ASK, questions: [question("q1", { context: "x".repeat(601) })] }],
    ["summary vuoto", { ...ASK, summary: "" }],
  ];

  it.each(invalid)("%s -> VALIDATION_ERROR", async (_name, input) => {
    const { task } = await setup();
    await startAiStep(task.id, MCP);
    await expect(askAiQuestions(task.id, input as any, MCP)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await prisma.comment.count({ where: { taskId: task.id } })).toBe(0);
    const full = await getTask(task.id);
    expect(full.ai.waiting).toBeNull();
    expect(full.ai.running?.step).toBe("triage");
  });
});

describe("ai_ask: precondizioni", () => {
  it("passo non preso in carico -> CONFLICT", async () => {
    const { task } = await setup();
    await expect(askAiQuestions(task.id, ASK, MCP)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("coder o reviewer non possono fare domande", async () => {
    const { task } = await setup();
    await moveTask(task.id, "todo");
    await startAiStep(task.id, MCP);
    await expect(askAiQuestions(task.id, ASK, MCP)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: expect.stringMatching(/Solo il passo triage/),
    });
  });

  it("domanda gia' in attesa -> CONFLICT; al quarto round MAX_ROUNDS", async () => {
    const { task, member } = await askedTask();
    await expect(askAiQuestions(task.id, ASK, MCP)).rejects.toMatchObject({ code: "CONFLICT" });

    for (const round of [2, 3]) {
      await answerAiQuestions(task.id, [], { type: "user", id: member.id });
      await startAiStep(task.id, MCP);
      expect((await askAiQuestions(task.id, ASK, MCP)).round).toBe(round);
    }
    await answerAiQuestions(task.id, [], { type: "user", id: member.id });
    await startAiStep(task.id, MCP);
    await expect(askAiQuestions(task.id, ASK, MCP)).rejects.toMatchObject({ code: "MAX_ROUNDS" });
    expect((await getTask(task.id)).ai.askRounds).toBe(3);
  });
});

describe("commenti tipizzati", () => {
  it("kind e ruolo dell'autore: liberi di admin/membro/agente, esiti AI con il loro kind", async () => {
    const { task, admin, member } = await setup();
    await addComment(task.id, "admin", { type: "user", id: admin.id });
    await addComment(task.id, "membro", { type: "user", id: member.id });
    await addComment(task.id, "agente", MCP);
    await startAiStep(task.id, MCP);
    await completeAiStep(task.id, "fatto", MCP);
    await startAiStep(task.id, MCP);
    await failAiStep(task.id, "non riesco", MCP);

    const reviewTask = await createTask(task.projectId, { title: "Review" });
    await setTaskAi(reviewTask.id, { enabled: true, steps: ["reviewer"] }, admin.id);
    await moveTask(reviewTask.id, "testing");
    await startAiStep(reviewTask.id, MCP);
    await rejectAiStep(reviewTask.id, "manca un test", MCP);

    const kinds = (await listComments(task.id)).map((c: any) => [c.body.split("\n")[0], c.kind, c.authorRole, c.structured]);
    expect(kinds).toEqual([
      ["admin", "comment", "admin", null],
      ["membro", "comment", "member", null],
      ["agente", "comment", "agent", null],
      ["**🤖 Triage completato**", "ai_complete", "agent", null],
      ["**🤖 Coder: passo non completato**", "ai_fail", "agent", null],
    ]);
    expect((await listComments(reviewTask.id)).map((c: any) => c.kind)).toEqual(["ai_reject"]);
  });
});

describe("risposta (POST /tasks/:taskId/ai/answer)", () => {
  it("crea il commento ai_answer, azzera l'attesa e riavvia il triage con resume: true", async () => {
    const { task, member, commentId } = await askedTask({ configure: true });
    const res = await answerAiQuestions(
      task.id,
      [
        { questionId: "q1", optionId: "A" },
        { questionId: "q2", optionId: "B", freeText: "ma solo per le sedi attive" },
      ],
      { type: "user", id: member.id },
    );
    expect(res.comment).toMatchObject({ kind: "ai_answer", authorRole: "member" });
    expect(res.comment.structured).toEqual({
      questionCommentId: commentId,
      round: 1,
      answers: [
        { questionId: "q1", optionId: "A" },
        { questionId: "q2", optionId: "B", freeText: "ma solo per le sedi attive" },
      ],
    });
    expect(res.comment.body).toContain("q1: A – Si', anche gli admin");
    expect(res.comment.body).toContain("q2: B – No, gli admin scelgono (ma solo per le sedi attive)");
    expect(res.task.ai.waiting).toBeNull();

    await flush();
    expect(fires).toHaveLength(1);
    expect(fires[0].text.split("\n")[0]).toBe("My Planner: triage.");
    expect(payloadJson(fires[0].text)).toMatchObject({ taskId: task.id, step: "TRIAGE", resume: true });
  });

  it("risposta libera ('Altro') e domande senza risposta; risposta vuota = Rilancia analisi", async () => {
    const { task, member } = await askedTask({ configure: true });
    const res = await answerAiQuestions(task.id, [{ questionId: "q1", optionId: null, freeText: "Dipende dalla sede" }], {
      type: "user",
      id: member.id,
    });
    expect(res.comment.body).toContain("q1: Altro – Dipende dalla sede");
    expect(res.comment.body).toContain("q2: nessuna risposta (vale la consigliata)");
    await flush();
    expect(fires).toHaveLength(1);
  });

  it("validazione delle risposte e attesa obbligatoria", async () => {
    const { task, member } = await askedTask();
    const user = { type: "user", id: member.id } as const;
    for (const answers of [
      [{ questionId: "q9", optionId: "A" }],
      [{ questionId: "q1", optionId: "Z" }],
      [{ questionId: "q1", optionId: null }],
      [{ questionId: "q2", optionId: null, freeText: "libero non ammesso" }],
      [
        { questionId: "q1", optionId: "A" },
        { questionId: "q1", optionId: "B" },
      ],
    ]) {
      await expect(answerAiQuestions(task.id, answers as any, user)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect((await getTask(task.id)).ai.waiting).not.toBeNull();

    await answerAiQuestions(task.id, [], user);
    await expect(answerAiQuestions(task.id, [], user)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("un commento libero di un utente vale come risposta: un solo avvio anche con piu' commenti; quelli dell'agente no", async () => {
    const { task, member } = await askedTask({ configure: true });
    await addComment(task.id, "nota dell'agente", MCP);
    await flush();
    expect((await getTask(task.id)).ai.waiting).not.toBeNull();
    expect(fires).toHaveLength(0);

    await addComment(task.id, "1B, 2A", { type: "user", id: member.id });
    await addComment(task.id, "anzi, tutte ok", { type: "user", id: member.id });
    await flush();
    expect((await getTask(task.id)).ai.waiting).toBeNull();
    expect(fires).toHaveLength(1);
    expect(payloadJson(fires[0].text).resume).toBe(true);
  });

  it("spostamento a mano mentre e' in attesa: l'attesa si azzera e il triage non riparte", async () => {
    const { task, member } = await askedTask({ configure: true });
    await moveTask(task.id, "todo", undefined, { type: "user", id: member.id });
    await flush();
    const full = await getTask(task.id);
    expect(full.ai.waiting).toBeNull();
    expect(fires.filter((f) => f.text.startsWith("My Planner: triage."))).toHaveLength(0);
  });
});

describe("tool MCP ai_ask, list_comments, get_task", () => {
  function parse(result: any) {
    return JSON.parse(result.content[0].text);
  }

  it("ai_ask via MCP, errori nell'envelope, commenti e task con kind/structured/ruolo e attesa", async () => {
    const { task, admin } = await setup();
    const server = createGlobalMcpServer(admin.id);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([client.connect(ct), server.connect(st)]);

    expect((await client.listTools()).tools.map((t) => t.name)).toContain("ai_ask");
    await client.callTool({ name: "ai_start_step", arguments: { taskId: task.id } });

    const bad = await client.callTool({ name: "ai_ask", arguments: { taskId: task.id, summary: "x", questions: [] } });
    expect(bad.isError).toBe(true);
    expect(parse(bad).error.code).toBe("VALIDATION_ERROR");

    const ok = parse(await client.callTool({ name: "ai_ask", arguments: { taskId: task.id, ...ASK } }));
    expect(ok).toMatchObject({ ok: true, round: 1 });
    expect(typeof ok.commentId).toBe("string");

    const comments = parse(await client.callTool({ name: "list_comments", arguments: { taskId: task.id } }));
    expect(comments[0]).toMatchObject({ id: ok.commentId, kind: "ai_question", authorRole: "agent" });
    expect(comments[0].structured.questions).toHaveLength(2);

    const full = parse(await client.callTool({ name: "get_task", arguments: { taskId: task.id } }));
    expect(full.ai).toMatchObject({ waiting: { commentId: ok.commentId, round: 1 }, askRounds: 1 });

    const again = await client.callTool({ name: "ai_ask", arguments: { taskId: task.id, ...ASK } });
    expect(parse(again).error.code).toBe("CONFLICT");
  });
});

describe("istruzioni della coda AI (work_ai_queue)", () => {
  it("il triage usa ai_ask per i dubbi bloccanti, al massimo 3 round", async () => {
    const { aiWorkerInstructions } = await import("./aiInstructions.js");
    const text = aiWorkerInstructions({ step: "triage" });
    expect(text).toContain("ai_ask");
    expect(text).toMatch(/al massimo 3 round/);
  });
});

describe("attesa (lotto C) e blocco (lotto B) sono stati distinti", () => {
  it("il task in attesa non e' bloccato, la scadenza del blocco non lo tocca, Rilancia e Prendo io valgono solo per i bloccati", async () => {
    const { expireStaleAiRuns, takeOverAiTask } = await import("./aiService.js");
    const { retryAiTask } = await import("./aiRoutineService.js");
    const { task, admin } = await askedTask({ configure: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
    expect(await expireStaleAiRuns({ taskId: task.id })).toBe(0);
    vi.useRealTimers();
    const full = await getTask(task.id);
    expect(full.ai.blocked).toBeNull();
    expect(full.ai.failure).toBeNull();
    expect(full.ai.waiting).not.toBeNull();
    await expect(retryAiTask(task.id, {})).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(takeOverAiTask(task.id, admin.id, { type: "user", id: admin.id })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});
