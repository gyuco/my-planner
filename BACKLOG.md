# Backlog v1 — my-planner

Generato dal `planner` a partire da `prd.md`. Priorità: low/medium/high/urgent. Complessità: Fibonacci (1,2,3,5,8,13,21).

> **Nota (2026-09-15):** il concetto di "subtask" (gerarchia padre/figlio tra task) è stato rimosso dal prodotto su richiesta esplicita dell'utente. I riferimenti a subtask nei task già completati sotto restano come cronologia dell'implementazione originale ma non riflettono più lo stato attuale del codice (vedi `prd.md` e `API_CONTRACT.md` aggiornati).
>
> **Nota (2026-09-23):** la gerarchia è stata **reintrodotta** (schema + service layer + REST + MCP) come `Task.parentId`, un solo livello di annidamento. La rimozione del 2026-09-15 era dovuta al fatto che la subtask, pur essendo un `Task` completo lato backend, in UI era ridotta a una riga con checkbox (titolo + done/non-done), senza priority/complexity/commenti gestibili — uno pseudo-task. Questa volta la sotto-task resta un `Task` a tutti gli effetti; il frontend (non ancora fatto) dovrà aprirla nello stesso pannello di dettaglio di un task normale, non ripetere il pattern checkbox-only. Vedi `API_CONTRACT.md` §4/§7 per `parentId`, `create_subtasks`, `subtaskCount`/`openSubtaskCount`.

Decisioni chiuse durante la revisione del backlog (già integrate in `prd.md`):
- `get_aggregated_board` **non** esposto via MCP — solo `get_board` scoped al token di progetto
- Utente unico creato al bootstrap da variabili d'ambiente, nessuna registrazione
- JWT a lunga scadenza (~30gg), nessun refresh token
- Cancellare un task fa cascade su commenti/allegati/dipendenze
- Allegati: max 20MB, tipi comuni (immagini, PDF, Office, testo/markdown, zip)
- Ricerca testuale: titolo + descrizione, case-insensitive
- Formato esatto di endpoint/schemi REST e MCP: da fissare da `architect` prima dell'implementazione di B6-B8 e B14-B15

---

## BACKEND

### B1 — Setup monorepo e packages/core (tipi condivisi)
Struttura npm workspaces, tsconfig condivisi, tipi TS per Project/Task/Comment/Attachment/TaskDependency/ProjectToken/User coerenti con lo schema Prisma.
- Priorità: urgent · Complessità: 3 · Dipendenze: nessuna

### B2 — Setup Prisma + schema DB + migrazione iniziale
Prisma su SQLite, prima migrazione, script `prisma:migrate`/`prisma:generate`, seed opzionale dev.
- Priorità: urgent · Complessità: 2 · Dipendenze: B1

### B3 — Bootstrap server Fastify
App Fastify base: plugin, error handler globale, logging, CORS, config da `.env`.
- Priorità: urgent · Complessità: 2 · Dipendenze: B1

### B4 — Autenticazione JWT (utente singolo)
`/auth/login`, hashing password, JWT a lunga scadenza senza refresh, middleware di verifica su tutte le route tranne login, bootstrap utente da env al primo avvio.
- Priorità: urgent · Complessità: 5 · Dipendenze: B2, B3
- Subtask: hashing/verifica password · generazione/validazione JWT · middleware `preHandler` · bootstrap utente da env

### B5 — Service layer condiviso (business logic)
CRUD progetti/task/commenti/dipendenze, validazione transizioni di stato, validazione dipendenze (rifiuto cicli), cascade su delete.
- Priorità: urgent · Complessità: 8 · Dipendenze: B2
- Subtask: service Progetti · service Task · service Dipendenze (cicli + blocco transizione) · service Commenti

### B6 — REST API Progetti
`/projects`: list, create, update/rename, archive, unarchive.
- Priorità: high · Complessità: 3 · Dipendenze: B4, B5

### B7 — REST API Task, Dipendenze, Commenti
CRUD/move task, dipendenze (con errore esplicito su blocco/ciclo), commenti.
- Priorità: high · Complessità: 8 · Dipendenze: B5, B6
- Subtask: Task CRUD+move con position · Dipendenze · Commenti

