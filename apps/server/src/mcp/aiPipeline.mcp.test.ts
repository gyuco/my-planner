import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createGlobalMcpServer } from "./server.js";
import { createProject, createTask, setTaskAi, updateProject } from "../services/taskService.js";
import { createUser } from "../services/userService.js";

/** MCP, lotto D: modalita' dei passi e PR del coder in get_task, repository dei progetti in list_projects e work_ai_queue. */

function parse(result: any) {
  const text = result.content?.[0]?.text;
  return text ? JSON.parse(text) : undefined;
}

async function connect(userId: string) {
  const server = createGlobalMcpServer(userId);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.1" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

async function setup() {
  const project = await createProject("Clinica");
  await updateProject(project.id, {
    repos: [
      { repo: "gyuco/clinica", primary: true },
      { repo: "gyuco/docs", primary: false },
    ],
    aiPreset: "full_approval",
  });
  const admin = await createUser({ email: "admin@test.dev", password: "password-123", role: "admin" });
  return { project, admin, client: await connect(admin.id) };
}

describe("MCP lotto D", () => {
  it("get_task espone ai.pipeline e ai.prFromAiCoder", async () => {
    const { project, admin, client } = await setup();
    const task = await createTask(project.id, { title: "Login rotto" });
    await setTaskAi(task.id, { enabled: true }, admin.id);
    const got = parse(await client.callTool({ name: "get_task", arguments: { projectId: project.id, taskId: task.id } }));
    expect(got.ai.pipeline).toEqual({ triage: "auto", coder: "manual", reviewer: "auto" });
    expect(got.ai.prFromAiCoder).toBe(false);
  });

  it("list_projects espone repos e aiPreset; work_ai_queue elenca i repo, i non primary in sola lettura", async () => {
    const { project, client } = await setup();
    const projects = parse(await client.callTool({ name: "list_projects", arguments: {} }));
    expect(projects[0]).toMatchObject({
      repoUrl: "https://github.com/gyuco/clinica",
      repos: [
        { repo: "gyuco/clinica", primary: true },
        { repo: "gyuco/docs", primary: false },
      ],
      aiPreset: "full_approval",
    });

    const prompt = await client.getPrompt({ name: "work_ai_queue", arguments: { projectId: project.id } });
    const text = (prompt.messages[0].content as any).text as string;
    expect(text).toContain("https://github.com/gyuco/clinica");
    expect(text).toMatch(/gyuco\/docs[^\n]*sola lettura/);
    expect(text).toContain("ai.pipeline");
  });
});
