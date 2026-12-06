import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AI_SESSIONS_LIMIT } from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { createProject, createTask, getBoard, getTask, moveTask, setTaskAi, updateProject } from "./taskService.js";
import { createUser } from "./userService.js";
import { completeAiStep, failAiStep, listAiQueue, startAiStep } from "./aiService.js";
import { createGlobalMcpServer } from "../mcp/server.js";

/** Branch e PR del coder (ai_complete_step / ai_fail), esposti in get_task e list_ai_tasks; storico sessioni. */

const MCP = { type: "mcp" } as const;
const PR = "https://github.com/gyuco/clinica/pull/42";

async function setup(steps: ("triage" | "coder" | "reviewer")[] = ["coder", "reviewer"]) {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const admin = await createUser({ email: "admin@test.it", password: "password123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  await setTaskAi(task.id, { enabled: true, steps }, admin.id);
  if (steps[0] === "coder") await moveTask(task.id, "todo");
  return { project, admin, task };
}

function parse(result: any) {
  return JSON.parse(result.content[0].text);
}

async function connect(userId: string) {
  const server = createGlobalMcpServer(userId);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([client.connect(ct), server.connect(st)]);
  return client;
}

describe("branch e PR del coder", () => {
  it("il coder chiude solo con branch claude/<taskId> e una PR GitHub valida; poi sono nel task", async () => {
    const { task } = await setup();
    await startAiStep(task.id, MCP);
    const branch = `claude/${task.id}`;

    for (const extra of [
      {},
      { branch },
      { prUrl: PR },
      { branch: "feature/login", prUrl: PR },
      { branch: `claude/${task.id}-2`, prUrl: PR },
      { branch, prUrl: "https://github.com/gyuco/clinica/pulls" },
      { branch, prUrl: "https://gitlab.com/gyuco/clinica/pull/42" },
      { branch, prUrl: `${PR}/files` },
    ]) {
      await expect(completeAiStep(task.id, "fatto", MCP, extra)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    await expect(completeAiStep(task.id, "fatto", MCP, { prUrl: PR })).rejects.toThrow(/branch/);
    await expect(completeAiStep(task.id, "fatto", MCP, { branch })).rejects.toThrow(/prUrl/);
    // Nessun effetto dei tentativi falliti: il coder preso in carico resta in In progress.
    expect((await getTask(task.id)).status).toBe("in_progress");

    const done = await completeAiStep(task.id, "fatto", MCP, { branch, prUrl: PR });
    expect(done.status).toBe("testing");
    expect(done.ai).toMatchObject({ branch, prUrl: PR });
    expect((await getTask(task.id)).ai).toMatchObject({ branch, prUrl: PR });
  });

  it("negli altri passi branch e prUrl sono ignorati", async () => {
    const { task } = await setup(["triage"]);
    const done = await completeAiStep(task.id, "analisi", MCP, { branch: "x", prUrl: "y" });
    expect(done.status).toBe("todo");
    expect(done.ai).toMatchObject({ branch: null, prUrl: null });
  });

  it("ai_fail salva branch e PR se validi (lavoro incompleto); se non validi li ignora", async () => {
    const { task } = await setup();
    const failed = await failAiStep(task.id, "test rossi", MCP, { branch: `claude/${task.id}`, prUrl: PR });
    expect(failed.ai).toMatchObject({ branch: `claude/${task.id}`, prUrl: PR });
    expect(failed.ai.failure.reason).toBe("test rossi");

    const other = await createTask(task.projectId, { title: "Altro" });
    await setTaskAi(other.id, { enabled: true, steps: ["coder"] }, (await getTask(task.id)).ai.watcherId);
    await moveTask(other.id, "todo");
    const ignored = await failAiStep(other.id, "boh", MCP, { branch: "main", prUrl: "nope" });
    expect(ignored.ai).toMatchObject({ branch: null, prUrl: null });
  });

  it("list_ai_tasks espone branch e prUrl", async () => {
    const { project, task } = await setup();
    await completeAiStep(task.id, "fatto", MCP, { branch: `claude/${task.id}`, prUrl: PR });
    const [item] = await listAiQueue([project.id]);
    expect(item).toMatchObject({ taskId: task.id, step: "reviewer", branch: `claude/${task.id}`, prUrl: PR });
  });

  it("storico sessioni: piu' recenti prima, al massimo AI_SESSIONS_LIMIT, anche sulla board", async () => {
    const { project, task } = await setup();
    const base = Date.now() - 1000 * 60 * 60;
    await prisma.aiSession.createMany({
      data: Array.from({ length: AI_SESSIONS_LIMIT + 5 }, (_, i) => ({
        taskId: task.id,
        projectId: project.id,
        step: "coder",
        sessionUrl: `https://claude.ai/code/session_${i}`,
        firedAt: new Date(base + i * 1000),
        outcome: i % 2 ? "completed" : null,
        closedAt: i % 2 ? new Date(base + i * 1000 + 500) : null,
      })),
    });
    const sessions = (await getTask(task.id)).ai.sessions;
    expect(sessions).toHaveLength(AI_SESSIONS_LIMIT);
    expect(sessions[0]).toEqual({
      step: "coder",
      sessionUrl: `https://claude.ai/code/session_${AI_SESSIONS_LIMIT + 4}`,
      firedAt: new Date(base + (AI_SESSIONS_LIMIT + 4) * 1000).toISOString(),
      outcome: null,
      closedAt: null,
    });
    const board = await getBoard(project.id);
    expect(board.todo[0].ai.sessions[0].sessionUrl).toBe(`https://claude.ai/code/session_${AI_SESSIONS_LIMIT + 4}`);
  });

  it("cancellare il task cancella il suo storico", async () => {
    const { project, task } = await setup();
    await prisma.aiSession.create({ data: { taskId: task.id, projectId: project.id, step: "coder" } });
    const { deleteTask } = await import("./taskService.js");
    await deleteTask(task.id);
    expect(await prisma.aiSession.count()).toBe(0);
  });
});

describe("tool MCP: branch e PR", () => {
  it("ai_complete_step con branch e prUrl; senza, errore di validazione; get_task espone branch, prUrl e sessions", async () => {
    const { admin, task } = await setup();
    const client = await connect(admin.id);
    await client.callTool({ name: "ai_start_step", arguments: { taskId: task.id } });

    const missing = await client.callTool({ name: "ai_complete_step", arguments: { taskId: task.id, summary: "ok" } });
    expect(missing.isError).toBe(true);
    expect(parse(missing).error.code).toBe("VALIDATION_ERROR");

    const done = parse(
      await client.callTool({
        name: "ai_complete_step",
        arguments: { taskId: task.id, summary: "ok", branch: `claude/${task.id}`, prUrl: PR },
      }),
    );
    expect(done.status).toBe("testing");

    const detail = parse(await client.callTool({ name: "get_task", arguments: { taskId: task.id } }));
    expect(detail.ai).toMatchObject({ branch: `claude/${task.id}`, prUrl: PR, sessions: [] });

    const listed = parse(await client.callTool({ name: "list_ai_tasks", arguments: {} }));
    expect(listed[0]).toMatchObject({ branch: `claude/${task.id}`, prUrl: PR });
    await client.close();
  });

  it("ai_fail accetta branch e prUrl facoltativi", async () => {
    const { admin, task } = await setup();
    const client = await connect(admin.id);
    const failed = parse(
      await client.callTool({
        name: "ai_fail",
        arguments: { taskId: task.id, reason: "test rossi", branch: `claude/${task.id}` },
      }),
    );
    expect(failed.ai).toMatchObject({ branch: `claude/${task.id}`, prUrl: null });
    await client.close();
  });
});

describe("istruzioni work_ai_queue: branch e PR", () => {
  it("coder sempre su claude/<taskId> da origin/develop, senza ripieghi, PR verso develop, chiusura con branch e prUrl; reviewer da ai.branch/ai.prUrl", async () => {
    const { aiWorkerInstructions } = await import("./aiInstructions.js");
    const coder = aiWorkerInstructions({ step: "coder" });
    expect(coder).toContain("SEMPRE il branch claude/<taskId>");
    expect(coder).toContain("origin/develop");
    expect(coder).not.toContain("branch di default");
    expect(coder).toMatch(/non ha il branch develop[^\n]*\n?[^\n]*ai_fail/);
    expect(coder).toContain("SEMPRE con base develop");
    expect(coder).toMatch(/ai_complete_step passando branch[^\n]*prUrl/);
    const reviewer = aiWorkerInstructions({ step: "reviewer" });
    expect(reviewer).toContain("ai.branch");
    expect(reviewer).toContain("ai.prUrl");
    expect(reviewer).toMatch(/base develop[^\n]*ai_reject/);
  });
});
