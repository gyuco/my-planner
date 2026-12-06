import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Project } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

const api = vi.hoisted(() => ({
  listProjectTokens: vi.fn(async () => []),
  listProjectStatuses: vi.fn(async () => []),
  setProjectRepos: vi.fn(),
  setProjectAiPreset: vi.fn(),
}));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), ...api }));

import { ProjectSettingsModal } from "./ProjectSettingsModal";

/** Lotto D: piu' repository (uno principale) e preset AI predefinito nelle impostazioni del progetto. */

const project: Project = {
  id: "p1",
  name: "MIA",
  archived: false,
  createdAt: "2026-12-06T00:00:00.000Z",
  repoUrl: "https://github.com/gyuco/mia",
  repos: [{ repo: "gyuco/mia", primary: true }],
  aiPreset: null,
};

function renderModal(p: Project = project, onChanged = vi.fn()) {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <ToastProvider>
          <ProjectSettingsModal project={p} isAdmin onClose={() => {}} onChanged={onChanged} />
        </ToastProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe("ProjectSettingsModal: repository e preset AI", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("aggiunge un repository, sceglie il principale, ne rimuove uno e salva l'elenco", async () => {
    api.setProjectRepos.mockImplementation(async (_id: string, repos: unknown) => ({ ...project, repos }));
    const onChanged = vi.fn();
    renderModal(project, onChanged);
    const list = screen.getByRole("list", { name: "Repository del progetto" });
    expect(within(list).getByText("gyuco/mia")).toBeTruthy();
    expect((within(list).getByRole("radio", { name: "Principale: gyuco/mia" }) as HTMLInputElement).checked).toBe(true);

    fireEvent.change(screen.getByLabelText("Aggiungi un repository"), { target: { value: "gyuco/docs" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi repository" }));
    fireEvent.change(screen.getByLabelText("Aggiungi un repository"), { target: { value: "gyuco/old" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi repository" }));
    fireEvent.click(within(list).getByRole("radio", { name: "Principale: gyuco/docs" }));
    fireEvent.click(within(list).getByRole("button", { name: "Rimuovi gyuco/old" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva repository" }));

    await waitFor(() =>
      expect(api.setProjectRepos).toHaveBeenCalledWith("p1", [
        { repo: "gyuco/mia", primary: false },
        { repo: "gyuco/docs", primary: true },
      ]),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("il primo repository aggiunto diventa il principale", async () => {
    api.setProjectRepos.mockResolvedValue(project);
    renderModal({ ...project, repoUrl: null, repos: [] });
    fireEvent.change(screen.getByLabelText("Aggiungi un repository"), { target: { value: "gyuco/mia" } });
    fireEvent.click(screen.getByRole("button", { name: "Aggiungi repository" }));
    fireEvent.click(screen.getByRole("button", { name: "Salva repository" }));
    await waitFor(() => expect(api.setProjectRepos).toHaveBeenCalledWith("p1", [{ repo: "gyuco/mia", primary: true }]));
  });

  it("preset AI predefinito: mostra quello salvato (Completo fino a Done se assente) e lo salva", async () => {
    api.setProjectAiPreset.mockResolvedValue({ ...project, aiPreset: "triage_only" });
    renderModal();
    const preset = screen.getByLabelText("Preset AI predefinito") as HTMLSelectElement;
    expect(preset.value).toBe("full");
    fireEvent.change(preset, { target: { value: "triage_only" } });
    fireEvent.click(screen.getByRole("button", { name: "Salva preset" }));
    await waitFor(() => expect(api.setProjectAiPreset).toHaveBeenCalledWith("p1", "triage_only"));
  });
});
