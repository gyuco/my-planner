import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import { ZodError } from "zod";
import { ApiErrorException, apiError, HTTP_STATUS_BY_ERROR_CODE } from "@my-planner/core";
import { projectRoutes } from "./projects.js";
import { taskRoutes } from "./tasks.js";
import { settingsRoutes } from "./settings.js";
import { createUser, getAuthUser } from "../services/userService.js";
import { createProject, createTask, setTaskAi, updateProject } from "../services/taskService.js";
import { setRoutineConfig } from "../services/aiRoutineService.js";
import { askAiQuestions, startAiStep } from "../services/aiService.js";
import { setBackgroundRunner } from "../lib/email/provider.js";

/**
 * Route REST Node POST /tasks/:taskId/ai/answer (risposta alle domande del
 * triage, membri e admin) e commenti tipizzati. L'app replica autenticazione
 * ed error handler di src/index.ts; la routine e' simulata con fetch.
 */

const TOKEN = "sk-ant-oat01-test-token-0123456789";
const QUESTIONS = {
  summary: "Filtro per sede nella lista pazienti.",
  questions: [
    {
      id: "q1",
      text: "Vale anche per gli admin?",
      context: "Oggi gli admin vedono tutte le sedi.",
      options: [
        { id: "A", label: "Si'", consequence: "Filtro per tutti" },
        { id: "B", label: "No", consequence: "Opzione Tutte le sedi" },
      ],
      recommended: "B",
      recommendationReason: "Comportamento attuale",
    },
  ],
};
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
  const elsewhere = await createProject("Altro");
  const outsider = await createUser({ email: "outsider@example.com", password: "password-123", role: "manager", projectIds: [elsewhere.id] });
  const admin = await createUser({ email: "admin@example.com", password: "password-123", role: "admin" });
  const task = await createTask(project.id, { title: "Login rotto" });
  await setTaskAi(task.id, { enabled: true, steps: ["triage"] }, admin.id);
  await setRoutineConfig("triage", { routineId: "trig_01TRIAGEAAAA", token: TOKEN });
  await Promise.all(pending);
  await startAiStep(task.id, { type: "mcp" });
  await askAiQuestions(task.id, QUESTIONS, { type: "mcp" });
  fires = [];
  const tokenFor = (u: { id: string; email: string }) => app.jwt.sign({ sub: u.id, email: u.email });
  return { project, task, managerToken: tokenFor(manager), adminToken: tokenFor(admin), outsiderToken: tokenFor(outsider) };
}

function call(method: string, url: string, token: string, payload?: Record<string, unknown>) {
  return app.inject({
    method: method as any,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload } : {}),
  });
}

describe("REST Node POST /tasks/:taskId/ai/answer", () => {
  it("il membro risponde: commento ai_answer, attesa azzerata, triage riavviato con resume", async () => {
    const { task, managerToken } = await setup();
    const res = await call("POST", `/tasks/${task.id}/ai/answer`, managerToken, { answers: [{ questionId: "q1", optionId: "A" }] });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.comment).toMatchObject({ kind: "ai_answer", authorRole: "member" });
    expect(body.task.ai.waiting).toBeNull();
    await Promise.all(pending);
    expect(fires).toHaveLength(1);
    expect(fires[0].body.text).toContain('"resume": true');

    const comments = (await call("GET", `/tasks/${task.id}/comments`, managerToken)).json();
    expect(comments.map((c: any) => c.kind)).toEqual(["ai_question", "ai_answer"]);
    expect(comments[0].structured.questions[0].id).toBe("q1");
  });

  it("errori: input non valido 400, non in attesa 409, fuori progetto 403", async () => {
    const { task, managerToken, adminToken, outsiderToken } = await setup();
    expect((await call("POST", `/tasks/${task.id}/ai/answer`, managerToken, { answers: [{ questionId: "q1", optionId: "Z" }] })).statusCode).toBe(400);
    expect((await call("POST", `/tasks/${task.id}/ai/answer`, managerToken, { answers: "x" })).statusCode).toBe(400);
    expect((await call("POST", `/tasks/${task.id}/ai/answer`, outsiderToken, { answers: [] })).statusCode).toBe(403);
    expect((await call("POST", `/tasks/${task.id}/ai/answer`, adminToken, { answers: [] })).statusCode).toBe(201);
    expect((await call("POST", `/tasks/${task.id}/ai/answer`, adminToken, { answers: [] })).statusCode).toBe(409);
  });

  it("un commento libero dal REST vale come risposta", async () => {
    const { task, managerToken } = await setup();
    const res = await call("POST", `/tasks/${task.id}/comments`, managerToken, { body: "1A" });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: "comment", authorRole: "member", structured: null });
    await Promise.all(pending);
    expect(fires).toHaveLength(1);
  });
});