### B8 — REST API Board (singola + aggregata) e filtri
Board per progetto e board aggregata multi-progetto, filtri priorità/tag/progetto/ricerca testuale (titolo+descrizione).
- Priorità: high · Complessità: 5 · Dipendenze: B7

### B9 — Storage allegati pluggabile: interfaccia + backend locale
Interfaccia `AttachmentStorage` (upload/download/delete/getUrl) + implementazione filesystem locale.
- Priorità: high · Complessità: 5 · Dipendenze: B5

### B10 — Storage allegati: backend S3-compatibile
Implementazione S3-compatibile della stessa interfaccia.
- Priorità: medium · Complessità: 5 · Dipendenze: B9

### B11 — REST API Allegati
Upload/list/download, validazione dimensione (20MB) e tipo file, delega al backend configurato.
- Priorità: high · Complessità: 5 · Dipendenze: B7, B9

### B12 — Gestione token MCP per progetto (REST)
Create/list/revoke token per progetto, hashing token salvato, token in chiaro mostrato solo alla creazione.
- Priorità: high · Complessità: 5 · Dipendenze: B6

### B13 — Autenticazione MCP via token di progetto
Validazione token contro `ProjectToken`, risoluzione progetto, gestione token revocato.
- Priorità: high · Complessità: 3 · Dipendenze: B12

### B14 — Server MCP: tool Task
`list_tasks, get_task, create_task, update_task, delete_task, move_task` (transizioni di stato libere in entrambe le direzioni, unico vincolo il blocco dipendenze per `in_progress`). **Nessun tool di gestione progetti via MCP** (resta solo REST/UI, come `get_aggregated_board`).
- Priorità: high · Complessità: 5 · Dipendenze: B5, B13

### B15 — Server MCP: tool Dipendenze, Commenti, Allegati, Board
`add_dependency, remove_dependency, list_blockers, add_comment, list_comments, list_attachments, attach_file, get_attachment_url, get_board`. **Nessun `get_aggregated_board` via MCP.**
- Priorità: high · Complessità: 8 · Dipendenze: B14, B11

### B16 — Transport MCP stdio
`apps/server/src/mcp/stdio.ts`, `MCP_PROJECT_TOKEN` da env.
- Priorità: high · Complessità: 3 · Dipendenze: B14

### B17 — Transport MCP HTTP
Endpoint `/mcp`, `Authorization: Bearer <token>`.
- Priorità: high · Complessità: 3 · Dipendenze: B14

### B18 — Validazione dipendenze circolari e regole di stato (hardening)
Rifiuto cicli (anche indiretti), messaggi di errore consistenti REST/MCP, cascade delete corretto su dipendenze/allegati orfani.
- Priorità: high · Complessità: 5 · Dipendenze: B5, B7, B15

---

## FRONTEND

### F1 — Setup app React + Vite + Tailwind
SPA, routing, layout shell, client HTTP, stato globale (auth token, progetto corrente).
- Priorità: urgent · Complessità: 3 · Dipendenze: B1

### F2 — Pagina login e gestione sessione JWT
Form login, storage JWT, redirect su token scaduto/mancante, logout.
- Priorità: urgent · Complessità: 3 · Dipendenze: F1, B4

### F3 — Shell applicativa e navigazione progetti
Lista progetti, selezione progetto corrente, navigazione board/vista aggregata, pagina impostazioni progetto.
- Priorità: high · Complessità: 5 · Dipendenze: F2, B6

### F4 — Board Kanban con drag & drop
3 colonne, `@dnd-kit`, drag&drop + riordino, persistenza su reload, feedback su tentativo di sblocco non valido.
- Priorità: urgent · Complessità: 8 · Dipendenze: F3, B8
- Subtask: rendering colonne/card · drag&drop+riordino · gestione errore di blocco

### F5 — Card task
Badge priorità, complessità Fibonacci, tag, indicatore dipendenze bloccanti.
- Priorità: high · Complessità: 5 · Dipendenze: F4

### F6 — Modale creazione task
Titolo, descrizione markdown, priorità, complessità, tag, scadenza, progetto/colonna.
- Priorità: high · Complessità: 5 · Dipendenze: F3, B7

