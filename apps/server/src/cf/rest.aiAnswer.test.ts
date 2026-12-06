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
import { createProject, createTask, setTaskAi, updateProject } from "../services/taskService.js";
import { setRoutineConfig } from "../services/aiRoutineService.js";
import { askAiQuestions, startAiStep } from "../services/aiService.js";
import { setBackgroundRunner } from "../lib/email/provider.js";

/** Route REST Cloudflare POST /tasks/:taskId/ai/answer e commenti tipizzati. */

const env = { JWT_SECRET: process.env.JWT_SECRET! } as any;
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
  return {
    project,
    task,
    managerToken: await signAccessToken(env, { sub: manager.id, email: manager.email }),
    adminToken: await signAccessToken(env, { sub: admin.id, email: admin.email }),
    outsiderToken: await signAccessToken(env, { sub: outsider.id, email: outsider.email }),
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

describe("REST Cloudflare POST /tasks/:taskId/ai/answer", () => {
  it("il membro risponde: commento ai_answer, attesa azzerata, triage riavviato con resume", async () => {
    const app = buildRestApp();
    const { task, managerToken } = await setup();
    const res = await call(app, "POST", `/tasks/${task.id}/ai/answer`, managerToken, { answers: [{ questionId: "q1", optionId: "A" }] });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.comment).toMatchObject({ kind: "ai_answer", authorRole: "member" });
    expect(body.task.ai.waiting).toBeNull();
    await Promise.all(pending);
    expect(fires).toHaveLength(1);
    expect(fires[0].body.text).toContain('"resume": true');

    const comments = (await (await call(app, "GET", `/tasks/${task.id}/comments`, managerToken)).json()) as any[];
    expect(comments.map((c: any) => c.kind)).toEqual(["ai_question", "ai_answer"]);
  });

  it("errori: input non valido 400, non in attesa 409, fuori progetto 403", async () => {
    const app = buildRestApp();
    const { task, managerToken, adminToken, outsiderToken } = await setup();
    const post = (token: string, body: unknown) => call(app, "POST", `/tasks/${task.id}/ai/answer`, token, body);
    expect((await post(managerToken, { answers: [{ questionId: "q1", optionId: "Z" }] })).status).toBe(400);
    expect((await post(managerToken, { answers: "x" })).status).toBe(400);
    expect((await post(outsiderToken, { answers: [] })).status).toBe(403);
    expect((await post(adminToken, { answers: [] })).status).toBe(201);
    expect((await post(adminToken, { answers: [] })).status).toBe(409);
  });

  it("un commento libero dal REST vale come risposta", async () => {
    const app = buildRestApp();
    const { task, managerToken } = await setup();
    const res = await call(app, "POST", `/tasks/${task.id}/comments`, managerToken, { body: "1A" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ kind: "comment", authorRole: "member", structured: null });
    await Promise.all(pending);
    expect(fires).toHaveLength(1);
  });
});
