import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserAccount } from "@my-planner/core";
import { prisma } from "../lib/prisma.js";
import { setBackgroundRunner, setSmtpSocketFactory } from "../lib/email/provider.js";
import { setSecretKeyProvider } from "../lib/secretBox.js";
import { addComment, createProject, createTask, moveTask, setTaskAi, updateTask } from "./taskService.js";
import { completeAiStep } from "./aiService.js";
import { createUser } from "./userService.js";
import {
  getActiveEmailConfig,
  getEmailSettings,
  sendTestEmail,
  updateEmailSettings,
  type EmailSettingsInput,
} from "./emailSettingsService.js";
import type { Actor } from "./notificationService.js";
import { createFakeSmtp, decodeMimeBodies } from "../lib/email/fakeSmtp.js";

/**
 * Email di notifica: config SMTP cifrata, destinatari = chi vede la notifica
 * in-app, e soprattutto mai un errore che risalga alla mutazione.
 */

const smtpInput: EmailSettingsInput = {
  enabled: true,
  host: "smtp.example.com",
  port: 465,
  security: "tls",
  username: "bot@example.com",
  password: "app-password",
  fromAddress: "bot@example.com",
  fromName: "my-planner",
  appUrl: "https://planner.example.com/",
};

let background: Promise<unknown>[] = [];
const flush = () => Promise.all(background);

beforeEach(() => {
  background = [];
  setBackgroundRunner((task) => background.push(task));
});

afterEach(() => {
  setSmtpSocketFactory(null);
  setSecretKeyProvider(() => process.env.JWT_SECRET ?? null);
});

function userActor(account: UserAccount): Actor {
  return { type: "user", id: account.id };
}

async function createTestUser(email: string, role: "admin" | "manager" = "admin", projectIds: string[] = []) {
  return createUser({ email, password: "password123", role, firstName: "Test", lastName: email.split("@")[0], projectIds: role === "manager" ? projectIds : undefined });
}

