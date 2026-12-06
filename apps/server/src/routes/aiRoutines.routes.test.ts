import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import { ZodError } from "zod";
import { ApiErrorException, apiError, HTTP_STATUS_BY_ERROR_CODE } from "@my-planner/core";
import { projectRoutes } from "./projects.js";
import { taskRoutes } from "./tasks.js";
import { settingsRoutes } from "./settings.js";
import { createUser, getAuthUser } from "../services/userService.js";
import { createProject, createTask, getTask, setTaskAi, updateProject } from "../services/taskService.js";
import { setRoutineConfig } from "../services/aiRoutineService.js";
import { failAiStep, startAiStep } from "../services/aiService.js";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner } from "../lib/email/provider.js";

/**
 * Route REST Node delle routine AI globali: /settings/ai-routines (solo
 * admin), POST /tasks/:taskId/ai/dispatch (solo admin) e rimozione delle
 * route di routine per progetto. L'app replica autenticazione ed error
 * handler di src/index.ts; la routine e' simulata con fetch.
 */

const TOKEN = "sk-ant-oat01-test-token-0123456789";
let app: FastifyInstance;
let fires: { url: string; body: any }[] = [];
let pending: Promise<unknown>[] = [];

async function buildApp() {
  const instance = Fastify();
  instance.register(jwt, { secret: process.env.JWT_SECRET! });
  instance.decorate("authenticate", async function (req: any, reply: any) {
    try {
      await req.jwtVerify();
    } catch {
      return reply.code(401).send(apiError("UNAUTHORIZED", "Token non valido o mancante"));
    }
    const authUser = await getAuthUser(req.user.sub);
    if (!authUser) return reply.code(401).send(apiError("UNAUTHORIZED", "Utente non piu' valido"));
    req.authUser = authUser;
  });
  instance.decorate("requireAdmin", async function (req: any, reply: any) {
    if (req.authUser?.role !== "admin") {
      return reply.code(403).send(apiError("FORBIDDEN", "Operazione riservata agli amministratori"));
    }
  });
  instance.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiErrorException) return reply.code(HTTP_STATUS_BY_ERROR_CODE[err.code]).send(err.toApiError());
    if (err instanceof ZodError) return reply.code(400).send(apiError("VALIDATION_ERROR", "Input non valido"));
    return reply.code(500).send(apiError("INTERNAL_ERROR", "Errore interno del server"));
  });
  instance.register(projectRoutes);
  instance.register(taskRoutes);
  instance.register(settingsRoutes);
  await instance.ready();
  return instance;
}

beforeEach(async () => {
  fires = [];
  pending = [];
  setBackgroundRunner((task) => {
    pending.push(task);
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    fires.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ type: "routine_fire", claude_code_session_url: `https://claude.ai/code/session_${fires.length}` });
  });
  app = await buildApp();
});

afterEach(async () => {
  await Promise.all(pending);
  vi.unstubAllGlobals();
  await app.close();
});

async function setup() {
  const project = await createProject("Clinica");
  await updateProject(project.id, { repoUrl: "gyuco/clinica" });
  const manager = await createUser({ email: "manager@example.com", password: "password-123", role: "manager", projectIds: [project.id] });
  const admin = await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  await setTaskAi(task.id, { enabled: true, steps: ["triage"] }, admin.id);
  await Promise.all(pending);
  const tokenFor = (u: { id: string; email: string }) => app.jwt.sign({ sub: u.id, email: u.email });
  return { project, task, managerToken: tokenFor(manager), adminToken: tokenFor(admin) };
}

function call(method: string, url: string, token: string, payload?: Record<string, unknown>) {
  return app.inject({
    method: method as any,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload } : {}),
  });
}

