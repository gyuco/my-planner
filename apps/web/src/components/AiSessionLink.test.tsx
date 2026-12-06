import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { TaskAi } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { AiSessionLink } from "./AiSessionLink";

const baseAi: TaskAi = {
  enabled: true,
  steps: ["coder"],
  notify: "end",
  watcherId: null,
  watcherName: null,
  note: null,
  running: null,
  sessions: [
    {
      step: "coder",
      firedAt: "2026-12-06T01:05:26.092Z",
      sessionUrl: "https://claude.ai/code/cse_01JKaT9byoMiyGD3256Qtavd",
      outcome: null,
      closedAt: null,
    },
  ],
};
const session = baseAi.sessions![0];

function renderLink(ai: TaskAi | null | undefined) {
  return render(
    <LanguageProvider>
      <AiSessionLink ai={ai} />
    </LanguageProvider>,
  );
}

describe("AiSessionLink", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("mostra 'Apri sessione' verso la sessione normalizzata, in una nuova scheda", () => {
    renderLink(baseAi);
    const link = screen.getByRole("link", { name: /apri sessione/i });
    expect(link.getAttribute("href")).toBe("https://claude.ai/code/session_01JKaT9byoMiyGD3256Qtavd");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    // Passo e orario dell'ultimo avvio.
    expect(screen.getByText(/coder · /i)).toBeTruthy();
    expect(screen.queryByText(/in corso/i)).toBeNull();
  });

  it("segnala 'in corso' quando ai.running e' valorizzato", () => {
    renderLink({ ...baseAi, running: { step: "coder", startedAt: new Date().toISOString() } });
    expect(screen.getByText(/in corso/i)).toBeTruthy();
  });

  it("non mostra nulla senza sessioni o con sessionUrl vuoto", () => {
    const { container, rerender } = renderLink({ ...baseAi, sessions: [] });
    expect(container.textContent).toBe("");
    rerender(
      <LanguageProvider>
        <AiSessionLink ai={{ ...baseAi, sessions: [{ ...session, sessionUrl: "" }] }} />
      </LanguageProvider>,
    );
    expect(container.textContent).toBe("");
    rerender(
      <LanguageProvider>
        <AiSessionLink ai={null} />
      </LanguageProvider>,
    );
    expect(container.textContent).toBe("");
  });

  it("non rende cliccabile una URL fuori da https://claude.ai/", () => {
    const { container } = renderLink({
      ...baseAi,
      sessions: [{ ...session, sessionUrl: "https://evil.example/code/session_01X" }],
    });
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });
});
