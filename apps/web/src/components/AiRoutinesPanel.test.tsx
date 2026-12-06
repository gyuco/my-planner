import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { AiRoutineConfig, AiRoutineStep } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

const cfg = (step: AiRoutineStep, extra: Partial<AiRoutineConfig> = {}): AiRoutineConfig => ({
  step,
  configured: false,
  routineId: null,
  lastFiredAt: null,
  lastError: null,
  lastSessionUrl: null,
  prompt: `PROMPT ${step.toUpperCase()}`,
  ...extra,
});

const api = vi.hoisted(() => ({
  getAiRoutines: vi.fn(),
  saveAiRoutine: vi.fn(),
  removeAiRoutine: vi.fn(),
}));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));

vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), ...api }));
vi.mock("../lib/clipboard", () => clipboard);

import { AiRoutinesPanel } from "./AiRoutinesPanel";

function renderPanel() {
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <ToastProvider>
          <AiRoutinesPanel />
        </ToastProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}

describe("AiRoutinesPanel (Impostazioni > Routine AI)", () => {
  beforeEach(() => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "it");
    api.getAiRoutines.mockResolvedValue([
      cfg("triage"),
      cfg("coder", {
        configured: true,
        routineId: "trig_01CODERBBBBB",
        lastFiredAt: "2026-12-06T10:00:00.000Z",
        lastError: "Limite di avvii raggiunto",
        lastSessionUrl: "https://claude.ai/code/session_01X",
      }),
      cfg("reviewer"),
      cfg("interactive"),
    ]);
    api.saveAiRoutine.mockImplementation(async (step: AiRoutineStep, input: { routineId: string }) =>
      cfg(step, { configured: true, routineId: "trig_01TRIAGEAAAA" }),
    );
    api.removeAiRoutine.mockImplementation(async (step: AiRoutineStep) => cfg(step));
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("una scheda per routine con stato, ultimo avvio, ultimo errore e link all'ultima sessione", async () => {
    renderPanel();
    const triage = await screen.findByRole("region", { name: "Triage" });
    expect(within(triage).getByText("Non configurata")).toBeTruthy();
    for (const name of ["Coder", "Reviewer", "Sessione interattiva"]) {
      expect(screen.getByRole("region", { name })).toBeTruthy();
    }
    const coder = screen.getByRole("region", { name: "Coder" });
    expect(within(coder).getByText("Configurata")).toBeTruthy();
    expect((within(coder).getByLabelText("ID routine o Fire URL") as HTMLInputElement).value).toBe("trig_01CODERBBBBB");
    expect(within(coder).getByLabelText(/token/i).getAttribute("type")).toBe("password");
    expect(within(coder).getByText(/Limite di avvii raggiunto/)).toBeTruthy();
    const session = within(coder).getByRole("link", { name: /ultima sessione/i });
    expect(session.getAttribute("href")).toBe("https://claude.ai/code/session_01X");
    expect(session.getAttribute("rel")).toBe("noopener noreferrer");
    // Rimuovi solo sulle routine configurate.
    expect(within(coder).getByRole("button", { name: "Rimuovi" })).toBeTruthy();
    expect(within(triage).queryByRole("button", { name: "Rimuovi" })).toBeNull();
  });

  it("salva ID (o Fire URL) e token della routine del passo; token facoltativo se gia' salvato", async () => {
    renderPanel();
    const triage = await screen.findByRole("region", { name: "Triage" });
    const fireUrl = "https://api.anthropic.com/v1/claude_code/routines/trig_01TRIAGEAAAA/fire";
    fireEvent.change(within(triage).getByLabelText("ID routine o Fire URL"), { target: { value: fireUrl } });
    fireEvent.change(within(triage).getByLabelText(/token/i), { target: { value: "sk-ant-oat01-test-token-0123456789" } });
    fireEvent.click(within(triage).getByRole("button", { name: "Salva" }));
    await waitFor(() =>
      expect(api.saveAiRoutine).toHaveBeenCalledWith("triage", { routineId: fireUrl, token: "sk-ant-oat01-test-token-0123456789" }),
    );
    await waitFor(() => expect(within(triage).getByText("Configurata")).toBeTruthy());

    const coder = screen.getByRole("region", { name: "Coder" });
    fireEvent.click(within(coder).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(api.saveAiRoutine).toHaveBeenCalledWith("coder", { routineId: "trig_01CODERBBBBB", token: null }));
  });

  it("rimuove la routine e copia il prompt della scheda", async () => {
    renderPanel();
    const coder = await screen.findByRole("region", { name: "Coder" });
    fireEvent.click(within(coder).getByRole("button", { name: "Copia prompt" }));
    await waitFor(() => expect(clipboard.copyText).toHaveBeenCalledWith("PROMPT CODER"));
    fireEvent.click(within(coder).getByRole("button", { name: "Rimuovi" }));
    await waitFor(() => expect(api.removeAiRoutine).toHaveBeenCalledWith("coder"));
    await waitFor(() => expect(within(coder).getByText("Non configurata")).toBeTruthy());
  });

  it("guida 'Come creare le routine' con i link in una nuova scheda", async () => {
    renderPanel();
    await screen.findByRole("region", { name: "Triage" });
    const guide = screen.getByRole("region", { name: "Come creare le routine" });
    const hrefs = within(guide)
      .getAllByRole("link")
      .map((a) => {
        expect(a.getAttribute("target")).toBe("_blank");
        expect(a.getAttribute("rel")).toBe("noopener noreferrer");
        return a.getAttribute("href");
      });
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "https://claude.ai/customize/connectors",
        "https://github.com/apps/claude/installations/select_target",
        "https://claude.ai/code/routines",
        "https://code.claude.com/docs/en/cloud-environments",
        "https://code.claude.com/docs/en/routines",
      ]),
    );
    expect(guide.textContent).toContain("My Planner – Triage");
    expect(guide.textContent).toContain("Generate token");
    expect(guide.textContent).toContain("Opus");
    expect(guide.textContent).toContain("30 avvii API all'ora");
  });
});
