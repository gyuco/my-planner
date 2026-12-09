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
    }
  });

  it("descrive cosa succede al task quando il passo fallisce: resta bloccato nella sua colonna", () => {
    expect(ROUTINE_PROMPTS.triage).toMatch(/resta in Draft[^.]*bloccato/);
    expect(ROUTINE_PROMPTS.coder).toMatch(/resta in In progress[^.]*bloccato/);
    expect(ROUTINE_PROMPTS.reviewer).toMatch(/resta in Testing[^.]*bloccato/);
    for (const step of ["triage", "coder", "reviewer"] as const) {
      expect(ROUTINE_PROMPTS[step]).not.toMatch(/resta in TODO/);
    }
  });

  it("heartbeat e rilancio: ai_heartbeat almeno ogni 20 minuti, resume con ultimo ai_fail e note", () => {
    for (const step of ["triage", "coder", "reviewer"] as const) {
      const p = ROUTINE_PROMPTS[step];
      expect(p).toContain("ai_heartbeat(taskId)");
      expect(p).toMatch(/almeno ogni 20 minuti/);
      expect(p).toMatch(/prima (di un|dei) comand/);
      expect(p).toMatch(/resume[^.]*true/);
      expect(p).toMatch(/ultimo commento ai_fail/);
      expect(p).toContain("CONFLICT");
    }
    // La sessione interattiva non lavora passi: non chiama ai_heartbeat.
    expect(ROUTINE_PROMPTS.interactive).toMatch(/NON chiamare[^]*ai_heartbeat/);
  });

  it("coder: il task passa in In progress e non torna mai in TODO; push del branch prima di ai_fail", () => {
    const p = ROUTINE_PROMPTS.coder;
    expect(p).toMatch(/ai_start_step[^]*In progress/);
    expect(p).toMatch(/non torna mai[^.]*TODO/);
    expect(p).toMatch(/push del branch[^]*ai_fail/);
    expect(p).toMatch(/Rilancia/);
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

  it("triage: domande bloccanti con ai_ask (opzioni, consigliata, max 3 round), riavvio dopo le risposte, Decisioni", () => {
    const p = ROUTINE_PROMPTS.triage;
    expect(p).toContain("ai_ask");
    expect(p).toContain("BLOCCANTE");
    expect(p).toMatch(/da 1 a 5 domande/);
    expect(p).toMatch(/da 2 a 4 risposte/);
    expect(p).toContain("consequence");
    expect(p).toContain("recommended");
    expect(p).toContain("recommendationReason");
    expect(p).toMatch(/Al massimo 3 round/);
    expect(p).toMatch(/ai_ask chiude il passo/);
    expect(p).toContain("Riavvio dopo le risposte");
    expect(p).toContain("ai_question");
    expect(p).toContain("ai_answer");
    expect(p).toContain("Domande aperte");
    expect(p).toContain("- Decisioni");
    expect(p).toContain("Nessuna risposta: applicata la raccomandazione");
    // Le domande non sono un fallimento: ai_fail solo dopo il terzo round.
    expect(p).toMatch(/non per fare domande/);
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

  it("baseline: i rossi preesistenti fuori dall'area del task non bloccano coder e reviewer", () => {
    const coder = ROUTINE_PROMPTS.coder;
    expect(coder).toMatch(/aree che il task NON tocca[^]*NON bloccare/);
    expect(coder).toMatch(/typecheck, lint o la suite unit[^]*ai_fail/);
    expect(coder).toMatch(/stessi test, con\s+lo stesso errore/);
    expect(coder).not.toContain("un controllo non eseguito NON conta come verde");
    expect(ROUTINE_PROMPTS.reviewer).toMatch(/rossi preesistenti dichiarati nella PR non sono motivo di rimando/);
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

describe("prompt delle routine: modalita' dei passi e piu' repository (lotto D)", () => {
  it("coder: payload con pipeline; senza triage (pipeline.triage off) ricava i criteri o chiude con ai_fail", () => {
    const p = ROUTINE_PROMPTS.coder;
    expect(p).toContain("pipeline");
    expect(p).toMatch(/pipeline\.triage[^\n]*"off"/);
    expect(p).toMatch(/pipeline\.triage e' "off"[^]*ricavali[^]*troppo vaga[^]*ai_fail/);
  });

  it("reviewer: TDD dei commit solo per le PR del coder AI (prFromAiCoder), criteri ricavati senza triage", () => {
    const p = ROUTINE_PROMPTS.reviewer;
    expect(p).toContain("pipeline");
    expect(p).toContain("prFromAiCoder");
    expect(p).toMatch(/pipeline\.coder[^\n]*"off"/);
    expect(p).toMatch(/TDD rispettato \(SOLO per le PR del coder AI\)/);
    expect(p).toMatch(/pipeline\.triage e' "off"[^]*ricavali/);
  });

  it("coder e reviewer: i repo non primary sono in sola lettura", () => {
    for (const step of ["coder", "reviewer"] as const) {
      expect(ROUTINE_PROMPTS[step]).toMatch(/non primary[^.]*sola lettura/);
    }
  });
});

describe("prompt del triage: modalita' dei passi (lotto C + D)", () => {
  it("con pipeline.coder off la descrizione deve restare completa per un umano", () => {
    const p = ROUTINE_PROMPTS.triage;
    expect(p).toContain("pipeline");
    expect(p).toMatch(/pipeline\.coder e' "off"[^]*completa/);
  });

});
describe("verifiche di accettazione (UI e API)", () => {
  it("triage: le scrive prima del coder, con id, tipo e risultato osservabile, e le copia nel riepilogo", () => {
    const p = ROUTINE_PROMPTS.triage;
    expect(p).toContain("Verifiche di accettazione");
    expect(p).toMatch(/V1, V2/);
    expect(p).toMatch(/\[UI\]/);
    expect(p).toMatch(/\[API\]/);
    expect(p).toMatch(/risultato atteso osservabile/);
    expect(p).toMatch(/larghezz/);
    // Copia immutabile nel commento di chiusura: fa fede anche se la descrizione cambia.
    expect(p).toMatch(/ai_complete_step[^]*copia integrale della sezione Verifiche di accettazione/);
    // Anche con coder o reviewer umani la sezione va scritta.
    expect(p).toMatch(/pipeline\.coder e' "off"[^]*Verifiche di accettazione/);
  });

  it("coder: non le modifica, le riporta nella PR; senza triage le scrive prima di test e codice", () => {
    const p = ROUTINE_PROMPTS.coder;
    expect(p).toContain("Verifiche di accettazione");
    expect(p).toMatch(/non modificare[^.]*Verifiche di accettazione/i);
    expect(p).toMatch(/irrealizzabil[^]*ai_fail/);
    expect(p).toMatch(/ricavate dal coder/);
    expect(p).toMatch(/update_task[^]*prima di scrivere test e codice/);
    // Nella PR, sezione con le verifiche.
    expect(p).toMatch(/sezioni Cosa cambia, Criteri di accettazione, Verifiche di accettazione/);
  });

  it("reviewer: le esegue sull'app avviata, con evidenze, e decide in base all'esito", () => {
    const p = ROUTINE_PROMPTS.reviewer;
    expect(p).toContain("Verifiche di accettazione");
    // Fonte: la copia del triage nel commento ai_complete, non la descrizione attuale.
    expect(p).toMatch(/commento ai_complete del triage/);
    expect(p).toMatch(/avvia l'app/i);
    expect(p).toMatch(/Playwright/);
    expect(p).toMatch(/screenshot/);
    expect(p).toContain("attach_file");
    expect(p).toMatch(/stato HTTP/);
    // Esito per voce.
    expect(p).toMatch(/V# \| esito \| evidenza/);
    // Una verifica fallita rimanda al coder; una non eseguibile blocca.
    expect(p).toMatch(/verifica fallita[^.]*ai_reject/i);
    expect(p).toMatch(/non eseguibile[^.]*ai_fail/i);
    // Il reviewer non riscrive le verifiche.
    expect(p).toMatch(/non (modificare|cambiare)[^.]*verifiche/i);
  });

  it("la sessione interattiva non ne parla (non lavora i passi)", () => {
    expect(ROUTINE_PROMPTS.interactive).not.toContain("Verifiche di accettazione");
  });
});

