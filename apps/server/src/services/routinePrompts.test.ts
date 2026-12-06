import { describe, expect, it } from "vitest";
import { AI_ROUTINE_STEPS } from "@my-planner/core";
import { ROUTINE_PROMPTS } from "./routinePrompts.js";

/**
 * Prompt fissi e generici delle 4 routine globali (da copiare nella routine):
 * nessun dato di progetto, payload in <routine-fire-payload>, regole git di
 * branch e PR del coder, verifica della base develop del reviewer.
 */

describe("prompt delle routine", () => {
  it("uno per passo, generici (nessun progetto) e distinti", () => {
    expect(Object.keys(ROUTINE_PROMPTS).sort()).toEqual([...AI_ROUTINE_STEPS].sort());
    const texts = AI_ROUTINE_STEPS.map((s) => ROUTINE_PROMPTS[s]);
    expect(new Set(texts).size).toBe(4);
    for (const text of texts) {
      expect(text.length).toBeGreaterThan(500);
      expect(text).toContain("<routine-fire-payload>");
      // Nessun dato di un progetto specifico.
      expect(text).not.toMatch(/projectId [a-z0-9]{20,}/);
      expect(text).not.toContain("gyuco/mia");
      // Solo funzioni che My Planner offre davvero: niente domande del triage,
      // heartbeat, modalita' dei passi o colonna In progress gestita dall'AI.
      for (const missing of ["ai_ask", "ai_heartbeat", "ai_question", "pipeline", "resume", "In progress"]) {
        expect(text).not.toContain(missing);
      }
    }
  });

  it("descrive cosa succede al task quando il passo fallisce", () => {
    for (const step of ["triage", "coder", "reviewer"] as const) {
      expect(ROUTINE_PROMPTS[step]).toMatch(/resta in (Draft|TODO|Testing)[^.]*fermato/);
    }
  });

  it("triage: passo, analisi senza codice, assunzioni, repo dal payload", () => {
    const p = ROUTINE_PROMPTS.triage;
    expect(p).toContain("agente di TRIAGE di My Planner");
    expect(p).toContain('"My Planner: triage."');
    expect(p).toContain('Se step non e\' "TRIAGE"');
    expect(p).toContain("Assunzioni");
    expect(p).toContain("Criteri di accettazione");
    expect(p).toContain("Nessuna modifica al codice");
    expect(p).toContain("add_repo");
    expect(p).toContain("ai_fail");
  });

  it("coder: TDD, branch claude/<taskId> da origin/develop, niente ripiego, PR verso develop, chiusura con branch e prUrl", () => {
    const p = ROUTINE_PROMPTS.coder;
    expect(p).toContain("agente CODER di My Planner");
    expect(p).toContain('"My Planner: coder."');
    expect(p).toContain("claude/<taskId>");
    expect(p).toContain("origin/develop");
    expect(p).toMatch(/non ha il branch develop[^\n]*\n?[^\n]*ai_fail/);
    expect(p).not.toContain("branch di default");
    expect(p).toContain("base develop");
    expect(p).toMatch(/ai_complete_step con branch e prUrl/);
    expect(p).toContain("TDD");
    expect(p).toMatch(/push del branch/i);
    expect(p).toContain("add_repo");
  });

  it("reviewer: branch e PR dal payload o da get_task, base develop verificata", () => {
    const p = ROUTINE_PROMPTS.reviewer;
    expect(p).toContain("agente REVIEWER di My Planner");
    expect(p).toContain('"My Planner: reviewer."');
    expect(p).toContain("ai.branch");
    expect(p).toContain("ai.prUrl");
    expect(p).toMatch(/base develop[^\n]*\n?[^\n]*ai_reject/);
    expect(p).toContain("ai_reject");
  });

  it("sessione interattiva: richiesta dell'utente, chiarimenti, regole git, nessun tool ai_* che cambia stato", () => {
    const p = ROUTINE_PROMPTS.interactive;
    expect(p).toContain('"My Planner: sessione interattiva."');
    expect(p).toContain("request");
    expect(p).toContain("note");
    expect(p).toContain("chiedi chiarimenti");
    expect(p).toContain("claude/session-<data>");
    expect(p).toContain("origin/develop");
    expect(p).toContain("Mai push su main o develop");
    expect(p).toContain("mai merge");
    for (const tool of ["ai_start_step", "ai_complete_step", "ai_reject", "ai_fail"]) expect(p).toContain(tool);
    expect(p).toMatch(/NON chiamare/);
  });
});