### F7 — Drawer dettaglio task
Editing campi, dipendenze (bloccata da/blocca), commenti, allegati.
- Priorità: urgent · Complessità: 13 · Dipendenze: F5, B7, B11
- Subtask: campi principali · dipendenze · commenti · allegati

### F8 — Vista aggregata multi-progetto
Board unica su progetti selezionati, card etichettate col progetto. (Solo UI/JWT, non disponibile via MCP.)
- Priorità: high · Complessità: 8 · Dipendenze: F4, B8

### F9 — Filtri board
Priorità, tag, progetto, ricerca testuale (titolo+descrizione), su board singola e aggregata.
- Priorità: medium · Complessità: 3 · Dipendenze: F4, F8

### F10 — Gestione token MCP in UI
Creazione (visualizzazione one-time del token), elenco con stato, revoca.
- Priorità: high · Complessità: 5 · Dipendenze: F3, B12

### F11 — Gestione progetti in UI
Creazione, rinomina, archiviazione.
- Priorità: high · Complessità: 3 · Dipendenze: F3, B6

### F12 — Responsive mobile
Board scrollabile, drawer/modali e form leggibili su viewport mobile.
- Priorità: medium · Complessità: 5 · Dipendenze: F4, F6, F7

### F13 — URL condivisibili (deep link)
Routing react-router: `/projects/all`, `/projects/:id`, `/projects/:id/stats`, `/activity`, `/profile`; task aperto nel drawer via `?task=:id` (progetto risolto da `GET /tasks/:id`). Pulsante "Copia link" nel drawer e nella sidebar, redirect con avviso per progetto/task inesistenti o non accessibili, link diretto al task nelle email di notifica e nel campo `url` di `get_task` MCP (richiedono `appUrl`), filtri board e sottoinsieme progetti nel query string.
- Priorità: high · Complessità: 5 · Dipendenze: F3, F6
- Stato: completata

---

## INFRA

Rifinito da `planner` sullo stato reale del codice (route separate in projects/tasks/board/attachments.ts, due transport MCP stdio+http, attachmentStorage pluggabile local/s3, validazione zod condivisa). Decisione utente: MinIO in docker-compose/CI per testare davvero il backend S3.