describe("emailSettingsService", () => {
  it("restituisce default disattivati se non configurato", async () => {
    expect(await getEmailSettings()).toMatchObject({ enabled: false, configured: false, passwordSet: false });
  });

  it("salva la password cifrata e non la espone mai", async () => {
    const settings = await updateEmailSettings(smtpInput);
    expect(settings).toMatchObject({ configured: true, passwordSet: true, appUrl: "https://planner.example.com" });
    expect(JSON.stringify(settings)).not.toContain("app-password");

    const row = await prisma.emailSettings.findUniqueOrThrow({ where: { id: "singleton" } });
    expect(row.passwordEnc).toMatch(/^v1:/);
    expect(row.passwordEnc).not.toContain("app-password");
  });

  it("password vuota mantiene quella salvata, senza username viene rimossa", async () => {
    await updateEmailSettings(smtpInput);
    const before = await prisma.emailSettings.findUniqueOrThrow({ where: { id: "singleton" } });

    await updateEmailSettings({ ...smtpInput, password: "" });
    const kept = await prisma.emailSettings.findUniqueOrThrow({ where: { id: "singleton" } });
    expect(kept.passwordEnc).toBe(before.passwordEnc);

    const cleared = await updateEmailSettings({ ...smtpInput, username: "", password: undefined });
    expect(cleared.passwordSet).toBe(false);
  });

  it("rifiuta config incomplete o insicure", async () => {
    await expect(updateEmailSettings({ ...smtpInput, host: "" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(updateEmailSettings({ ...smtpInput, password: undefined })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(updateEmailSettings({ ...smtpInput, security: "none" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(updateEmailSettings({ ...smtpInput, fromAddress: "x\r\n@y" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    // Disattivata si puo' salvare anche incompleta.
    await expect(updateEmailSettings({ ...smtpInput, enabled: false, host: "" })).resolves.toMatchObject({ enabled: false });
  });

  it("config non decifrabile (chiave cambiata) => nessun invio, nessun errore", async () => {
    setSmtpSocketFactory(createFakeSmtp().factory);
    await updateEmailSettings(smtpInput);
    setSecretKeyProvider(() => "chiave-diversa");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await getActiveEmailConfig()).toBeNull();
    spy.mockRestore();
  });

  it("email di prova: usa la config salvata e mappa gli errori SMTP", async () => {
    await updateEmailSettings({ ...smtpInput, enabled: false });
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await expect(sendTestEmail("admin@example.com")).resolves.toEqual({ ok: true, to: "admin@example.com" });
    expect(smtp.sessions[0].messages[0].to).toEqual(["admin@example.com"]);

    setSmtpSocketFactory(createFakeSmtp({ rejectAuth: true }).factory);
    await expect(sendTestEmail("admin@example.com")).rejects.toMatchObject({ code: "EMAIL_SEND_FAILED" });
  });
});

describe("emailNotificationService", () => {
  it("senza config SMTP non invia nulla e la notifica in-app resta", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    const author = await createTestUser("author@test.it");
    await createTestUser("other@test.it");
    const project = await createProject("Progetto");

    await createTask(project.id, { title: "Task" }, userActor(author));
    await flush();

    expect(background).toHaveLength(0);
    expect(smtp.connections).toHaveLength(0);
    expect(await prisma.taskEvent.count()).toBe(1);
  });

  it("con config disattivata non invia nulla", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings({ ...smtpInput, enabled: false });
    const author = await createTestUser("author@test.it");
    await createTestUser("other@test.it");
    const project = await createProject("Progetto");

    await createTask(project.id, { title: "Task" }, userActor(author));
    await flush();
    expect(smtp.connections).toHaveLength(0);
  });

  it("invia solo all'assegnatario, mai all'autore ne' agli altri utenti", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings(smtpInput);

    const project = await createProject("Alpha");
    const author = await createTestUser("author@test.it");
    await createTestUser("admin2@test.it");
    const manager = await createTestUser("manager@test.it", "manager", [project.id]);

    await createTask(project.id, { title: "Nuovo task", assigneeId: manager.id }, userActor(author));
    await flush();

    const [session] = smtp.sessions;
    expect(session.messages).toHaveLength(1);
    expect(session.messages[0].to).toEqual(["manager@test.it"]);
    expect(smtp.connections[0]).toEqual({ host: "smtp.example.com", port: 465, security: "tls" });

    const body = decodeMimeBodies(session.messages[0].data);
    expect(body).toContain('Test author ti ha assegnato il nuovo task "Nuovo task"');
    expect(body).toContain("https://planner.example.com");
  });

  it("senza assegnatario o se agisce l'assegnatario non invia nulla", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings(smtpInput);
    const project = await createProject("Alpha");
    const author = await createTestUser("author@test.it");
    await createTestUser("other@test.it");

    const free = await createTask(project.id, { title: "Libero" }, userActor(author));
    await moveTask(free.id, "todo", undefined, userActor(author));
    const own = await createTask(project.id, { title: "Mio", assigneeId: author.id }, userActor(author));
    await moveTask(own.id, "todo", undefined, userActor(author));
    await flush();

    expect(smtp.connections).toHaveLength(0);
  });

  it("invia al nuovo assegnatario e al cambio di stato fatto da altri", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings(smtpInput);
    const project = await createProject("Alpha");
    const author = await createTestUser("author@test.it");
    const assignee = await createTestUser("assignee@test.it");

    const task = await createTask(project.id, { title: "Task" }, userActor(author));
    await updateTask(task.id, { assigneeId: assignee.id }, userActor(author));
    await moveTask(task.id, "todo", undefined, userActor(author));
    await flush();

    const messages = smtp.sessions.flatMap((s) => s.messages);
    expect(messages.map((m) => m.to)).toEqual([["assignee@test.it"], ["assignee@test.it"]]);
    expect(decodeMimeBodies(messages[0].data)).toContain('Test author ti ha assegnato il task "Task"');
    expect(decodeMimeBodies(messages[1].data)).toContain('Test author ha spostato "Task" da Bozza a Da fare');
  });

  it("include il link diretto al task quando appUrl e' configurato", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings({ ...smtpInput, appUrl: "https://planner.example.com/" });
    const author = await createTestUser("author@test.it");
    const assignee = await createTestUser("other@test.it");
    const project = await createProject("Progetto");
    const task = await createTask(project.id, { title: "Task" }, userActor(author));
    await updateTask(task.id, { assigneeId: assignee.id }, userActor(author));
    await flush();

    const body = decodeMimeBodies(smtp.sessions.at(-1)!.messages[0].data);
    expect(body).toContain(`https://planner.example.com/projects/${project.id}?task=${task.id}`);
  });

  it("include l'estratto del commento, con HTML escapato", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings(smtpInput);
    const author = await createTestUser("author@test.it");
    const assignee = await createTestUser("other@test.it");
    const project = await createProject("Progetto");
    const task = await createTask(project.id, { title: "Task", assigneeId: assignee.id });
    await flush();
    background = [];

    await addComment(task.id, "<script>x</script> ciao", userActor(author));
    await flush();

    const last = smtp.sessions.at(-1)!.messages[0];
    const body = decodeMimeBodies(last.data);
    expect(body).toContain("&lt;script&gt;x&lt;/script&gt; ciao");
    // La parte text/plain resta testuale, solo l'HTML va escapato.
    expect(body).not.toMatch(/<blockquote[^>]*><script>/);
  });

  it("fine percorso AI: email a chi segue l'AI con il link alla pull request", async () => {
    const smtp = createFakeSmtp();
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings(smtpInput);
    const admin = await createTestUser("watcher@test.it");
    const project = await createProject("Progetto");
    const task = await createTask(project.id, { title: "Task AI" });
    await setTaskAi(task.id, { enabled: true, steps: ["coder"], notify: "end" }, admin.id);
    await moveTask(task.id, "todo");
    await flush();
    background = [];

    const prUrl = "https://github.com/gyuco/progetto/pull/3";
    await completeAiStep(task.id, "PR aperta", { type: "mcp" }, { branch: `claude/${task.id}`, prUrl });
    await flush();

    const sent = smtp.sessions.flatMap((s) => s.messages).filter((m) => decodeMimeBodies(m.data).includes("Lavoro AI completato"));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["watcher@test.it"]);
    const body = decodeMimeBodies(sent[0].data);
    expect(body).toContain(`Pull request: ${prUrl}`);
    expect(body).toContain(`<a href="${prUrl}">`);
    expect(body).toContain("segui la gestione AI");
  });

  it("un SMTP irraggiungibile non fa fallire la mutazione né la notifica", async () => {
    const smtp = createFakeSmtp({ failConnect: true });
    setSmtpSocketFactory(smtp.factory);
    await updateEmailSettings(smtpInput);
    const author = await createTestUser("author@test.it");
    const assignee = await createTestUser("other@test.it");
    const project = await createProject("Progetto");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const task = await createTask(project.id, { title: "Resiste", assigneeId: assignee.id }, userActor(author));
    await flush();

    expect(task.title).toBe("Resiste");
    expect(smtp.connections).toHaveLength(1);
    expect(await prisma.taskEvent.count()).toBe(1);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("invio email di notifica fallito"), expect.any(Error));
    spy.mockRestore();
  });
});
