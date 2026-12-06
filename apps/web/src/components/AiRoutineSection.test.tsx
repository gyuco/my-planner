import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { AiRoutineConfig, Project } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  const config: AiRoutineConfig = {
    configured: false,
    routineId: null,
    lastFiredAt: null,
    lastError: null,
    lastSessionUrl: null,
    prompt: "prompt",
  };
  return { ...actual, getAiRoutine: vi.fn(async () => config) };
});

import { AiRoutineSection } from "./AiRoutineSection";

const base: Project = { id: "p1", name: "MIA", archived: false, createdAt: "2026-12-06T00:00:00.000Z" };

function renderSection(project: Project) {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <ToastProvider>
          <AiRoutineSection project={project} />
        </ToastProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe("AiRoutineSection", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("senza repository GitHub la routine non si puo' salvare", () => {
    renderSection({ ...base, repoUrl: null });
    fireEvent.change(screen.getByLabelText(/id routine/i), { target: { value: "trig_01ABCDEFGHJK" } });
    expect(screen.getByRole("button", { name: /salva routine/i })).toHaveProperty("disabled", true);
    expect(screen.getByText(/imposta prima il repository github/i)).toBeTruthy();
  });

  it("con il repository la routine si puo' salvare", () => {
    renderSection({ ...base, repoUrl: "https://github.com/gyuco/mia" });
    fireEvent.change(screen.getByLabelText(/id routine/i), { target: { value: "trig_01ABCDEFGHJK" } });
    expect(screen.getByRole("button", { name: /salva routine/i })).toHaveProperty("disabled", false);
  });
});