### I1 — Docker Compose per sviluppo/produzione locale
`docker-compose.yml` (root) esiste già e definisce i servizi `server`/`web` con volumi `./data` (SQLite) e `./attachments` (storage locale), ma referenzia `apps/server/Dockerfile` e `apps/web/Dockerfile` che non esistono ancora. Task: creare i due Dockerfile mancanti (multi-stage: build con `npm run build --workspace ...`, runtime minimale), verificare che il compose funzioni end-to-end (`docker compose up`), allineare porte (3000 REST, 3100 MCP HTTP, 5173 web) ed env a `config.example.md`. Aggiungere anche un servizio **MinIO** (S3-compatibile) al compose, con bucket di test creato all'avvio, per poter eseguire `ATTACHMENTS_BACKEND=s3` end-to-end in locale/CI (decisione utente, vedi T6).
- Priorità: high · Complessità: 8 (rivista da 5, include MinIO) · Dipendenze: B3, F1
- Subtask: Dockerfile `apps/server` (con `prisma generate`+`migrate deploy` all'avvio) · Dockerfile `apps/web` · verifica/allineamento `docker-compose.yml` e volumi persistenti · servizio MinIO + bucket di test

### I2 — CI GitHub Actions
`.github/workflows/ci.yml` esiste già ma è generico e incompleto. Task: estenderlo per farlo corrispondere allo stack reale — step `prisma generate`+`migrate deploy` su DB SQLite effimero prima di typecheck/build/test del server; env minime (`DATABASE_URL`, `JWT_SECRET`); aggiungere script `lint`/`test` mancanti in `apps/web/package.json` (oggi `--if-present` li salta silenziosamente); step Playwright (`npx playwright install --with-deps`) e job e2e che avvia server+web+MinIO; nessun deploy automatico.
- Priorità: high · Complessità: 5 (rivista da 3) · Dipendenze: T1, T2

### I3 — Gestione migrazioni Prisma in dev/CI/docker-compose
Migrazioni già presenti (`init`, `attachment_size`) create con `prisma migrate dev`. Manca uno script esplicito `prisma:migrate:deploy` (usa `prisma migrate deploy`, non interattivo) da usare in CI (I2) e nel Dockerfile server (I1). Documentare in README il flusso dev vs CI/produzione vs docker-compose.
- Priorità: medium · Complessità: 3 · Dipendenze: B2, I1

---

## TEST

### T1 — Unit Vitest: service layer e validazione zod
`apps/server/src/services/taskService.ts` (progetti/task/dipendenze incl. cicli e blocco stato/commenti/board) e `attachmentService.ts`. Aggiunto: test degli schemi condivisi in `lib/validation.ts` (coerenza errori REST/MCP su input malformati).
- Priorità: high · Complessità: 5 · Dipendenze: B5
- Subtask: service progetti/task · service dipendenze (cicli+blocco transizione) · service commenti · attachmentService · schemi zod (validation.ts)

### T2 — Unit Vitest: tool MCP
Testare `createProjectMcpServer` (`mcp/server.ts`) in-process: tool task/dipendenze/commenti/allegati/board, risoluzione token via `mcp/auth.ts` (auth fallita/token revocato), errore su blocco dipendenze. Più un test minimale di wiring per ciascun transport (`mcp/stdio.ts`, `mcp/http.ts`).
- Priorità: high · Complessità: 5 · Dipendenze: B14, B15, B16, B17

### T3 — Unit Vitest: storage allegati pluggabile
Interfaccia `AttachmentStorage` (`lib/attachmentStorage/types.ts`) per `local.ts` e `s3.ts` (mock client `@aws-sdk/client-s3`), più test di `getAttachmentStorage()` (selezione backend via `ATTACHMENTS_BACKEND`).
- Priorità: medium · Complessità: 3 · Dipendenze: B9, B10

### T4 — E2E Playwright: login e board base
Nessuna configurazione Playwright esiste ancora in `apps/web`. Task include il bootstrap: installazione `@playwright/test`, config base, poi gli scenari: login, creazione progetto, board, creazione task, drag&drop (dnd-kit), persistenza dopo reload.
- Priorità: high · Complessità: 8 (rivista da 5, include setup Playwright) · Dipendenze: F2, F4, F6
- Subtask: bootstrap Playwright (config, script npm/CI) · scenario login+board+creazione task · scenario drag&drop+persistenza

### T5 — E2E Playwright: dipendenze, blocco stato
Dipendenza A bloccato da B, verifica blocco/sblocco, incluso il controllo stato esplicito nel drawer (non solo drag&drop). (Rinominato da "T5 — subtask, dipendenze, blocco stato": la parte subtask è stata rimossa insieme alla feature, vedi nota a inizio file.)
- Priorità: high · Complessità: 5 · Dipendenze: F7, T4

### T6 — E2E Playwright: allegati locale e S3
Upload/download con storage locale (`ATTACHMENTS_BACKEND=local`), poi con `ATTACHMENTS_BACKEND=s3` contro il container **MinIO** aggiunto in I1 (decisione utente), cambiando solo configurazione — nessuno stub/mock in questo scenario e2e.
- Priorità: medium · Complessità: 5 · Dipendenze: F7, B10, I1

### T7 — E2E Playwright: MCP end-to-end verso UI
Da MCP (stdio via `mcp/stdio.ts` con `MCP_PROJECT_TOKEN`, e HTTP via `mcp/http.ts` con `Authorization: Bearer <token>`), CRUD, verifica riflesso in UI.
- Priorità: high · Complessità: 5 · Dipendenze: B16, B17, F4

### T8 — E2E Playwright: vista aggregata e token MCP UI
Board aggregata multi-progetto (incl. selezione sottoinsieme progetti), creazione/revoca token via `ProjectSettingsModal`, verifica che token revocato non funzioni più via MCP.
- Priorità: medium · Complessità: 5 · Dipendenze: F8, F10, T7

### T9 — E2E Playwright: responsive mobile
Board/drawer/form su viewport mobile (device emulation Playwright).
- Priorità: low · Complessità: 3 · Dipendenze: F12

### T11 — E2E Playwright: deep link
Apertura diretta di progetto/statistiche/task, "indietro" chiude il drawer, deep link da non loggato, task/progetto inesistenti, path sconosciuto, filtri nell'URL.
- Priorità: medium · Complessità: 3 · Dipendenze: F13
- Stato: completata

---

---

## PORTING CLOUDFLARE (Hono + Workers + D1 + R2)

Riscrittura completa dello stack di esecuzione su Cloudflare, a parità di funzionalità con v1. Sostituisce Fastify con Hono, SQLite/Prisma-Node con D1 (Prisma driver adapter), storage locale/S3-MinIO con R2, hosting web con Cloudflare Pages. MCP HTTP portato su `McpAgent` (Durable Objects, pacchetto `agents`); MCP stdio resta invariato come tool CLI locale (fuori da Cloudflare, nessun task di porting).

> **Stato implementazione (2026-09-17):** CF1–CF13, CF15 e CF17 implementati e
> verificati in locale (`wrangler dev` con D1/R2 miniflare + suite Playwright in
> modalità `E2E_CF=1`, 6 scenari verdi). CF16 parziale: gli unit test T1–T3
> restano su Node/SQLite (testano la business logic condivisa) mentre il Worker è
> coperto dagli e2e. CF14 non eseguito (rimozione dello stack Docker/MinIO legacy
> solo a migrazione confermata stabile, come da task).
>
> **Amendamento decisione MCP HTTP:** al posto del pacchetto `agents`/`McpAgent`
> (Durable Object per sessione) è stato usato il transport raw Web Standard del SDK
> MCP (`WebStandardStreamableHTTPServerTransport`) nello stesso Worker, con
> autenticazione a token di progetto. Motivo: i 14 tool sono stateless (tutto lo
> stato è in D1/R2), il porting è 1:1 con `mcp/http.ts`, è testabile localmente e
> non richiede il ciclo di vita dei Durable Object. L'isolamento per progetto resta
> garantito dal token (`resolveProjectFromToken`) e da `assertTaskInProject`.
> MCP stdio resta invariato.
>
> **Note tecniche:** il Worker usa un secondo client Prisma generato
> (`prisma/d1client`, `driverAdapters` + `engineType=client`) accanto a quello Node;
> l'accesso al DB sul Worker è serializzato perché il query compiler WASM non è
> rientrante (vedi `apps/server/src/cf/db.ts`).

Decisioni chiuse (vedi analisi precedente in conversazione, da confermare con `architect` prima di CF3/CF9):
- Transport MCP stdio non viene portato: resta locale, invariato (`mcp:stdio` continua a girare via Node/tsx sulla macchina dell'utente)
- MCP HTTP diventa un `McpAgent` (Durable Object) per progetto, instradato dal token — **revisionato:** vedi amendamento sopra (transport Web Standard nello stesso Worker)
- Storage attachment: R2 sostituisce sia il backend locale sia MinIO/S3 (stessa interfaccia `AttachmentStorage`, nuova implementazione `r2.ts`)
- DB: D1 sostituisce SQLite, Prisma resta l'ORM tramite `@prisma/adapter-d1`

### CF1 — Setup progetto Cloudflare e wrangler
Account/progetto Cloudflare, `wrangler.toml` (o `wrangler.jsonc`) per i Worker (API REST + MCP), binding dichiarati (D1, R2, eventuali secrets JWT), script npm (`dev`/`deploy` via `wrangler`), ambiente locale con `wrangler dev`.
- Priorità: urgent · Complessità: 3 · Dipendenze: nessuna

### CF2 — Migrazione schema DB a D1 + Prisma driver adapter
Provisioning D1 (`wrangler d1 create`), porting `schema.prisma` (provider `sqlite` è già compatibile), migrazioni esistenti (`init`, `attachment_size`) applicate a D1 (`wrangler d1 migrations apply`), sostituzione client Prisma in `lib/prisma.ts` con `@prisma/adapter-d1` sul binding D1.
- Priorità: urgent · Complessità: 5 · Dipendenze: CF1

### CF3 — Bootstrap Worker REST API su Hono
Nuovo entrypoint Worker (`apps/server` o nuovo `apps/api-worker`) con app Hono, error handler globale equivalente a quello Fastify attuale (`apiError`/`ApiErrorException` → status HTTP), CORS, config da `wrangler.toml` vars/secrets invece di `.env`.
- Priorità: urgent · Complessità: 5 · Dipendenze: CF1, CF2

### CF4 — Porting service layer (taskService, attachmentService, storageSettingsService)
Adattamento dei service esistenti (`services/*.ts`) al client Prisma/D1 di CF2. Logica di business (transizioni stato, cicli dipendenze, cascade delete) invariata; verifica compatibilità query Prisma con D1 (limiti note su alcune query complesse/transazioni).
- Priorità: urgent · Complessità: 5 · Dipendenze: CF2

### CF5 — Porting rotte REST su Hono
`routes/{auth,projects,tasks,board,attachments,settings}.ts` riscritte come router Hono, stessi path/contratti di `API_CONTRACT.md`, validazione zod condivisa (`lib/validation.ts`) invariata.
- Priorità: high · Complessità: 8 · Dipendenze: CF3, CF4
- Subtask: auth (login/JWT) · projects · tasks+board · attachments · settings

### CF6 — Autenticazione JWT su Workers
Sostituzione `@fastify/jwt` con verifica/firma JWT compatibile Workers (Web Crypto API, es. libreria `jose`), middleware Hono equivalente al `preHandler` attuale, bootstrap utente singolo da secrets Wrangler.
- Priorità: urgent · Complessità: 3 · Dipendenze: CF3

### CF7 — Storage allegati: backend R2
Nuova implementazione `AttachmentStorage` (`lib/attachmentStorage/r2.ts`) su binding R2, sostituisce sia il backend locale sia quello S3/MinIO. Download come `ReadableStream` nativo (niente conversione da stream Node).
- Priorità: high · Complessità: 5 · Dipendenze: CF1, CF4

### CF8 — Porting rotta REST allegati (upload/download multipart)
Adattamento upload multipart (oggi `@fastify/multipart`) a Hono/Workers (parsing `FormData` via Fetch API nativa), validazione dimensione 20MB e tipo file invariata, delega a R2 (CF7).
- Priorità: high · Complessità: 5 · Dipendenze: CF5, CF7

### CF9 — MCP HTTP su Cloudflare: McpAgent (Durable Objects)
Nuovo Worker (o stesso Worker con routing dedicato) che instrada `/mcp` a un `McpAgent` (pacchetto `agents`) scoped per progetto via Durable Object, sostituendo Fastify + `StreamableHTTPServerTransport` Node-based. Porting 1:1 dei 14 tool già definiti in `mcp/server.ts` (stessa firma zod, stessa logica `withErrors`/`assertTaskInProject`) sul modello `McpAgent`.
- Priorità: high · Complessità: 8 · Dipendenze: CF4, CF6, CF7

### CF10 — Autenticazione MCP via token su Worker
Porting `mcp/auth.ts` (`resolveProjectFromToken`) al nuovo Worker MCP: risoluzione token dal binding D1, instradamento al Durable Object corretto, gestione token revocato/non valido.
- Priorità: high · Complessità: 3 · Dipendenze: CF9

### CF11 — Download allegati via MCP su R2
Porting dell'endpoint `/mcp/attachments/:id/download` (oggi in `mcp/http.ts`) sul Worker MCP, stream diretto da R2 (o URL firmato R2 quando disponibile) invece dello stream Node attuale.
- Priorità: medium · Complessità: 3 · Dipendenze: CF9, CF7

### CF12 — MCP stdio: verifica compatibilità invariata
Nessun porting: verificare solo che `mcp/stdio.ts` continui a funzionare puntando al nuovo Worker REST/D1 per la risoluzione token (stessa logica `resolveProjectFromToken`, ora contro D1 via HTTP invece che Prisma diretto — valutare se serve un endpoint dedicato o una query D1 remota).
- Priorità: medium · Complessità: 2 · Dipendenze: CF10

### CF13 — Hosting frontend su Cloudflare Pages
Build `apps/web` (React/Vite) pubblicata su Pages, sostituzione reverse proxy nginx `/api` con redirect/rewrite Pages verso il Worker REST (CF5), variabili build (URL API) da configurazione Pages.
- Priorità: high · Complessità: 3 · Dipendenze: CF5

### CF14 — Rimozione stack Docker/MinIO legacy (post-migrazione)
Una volta verificata la parità funzionale su Cloudflare: rimuovere `docker-compose.yml`, Dockerfile, servizio MinIO, backend storage locale/S3 (`local.ts`/`s3.ts`) se non più necessari per sviluppo locale. Da fare solo a migrazione confermata stabile, non in parallelo.
- Priorità: low · Complessità: 2 · Dipendenze: CF9, CF13

### CF15 — CI/CD su Cloudflare (deploy Workers + Pages)
Aggiornamento `.github/workflows/ci.yml`: step `wrangler deploy` per i Worker (API + MCP), deploy Pages, gestione secrets (JWT, credenziali D1/R2) via GitHub Actions secrets, ambiente di test con D1 locale (`wrangler d1 execute --local`) per i test esistenti (T1-T3).
- Priorità: high · Complessità: 5 · Dipendenze: CF3, CF9, CF13

### CF16 — Aggiornamento test esistenti per Workers runtime
Adattamento test Vitest (`taskService.test.ts`, `attachmentService.test.ts`, `mcp/server.test.ts`, `mcp/auth.test.ts`) al nuovo client Prisma/D1 e ai nuovi moduli storage/MCP; valutare `@cloudflare/vitest-pool-workers` per test nel runtime Workers reale invece di Node.
- Priorità: medium · Complessità: 5 · Dipendenze: CF4, CF9

### CF17 — E2E Playwright contro ambiente Cloudflare
Adattamento degli scenari e2e esistenti (T4-T9) per puntare a `wrangler dev` (o preview deployment) invece di docker-compose; in particolare T6 (allegati) sostituisce lo scenario S3/MinIO con R2, T7 (MCP e2e) verifica il nuovo `McpAgent`.
- Priorità: medium · Complessità: 5 · Dipendenze: CF9, CF13, CF15

---

### AI1 — Workers AI e Vectorize (v2)
Fuori dallo scope v1 del PRD ("automazioni"), implementato come v2 sul solo Worker Cloudflare (vedi API_CONTRACT.md §6sexies):
- ricerca semantica sui task (toggle "Semantica" nella barra filtri, `GET /search/semantic`) e avviso di possibili duplicati nella modale "Nuovo task" (`POST /projects/:id/tasks/similar`);
- standup giornaliero con riassunto in linguaggio naturale in testa alla mail;
- note vocali da smartphone (pulsante "Nota vocale" nei commenti del drawer) trascritte con Whisper e salvate come commento.

Messa in produzione: l'indice Vectorize lo crea la CI prima del deploy (il token Cloudflare deve avere il permesso Vectorize: Edit e Workers AI: Read); dopo il primo deploy lanciare una volta `POST /admin/reindex-search` per indicizzare i task esistenti. Su Node/Docker le funzioni restano nascoste.

## Debito tecnico noto (da review B1-B18)

Segnalato da `reviewer`, non bloccante per la v1, da rivedere in un secondo momento:
- `remove_dependency` (MCP) verifica lo scoping progetto solo su `taskId`, non su `blockedByTaskId` (non sfruttabile in pratica, ma incoerente per difesa in profondità)
- Gestione token MCP (`routes/projects.ts`) accede a Prisma direttamente invece che tramite un service dedicato, diversamente dal resto del dominio
- ~~Nessun rate limiting su `/auth/login`~~ Risolto sul Worker Cloudflare: binding `AUTH_RATE_LIMITER` (10 tentativi/60 s per IP) su `POST /auth/login`, `/authorize` e `/global/authorize`, piu' Turnstile facoltativo. Lo stack Node/Fastify locale resta senza limite.
- Magic-byte check sugli allegati è minimale (non rileva script testuali/macro Office/eseguibili in zip)

## Debito tecnico noto (da review frontend F1-F12)

Segnalato da `reviewer`, non bloccante, da rivedere in un secondo momento:
- `downloadAttachment` in `api.ts` non centralizza la gestione 401 come `apiFetch` (l'utente vede un errore invece del redirect a login su token scaduto)
- Branch ridondante in `KanbanBoard.handleDrop`; errore di rete generico non mostrato in caso di fetch fallita
- Modale creazione task non permette di scegliere lo stato/colonna iniziale (nasce sempre in `draft`)
- `PRIORITY_LABEL` duplicato tra `TaskCard.tsx` e `FilterBar.tsx`; `buildQuery` non riusato in `getAggregatedBoard`
