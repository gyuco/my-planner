import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { TaskCard, type BoardTask } from "./TaskCard";

function task(ai: BoardTask["ai"]): BoardTask {
  return {
    id: "t1",
    projectId: "p1",
    title: "Task di prova",
    type: "feature",
    priority: "medium",
    status: "in_progress",
    ai,
  } as unknown as BoardTask;
}

const session = {
  step: "coder" as const,
  firedAt: "2026-12-06T01:05:26.092Z",
  sessionUrl: "https://claude.ai/code/cse_01X",
  outcome: null,
  closedAt: null,
};
const sessions = [session];
const base = { enabled: true, steps: ["coder" as const], notify: "end" as const, watcherId: null, watcherName: null, note: null };

function renderCard(t: BoardTask) {
  return render(
    <LanguageProvider>
      <TaskCard task={t} />
    </LanguageProvider>,
  );
}

describe("TaskCard: link alla sessione Claude", () => {
  afterEach(cleanup);

  it("mostra il link alla sessione quando un passo AI e' in corso", () => {
    const { container } = renderCard(task({ ...base, sessions, running: { step: "coder", startedAt: new Date().toISOString() } }));
    const link = container.querySelector("a.task-card-session");
    expect(link?.getAttribute("href")).toBe("https://claude.ai/code/session_01X");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("nessun link senza passo in corso o con host non valido", () => {
    const { container, rerender } = renderCard(task({ ...base, sessions, running: null }));
    expect(container.querySelector("a.task-card-session")).toBeNull();
    rerender(
      <LanguageProvider>
        <TaskCard
          task={task({
            ...base,
            sessions: [{ ...session, sessionUrl: "https://evil.example/code/session_01X" }],
            running: { step: "coder", startedAt: new Date().toISOString() },
          })}
        />
      </LanguageProvider>,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("TaskCard: domande del triage", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("badge \"In attesa di risposta\" sul task in attesa (al posto del passo in attesa)", () => {
    const waiting = { ...base, steps: ["triage" as const], running: null, failure: null, sessions: [], askRounds: 1,
      waiting: { commentId: "c1", round: 1, askedAt: "2026-12-06T10:00:00.000Z" } };
    renderCard({ ...task(waiting), status: "draft" } as BoardTask);
    expect(screen.getByText(/In attesa di risposta/)).toBeTruthy();
  });

  it("nessun badge di attesa senza domande in attesa", () => {
    renderCard({ ...task({ ...base, steps: ["triage" as const], running: null, failure: null, sessions: [], waiting: null }), status: "draft" } as BoardTask);
    expect(screen.queryByText(/In attesa di risposta/)).toBeNull();
  });
});
