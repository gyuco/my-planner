import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Task, TaskAi } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

const api = vi.hoisted(() => ({ dispatchAiTask: vi.fn(), getTask: vi.fn(), retryAiTask: vi.fn(), takeOverAiTask: vi.fn(), answerAiQuestions: vi.fn() }));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), ...api }));

import { TaskAiSection } from "./TaskAiSection";

const ai: TaskAi = {
  enabled: true,
  steps: ["triage", "coder", "reviewer"],
  notify: "end",
  watcherId: null,
  watcherName: null,
  note: null,
  running: null,
  rejectCount: 0,
  failure: null,
  branch: "claude/t1",
  prUrl: "https://github.com/gyuco/mia/pull/7",
  sessions: [
    { step: "reviewer", sessionUrl: "https://claude.ai/code/session_03", firedAt: "2026-12-06T12:00:00.000Z", outcome: null, closedAt: null },
    {
      step: "coder",
      sessionUrl: "https://claude.ai/code/cse_02",
      firedAt: "2026-12-06T11:00:00.000Z",
      outcome: "completed",
      closedAt: "2026-12-06T11:30:00.000Z",
    },
    { step: "interactive", sessionUrl: null, firedAt: "2026-12-06T10:00:00.000Z", outcome: "interactive", closedAt: "2026-12-06T10:00:00.000Z" },
  ],
};

const task = (extra: Partial<TaskAi> = {}): Task =>
  ({ id: "t1", projectId: "p1", title: "Login rotto", status: "testing", ai: { ...ai, ...extra } }) as unknown as Task;

function renderSection(t: Task, isAdmin: boolean, onSaved = vi.fn()) {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <ToastProvider>
          <TaskAiSection task={t} isAdmin={isAdmin} onSaved={onSaved} />
        </ToastProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe("TaskAiSection: branch, PR, storico sessioni, Avvia ora", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  for (const isAdmin of [true, false]) {
    it(`mostra branch, link alla PR e storico delle sessioni (${isAdmin ? "admin" : "manager"})`, () => {
      renderSection(task(), isAdmin);
      expect(screen.getByText("claude/t1")).toBeTruthy();
      const pr = screen.getByRole("link", { name: /pull\/7/ });
      expect(pr.getAttribute("href")).toBe("https://github.com/gyuco/mia/pull/7");
      expect(pr.getAttribute("target")).toBe("_blank");
      expect(pr.getAttribute("rel")).toBe("noopener noreferrer");

      const history = screen.getByRole("list", { name: "Storico sessioni" });
      const rows = within(history).getAllByRole("listitem");
      expect(rows).toHaveLength(3);
      expect(rows[0].textContent).toContain("Reviewer");
      expect(rows[0].textContent).toContain("aperta");
      expect(rows[1].textContent).toContain("Coder");
      expect(rows[1].textContent).toContain("completata");
      expect(within(rows[1]).getByRole("link").getAttribute("href")).toBe("https://claude.ai/code/session_02");
      expect(rows[2].textContent).toContain("Sessione interattiva");
      expect(within(rows[2]).queryByRole("link")).toBeNull();
    });
  }

  it("senza branch, PR e sessioni non mostra quelle righe", () => {
    renderSection(task({ branch: null, prUrl: null, sessions: [] }), true);
    expect(screen.queryByText("Branch")).toBeNull();
    expect(screen.queryByRole("list", { name: "Storico sessioni" })).toBeNull();
  });

  it("una PR fuori da GitHub non diventa un link", () => {
    renderSection(task({ prUrl: "https://evil.example/pull/7" }), true);
    expect(screen.queryByRole("link", { name: /pull\/7/ })).toBeNull();
  });

  it("Avvia ora solo per l'admin: avvia la routine del task e ricarica il task", async () => {
    const reloaded = task({ sessions: [] });
    api.dispatchAiTask.mockResolvedValue({ fired: true, taskId: "t1", step: "reviewer", sessionUrl: null, reason: null });
    api.getTask.mockResolvedValue(reloaded);
    const onSaved = vi.fn();
    renderSection(task(), true, onSaved);
    fireEvent.click(screen.getByRole("button", { name: "Avvia ora" }));
    await waitFor(() => expect(api.dispatchAiTask).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(reloaded));
    expect(await screen.findByText(/Routine avviata/)).toBeTruthy();

    cleanup();
    renderSection(task(), false);
    expect(screen.queryByRole("button", { name: "Avvia ora" })).toBeNull();
  });

  it("Avvia ora senza avvio: mostra il motivo", async () => {
    api.dispatchAiTask.mockResolvedValue({ fired: false, taskId: "t1", step: "reviewer", sessionUrl: null, reason: "Routine Reviewer non configurata" });
    api.getTask.mockResolvedValue(task());
    renderSection(task(), true);
    fireEvent.click(screen.getByRole("button", { name: "Avvia ora" }));
    expect(await screen.findByText(/Routine Reviewer non configurata/)).toBeTruthy();
  });
});

