# My Planner — app Flutter

Frontend Flutter di My Planner per mobile (iOS, Android) e desktop (macOS, Windows, Linux).
Usa la stessa REST API del frontend web (`apps/server`), senza modifiche al backend.

Stato: login (solo utenti `admin`) e consultazione di progetti e task con i filtri (sola lettura).

## Progetti, board e filtri

Stesse chiamate e stessa logica del frontend web (`App.tsx`, `FilterBar.tsx`):

- Lista progetti con i gruppi (`groupName`) e la vista "Tutti i progetti" (`GET /board`), con la scelta dei progetti inclusi. All'avvio si apre il primo progetto.
- Board a colonne nell'ordine del server, stati personalizzati compresi (etichette da `GET /projects/:id/statuses`; sulla vista aggregata si vede la chiave, come nel web). La colonna Done mostra il conteggio e apre l'archivio dei completati (`GET /tasks/done`, a pagine).
- Filtri: Assegnati a me, priorita' (piu' di una), Solo bloccati, Mostra sotto-task, tag, assegnatario (anche "Non assegnato"). Ricerca e tag vanno al server, il resto si applica lato client; di default le sotto-task sono nascoste, tranne con un filtro per persona o una ricerca.
- Card con tipo, priorita', complessita', badge AI (passo in attesa, "🤖 Coder AI al lavoro", "❓ In attesa di risposta", "⛔ Bloccato: motivo"), padre, progetto (vista aggregata), avanzamento delle sotto-task, blocco, scadenza e assegnatario. Il tocco apre il dettaglio (`GET /tasks/:id`) con la descrizione in markdown.
- Da 900px la lista progetti e i filtri stanno sempre a schermo; sotto, progetti nel menu laterale e filtri nel pannello "Filtri".
- Non ancora presenti: modifica dei campi del task (titolo, descrizione, assegnatario, ...), statistiche, testi in inglese/spagnolo.

## Tempo reale

Come il web (`apps/web/src/lib/realtime.ts`, API_CONTRACT.md §6quinquies): un WebSocket per progetto verso `API_BASE_URL/realtime/projects/:id`, sul progetto aperto o, nella vista aggregata, sui progetti inclusi.

- Il JWT viaggia come secondo sottoprotocollo (`my-planner.v1`, token); `ping` ogni 30 s.
- Ogni avviso `board.changed` (altri utenti, agenti via MCP) ricarica la board, raggruppando gli avvisi entro 300 ms. Si ricaricano anche il dettaglio e la Gestione AI aperti sul task coinvolto.
- Caduta: nuovo tentativo con attesa crescente fino a 5 minuti, e alla riconnessione si ricarica tutto (avvisi persi). Tornando in primo piano l'app riprova subito.
- Solo sul deploy Cloudflare (Durable Object): sullo stack Node/Docker l'endpoint non esiste, l'app ritenta in silenzio e resta utilizzabile col pulsante Aggiorna.

## Cambio di stato

L'app cambia solo lo stato dei task, mai l'assegnatario.

- "Sposta in…" (menu ⋯ della card) verso ogni altra colonna della board, stati personalizzati compresi (`POST /tasks/:id/move`).
- In Testing: "Fatto" (sposta in Done) e "Rimetti in corso", che chiede cosa va sistemato e lo aggiunge come commento (`POST /tasks/:id/send-back`).
- Padre non allineato alle sotto-task (stessa regola `suggestParentStatus` del web, solo per gli stati base): pulsante che lo sposta nello stato suggerito.
- Nel dettaglio, menu dello stato con gli stati del progetto (`GET /projects/:id/statuses`).
- I rifiuti del server (es. `DEPENDENCY_BLOCKED`) appaiono col loro messaggio e la board non cambia.

## Gestione AI

Pulsante robot su ogni card e "Gestisci AI" nel dettaglio: apre la stessa gestione AI del drawer web (`TaskAiSection`, vista admin), con gli stessi testi.

- Attivazione, preset o modalita' di ogni passo (Automatico, Manuale, Off), avvisi, note per l'agente (max 4000 caratteri) (`PUT /tasks/:id/ai`). Un task mai configurato propone il preset predefinito del progetto.
- Passo in attesa, passo in corso, rimandi del reviewer, chi riceve gli avvisi; "Avvia {passo}" per un passo manuale e "Avvia ora" (`POST /tasks/:id/ai/dispatch`).
- Task bloccato: motivo e causa, "Rilancia" con nota facoltativa (`/ai/retry`) e "Prendo io" (`/ai/take-over`).
- Domande del triage: il modulo (consigliate preselezionate, "Altro" se ammesso, "Accetta tutte le consigliate") e "Rilancia analisi" (`/ai/answer`). Differenza voluta dal web: il modulo e' in questa pagina invece che nei commenti.
- Ultima sessione Claude, storico delle sessioni, branch e PR: i link si aprono nel browser (solo `https://claude.ai/code/...` e PR GitHub).
- "Apri sessione Claude su questa task" (`POST /projects/:id/ai-routine/session`), se la routine Sessione interattiva e' configurata (`GET /settings/ai-routines`); la configurazione delle routine resta nel web.

## Login

- `POST /auth/login` e `GET /auth/me` della REST API esistente, nessuna modifica al backend.
- Entrano solo gli utenti con ruolo `admin`: un `manager` riceve "Accesso riservato agli amministratori" e il token non viene salvato. Il controllo e' lato client: il backend continua a rilasciare token anche ai manager.
- Il JWT e' salvato nel portachiavi del sistema (`flutter_secure_storage`). All'avvio la sessione viene ripresa con `GET /auth/me`: token scaduto o 401 riportano al login, un utente non piu' admin viene disconnesso, server irraggiungibile mostra "Riprova".
- Su Linux serve un portachiavi attivo (GNOME Keyring o KWallet via libsecret, `libsecret-1-dev` per la build): senza, il plugin termina l'app all'avvio.

## Requisiti

- Flutter stable (sviluppato con 3.50 / Dart 3.14)
- Per le singole piattaforme: Xcode (iOS/macOS), Android Studio (Android), Visual Studio (Windows), toolchain GTK (Linux)

## Avvio

```bash
cd apps/app
flutter pub get
flutter run -d macos   # oppure: linux, windows, un emulatore/dispositivo
```

L'URL della API si passa a build time (default `http://localhost:3000`):

```bash
flutter run --dart-define=API_BASE_URL=https://<host>/api
```

In sviluppo punta al server Fastify (`http://localhost:3000`, route senza prefisso); dietro il proxy del web o le Pages si usa il prefisso `/api`.

## Verifiche

```bash
flutter analyze
flutter test
```

## Struttura

```
lib/
  main.dart                 entry point
  src/app.dart              MaterialApp, tema
  src/config/               configurazione (--dart-define)
  src/core/api/             client REST (envelope di errore condiviso)
  src/core/models/          Project, Task, Board, gestione AI (ai.dart)
  src/features/auth/        login, sessione, portachiavi
  src/features/board/       progetti, board, filtri, dettaglio, completati, cambio di stato
  src/features/ai/          gestione AI del task, domande del triage, sessione Claude
  src/features/realtime/    board in tempo reale (WebSocket)
```

L'app non fa parte dei workspace npm: non ha `package.json` e non entra in `npm run test` / `typecheck`.
