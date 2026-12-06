import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Project } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  listProjectTokens: vi.fn(async () => []),
  listProjectStatuses: vi.fn(async () => []),
}));

import { ProjectSettingsModal } from "./ProjectSettingsModal";

const project: Project = {
  id: "p1",
  name: "MIA",
  archived: false,
  createdAt: "2026-12-06T00:00:00.000Z",
  repoUrl: "https://github.com/gyuco/mia",
};

describe("ProjectSettingsModal", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("le routine sono globali: nessuna sezione routine nel progetto, il repository resta", () => {
    render(
      <MemoryRouter>
        <LanguageProvider>
          <ToastProvider>
            <ProjectSettingsModal project={project} isAdmin onClose={() => {}} onChanged={() => {}} />
          </ToastProvider>
        </LanguageProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText("Repository GitHub")).toBeTruthy();
    expect(screen.queryByText(/Avvio automatico AI/)).toBeNull();
    expect(screen.queryByLabelText(/ID routine/i)).toBeNull();
  });
});
