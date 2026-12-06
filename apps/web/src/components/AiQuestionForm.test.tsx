import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AiQuestionSet, Comment } from "@my-planner/core";
import { LanguageProvider } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/config";
import { ToastProvider } from "../lib/toast";

const api = vi.hoisted(() => ({ answerAiQuestions: vi.fn() }));
vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), ...api }));

import { AiQuestionForm } from "./AiQuestionForm";

/** Modulo delle domande del triage (commento ai_question in attesa di risposta). */

const set: AiQuestionSet = {
  summary: "Il filtro per sede va nella lista pazienti.",
  round: 1,
  questions: [
    {
      id: "q1",
      text: "Il filtro vale anche per gli admin?",
      context: "Oggi gli admin vedono tutte le sedi.",
      options: [
        { id: "A", label: "Si', per tutti", consequence: "Filtro obbligatorio" },
        { id: "B", label: "No, gli admin scelgono", consequence: "Opzione Tutte le sedi" },
      ],
      recommended: "B",
      recommendationReason: "E' il comportamento di clinix-pro",
      allowFreeText: true,
    },
    {
      id: "q2",
      text: "Paginazione lato server o client?",
      context: "La lista supera i 5.000 record.",
      options: [
        { id: "A", label: "Server", consequence: "page e pageSize" },
        { id: "B", label: "Client", consequence: "Lento oltre qualche migliaio" },
      ],
      recommended: "A",
      recommendationReason: "E' il modello del README",
      allowFreeText: false,
    },
  ],
};

const comment: Comment = {
  id: "c1",
  taskId: "t1",
  body: "**Domande del triage**",
  createdAt: "2026-12-06T10:00:00.000Z",
  kind: "ai_question",
  structured: set,
  authorRole: "agent",
};

function renderForm(onAnswered = vi.fn()) {
  render(
    <LanguageProvider>
      <ToastProvider>
        <AiQuestionForm taskId="t1" comment={comment} onAnswered={onAnswered} />
      </ToastProvider>
    </LanguageProvider>,
  );
  return onAnswered;
}

describe("AiQuestionForm", () => {
  beforeEach(() => localStorage.setItem(LOCALE_STORAGE_KEY, "it"));
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("mostra domande, contesto, conseguenze; consigliata preselezionata con badge e motivazione; Altro solo se ammesso", () => {
    renderForm();
    expect(screen.getByText("Domande del triage (round 1 di 3)")).toBeTruthy();
    expect(screen.getByText(set.summary)).toBeTruthy();
    const q1 = screen.getByRole("group", { name: /Il filtro vale anche per gli admin/ });
    expect(within(q1).getByText("Oggi gli admin vedono tutte le sedi.")).toBeTruthy();
    expect(within(q1).getByText("Filtro obbligatorio")).toBeTruthy();
    expect((within(q1).getByRole("radio", { name: /No, gli admin scelgono/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(q1).getByRole("radio", { name: /Si', per tutti/ }) as HTMLInputElement).checked).toBe(false);
    expect(within(q1).getByText("Consigliata")).toBeTruthy();
    expect(within(q1).getByText(/E' il comportamento di clinix-pro/)).toBeTruthy();
    expect(within(q1).getByRole("radio", { name: "Altro" })).toBeTruthy();

    const q2 = screen.getByRole("group", { name: /Paginazione/ });
    expect((within(q2).getByRole("radio", { name: /Server/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(q2).queryByRole("radio", { name: "Altro" })).toBeNull();
  });

  it("Invia risposte: opzione scelta e testo libero in Altro", async () => {
    const result = { comment: { ...comment, id: "c2", kind: "ai_answer" }, task: { id: "t1" } };
    api.answerAiQuestions.mockResolvedValue(result);
    const onAnswered = renderForm();
    const q1 = screen.getByRole("group", { name: /Il filtro vale anche per gli admin/ });
    fireEvent.click(within(q1).getByRole("radio", { name: "Altro" }));
    fireEvent.change(within(q1).getByPlaceholderText("Scrivi la tua risposta"), { target: { value: "Dipende dalla sede" } });
    const q2 = screen.getByRole("group", { name: /Paginazione/ });
    fireEvent.click(within(q2).getByRole("radio", { name: /Client/ }));
    fireEvent.click(screen.getByRole("button", { name: "Invia risposte" }));

    await waitFor(() =>
      expect(api.answerAiQuestions).toHaveBeenCalledWith("t1", [
        { questionId: "q1", optionId: null, freeText: "Dipende dalla sede" },
        { questionId: "q2", optionId: "B" },
      ]),
    );
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith(result));
  });

  it("Altro senza testo: errore, nessun invio", async () => {
    renderForm();
    const q1 = screen.getByRole("group", { name: /Il filtro vale anche per gli admin/ });
    fireEvent.click(within(q1).getByRole("radio", { name: "Altro" }));
    fireEvent.click(screen.getByRole("button", { name: "Invia risposte" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(api.answerAiQuestions).not.toHaveBeenCalled();
  });

  it("Accetta tutte le consigliate: un clic, le consigliate anche se ne avevo scelta un'altra", async () => {
    api.answerAiQuestions.mockResolvedValue({ comment, task: { id: "t1" } });
    renderForm();
    const q1 = screen.getByRole("group", { name: /Il filtro vale anche per gli admin/ });
    fireEvent.click(within(q1).getByRole("radio", { name: /Si', per tutti/ }));
    fireEvent.click(screen.getByRole("button", { name: "Accetta tutte le consigliate" }));
    await waitFor(() =>
      expect(api.answerAiQuestions).toHaveBeenCalledWith("t1", [
        { questionId: "q1", optionId: "B" },
        { questionId: "q2", optionId: "A" },
      ]),
    );
  });
});