describe("REST Node /settings/ai-routines", () => {
  it("solo admin: il manager riceve 403 su lettura, salvataggio e rimozione", async () => {
    const { managerToken } = await setup();
    for (const [method, url, body] of [
      ["GET", "/settings/ai-routines", undefined],
      ["PUT", "/settings/ai-routines/coder", { routineId: "trig_01ABCDEFGHJK", token: TOKEN }],
      ["DELETE", "/settings/ai-routines/coder", undefined],
    ] as const) {
      const res = await call(method, url, managerToken, body);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("l'admin legge i 4 passi, salva con il Fire URL (token mai restituito) e rimuove", async () => {
    const { adminToken } = await setup();
    const list = await call("GET", "/settings/ai-routines", adminToken);
    expect(list.statusCode).toBe(200);
    expect(list.json().map((c: any) => c.step)).toEqual(["triage", "coder", "reviewer", "interactive"]);
    expect(list.json()[0]).toMatchObject({ configured: false, prompt: expect.stringContaining("TRIAGE") });

    const put = await call("PUT", "/settings/ai-routines/coder", adminToken, {
      routineId: "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJK/fire",
      token: TOKEN,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ step: "coder", configured: true, routineId: "trig_01ABCDEFGHJK" });
    expect(put.body).not.toContain(TOKEN);
    expect((await call("GET", "/settings/ai-routines", adminToken)).body).not.toContain(TOKEN);

    const bad = await call("PUT", "/settings/ai-routines/deploy", adminToken, { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    expect(bad.statusCode).toBe(400);
    const invalid = await call("PUT", "/settings/ai-routines/coder", adminToken, { routineId: "nope" });
    expect(invalid.statusCode).toBe(400);

    const del = await call("DELETE", "/settings/ai-routines/coder", adminToken);
    expect(del.statusCode).toBe(200);
    expect(del.json()).toMatchObject({ step: "coder", configured: false });
  });
});

describe("REST Node POST /tasks/:taskId/ai/dispatch", () => {
  it("solo admin; l'admin avvia il task anche con una sessione gia' aperta (force)", async () => {
    const { task, managerToken, adminToken } = await setup();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });

    const denied = await call("POST", `/tasks/${task.id}/ai/dispatch`, managerToken);
    expect(denied.statusCode).toBe(403);
    expect(fires).toHaveLength(0);

    for (let i = 1; i <= 2; i++) {
      const res = await call("POST", `/tasks/${task.id}/ai/dispatch`, adminToken);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ fired: true, taskId: task.id, step: "triage", sessionUrl: `https://claude.ai/code/session_${i}` });
    }
    expect(fires).toHaveLength(2);
  });
});

describe("REST Node: routine per progetto rimosse", () => {
  it("GET/PUT/DELETE /projects/:id/ai-routine e POST /run non esistono piu' (404)", async () => {
    const { project, adminToken } = await setup();
    for (const [method, url] of [
      ["GET", `/projects/${project.id}/ai-routine`],
      ["PUT", `/projects/${project.id}/ai-routine`],
      ["DELETE", `/projects/${project.id}/ai-routine`],
      ["POST", `/projects/${project.id}/ai-routine/run`],
    ] as const) {
      const res = await call(method, url, adminToken, method === "PUT" ? { routineId: "trig_01ABCDEFGHJK", token: TOKEN } : undefined);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });
});

describe("REST Node sblocco: POST /tasks/:taskId/ai/retry e /ai/take-over", () => {
  async function blocked() {
    const s = await setup();
    await startAiStep(s.task.id, { type: "mcp" });
    await failAiStep(s.task.id, "descrizione vaga", { type: "mcp" });
    return s;
  }

  it("solo admin: il manager riceve 403 e il blocco resta", async () => {
    const { task, managerToken } = await blocked();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    expect((await call("POST", `/tasks/${task.id}/ai/retry`, managerToken, { note: "x" })).statusCode).toBe(403);
    expect((await call("POST", `/tasks/${task.id}/ai/take-over`, managerToken)).statusCode).toBe(403);
    expect(fires).toHaveLength(0);
    expect((await getTask(task.id)).ai.blocked).not.toBeNull();
  });

  it("Rilancia: riavvia lo stesso passo con resume e la nota", async () => {
    const { task, adminToken } = await blocked();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    const res = await call("POST", `/tasks/${task.id}/ai/retry`, adminToken, { note: "guarda il commento" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ fired: true, taskId: task.id, step: "triage" });
    const json = JSON.parse(String(fires[0].body.text).split("\n").slice(1).join("\n"));
    expect(json).toMatchObject({ resume: true, note: "guarda il commento" });
    expect((await getTask(task.id)).ai.blocked).toBeNull();
    // Task non piu' bloccato: 400.
    expect((await call("POST", `/tasks/${task.id}/ai/retry`, adminToken, {})).statusCode).toBe(400);
  });

  it("Prendo io: sblocca, toglie il passo e assegna all'admin", async () => {
    const { task, adminToken } = await blocked();
    const res = await call("POST", `/tasks/${task.id}/ai/take-over`, adminToken);
    expect(res.statusCode).toBe(200);
    const body = (res.json()) as any;
    const admin = await prisma.user.findFirstOrThrow({ where: { email: "admin@example.com" } });
    expect(body).toMatchObject({ id: task.id, status: "draft", assigneeId: admin.id });
    expect(body.ai.blocked).toBeNull();
    expect(body.ai.enabled).toBe(false);
  });
});

describe("REST Node lotto D: modalita' dei passi, Avvia, repository e preset del progetto", () => {
  it("PUT /tasks/:id/ai con pipeline; POST /ai/dispatch con force false avvia un passo manual una volta sola", async () => {
    const { task, adminToken } = await setup();
    await setRoutineConfig("triage", { routineId: "trig_01ABCDEFGHJK", token: TOKEN });
    const put = await call("PUT", `/tasks/${task.id}/ai`, adminToken, {
      enabled: true,
      pipeline: { triage: "manual", coder: "off", reviewer: "auto" },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().ai.pipeline).toEqual({ triage: "manual", coder: "off", reviewer: "auto" });
    await Promise.all(pending);
    expect(fires).toHaveLength(0);

    const bad = await call("PUT", `/tasks/${task.id}/ai`, adminToken, { enabled: true, pipeline: { triage: "off", coder: "off", reviewer: "off" } });
    expect(bad.statusCode).toBe(400);

    const first = await call("POST", `/tasks/${task.id}/ai/dispatch`, adminToken, { force: false });
    expect(first.json()).toMatchObject({ fired: true, step: "triage" });
    const second = await call("POST", `/tasks/${task.id}/ai/dispatch`, adminToken, { force: false });
    expect(second.json()).toMatchObject({ fired: false, step: "triage" });
    expect(fires).toHaveLength(1);
    expect(JSON.parse(String(fires[0].body.text).split("\n").slice(1).join("\n")).pipeline).toEqual({
      triage: "manual",
      coder: "off",
      reviewer: "auto",
    });
  });

  it("PATCH /projects/:id con repos e aiPreset (solo admin)", async () => {
    const { project, adminToken, managerToken } = await setup();
    const body = { repos: [{ repo: "gyuco/clinica", primary: true }, { repo: "gyuco/docs", primary: false }], aiPreset: "full_approval" };
    expect((await call("PATCH", `/projects/${project.id}`, managerToken, body)).statusCode).toBe(403);
    const res = await call("PATCH", `/projects/${project.id}`, adminToken, body);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      repoUrl: "https://github.com/gyuco/clinica",
      repos: [{ repo: "gyuco/clinica", primary: true }, { repo: "gyuco/docs", primary: false }],
      aiPreset: "full_approval",
    });
    const twoPrimary = await call("PATCH", `/projects/${project.id}`, adminToken, {
      repos: [{ repo: "gyuco/a", primary: true }, { repo: "gyuco/b", primary: true }],
    });
    expect(twoPrimary.statusCode).toBe(400);
    expect((await call("PATCH", `/projects/${project.id}`, adminToken, { aiPreset: "tutto" })).statusCode).toBe(400);
  });
});
