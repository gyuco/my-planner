import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Il trasporto SMTP del Worker importa `cloudflare:sockets`, non disponibile in Node.
vi.mock("./smtpSocket.js", () => ({
  cfSmtpSocketFactory: async () => {
    throw new Error("non usato nei test");
  },
}));

import { buildRestApp } from "./rest.js";
import { signAccessToken } from "./jwt.js";
import { createUser } from "../services/userService.js";
import { createProject, createTask, getTask, setTaskAi, updateProject } from "../services/taskService.js";
import { setRoutineConfig } from "../services/aiRoutineService.js";
import { failAiStep, startAiStep } from "../services/aiService.js";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner } from "../lib/email/provider.js";

/**
 * Route REST Cloudflare delle routine AI globali: /settings/ai-routines e
 * POST /tasks/:taskId/ai/dispatch (solo admin); route di progetto rimosse.
 */

const env = { JWT_SECRET: process.env.JWT_SECRET! } as any;
const TOKEN = "sk-ant-oat01-test-token-0123456789";
let fires: { url: string; body: any }[] = [];
let pending: Promise<unknown>[] = [];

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
  await Promise.all(pending);
  vi.unstubAllGlobals();
});

async function setup() {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const manager = await createUser({ email: "manager@example.com", password: "password-123", role: "manager", projectIds: [project.id] });
  const admin = await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  await setTaskAi(task.id, { enabled: true, steps: ["triage"] }, admin.id);
  await Promise.all(pending);
  return {
    project,
    task,
    managerToken: await signAccessToken(env, { sub: manager.id, email: manager.email }),
    adminToken: await signAccessToken(env, { sub: admin.id, email: admin.email }),
  };
}

function call(app: ReturnType<typeof buildRestApp>, method: string, url: string, token: string, body?: unknown) {
  return app.request(
    url,
    {
      method,
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
    env,
  );
}

describe("REST Cloudflare /settings/ai-routines", () => {
  it("solo admin: il manager riceve 403", async () => {
    const app = buildRestApp();
    const { managerToken } = await setup();
    for (const [method, url, body] of [
      ["GET", "/settings/ai-routines", undefined],
      ["PUT", "/settings/ai-routines/coder", { routineId: "trig_01ABCDEFGHJK", token: TOKEN }],
      ["DELETE", "/settings/ai-routines/coder", undefined],
    ] as const) {
      const res = await call(app, method, url, managerToken, body);
      expect(res.status, `${method} ${url}`).toBe(403);
    }
  });

  it("l'admin legge i 4 passi, salva con il Fire URL (token mai restituito) e rimuove", async () => {
    const app = buildRestApp();
    const { adminToken } = await setup();
    const list = await call(app, "GET", "/settings/ai-routines", adminToken);
    expect(list.status).toBe(200);
    expect(((await list.json()) as any[]).map((c) => c.step)).toEqual(["triage", "coder", "reviewer", "interactive"]);

    const put = await call(app, "PUT", "/settings/ai-routines/reviewer", adminToken, {
      routineId: "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJK/fire",
      token: TOKEN,
    });
    expect(put.status).toBe(200);
    const text = await put.text();
    expect(JSON.parse(text)).toMatchObject({ step: "reviewer", configured: true, routineId: "trig_01ABCDEFGHJK" });
    expect(text).not.toContain(TOKEN);

    const bad = await call(app, "PUT", "/settings/ai-routines/deploy", adminToken, { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    expect(bad.status).toBe(400);

    const del = await call(app, "DELETE", "/settings/ai-routines/reviewer", adminToken);
    expect(del.status).toBe(200);
    expect(await del.json()).toMatchObject({ step: "reviewer", configured: false });
  });
});

describe("REST Cloudflare POST /tasks/:taskId/ai/dispatch", () => {
  it("solo admin; l'admin avvia il task (force)", async () => {
    const app = buildRestApp();
    const { task, managerToken, adminToken } = await setup();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });

    expect((await call(app, "POST", `/tasks/${task.id}/ai/dispatch`, managerToken)).status).toBe(403);
    expect(fires).toHaveLength(0);

    const res = await call(app, "POST", `/tasks/${task.id}/ai/dispatch`, adminToken);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fired: true, taskId: task.id, step: "triage" });
    const again = await call(app, "POST", `/tasks/${task.id}/ai/dispatch`, adminToken);
    expect(await again.json()).toMatchObject({ fired: true });
    expect(fires).toHaveLength(2);
  });
});

