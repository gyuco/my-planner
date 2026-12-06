import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { AiRoutineConfig, AiRoutineStep } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

const api = vi.hoisted(() => ({ getAiRoutines: vi.fn(), startClaudeSession: vi.fn() }));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), ...api }));

import { ClaudeSessionModal } from "./ClaudeSessionModal";

const cfg = (step: AiRoutineStep, configured: boolean): AiRoutineConfig => ({
  step,
  configured,
  routineId: configured ? "trig_01ABCDEFGHJK" : null,
  lastFiredAt: null,
  lastError: null,
  lastSessionUrl: null,
  prompt: "p",
});

function renderModal() {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <ToastProvider>
          <ClaudeSessionModal projectId="p1" onClose={() => {}} />
        </ToastProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe("ClaudeSessionModal: routine globale Sessione interattiva", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("routine non configurata: messaggio con il link alla pagina Routine AI, nessun modulo", async () => {
    api.getAiRoutines.mockResolvedValue([cfg("triage", true), cfg("coder", true), cfg("reviewer", true), cfg("interactive", false)]);
    renderModal();
    const link = await screen.findByRole("link", { name: /Routine AI/ });
    expect(link.getAttribute("href")).toBe("/settings/ai-routines");
    expect(screen.getByText(/non è configurata/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Avvia sessione" })).toBeNull();
  });

  it("routine configurata: modulo per la richiesta", async () => {
    api.getAiRoutines.mockResolvedValue([cfg("interactive", true)]);
    renderModal();
    expect(await screen.findByRole("button", { name: "Avvia sessione" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Routine AI/ })).toBeNull();
  });
});
