import { useState } from "react";
import { AI_ASK_MAX_ROUNDS } from "@my-planner/core";
import type { AiAnswer, AiQuestionSet, Comment, Task } from "@my-planner/core";
import { ApiRequestError, answerAiQuestions } from "../api";
import { useI18n } from "../i18n";
import { useToast } from "../lib/toast";

/** Scelta per domanda: id dell'opzione oppure "Altro" (testo libero). */
const OTHER = "__other__";

/** Domande strutturate di un commento ai_question, null se assenti o non valide. */
export function questionSetOf(comment: Comment): AiQuestionSet | null {
  const set = comment.kind === "ai_question" ? (comment.structured as AiQuestionSet | null) : null;
  return set && Array.isArray(set.questions) && set.questions.length > 0 ? set : null;
}

interface AiQuestionFormProps {
  taskId: string;
  comment: Comment;
  onAnswered: (result: { comment: Comment; task: Task }) => void;
}

/**
 * Modulo delle domande del triage in attesa di risposta (commento
 * ai_question): per ogni domanda le opzioni con la conseguenza, la
 * consigliata preselezionata (badge e motivazione) e "Altro" se ammesso.
 * Invia un commento ai_answer, che fa ripartire il triage.
 */
export function AiQuestionForm({ taskId, comment, onAnswered }: AiQuestionFormProps) {
  const { t } = useI18n();
  const toast = useToast();
  const set = questionSetOf(comment);
  const [choice, setChoice] = useState<Record<string, string>>(() =>
    Object.fromEntries((set?.questions ?? []).map((q) => [q.id, q.recommended])),
  );
  const [freeText, setFreeText] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!set) return null;

  async function send(answers: AiAnswer[]) {
    setSending(true);
    setError(null);
    try {
      const result = await answerAiQuestions(taskId, answers);
      toast.success(t.aiQuestion.sent);
      onAnswered(result);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t.aiQuestion.error);
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const answers: AiAnswer[] = [];
    for (const q of set!.questions) {
      const selected = choice[q.id];
      if (selected === OTHER) {
        const text = (freeText[q.id] ?? "").trim();
        if (!text) {
          setError(t.aiQuestion.otherRequired);
          return;
        }
        answers.push({ questionId: q.id, optionId: null, freeText: text });
      } else if (selected) {
        answers.push({ questionId: q.id, optionId: selected });
      }
    }
    void send(answers);
  }

  function handleAcceptAll() {
    void send(set!.questions.map((q) => ({ questionId: q.id, optionId: q.recommended })));
  }

  return (
    <form className="ai-question-form" onSubmit={handleSubmit}>
      <p className="ai-question-title">
        <strong>{t.aiQuestion.title.replace("{round}", String(set.round)).replace("{max}", String(AI_ASK_MAX_ROUNDS))}</strong>
      </p>
      <p className="ai-question-summary">{set.summary}</p>
      {set.questions.map((q, i) => (
        <fieldset key={q.id} className="ai-question">
          <legend>
            {i + 1}. {q.text}
          </legend>
          <p className="ai-hint ai-question-context">{q.context}</p>
          {q.options.map((o) => {
            const recommended = o.id === q.recommended;
            return (
              <label key={o.id} className={`ai-question-option${recommended ? " ai-question-option-recommended" : ""}`}>
                <input
                  type="radio"
                  name={`ai-q-${comment.id}-${q.id}`}
                  value={o.id}
                  checked={choice[q.id] === o.id}
                  onChange={() => setChoice((prev) => ({ ...prev, [q.id]: o.id }))}
                />
                <span className="ai-question-option-text">
                  <span>
                    <strong>{o.id}.</strong> {o.label}
                    {recommended && <span className="badge ai-question-recommended">{t.aiQuestion.recommended}</span>}
                  </span>
                  <span className="ai-hint">{o.consequence}</span>
                  {recommended && <span className="ai-question-reason">⭐ {q.recommendationReason}</span>}
                </span>
              </label>
            );
          })}
          {q.allowFreeText && (
            <div className="ai-question-other">
              <label className="ai-question-option">
                <input
                  type="radio"
                  name={`ai-q-${comment.id}-${q.id}`}
                  value={OTHER}
                  checked={choice[q.id] === OTHER}
                  onChange={() => setChoice((prev) => ({ ...prev, [q.id]: OTHER }))}
                />
                <span>{t.aiQuestion.other}</span>
              </label>
              {choice[q.id] === OTHER && (
                <input
                  type="text"
                  className="ai-question-other-input"
                  placeholder={t.aiQuestion.otherPlaceholder}
                  value={freeText[q.id] ?? ""}
                  maxLength={2000}
                  onChange={(e) => {
                    setFreeText((prev) => ({ ...prev, [q.id]: e.target.value }));
                    setError(null);
                  }}
                />
              )}
            </div>
          )}
        </fieldset>
      ))}
      <p className="ai-hint">{t.aiQuestion.hint}</p>
      {error && (
        <p className="login-error" role="alert">
          {error}
        </p>
      )}
      <div className="ai-question-actions">
        <button type="submit" disabled={sending} aria-busy={sending}>
          {sending ? t.aiQuestion.sending : t.aiQuestion.submit}
        </button>
        <button type="button" className="secondary" onClick={handleAcceptAll} disabled={sending}>
          {t.aiQuestion.acceptAll}
        </button>
      </div>
    </form>
  );
}