describe("REST Cloudflare: routine per progetto rimosse", () => {
  it("GET/PUT/DELETE /projects/:id/ai-routine e POST /run rispondono 404", async () => {
    const app = buildRestApp();
    const { project, adminToken } = await setup();
    for (const [method, url] of [
      ["GET", `/projects/${project.id}/ai-routine`],
      ["PUT", `/projects/${project.id}/ai-routine`],
      ["DELETE", `/projects/${project.id}/ai-routine`],
      ["POST", `/projects/${project.id}/ai-routine/run`],
    ] as const) {
      const res = await call(app, method, url, adminToken, method === "PUT" ? { routineId: "trig_01ABCDEFGHJK", token: TOKEN } : undefined);
      expect(res.status, `${method} ${url}`).toBe(404);
    }
  });
});

describe("REST Cloudflare sblocco: POST /tasks/:taskId/ai/retry e /ai/take-over", () => {
  async function blocked() {
    const s = await setup();
    await startAiStep(s.task.id, { type: "mcp" });
    await failAiStep(s.task.id, "descrizione vaga", { type: "mcp" });
    return s;
  }

  it("solo admin: il manager riceve 403 e il blocco resta", async () => {
    const app = buildRestApp();
    const { task, managerToken } = await blocked();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    expect((await call(app, "POST", `/tasks/${task.id}/ai/retry`, managerToken, { note: "x" })).status).toBe(403);
    expect((await call(app, "POST", `/tasks/${task.id}/ai/take-over`, managerToken)).status).toBe(403);
    expect(fires).toHaveLength(0);
    expect((await getTask(task.id)).ai.blocked).not.toBeNull();
  });

  it("Rilancia: riavvia lo stesso passo con resume e la nota", async () => {
    const app = buildRestApp();
    const { task, adminToken } = await blocked();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    const res = await call(app, "POST", `/tasks/${task.id}/ai/retry`, adminToken, { note: "guarda il commento" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fired: true, taskId: task.id, step: "triage" });
    const json = JSON.parse(String(fires[0].body.text).split("\n").slice(1).join("\n"));
    expect(json).toMatchObject({ resume: true, note: "guarda il commento" });
    expect((await getTask(task.id)).ai.blocked).toBeNull();
    // Task non piu' bloccato: 400.
    expect((await call(app, "POST", `/tasks/${task.id}/ai/retry`, adminToken, {})).status).toBe(400);
  });

  it("Prendo io: sblocca, toglie il passo e assegna all'admin", async () => {
    const app = buildRestApp();
    const { task, adminToken } = await blocked();
    const res = await call(app, "POST", `/tasks/${task.id}/ai/take-over`, adminToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const admin = await prisma.user.findFirstOrThrow({ where: { email: "admin@example.com" } });
    expect(body).toMatchObject({ id: task.id, status: "draft", assigneeId: admin.id });
    expect(body.ai.blocked).toBeNull();
    expect(body.ai.enabled).toBe(false);
  });
});

describe("REST Cloudflare lotto D: modalita' dei passi, Avvia, repository e preset del progetto", () => {
  it("PUT /tasks/:id/ai con pipeline; POST /ai/dispatch con force false avvia un passo manual una volta sola", async () => {
    const app = buildRestApp();
    const { task, adminToken } = await setup();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    const put = await call(app, "PUT", `/tasks/${task.id}/ai`, adminToken, {
      enabled: true,
      pipeline: { triage: "manual", coder: "off", reviewer: "auto" },
    });
    expect(put.status).toBe(200);
    expect(((await put.json()) as any).ai.pipeline).toEqual({ triage: "manual", coder: "off", reviewer: "auto" });
    await Promise.all(pending);
    expect(fires).toHaveLength(0);

    const first = await call(app, "POST", `/tasks/${task.id}/ai/dispatch`, adminToken, { force: false });
    expect(await first.json()).toMatchObject({ fired: true, step: "triage" });
    const second = await call(app, "POST", `/tasks/${task.id}/ai/dispatch`, adminToken, { force: false });
    expect(await second.json()).toMatchObject({ fired: false, step: "triage" });
    expect(fires).toHaveLength(1);
  });

  it("PATCH /projects/:id con repos e aiPreset (solo admin)", async () => {
    const app = buildRestApp();
    const { project, adminToken, managerToken } = await setup();
    const body = { repos: [{ repo: "gyuco/clinica", primary: true }, { repo: "gyuco/docs", primary: false }], aiPreset: "solo_x" };
    expect((await call(app, "PATCH", `/projects/${project.id}`, adminToken, body)).status).toBe(400);
    body.aiPreset = "coder_only";
    expect((await call(app, "PATCH", `/projects/${project.id}`, managerToken, body)).status).toBe(403);
    const res = await call(app, "PATCH", `/projects/${project.id}`, adminToken, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      repoUrl: "https://github.com/gyuco/clinica",
      repos: [{ repo: "gyuco/clinica", primary: true }, { repo: "gyuco/docs", primary: false }],
      aiPreset: "coder_only",
    });
  });
});
