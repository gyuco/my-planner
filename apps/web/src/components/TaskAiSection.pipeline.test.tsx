import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Task, TaskAi } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

const api = vi.hoisted(() => ({ dispatchAiTask: vi.fn(), getTask: vi.fn(), setTaskAi: vi.fn() }));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), ...api }));

import { TaskAiSection } from "./TaskAiSection";

/** Lotto D: preset e modalita' dei passi al posto delle checkbox, Avvia per i passi manual. */

const baseAi: TaskAi = {
  enabled: true,
  steps: ["triage", "coder", "reviewer"],
  notify: "end",
  watcherId: null,
  watcherName: null,
  note: null,
  running: null,
  rejectCount: 0,
  failure: null,
  branch: null,
  prUrl: null,
  sessions: [],
  pipeline: { triage: "auto", coder: "manual", reviewer: "auto" },
  prFromAiCoder: false,
};

const task = (extra: Partial<TaskAi> = {}, status = "draft"): Task =>
  ({ id: "t1", projectId: "p1", title: "Login rotto", status, ai: { ...baseAi, ...extra } }) as unknown as Task;

function renderSection(t: Task, isAdmin = true, onSaved = vi.fn()) {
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

const select = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;

describe("TaskAiSection: preset e modalita' dei passi", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("mostra il preset e le tre modalita' al posto delle checkbox dei passi", () => {
    renderSection(task());
    expect(select("Preset").value).toBe("full_approval");
    expect(screen.getByRole("option", { name: "Completo con approvazione" })).toBeTruthy();
    expect(select("Modalità Triage").value).toBe("auto");
    expect(select("Modalità Coder").value).toBe("manual");
    expect(select("Modalità Reviewer").value).toBe("auto");
    expect(screen.queryByRole("checkbox", { name: /Triage/ })).toBeNull();
  });

  it("scegliere un preset imposta le modalita'; salvare invia la pipeline", async () => {
    api.setTaskAi.mockResolvedValue(task({ pipeline: { triage: "off", coder: "auto", reviewer: "off" }, steps: ["coder"] }));
    renderSection(task());
    fireEvent.change(select("Preset"), { target: { value: "coder_only" } });
    expect(select("Modalità Triage").value).toBe("off");
    expect(select("Modalità Coder").value).toBe("auto");
    expect(select("Modalità Reviewer").value).toBe("off");
    fireEvent.click(screen.getByRole("button", { name: "Salva gestione AI" }));
    await waitFor(() =>
      expect(api.setTaskAi).toHaveBeenCalledWith("t1", {
        enabled: true,
        pipeline: { triage: "off", coder: "auto", reviewer: "off" },
        notify: "end",
        note: null,
      }),
    );
  });

  it("cambiare una sola modalita' rende il preset personalizzato; tutti off non si salva", async () => {
    renderSection(task());
    fireEvent.change(select("Modalità Triage"), { target: { value: "manual" } });
    expect(select("Preset").value).toBe("custom");
    fireEvent.change(select("Modalità Triage"), { target: { value: "off" } });
    fireEvent.change(select("Modalità Coder"), { target: { value: "off" } });
    fireEvent.change(select("Modalità Reviewer"), { target: { value: "off" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva gestione AI" }));
    expect(await screen.findByText("Scegli almeno un passo")).toBeTruthy();
    expect(api.setTaskAi).not.toHaveBeenCalled();
  });

  it("task mai configurato: attivando si propone il preset del progetto e si salva senza pipeline", async () => {
    const fresh = task({ enabled: false, steps: [], pipeline: { triage: "off", coder: "off", reviewer: "off" } });
    api.setTaskAi.mockResolvedValue(task());
    renderSection(fresh);
    fireEvent.click(screen.getByRole("checkbox", { name: "Gestisci con un modello AI" }));
    expect(select("Preset").value).toBe("project");
    expect(screen.getByRole("option", { name: "Predefinito del progetto" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Salva gestione AI" }));
    await waitFor(() => expect(api.setTaskAi).toHaveBeenCalledWith("t1", { enabled: true, notify: "end", note: null }));
  });

  it("chi non e' admin vede le modalita' in sola lettura", () => {
    renderSection(task(), false);
    expect(screen.getByText(/Coder \(manuale\)/)).toBeTruthy();
    expect(screen.queryByLabelText("Preset")).toBeNull();
  });
});

describe("TaskAiSection: Avvia per un passo manual", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("passo in attesa manual: pulsante Avvia (senza force) al posto di Avvia ora", async () => {
    const reloaded = task({}, "todo");
    api.dispatchAiTask.mockResolvedValue({ fired: true, taskId: "t1", step: "coder", sessionUrl: null, reason: null });
    api.getTask.mockResolvedValue(reloaded);
    const onSaved = vi.fn();
    renderSection(task({}, "todo"), true, onSaved);
    expect(screen.getByText(/Coder in modalità manuale/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Avvia ora" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Avvia Coder" }));
    await waitFor(() => expect(api.dispatchAiTask).toHaveBeenCalledWith("t1", { force: false }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(reloaded));
  });

  it("passo auto: resta Avvia ora; il manager non vede Avvia", () => {
    renderSection(task({}, "draft"));
    expect(screen.getByRole("button", { name: "Avvia ora" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Avvia Coder" })).toBeNull();
    cleanup();
    renderSection(task({}, "todo"), false);
    expect(screen.queryByRole("button", { name: "Avvia Coder" })).toBeNull();
  });
});
