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