describe("TaskAiSection: task bloccato, Rilancia e Prendo io", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  const blocked = () =>
    task({
      failure: { at: "2026-12-06T10:42:00.000Z", reason: "Test rossi" },
      blocked: { step: "coder", cause: "ai_fail", reason: "Test rossi", at: "2026-12-06T10:42:00.000Z", sessionUrl: null },
    });

  it("mostra passo e motivo del blocco; l'admin vede Rilancia (con nota) e Prendo io, non Avvia ora", () => {
    renderSection(blocked(), true);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Coder");
    expect(status.textContent).toContain("Test rossi");
    expect(screen.getByRole("button", { name: "Rilancia" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prendo io" })).toBeTruthy();
    expect(screen.getByLabelText("Nota per il rilancio (facoltativa)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Avvia ora" })).toBeNull();
  });

  it("il manager vede il blocco ma non le azioni di sblocco", () => {
    renderSection(blocked(), false);
    expect(screen.getByRole("status").textContent).toContain("Test rossi");
    expect(screen.queryByRole("button", { name: "Rilancia" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prendo io" })).toBeNull();
  });

  it("Rilancia invia la nota e ricarica il task", async () => {
    const reloaded = task();
    api.retryAiTask.mockResolvedValue({ fired: true, taskId: "t1", step: "coder", sessionUrl: null, reason: null });
    api.getTask.mockResolvedValue(reloaded);
    const onSaved = vi.fn();
    renderSection(blocked(), true, onSaved);
    fireEvent.change(screen.getByLabelText("Nota per il rilancio (facoltativa)"), { target: { value: "  Usa il mock  " } });
    fireEvent.click(screen.getByRole("button", { name: "Rilancia" }));
    await waitFor(() => expect(api.retryAiTask).toHaveBeenCalledWith("t1", "Usa il mock"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(reloaded));
    expect(await screen.findByText(/Passo rilanciato/)).toBeTruthy();
  });

  it("Rilancia senza nota passa null; se non parte mostra il motivo", async () => {
    api.retryAiTask.mockResolvedValue({ fired: false, taskId: "t1", step: "coder", sessionUrl: null, reason: "Avvio della routine fallito (HTTP 500)" });
    api.getTask.mockResolvedValue(blocked());
    renderSection(blocked(), true);
    fireEvent.click(screen.getByRole("button", { name: "Rilancia" }));
    await waitFor(() => expect(api.retryAiTask).toHaveBeenCalledWith("t1", null));
    expect(await screen.findByText(/HTTP 500/)).toBeTruthy();
  });

  it("Prendo io sblocca e passa il task all'utente", async () => {
    const updated = task({ steps: ["triage", "reviewer"] });
    api.takeOverAiTask.mockResolvedValue(updated);
    const onSaved = vi.fn();
    renderSection(blocked(), true, onSaved);
    fireEvent.click(screen.getByRole("button", { name: "Prendo io" }));
    await waitFor(() => expect(api.takeOverAiTask).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
    expect(await screen.findByText(/Il task e' tuo/)).toBeTruthy();
  });
});

describe("TaskAiSection: task in attesa delle risposte al triage", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  const waitingTask = () =>
    ({
      ...task({ waiting: { commentId: "c1", round: 2, askedAt: "2026-12-06T10:00:00.000Z" }, askRounds: 2 }),
      status: "draft",
    }) as Task;

  for (const isAdmin of [true, false]) {
    it(`mostra l'attesa e Rilancia analisi (risposta vuota) e ricarica il task (${isAdmin ? "admin" : "manager"})`, async () => {
      const reloaded = task({ waiting: null });
      api.answerAiQuestions.mockResolvedValue({ comment: { id: "c2" }, task: reloaded });
      const onSaved = vi.fn();
      renderSection(waitingTask(), isAdmin, onSaved);
      expect(screen.getByText(/round 2 di 3/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Rilancia analisi" }));
      await waitFor(() => expect(api.answerAiQuestions).toHaveBeenCalledWith("t1", []));
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith(reloaded));
    });
  }

  it("senza attesa niente Rilancia analisi", () => {
    renderSection(task(), true);
    expect(screen.queryByRole("button", { name: "Rilancia analisi" })).toBeNull();
  });
});
