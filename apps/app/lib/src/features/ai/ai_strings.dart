/// Testi della gestione AI, uguali a `taskAi`, `aiQuestion` e `claudeSession`
/// di `apps/web/src/i18n/it.ts`.
library;

const aiStepLabel = {
  'triage': 'Triage',
  'coder': 'Coder',
  'reviewer': 'Reviewer',
};

const aiStepHint = {
  'triage': 'da Draft a TODO',
  'coder': 'da TODO a Testing (lavora in In progress)',
  'reviewer': 'da Testing a Done, o rimanda in TODO',
};

const aiSessionStepLabel = {
  ...aiStepLabel,
  'interactive': 'Sessione interattiva',
};

const aiBlockedCause = {
  'ai_fail': "l'agente non ha potuto completare il passo",
  'lock_expired': 'sessione interrotta',
  'max_rejects': 'troppi rifiuti del reviewer',
  'no_repo': 'progetto senza repository',
};

const aiNotifyLabel = {
  'end': 'Alla fine',
  'each': 'A ogni cambio di stato',
  'none': 'Mai',
};

const aiPresetLabel = {
  'full': 'Completo fino a Done',
  'full_approval': 'Completo con approvazione',
  'triage_only': 'Solo analisi',
  'coder_only': 'Solo coding',
  'reviewer_only': 'Solo review',
  'triage_review': 'Analisi + review',
  'custom': 'Personalizzato',
  'project': 'Predefinito del progetto',
};

const aiModeLabel = {
  'auto': 'Automatico',
  'manual': 'Manuale (Avvia)',
  'off': 'Off (lo fa un umano)',
};

const aiOutcomeLabel = {
  'open': 'aperta',
  'completed': 'completata',
  'rejected': 'rimandata',
  'failed': 'fallita',
  'expired': 'scaduta',
  'cancelled': 'revocata',
  'interactive': 'interattiva',
  'asked': 'domande',
};

class AiText {
  static const title = 'Gestione AI';
  static const enable = 'Gestisci con un modello AI';
  static const modes = 'Modalità dei passi';
  static const preset = 'Preset';
  static const modesHint =
      'Automatico: parte quando il task entra nella colonna. Manuale: parte quando premi Avvia. Off: il passo lo fa un umano.';
  static const notify = 'Avvisami';
  static const save = 'Salva gestione AI';
  static const saving = 'Salvataggio...';
  static const saved = 'Gestione AI aggiornata';
  static const saveError = 'Errore durante il salvataggio della gestione AI';
  static const needStep = 'Scegli almeno un passo';
  static const noteTooLong = 'La nota supera i {max} caratteri';
  static const noteLabel = "Note per l'agente";
  static const notePlaceholder =
      'Es. non toccare il modulo pagamenti; usa la libreria X; attenzione al caso Y';
  static const noteHint =
      "Commenti, raccomandazioni o vincoli: l'agente li legge prima di iniziare e li segue in tutti i passi.";
  static const disabled = 'Non gestito da AI.';
  static const pending = 'Passo in attesa: {step}';
  static const noPending = 'Nessun passo AI parte da questa colonna';
  static const watcher = 'Avvisi a {name}';
  static const running = '{step} in corso da {minutes} min';
  static const runningBadge = '🤖 {step} AI al lavoro';
  static const rejects = 'Rimandi del reviewer: {count}/{max}';
  static const failed = 'Percorso AI fermato: {reason}';
  static const blocked = '⛔ Bloccato nel passo {step} ({cause}): {reason}';
  static const blockedUnknownStep = '⛔ Bloccato ({cause}): {reason}';
  static const blockedBadge = '⛔ Bloccato: {reason}';
  static const waitingBadge = '❓ In attesa di risposta';
  static const waiting =
      "❓ Il triage aspetta le risposte alle sue domande (round {round} di {max}): rispondi dal modulo nei commenti, oppure rilancia l'analisi.";
  static const manualPending =
      '{step} in modalità manuale: parte quando premi Avvia';
  static const start = 'Avvia {step}';
  static const dispatch = 'Avvia ora';
  static const dispatching = 'Avvio...';
  static const dispatched = 'Routine avviata';
  static const notDispatched = 'Non avviata: {reason}';
  static const dispatchError = 'Impossibile avviare la routine';
  static const retry = 'Rilancia';
  static const retrying = 'Rilancio...';
  static const retryNoteLabel = 'Nota per il rilancio (facoltativa)';
  static const retryNotePlaceholder =
      'Es. il database di test si avvia con docker compose up db';
  static const retried = 'Passo rilanciato';
  static const notRetried = 'Non rilanciato: {reason}';
  static const retryError = 'Impossibile rilanciare il passo';
  static const takeOver = 'Prendo io';
  static const tookOver =
      "Il task e' tuo: il passo bloccato non e' piu' gestito dall'AI";
  static const takeOverError = 'Impossibile prendere il task';
  static const relaunch = 'Rilancia analisi';
  static const relaunched = 'Analisi rilanciata';
  static const relaunchError = "Impossibile rilanciare l'analisi";
  static const loadError = 'Impossibile caricare la task';
  static const manage = 'Gestisci AI';
  static const openSession = 'Apri sessione';
  static const sessionRunning = 'in corso';
  static const sessions = 'Storico sessioni';
  static const sessionOpen = 'Apri';
  static const branch = 'Branch';
  static const pr = 'PR';

  // aiQuestion
  static const questionsTitle = 'Domande del triage (round {round} di {max})';
  static const recommended = 'Consigliata';
  static const other = 'Altro';
  static const otherPlaceholder = 'Scrivi la tua risposta';
  static const submitAnswers = 'Invia risposte';
  static const acceptAll = 'Accetta tutte le consigliate';
  static const sending = 'Invio...';
  static const answersSent = 'Risposte inviate: il triage riparte';
  static const answersError = 'Impossibile inviare le risposte';
  static const otherRequired =
      "Scrivi la risposta in \"Altro\" o scegli un'opzione";
  static const questionsHint =
      'Le domande senza risposta valgono come la consigliata.';

  // claudeSession
  static const sessionForTask = 'Apri sessione Claude su questa task';
  static const sessionTitle = 'Sessione Claude';
  static const sessionLabel = 'Cosa deve fare Claude?';
  static const sessionPlaceholder =
      'es. Analizza il bug e proponi una soluzione';
  static const sessionHint =
      'La sessione parte con la routine globale Sessione interattiva; con Claude parli su claude.ai.';
  static const sessionSubmit = 'Avvia sessione';
  static const sessionStarted = 'Sessione avviata.';
  static const sessionOpenLink = 'Apri la sessione';
  static const sessionNoUrl =
      "La sessione e' partita: la trovi su claude.ai/code.";
  static const sessionError = 'Impossibile avviare la sessione';
  static const sessionNotConfigured =
      'La routine Sessione interattiva non è configurata.';
  static const sessionConfigure = 'Configurala in Impostazioni > Routine AI';
}
