# API_CONTRACT — my-planner

Contratto tecnico REST + MCP, prodotto dall'`architect` prima dell'implementazione di B6-B8 (REST) e B14-B15 (MCP). Vincolante per `coder`. Ogni decisione qui rispetta `prd.md` e `BACKLOG.md`.

Principio cardine: REST e MCP condividono lo stesso service layer (`apps/server/src/services/*`). Questo documento fissa solo la forma esterna (trasporto, auth, JSON, errori); la logica di business vive nei services.

---

## 0. Convenzioni generali

- **Date**: sempre stringhe **ISO 8601 UTC** con offset `Z` (es. `2026-09-15T10:30:00.000Z`). Mai timestamp numerici in request/response JSON. `dueDate` può essere `null`.
- **Markdown**: `Task.description` e `Comment.body` sono **plain text markdown grezzo**. Il server non fa parsing/sanitizzazione/rendering markdown: salva e restituisce la stringa così com'è. Il rendering (se previsto) è responsabilità del client (web UI). Limite dimensione: nessun limite applicativo esplicito in v1 oltre ai limiti SQLite/Fastify body size di default.
- **Tag**: rappresentati in `packages/core` come `string[]`; persistiti in Prisma come CSV (`tags: String`, campo già esistente). Il service layer fa la conversione; REST/MCP vedono sempre array.
- **ID**: stringhe `cuid()`.
- **Content-Type**: `application/json` per tutte le request/response REST tranne upload/download allegati (`multipart/form-data` upload, stream binario download).
- **Paginazione**: **nessuna paginazione in v1**. Utente singolo, scala personale (decine/centinaia di task per progetto). Tutti gli endpoint di lista (`list_tasks`, `GET /projects/:id/board`, `GET /board`, `list_comments`, `list_attachments`) restituiscono l'intero result set. Se in futuro la scala cresce, si introdurrà `?cursor=&limit=` senza rompere la forma della risposta (i risultati resteranno sotto una chiave `items`/array diretto — vedi nota per singolo endpoint).

---

## 1. Formato errori condiviso REST/MCP

Tutte le risposte di errore REST usano lo stesso envelope JSON:

```json
{
  "error": {
    "code": "DEPENDENCY_BLOCKED",
    "message": "Task bloccato da 2 task non completati: Setup DB, Setup Auth"
  }
}
```

Tool MCP: in caso di errore, il tool **non lancia un'eccezione di trasporto silenziosa** ma restituisce un risultato con `isError: true` e lo stesso `code`/`message` serializzati in `content[0].text` come JSON:

```json
{
  "isError": true,
  "content": [
    { "type": "text", "text": "{\"error\":{\"code\":\"DEPENDENCY_BLOCKED\",\"message\":\"Task bloccato da 2 task non completati: Setup DB, Setup Auth\"}}" }
  ]
}
```

Questo garantisce che un agente AI possa leggere `code`/`message` in modo deterministico dal testo, senza dipendere da un'eccezione di protocollo JSON-RPC generica.

### Codici di errore condivisi

| code | REST HTTP status | Significato |
|---|---|---|
| `UNAUTHORIZED` | 401 | JWT mancante/scaduto/non valido (REST) |
| `MCP_TOKEN_INVALID` | 401 | Token MCP mancante, non valido o revocato |
| `FORBIDDEN` | 403 | Risorsa esiste ma fuori scope (es. task di altro progetto con token MCP) |
| `NOT_FOUND` | 404 | Entità non trovata |
| `VALIDATION_ERROR` | 400 | Body/query non validi (zod) |
| `DEPENDENCY_BLOCKED` | 409 | Tentativo di move a `in_progress` con dipendenze non `done` |
| `CIRCULAR_DEPENDENCY` | 409 | Dipendenza creerebbe un ciclo (diretto o indiretto) |
| `INVALID_STATUS_TRANSITION` | 409 | Riservato per usi futuri — **v1 non lo emette**: tutte le transizioni `draft ↔ todo ↔ in_progress ↔ testing ↔ done` sono ammesse in entrambe le direzioni (si può riaprire un task tornando da `done` a `in_progress`), l'unico vincolo è `DEPENDENCY_BLOCKED` per entrare in `in_progress` |
| `ATTACHMENT_TOO_LARGE` | 413 | File > 20MB (> 50MB per i video) |
| `ATTACHMENT_TYPE_NOT_ALLOWED` | 415 | Tipo file non ammesso |
| `CONFLICT` | 409 | Altri conflitti generici (es. nome progetto duplicato, se applicabile) |
| `EMAIL_SEND_FAILED` | 502 | Il server SMTP ha rifiutato/non ha completato l'invio (solo `POST /settings/email/test`) |
| `VOICE_UNAVAILABLE` | 503 | Assistente vocale non attivo o chiave non decifrabile (`POST /voice/session`) |
| `VOICE_PROVIDER_ERROR` | 502 | Gemini ha rifiutato la richiesta o non è raggiungibile (`POST /voice/session`, `POST /settings/voice/test`) |
| `PRETRIAGE_UNAVAILABLE` | 503 | Pre-triage non attivo, senza chiave o chiave non decifrabile (`POST /tasks/:taskId/pretriage`) |
| `PRETRIAGE_QUOTA` | 429 | Quota gratuita di Gemini esaurita (HTTP 429 / `RESOURCE_EXHAUSTED`) |
| `RATE_LIMITED` | 429 | Troppi tentativi di accesso dallo stesso IP (`POST /auth/login` sul Worker, header `Retry-After`) |
| `AI_UNAVAILABLE` | 503 | Funzione Workers AI non disponibile (server Node/Docker o Worker senza binding `AI`/`VECTORIZE`) |
| `AI_PROVIDER_ERROR` | 502 | Workers AI o Vectorize hanno rifiutato la richiesta (es. quota gratuita giornaliera di neuroni esaurita) |
| `PRETRIAGE_PROVIDER_ERROR` | 502 | Gemini ha rifiutato la richiesta, non ha risposto entro 30 s o ha restituito una risposta non valida (`POST /tasks/:taskId/pretriage`, `POST /settings/voice/pretriage-test`) |
| `INTERNAL_ERROR` | 500 | Errore non gestito |

`message` è sempre una stringa human-readable in italiano (coerente col resto del codebase), pensata per essere mostrata sia in UI sia restituita a un agente AI via MCP.

Mapping MCP: i tool non restituiscono HTTP status; usano sempre lo stesso `code` nel JSON di errore, indipendentemente dal transport (stdio/HTTP MCP).

---

## 1b. Schema URL del frontend

Il frontend (SPA) espone URL stabili e condivisibili; il server deve servire `index.html` per qualsiasi path non-`/api` (nginx `try_files`, Vite dev, Cloudflare Pages).

| URL | Vista |
|---|---|
| `/projects/all` | Board aggregata |
| `/projects/:projectId` | Board del progetto |
| `/projects/:projectId/stats` | Statistiche del progetto (non esistono per `all`) |
| `/activity` | Log attività |
| `/profile` | Profilo utente |
| `/settings/:tab` | Impostazioni (solo admin), tab `users`, `gemini`, `email`, `storage`; `/settings` apre `users` |
| `<qualsiasi vista>?task=:taskId` | Apre il drawer del task sopra la vista corrente |

Filtri della board nel query string (opzionali, combinabili): `assignedToMe=1`, `assignee=<userId\|__unassigned__>`, `priority=low,high`, `blocked=1`, `q=<testo>`, `tag=<tag>`, `subtasks=1`, `projects=<id,id>` (solo `/projects/all`). I filtri restano attivi cambiando progetto.

Path sconosciuti o progetti non accessibili/archiviati → redirect al primo progetto (altrimenti `/projects/all`) con avviso. Un `?task=` inesistente o non accessibile (`GET /tasks/:taskId` → 403/404) viene rimosso con avviso. Le email di notifica e il tool MCP `get_task` (campo `url`), se `appUrl` è configurato (Impostazioni → Notifiche email), linkano `${appUrl}/projects/:projectId?task=:taskId`.

---

## 2. Autenticazione

### REST — JWT
- Header: `Authorization: Bearer <jwt>`
- Tutte le route tranne `POST /auth/login` e `GET /auth/login-config` richiedono JWT valido (`app.authenticate` su Fastify, middleware Hono sul Worker).
- Claim: `{ sub: userId, email }`. Scadenza 30gg. Ruolo e progetti associati **non** sono nel JWT: vengono riletti dal DB ad ogni richiesta, così un cambio di ruolo/assegnazioni è immediato.
- Ruoli: `admin` (accesso a tutti i progetti, gestione utenti e impostazioni globali) e `manager` (accesso solo ai progetti in `UserProject`). Il primo utente creato al bootstrap è sempre `admin`.
- Errore: token mancante/non valido/scaduto → `401 { error: { code: "UNAUTHORIZED", message: "..." } }`; accesso a una risorsa di un progetto non assegnato → `403 FORBIDDEN`.

`POST /auth/login`
- Body: `{ "email": string, "password": string, "turnstileToken"?: string }`
- 200: `{ "token": "<jwt>", "user": { "id", "email", "firstName", "lastName", "role": "admin"|"manager", "projectIds": [] } }`
- 401 `UNAUTHORIZED` con credenziali non valide.
- Solo Worker Cloudflare: ordine dei controlli rate limit → Turnstile → credenziali.
  - 429 `RATE_LIMITED` (header `Retry-After: 60`) oltre 10 tentativi al minuto per IP (binding `AUTH_RATE_LIMITER`, chiave `login:<ip>`); le credenziali non vengono verificate. Senza binding o se il binding va in errore la richiesta passa.
  - Con Turnstile configurato (`TURNSTILE_SITE_KEY` e `TURNSTILE_SECRET_KEY`): `turnstileToken` obbligatorio; token mancante o rifiutato da siteverify (anche per errore di rete) → 400 `VALIDATION_ERROR` "Verifica anti-bot non superata, riprova". Senza Turnstile il campo e' ignorato.

`GET /auth/login-config`
- Auth: nessuna (solo Worker Cloudflare; nello stack Node non esiste e la UI lo tratta come Turnstile disattivo)
- 200: `{ "turnstileSiteKey": string | null }` — site key pubblica del widget Turnstile, `null` se Turnstile non e' configurato. `Cache-Control: no-store`.

`GET /auth/me`
- Auth: JWT
- 200: `{ "id", "email", "firstName", "lastName", "role", "projectIds", "avatarVersion" }` — usato dalla UI per aggiornare ruolo e permessi senza nuovo login. `avatarVersion` è il timestamp (ms) dell'ultimo upload dell'avatar, `null` se assente: la UI lo usa come chiave di cache.

`PATCH /auth/me`
- Auth: JWT
- Body: `{ "email": string, "firstName"?: string, "lastName"?: string }` — modifica self-service di nome, cognome ed email. L'email è anche l'identificativo di login. Non cambia password, ruolo o progetti; l'email deve essere valida e non già usata da un altro utente.
- 200: utente aggiornato nella stessa forma di `GET /auth/me`; 400 `VALIDATION_ERROR` se l'email non è valida; 409 `CONFLICT` se è già in uso.

`PATCH /auth/me/password`
- Auth: JWT
- Body: `{ "currentPassword": string, "newPassword": string (min 8) }` — cambio password self-service; la password attuale viene verificata e la nuova deve essere diversa.
- 200: `{ "ok": true }`; 400 `VALIDATION_ERROR` se la password attuale non è corretta, se la nuova è troppo corta o coincide con quella attuale.

`GET /auth/me/avatar`
- Auth: JWT
- 200: `{ "dataUrl": string | null }` — avatar dell'utente corrente. Endpoint separato da `GET /auth/me` per non caricare l'immagine a ogni richiesta autenticata.

`PUT /auth/me/avatar`
- Auth: JWT
- Body: `{ "dataUrl": string }` — data URL base64 `image/png|jpeg|webp`, max 300.000 caratteri. La UI ritaglia e ridimensiona a 256×256 prima dell'invio. Salvato nella colonna `User.avatar` (Node/SQLite e D1), nessun uso dello storage allegati.
- 200: utente nella forma di `GET /auth/me` con `avatarVersion` aggiornato; 400 `VALIDATION_ERROR` se formato non ammesso o troppo grande.

`DELETE /auth/me/avatar`
- Auth: JWT
- 200: utente nella forma di `GET /auth/me` con `avatarVersion: null`.

`GET /avatars/:userId`
- Auth: JWT
- 200: `{ "dataUrl": string | null }` — avatar di un altro utente, usato per gli assegnatari sulle card. Visibile a se stessi, agli admin e a chi condivide almeno un progetto con l'utente (gli admin, che accedono a tutti i progetti, sono visibili a tutti).
- 403 `FORBIDDEN` se l'utente non è visibile; 404 `NOT_FOUND` se non esiste.
- I `Task` restituiti da REST/MCP includono `assigneeAvatarVersion: number | null` (timestamp dell'ultimo upload dell'assegnatario) per la cache lato client.

### Gestione utenti (solo `admin`)
`GET /users`
- 200: lista di `{ id, email, firstName, lastName, role, createdAt, projectIds, projects: [{ id, name }] }` (nessun hash password).

`POST /users`
- Body: `{ "email": string, "password": string (min 8), "firstName"?: string, "lastName"?: string, "role": "admin"|"manager", "projectIds"?: string[] }`
- Un `manager` deve avere almeno un progetto; per un `admin` `projectIds` è ignorato (accesso implicito a tutti).
- 201: utente creato; 400 `VALIDATION_ERROR`; 409 `CONFLICT` se l'email esiste.

`PATCH /users/:userId`
- Body: `{ "role"?: "admin"|"manager", "password"?: string, "email"?: string, "firstName"?: string, "lastName"?: string, "projectIds"?: string[] }`
- Cambiare `role`/`projectIds` aggiorna subito i permessi dell'utente. Non è possibile rimuovere l'ultimo admin né il ruolo admin al proprio utente.
- 200: utente aggiornato.

`DELETE /users/:userId`
- 200: `{ id, deleted: true }`. Non è possibile eliminare se stessi o l'ultimo admin. Le associazioni `UserProject` vengono rimosse in cascade; i progetti restano.

### Scoping dei progetti
- `GET /projects` restituisce tutti i progetti per l'admin, solo quelli assegnati per il manager.
- Tutte le route project-scoped (`/projects/:projectId/*`, `/tasks/:taskId/*`, `/attachments/:attachmentId/*`, `/board`) verificano l'accesso al progetto della risorsa; per il manager `/board` è limitata ai progetti assegnati.

### Assegnatario e owner dei task
- Ogni task ha un assegnatario opzionale (`assigneeId`, `assigneeName`) e un owner (`ownerId`, `ownerName`) = utente che lo ha creato via REST (`null` se creato via MCP o prima dell'introduzione del campo; backfill dall'evento `task.created`).
- Non limitano la visibilità: chi accede al progetto vede tutti i task. Servono come filtri (`assigneeId`, `ownerId` su liste e board; in UI il filtro "Assegnati a me").
- Assegnatari ammessi: tutti gli admin e i manager associati al progetto (altrimenti 400 `VALIDATION_ERROR`). `assigneeId: null` toglie l'assegnatario.
- L'owner non è modificabile. Cancellare un utente lascia i suoi task senza assegnatario/owner.

### `GET /projects/:projectId/assignees`
- Auth: JWT, accesso al progetto
- 200: `[{ id, email, name }]` — admin e manager del progetto (`name` = nome e cognome, oppure email)
- `POST /projects`, le impostazioni di progetto (`PATCH /projects/:projectId`, archive/unarchive, `POST/PATCH/DELETE /projects/:projectId/statuses*`, `/projects/:projectId/tokens*`), `GET/PUT /settings/storage`, `/settings/email*`, `/settings/voice*`, `/voice/*`, `POST /admin/run-standup` e `/users*` sono riservate agli admin.

### Notifiche push (Web Push)
- `GET /push/public-key` → `{ publicKey }`: chiave pubblica VAPID (base64url, P-256 non compressa) da passare a `pushManager.subscribe` come `applicationServerKey`. Le chiavi sono generate al primo uso e salvate in `PushSettings` (privata cifrata con secretBox).
- `GET /auth/me/push-subscriptions` → `PushDevice[]` (`{ id, label, locale, service, createdAt, lastSuccessAt }`, `service` = host del push service).
- `POST /auth/me/push-subscriptions` body `{ endpoint, keys: { p256dh, auth }, locale?, label? }` → 201 `PushDevice`. Endpoint ammessi solo verso i push service dei browser (FCM, Mozilla, Apple, Windows) in https, altrimenti 400 (anti SSRF). Lo stesso endpoint ri-registrato passa all'utente corrente.
- `DELETE /auth/me/push-subscriptions/:deviceId` → `{ id, deleted: true }` (404 se non e' dell'utente).
- `POST /auth/me/push-subscriptions/test` → `{ sent, failed }`: notifica di prova ai propri dispositivi.
- Invio: in background dopo gli eventi notificabili. Destinatario della campanella (assegnatario) per gli stessi eventi; per i task con gestione AI, l'admin che la segue sui cambi di stato: `notify = each` a ogni cambio, `end` solo all'arrivo nella colonna finale dell'ultimo passo (triage → todo, coder → testing, reviewer → done), `none` mai. Mai per le proprie azioni, una sola push per utente. Testi nella lingua del dispositivo (it/en/es); payload `{ title, body, url, tag }` cifrato (RFC 8291) con VAPID (RFC 8292). Subscription scadute (404/410) rimosse.
- Frontend: service worker `/sw.js` (mostra la notifica, al clic apre `url`), manifest `/manifest.webmanifest` (su iPhone/iPad le push funzionano solo con l'app aggiunta alla Home).

### MCP — token di progetto
- stdio: `MCP_PROJECT_TOKEN` da env.
- HTTP: header `Authorization: Bearer <token>` su `POST /mcp`.
- Il token in chiaro esiste **solo al momento della creazione** (risposta di `POST /projects/:id/tokens`); da lì in poi solo l'hash è persistito (`ProjectToken.tokenHash`, bcrypt — vedi `mcp/auth.ts` esistente).
- Token invalido o revocato → stesso errore per entrambi i transport: `MCP_TOKEN_INVALID`.
  - REST HTTP transport (`POST /mcp`): risposta `401 { "error": { "code": "MCP_TOKEN_INVALID", "message": "Token MCP non valido o revocato" } }`.
  - stdio transport: processo termina con `console.error` + `process.exit(1)` riportando lo stesso messaggio (nessuna risposta JSON-RPC possibile prima della connessione).
- Ogni tool verifica che le entità coinvolte (task, commento, allegato) appartengano al `projectId` risolto dal token; in caso contrario → `FORBIDDEN` ("... non appartiene al progetto del token").

### MCP globale — token utente (login web)
- Endpoint: `POST /mcp/global` (Worker e `mcp/http.ts` Node). Un solo connector per **tutti i progetti visibili all'utente**: admin tutti, manager solo quelli in `UserProject`. Ruolo e progetti sono riletti a **ogni chiamata** (togliere un progetto dalla UI vale subito).
- Il token (`mpu_` + 64 hex, solo l'hash SHA-256 in `UserMcpToken.tokenHash`) si ottiene **solo** dal flusso OAuth del connector: `GET /authorize` con `resource=<origin>/mcp/global` (RFC 8707) o `mode=user` mostra il login email/password di My Planner; dopo PKCE, `POST /token` emette un token nuovo. Non esiste un endpoint REST per crearlo: il permesso passa sempre dal link web. Metadata risorsa: `/.well-known/oauth-protected-resource/mcp/global`; il `401` di `/mcp/global` ha `WWW-Authenticate: Bearer resource_metadata=...` che punta lì. La risorsa globale dichiara un **authorization server distinto**, issuer `<origin>/global` (metadata in `/.well-known/oauth-authorization-server/global` e varianti, endpoint `/global/authorize`, `/global/token`, `/global/register`, sempre con login utente): con lo stesso issuer dei token di progetto claude.ai riusava il token del connector di progetto. `/global/token` emette solo token utente.
- Protezione del POST di `/authorize` e `/global/authorize` (entrambe le modalita', solo Worker): rate limit 10 al minuto per IP (chiave `authorize:<ip>`) → 429 con la pagina e il messaggio "Troppi tentativi, riprova tra un minuto." (header `Retry-After: 60`), senza verificare credenziali o token. Con Turnstile configurato la pagina include il widget (CSP con `script-src`/`frame-src https://challenges.cloudflare.com`) e il POST verifica `cf-turnstile-response`; se rifiutato la pagina torna con errore e status 400. Il GET della pagina, `/token`, `/register` e i metadata non sono limitati.
- stdio: `MCP_USER_TOKEN` da env (alternativo a `MCP_PROJECT_TOKEN`).
- Gestione dal profilo (JWT): `GET /auth/me/mcp-tokens` → `[{ id, label, createdAt, lastUsedAt, revokedAt }]`; `DELETE /auth/me/mcp-tokens/:tokenId` → token revocato (404 se non e' dell'utente). Eliminare l'utente elimina i suoi token.
- Tool: gli stessi di §7, ma i tool a livello progetto (`list_tasks`, `create_task`, `get_board`, `list_statuses`, `list_assignees`) richiedono `projectId`; quelli che partono da `taskId`/`attachmentId` ricavano il progetto dal task. Accesso negato → `FORBIDDEN`. In piu': `list_projects { includeArchived? }` e `get_aggregated_board { projectIds?, priority?, tag?, search?, assigneeId?, ownerId? }` (limitata ai progetti accessibili).
- `GET /mcp/attachments/:id/download` accetta sia token di progetto sia token globali.

---

## 3. REST — Progetti (B6)

### `GET /projects`
- Auth: JWT
- Query: `?includeArchived=true|false` (default `false`)
- 200:
```json
[{ "id": "...", "name": "...", "archived": false, "createdAt": "2026-09-15T10:00:00.000Z" }]
```

### `POST /projects`
- Auth: JWT
- Body: `{ "name": string (1..200 char) }`
- 201: `Project`
- 400 `VALIDATION_ERROR` se `name` mancante/vuoto

### `PATCH /projects/:projectId`
- Auth: JWT, solo admin (manager anche con accesso al progetto → 403 `FORBIDDEN`)
- Body: `{ "name"?: string }` (rinomina; unico campo modificabile oltre archive)
- 200: `Project` aggiornato
- 404 `NOT_FOUND`
- Repository e preset AI del progetto (lotto D): vedi "Modalità dei passi, preset e più repository" in §4.

### `POST /projects/:projectId/archive`
- Auth: JWT, solo admin (manager anche con accesso al progetto → 403 `FORBIDDEN`)
- Body: nessuno
- 200: `Project` con `archived: true`
- Non cancella task/token associati
- 404 `NOT_FOUND`

### `POST /projects/:projectId/unarchive`
- Auth: JWT, solo admin (manager anche con accesso al progetto → 403 `FORBIDDEN`)
- Body: nessuno
- 200: `Project` con `archived: false`
- 404 `NOT_FOUND`
- **Decisione confermata:** l'archiviazione è reversibile in v1, per evitare che un errore diventi irreversibile senza intervenire sul DB.

### Stati personalizzati — sotto `/projects/:projectId/statuses`

Ogni progetto ha i 5 stati di base (`draft`, `todo`, `in_progress`, `testing`, `done`: fissi, non rinominabili né cancellabili) più eventuali stati personalizzati (es. `bloqueante`, `pendiente-email`). Uno stato personalizzato ha una `key` stabile, generata dal nome alla creazione (minuscole, senza accenti, spazi → `-`), e un `label` modificabile: `Task.status` salva la `key`, quindi rinominare non tocca i task. Sulla board le colonne personalizzate stanno tra `in_progress` e `testing`.

Auth: JWT. `GET` richiede l'accesso al progetto (la board usa le etichette); `POST`, `PATCH` e `DELETE` sono solo admin (manager → 403 `FORBIDDEN`).

- `GET /projects/:projectId/statuses` → `ProjectStatus[]` (`{ key, label, builtIn }`) nell'ordine delle colonne; per gli stati di base `label === key`.
- `POST /projects/:projectId/statuses` body `{ "label": string (1-50) }` → 201 `ProjectStatus`. 409 `CONFLICT` se il nome esiste già (o è uno stato di base), 400 `VALIDATION_ERROR` se non contiene lettere/numeri.
- `PATCH /projects/:projectId/statuses/:key` body `{ "label": string }` → `ProjectStatus` (cambia solo `label`). 400 `VALIDATION_ERROR` per uno stato di base.
- `DELETE /projects/:projectId/statuses/:key` → `{ key, deleted: true }`. 409 `CONFLICT` se un task del progetto lo usa; 400 `VALIDATION_ERROR` per uno stato di base.

Ovunque si passa uno `status` (move, filtro `status` di list, MCP) si accetta uno stato di base, la `key` di uno stato personalizzato del progetto o il suo `label` (senza distinzione maiuscole/minuscole); altro → 400 `VALIDATION_ERROR` con l'elenco degli stati validi.

### Token MCP (B12) — sotto `/projects/:projectId/tokens`

`POST /projects/:projectId/tokens`
- Auth: JWT, solo admin (manager anche con accesso al progetto → 403 `FORBIDDEN`)
- Body: `{}` (nessun parametro; opzionale `{ "label"?: string }` per riconoscerlo in UI)
- 201:
```json
{ "id": "...", "projectId": "...", "label": "...", "token": "raw-token-shown-once", "createdAt": "..." }
```
  `token` è l'unico momento in cui il valore in chiaro è esposto.

`GET /projects/:projectId/tokens`
- Auth: JWT, solo admin (manager anche con accesso al progetto → 403 `FORBIDDEN`)
- 200: lista di `{ id, projectId, label, createdAt, revokedAt }` — **mai** `tokenHash` né il valore in chiaro.

`DELETE /projects/:projectId/tokens/:tokenId` (revoca)
- Auth: JWT, solo admin (manager anche con accesso al progetto → 403 `FORBIDDEN`)
- 200: `{ id, revokedAt }`
- 404 `NOT_FOUND` se token non esiste o non appartiene al progetto

---

## 4. REST — Task, Dipendenze, Commenti (B7)

### `GET /projects/:projectId/tasks`
- Auth: JWT
- Query: `status?`, `priority?`, `tag?` (singolo tag), `search?` (case-insensitive su titolo+descrizione), `assigneeId?`, `ownerId?`
- 200: `Task[]`

### `GET /tasks/:taskId`
- Auth: JWT
- 200: `Task` esteso con `blockedBy: TaskDependency[]`, `blocking: TaskDependency[]`, `commentsCount`, `attachmentsCount`, `subtaskCount`, `openSubtaskCount`, `subtaskStatusCounts: { draft, todo, in_progress, testing, done }`, `subtasks: { id, title, status }[]` (0/`[]` se il task non ha sotto-task)
- 404 `NOT_FOUND`

### `POST /projects/:projectId/tasks`
- Body:
```json
{
  "title": "string (required, 1..300)",
  "description": "string (markdown, default \"\")",
  "type": "bug|feature|analysis (default feature)",
  "priority": "low|medium|high|urgent (default medium)",
  "complexity": "1|2|3|5|8|13|21|null",
  "tags": ["string"],
  "dueDate": "ISO8601|null",
  "parentId": "string|null",
  "assigneeId": "string|null (default null)"
}
```
- 201: `Task`
- 400 `VALIDATION_ERROR` se `complexity` non è un valore Fibonacci ammesso, o se `parentId` punta a un task che è già esso stesso una sotto-task (un solo livello di annidamento)
- 404 `NOT_FOUND` se `parentId` non esiste o appartiene a un altro progetto

### `POST /tasks/:taskId/subtasks`
- Crea in blocco più sotto-task di `taskId` in un'unica chiamata (tutto o niente: se una riga non è valida non viene creato nulla)
- Body: `{ "subtasks": [{ "title": "...", "description"?, "type"?, "priority"?, "complexity"?, "tags"?, "dueDate"?, "assigneeId"? }] }` (almeno 1 elemento)
- 201: `Task[]` (le sotto-task create, tutte con `parentId = taskId`)
- 400 `VALIDATION_ERROR`, 404 `NOT_FOUND` (parent inesistente)

### `PATCH /tasks/:taskId`
- Body: qualunque sottoinsieme dei campi di create eccetto `status` (che passa da `move`, vedi sotto), incluso `parentId` per riassegnare/staccare (`null`) la sotto-task
- 200: `Task`
- 404 `NOT_FOUND`
- 400 `VALIDATION_ERROR` se `parentId` creerebbe un annidamento a più livelli, un self-parenting, o se il task ha già proprie sotto-task (non può diventare a sua volta una sotto-task)

### `PUT /tasks/:taskId/ai` (solo admin)
Gestione AI del task: il task viene lavorato da un modello nei passi scelti, ognuno legato alla colonna da cui parte.
- Body: `{ "enabled": boolean, "steps"?: ("triage"|"coder"|"reviewer")[], "notify"?: "end"|"each"|"none", "note"?: string | null }`. Con `enabled: true` serve almeno un passo (400 `VALIDATION_ERROR`); i passi vengono normalizzati nell'ordine triage -> coder -> reviewer, senza doppioni.
- Passi: **triage** lavora su `draft` (-> `todo`), **coder** su `todo` (-> `testing`), **reviewer** su `testing` (-> `done`, oppure di nuovo `todo` se rimanda indietro). Il passo in attesa e' quello che parte dalla colonna corrente (`aiPendingStep` in `@my-planner/core`); spostare il task a mano non spegne la gestione AI.
- `notify`: avvisi al destinatario alla fine del percorso (`end`), a ogni cambio di stato (`each`) o mai (`none`). Il destinatario (`watcherId`) e' l'admin che salva con `enabled: true`.
- `note`: nota libera dell'admin per l'agente (commenti, raccomandazioni, vincoli), max 4000 caratteri (oltre: 400 `VALIDATION_ERROR`). Spazi ai bordi tolti; stringa vuota/solo spazi o `null` = nessuna nota; omessa = invariata. Si salva anche con `enabled: false` (resta pronta per quando si riattiva). Arriva all'agente: `note` in `list_ai_tasks`, `ai.note` in `get_task`/`ai_start_step`, regola nelle istruzioni (`work_ai_queue` e prompt delle routine) e campo `note` nel payload JSON inviato alle routine (passi e sessione interattiva su un task).
- Spegnere (`enabled: false`) conserva passi, modalita' e nota. Ogni cambio scrive un evento `task.updated` con `changes: [{ field: "ai", from, to }]` (`"triage,coder|end"`, `null` = spenta); un cambio della nota aggiunge `{ field: "aiNote", from: null, to: null }` (come per `description`, il testo non viene registrato).
- 200: `Task`. 403 per i manager.
- Ogni `Task` restituito (REST e MCP) include `ai: { enabled, steps, notify, watcherId, watcherName, note }` (`note`: `string | null`).
- `ai` include anche lo stato di esecuzione: `running` (`{ step, startedAt }`, passo preso in carico; dura 60 minuti dall'ultimo `ai_start_step`/`ai_heartbeat`), `rejectCount` (rimandi del reviewer nel giro corrente), `failure` (`{ at, reason }`, task bloccato) e `blocked` (`AiBlock | null` = `{ step: "triage"|"coder"|"reviewer"|null, cause: "ai_fail"|"lock_expired"|"max_rejects"|"no_repo", reason, at, sessionUrl }`, stesso stato di `failure` con passo, causa e sessione del passo bloccato; `step: null` solo per blocchi precedenti).
- **Colonne del coder**: `ai_start_step` del coder sposta il task da `todo` a `in_progress`, dove il coder in corso resta fino a `ai_complete_step` (→ `testing`). Un task in `in_progress` non torna mai in `todo` per un'azione automatica. L'ingresso in `in_progress` non avvia routine.
- **Task bloccato**: un task bloccato resta nella colonna in cui si trova (Draft, In progress o Testing; TODO per `no_repo`), esce dalla coda (`list_ai_tasks`) e nessun avvio automatico lo riprende. Cause: `ai_fail` (l'agente non riesce), `lock_expired` (passo non rinnovato entro 60 minuti, motivo `Sessione interrotta senza chiusura`; la sessione aperta si chiude con esito `expired`, nessun riavvio), `max_rejects` (3° rimando del reviewer, motivo che inizia con `Troppi rifiuti: serve una decisione`, il task resta in Testing), `no_repo` (coder o reviewer su un progetto senza repository). Ogni blocco genera l'evento `ai.failed`. La scadenza dei blocchi gira ogni 5 minuti (cron `*/5 * * * *` del Worker, timer del server Node) e in modo pigro prima di coda, `GET /tasks/:taskId`/`get_task` e board.
- **Sblocco**: `POST /tasks/:taskId/ai/retry` (Rilancia), `POST /tasks/:taskId/ai/take-over` (Prendo io), uno spostamento fatto da un utente, oppure salvare la configurazione AI (azzera blocco, passo in corso e rimandi).
- **Spostamento umano durante un passo**: consentito. Uno spostamento di colonna fatto da un utente revoca il passo in corso (la prossima chiamata dell'agente, `ai_heartbeat`/`ai_complete_step`/`ai_reject`/`ai_fail`, riceve `CONFLICT`), chiude le sessioni aperte del task con esito `cancelled`, azzera il blocco e, se la destinazione è `todo`, i rimandi del reviewer. Gli spostamenti degli agenti (MCP) non revocano e non sbloccano.
- `ai` include anche il lavoro del Coder e lo storico delle sessioni: `branch` (`string | null`, sempre `claude/<taskId>`), `prUrl` (`string | null`, PR verso `develop`; la UI lo mostra come link solo se è `https://github.com/<owner>/<repo>/pull/<n>`, `GITHUB_PR_URL_PATTERN` in `@my-planner/core`) e `sessions: AiSessionEntry[]` = `[{ step: "triage"|"coder"|"reviewer"|"interactive", sessionUrl, firedAt, outcome: null|"completed"|"rejected"|"failed"|"interactive"|"expired"|"cancelled", closedAt }]`, dalla più recente, al massimo 50 (`AI_SESSIONS_LIMIT`). `outcome: null` = sessione aperta. `sessionUrl` normalizzato in `https://claude.ai/code/session_…`. Non esiste più `ai.dispatch`.
- Esecuzione dei passi da parte degli agenti: tool MCP `ai_*` (§7, "Gestione AI").

### `POST /tasks/:taskId/ai/dispatch` (solo admin)
Avvia subito la routine globale del passo in attesa del task ("Avvia ora" nella scheda), anche se c'è già una sessione aperta per quel passo.
- Body facoltativo: `{ force?: boolean }` (`AiDispatchInput`). Partono i passi `auto` e `manual` (pulsante **Avvia**), mai gli `off`. `force` omesso o `true` ("Avvia ora") riavvia anche con una sessione già aperta per quel passo; `force: false` ("Avvia" di un passo `manual`) parte solo se non c'è già una sessione aperta (altrimenti `fired: false` con il motivo).
- 200: `AiDispatchResult` = `{ fired: boolean, taskId, step: "triage"|"coder"|"reviewer"|null, sessionUrl: string|null, reason: string|null }`. Quando non avvia, `fired: false` e `reason` spiega perché (task non gestito da AI, progetto archiviato, task bloccato, nessun passo in attesa, passo già in corso, coder bloccato da dipendenze, `Routine <Passo> non configurata`, errore della chiamata alla routine).
- Coder o reviewer su un progetto senza repository: il task viene bloccato (causa `no_repo`, `ai.failed`) con il motivo e `fired: false`.
- 403 `FORBIDDEN` per i non admin, 404 `NOT_FOUND` se il task non esiste o non è accessibile.

### `POST /tasks/:taskId/ai/retry` (solo admin)
"Rilancia" un task AI bloccato: riavvia **lo stesso passo** nella stessa colonna (per `max_rejects` il reviewer) con `resume: true` nel payload.
- Body: `{ note?: string | null }` (max 4000). `note` (trim, se non vuota) va nel payload al posto di `ai.note` per questo solo avvio; `ai.note` non cambia. `attempt` non cambia.
- 200: `AiDispatchResult`. Se l'avvio riesce (`fired: true`) il blocco si azzera e si apre una sessione del passo; per il coder in `in_progress` l'agente rilanciato può fare `ai_start_step` lì. Se la chiamata alla routine fallisce: `fired: false`, `reason` con il motivo, il task resta bloccato.
- 400 `VALIDATION_ERROR` (il task resta bloccato): task non gestito da AI o non bloccato, progetto archiviato, passo bloccato non più tra i passi del task o task non più nella sua colonna, `Routine <Passo> non configurata: configurala in Impostazioni > Routine AI`, progetto senza repository per coder/reviewer, nota troppo lunga. 409 `DEPENDENCY_BLOCKED` per il coder in `todo` con blocchi aperti.
- 403 `FORBIDDEN` per i non admin, 404 `NOT_FOUND`.

### `POST /tasks/:taskId/ai/take-over` (solo admin)
"Prendo io": azzera il blocco, toglie il passo bloccato da `ai.steps` del task (se era l'unico, `ai.enabled` diventa `false`) e assegna il task all'utente corrente (evento `task.assigned`). Il task resta nella colonna in cui si trova; nessun avvio di routine.
- Nessun body. 200: `Task`. 400 `VALIDATION_ERROR` se il task non è bloccato; 403 per i non admin; 404 `NOT_FOUND`.

### Modalità dei passi, preset e più repository (lotto D)
- **Modalità**: ogni task ha `ai.pipeline: AiPipeline` = `{ triage, coder, reviewer }`, ognuno `"auto" | "manual" | "off"` (`AI_STEP_MODES`). `auto` = la routine parte da sola quando il task entra nella colonna del passo; `manual` = parte solo con **Avvia** (`POST /tasks/:taskId/ai/dispatch`); `off` = il passo lo fa un umano (nessuna routine, nemmeno con Avvia). `ai.steps` resta: sono i passi non `off`. I task esistenti sono migrati da `aiSteps` (passi presenti → `auto`, assenti → `off`).
- `PUT /tasks/:taskId/ai` accetta `pipeline?: AiPipeline` (prevale su `steps`; con `enabled: true` almeno un passo non `off`, altrimenti 400 `VALIDATION_ERROR`). Con il solo `steps` (API precedente) i passi presenti tengono la modalità già scelta se non è `off` (altrimenti `auto`), gli assenti diventano `off`. Senza `pipeline` né `steps` vale la configurazione salvata; un task mai configurato che si attiva eredita il **preset predefinito del progetto** (`Project.aiPreset`, `full` se non scelto). Il log attività (`field: "ai"`) registra solo i passi non `off`.
- **Preset** (`AI_PRESETS` / `AI_PRESET_PIPELINES` in `@my-planner/core`): `full` Completo fino a Done (auto/auto/auto), `full_approval` Completo con approvazione (auto/manual/auto), `triage_only` Solo analisi (auto/off/off), `coder_only` Solo coding (off/auto/off), `reviewer_only` Solo review (off/off/auto), `triage_review` Analisi + review (auto/off/auto). `aiPresetOf(pipeline)` restituisce il preset o `null` (personalizzata).
- **Regola di avvio** (`dispatchTask`): l'avvio automatico (cambio di stato o della gestione AI, `queueAiDispatch`) parte solo per un passo `auto` (per `manual` `reason`: `Passo <Passo> in modalita' manuale: avvialo con Avvia`); Avvia (`manual: true`) per `auto` e `manual`; `force: true` ignora la modalità e la sessione già aperta (gancio per i riavvii decisi dal server su azione umana, come la risposta a una domanda del triage). `list_ai_tasks` non restituisce un passo `manual` finché non è stato avviato con Avvia (sessione aperta di quel passo). **Prendo io** imposta su `off` il passo bloccato.
- **Payload delle routine** dei passi: aggiunge `pipeline` (`{ triage, coder, reviewer }`) e `prFromAiCoder` (boolean). `repos` contiene tutti i repository del progetto, il primary per primo: `[{ repo: "owner/name", url, baseBranch: "develop", primary }]`; i non primary sono in sola lettura per gli agenti. Anche il payload della sessione interattiva include tutti i repository.
- **PR del coder AI**: `ai.prFromAiCoder` (REST, `get_task`) e `prFromAiCoder` nel payload sono `true` quando il task ha una PR, il branch registrato dal coder è `claude/<taskId>` e `pipeline.coder` non è `off`; altrimenti la PR è umana (il reviewer applica la verifica dell'ordine dei commit TDD solo alle PR del coder AI).
- **Più repository**: `Project.repos: ProjectRepo[]` = `[{ repo: "owner/name", primary: boolean }]` (max 10, `PROJECT_REPOS_MAX`), esattamente uno `primary` (o nessun repo); `repoUrl` resta ed è sempre `https://github.com/<primary>` (`null` senza repo). I progetti esistenti sono migrati da `repoUrl` (diventa l'unico repo, primary). `PATCH /projects/:projectId` (solo admin) accetta `repos?: ProjectRepo[]` (ogni repo come `repoUrl`: `owner/name` o URL GitHub, normalizzato in `owner/name`; doppioni o primary diversi da uno → 400 `VALIDATION_ERROR`; `[]` toglie tutti i repository) e `aiPreset?: AiPreset | null` (valore fuori da `AI_PRESETS` → 400). Il solo `repoUrl` (API precedente) sostituisce il primary e tiene gli altri; `repoUrl: null` toglie tutti i repository. `Project` (REST `GET /projects`, `PATCH`, MCP `list_projects`) espone `repos` e `aiPreset`.
- **MCP**: `get_task` espone `ai.pipeline` e `ai.prFromAiCoder`; `list_projects` espone `repos` e `aiPreset`; il prompt `work_ai_queue` elenca gli altri repository del progetto come sola lettura e spiega `ai.pipeline` e `ai.prFromAiCoder`.

### `POST /tasks/:taskId/move`
- Body: `{ "status": "draft"|"todo"|"in_progress"|"testing"|"done"|<stato personalizzato>, "position"?: number }` (vedi §3 Stati personalizzati)
- `position` opzionale: indice manuale nella colonna target (drag&drop); se omesso, il task va in coda alla colonna.
- 200: `Task` aggiornato
- 409 `DEPENDENCY_BLOCKED` se `status === "in_progress"` e ci sono dipendenze non `done`:
```json
{ "error": { "code": "DEPENDENCY_BLOCKED", "message": "Task bloccato da 2 task non completati: Setup DB, Setup Auth" } }
```
- 404 `NOT_FOUND`

Nota: l'attuale `PATCH /tasks/:taskId/status` in `routes/board.ts` va rinominato/esteso a `POST /tasks/:taskId/move` per includere `position` e restituire l'envelope errore standard (attualmente restituisce `{ error: string }` grezzo — da allineare).

### `POST /tasks/:taskId/send-back`
"Devolver a En curso": in una sola chiamata sposta il task in `in_progress`, lo riassegna a chi lo aveva spostato in Testing e salva il motivo come commento. Solo REST (nessun tool MCP; `move_task` resta invariato).
- Body: `{ "message": "string markdown" }` (stessa regola del body dei commenti: non vuoto)
- Ordine: validazione di `message` → move a `in_progress` (come `POST /tasks/:taskId/move`) → riassegnazione → commento. Se la move fallisce non viene scritto nient'altro.
- Riassegnazione: il nuovo assegnatario è l'utente dell'ultimo evento `task.status_changed` con `to = "testing"` fatto da un utente (`actorType = "user"`). Se non esiste (es. spostato in Testing solo via MCP), se l'utente è stato cancellato o non è più admin/membro del progetto, resta l'assegnatario attuale. Se è già l'assegnatario non viene emesso `task.assigned`; altrimenti sì (con notifica al nuovo assegnatario).
- 200: `Task` aggiornato (stessa forma di `move`, con il nuovo assegnatario)
- 400 `VALIDATION_ERROR` se `message` è vuoto
- 409 `DEPENDENCY_BLOCKED` se ci sono dipendenze non `done` (come `move`)
- 404 `NOT_FOUND`

### `DELETE /tasks/:taskId`
- 200: `{ "id": "...", "deleted": true }`
- Cascade: elimina commenti, allegati (incl. file fisico/oggetto S3 tramite `AttachmentStorage.delete`), e tutte le `TaskDependency` che coinvolgono il task (come `taskId` o `blockedByTaskId`).
- 400 `VALIDATION_ERROR` se il task ha ancora sotto-task: vanno eliminate o riassegnate (`parentId: null`) prima di eliminare il parent — nessun cascade automatico sulle sotto-task, per non perderle per errore.
- 404 `NOT_FOUND`

### Dipendenze

`POST /tasks/:taskId/dependencies`
- Body: `{ "blockedByTaskId": "string" }`
- 201: `TaskDependency`
- 409 `CIRCULAR_DEPENDENCY` se creerebbe un ciclo diretto o indiretto (verifica via visita del grafo, non solo il caso diretto attualmente implementato in `taskService.addDependency` — **gap**, vedi §6)
- 400 `VALIDATION_ERROR` se `taskId === blockedByTaskId`

`DELETE /tasks/:taskId/dependencies/:blockedByTaskId`
- 200: `{ deleted: true }`
- 404 se la dipendenza non esiste

`GET /tasks/:taskId/blockers`
- 200: `{ "blockers": Task[], "allResolved": boolean }` — lista dei task che bloccano `taskId`, con flag di comodo.

### Commenti

`POST /tasks/:taskId/comments`
- Body: `{ "body": "string markdown" }`
- 201: `Comment`

`GET /tasks/:taskId/comments`
- 200: `Comment[]` ordinati per `createdAt asc` (cronologico)

### Pre-triage (Gemini)

Su richiesta (pulsante "Pre-triage" nel drawer), per **qualsiasi utente con accesso al task** (`assertTaskAccess`, non solo admin). Usa la chiave dell'assistente vocale e il modello `pretriageModel` delle impostazioni Gemini (vedi §6ter, `apps/server/src/services/pretriageService.ts`).

`GET /pretriage/status` (autenticato)
- 200: `{ available: boolean }` — `pretriageEnabled` e chiave presente; mostra o nasconde il pulsante.

`POST /tasks/:taskId/pretriage`
- Nessun body. Manda a Gemini (`POST v1beta/models/{model}:generateContent`, `responseMimeType: application/json` + `responseSchema`) titolo, tipo, priorità, complessità, tag e descrizione del task, più id, stato e titolo di al massimo 50 altri task aperti (non `done`) dello stesso progetto per segnalare i duplicati. Il modello risponde nella lingua della descrizione.
- Il JSON viene ripulito: `possibleDuplicates` solo con id presenti nella lista inviata (titolo preso dal DB), `suggestedPriority` solo `low|medium|high|urgent` (altrimenti null), `suggestedComplexity` arrotondata al valore Fibonacci più vicino (o null).
- Aggiunge al task un commento markdown ("Pre-triage (Gemini · {model})", esito ✅/⚠️, cosa manca, ambiguità, suggerimenti, link ai possibili duplicati) con l'attore dell'utente, come `POST /tasks/:taskId/comments` (evento `comment.created` nell'attività). **Non modifica mai i campi del task.**
- 200: `{ result: PretriageResult, comment: Comment }` — `PretriageResult` = `{ ready, missing: string[], ambiguities: string[], suggestedPriority, suggestedComplexity, possibleDuplicates: [{ taskId, title }], summary, model }`.
- 403/404 come le altre route del task · 503 `PRETRIAGE_UNAVAILABLE` se non attivo · 429 `PRETRIAGE_QUOTA` ("Quota gratuita di Gemini esaurita per oggi, riprova più tardi") · 502 `PRETRIAGE_PROVIDER_ERROR` (messaggio di Google, timeout 30 s, risposta non JSON).

---

## 5. REST — Board (B8)

### `GET /projects/:projectId/board`
- Auth: JWT
- Query: `priority?`, `tag?`, `search?`, `assigneeId?`, `ownerId?`
- 200:
```json
{
  "draft": [Task],
  "todo": [Task],
  "in_progress": [Task],
  "testing": [Task],
  "done": [Task]
}
```
Ogni `Task` include `blockedByOpenCount` (numero di dipendenze non-done, per il badge di blocco in UI).

### `GET /board` (aggregata, solo REST/UI — mai MCP)
- Auth: JWT
- Query: `projectIds?` (CSV, se omesso = tutti i progetti non archiviati), `priority?`, `tag?`, `search?`, `assigneeId?`, `ownerId?`
- 200: stessa forma di sopra, con in più `projectId`/`projectName` su ogni card:
```json
{ "draft": [{ "...task", "projectId": "...", "projectName": "..." }], "todo": [...], "in_progress": [...], "testing": [...], "done": [...] }
```

### `GET /projects/:projectId/stats` (solo REST/UI — non esposto via MCP)
- Auth: JWT, con lo stesso controllo di accesso al progetto della board
- Query: `type?`, `priority?`, `assigneeId?` (`none` = non assegnati), `tag?`, `includeSubtasks?` (`true`/`false`, default `false`), `from?` (ISO, default: 30 giorni fa)
- 200: `ProjectStats` (vedi `packages/core`). Descrive lo stato attuale dei task che passano i filtri. `availableTags`/`availableAssignees` sono calcolati su tutti i task del progetto. `closedInPeriod` conta i task attualmente `done` con un evento `task.status_changed` → `done` successivo a `from`:
```json
{
  "total": 4, "open": 3, "done": 1, "blocked": 0, "overdue": 0,
  "complexityTotal": 8, "complexityDone": 3,
  "closedInPeriod": 1, "periodFrom": "2026-09-21T00:00:00.000Z",
  "byStatus": { "draft": 2, "todo": 0, "in_progress": 1, "testing": 0, "done": 1 },
  "byStatusPriority": { "draft": { "low": 0, "medium": 0, "high": 1, "urgent": 1 }, "...": {} },
  "byStatusType": { "draft": { "bug": 1, "feature": 1, "analysis": 0 }, "...": {} },
  "byAssignee": [{ "assigneeId": null, "name": null, "byStatus": { "draft": 2, "...": 0 }, "open": 3 }],
  "availableTags": ["api", "ui"],
  "availableAssignees": [{ "id": "...", "name": "Ada Dev" }]
}
```

---

## 6. REST — Allegati (B11)

### `POST /tasks/:taskId/attachments`
- Auth: JWT
- `multipart/form-data`, campo file `file`
- Validazioni: dimensione ≤ 20MB (≤ 50MB per i video), MIME/estensione in whitelist (immagini: png/jpg/jpeg/gif/webp; video: mp4/m4v/mov/webm/mkv/avi; PDF; Office: doc/docx/xls/xlsx/ppt/pptx; testo/markdown: txt/md; zip). Eseguibili/script sempre rifiutati anche se rinominati (check MIME reale, non solo estensione).
- 201: `Attachment` (senza contenuto binario, solo metadati)
- 413 `ATTACHMENT_TOO_LARGE`
- 415 `ATTACHMENT_TYPE_NOT_ALLOWED`

### `GET /tasks/:taskId/attachments`
- 200: `Attachment[]`

### `GET /attachments/:attachmentId/download`
- 200: stream binario, `Content-Disposition: attachment; filename="..."`, `Content-Type` da `mimeType`
- Delega a `AttachmentStorage.getUrl`/stream secondo backend configurato (local: file diretto; s3: redirect a URL firmato o proxy — implementazione in B9/B10)
- 404 `NOT_FOUND`

### `DELETE /attachments/:attachmentId`
- 200: `{ deleted: true }` — rimuove anche l'oggetto fisico via `AttachmentStorage.delete`

---

## 6bis. REST — Impostazioni storage globali

Config persistita in `StorageSettings` (singleton, id `"singleton"`), sostituisce/ha priorità sulle variabili d'ambiente `ATTACHMENTS_BACKEND`/`S3_*` una volta impostata da UI. Vedi `apps/server/src/lib/attachmentStorage/index.ts`.

### `GET /settings/storage`
- Auth: JWT (qualsiasi utente autenticato)
- 200: `StorageSettings` — `{ backend: "local"|"s3", localDir, s3Endpoint, s3Bucket, s3Region, s3AccessKeyId, s3SecretAccessKeySet, updatedAt }`. Il secret S3 non è mai restituito in chiaro, solo il flag `s3SecretAccessKeySet`.

### `PUT /settings/storage`
- Auth: JWT
- Body: `{ backend: "local"|"s3", localDir?, s3Endpoint?, s3Bucket?, s3Region?, s3AccessKeyId?, s3SecretAccessKey? }`
- `s3SecretAccessKey` omesso/vuoto → mantiene il secret già salvato (evita di dover ripresentare il secret ad ogni save dal form).
- `backend: "s3"` richiede `s3Bucket` non vuoto, altrimenti 400 `VALIDATION_ERROR`.
- 200: `StorageSettings` aggiornato.
- Unica opzione "S3-compatibile" in UI: copre sia MinIO self-hosted (valorizzando `s3Endpoint`) sia servizi online come AWS S3 (endpoint vuoto).

---

## 6ter. REST — Notifiche in-app

Notifiche locali basate su un event log append-only (`TaskEvent`) e su un cursore di lettura unico per utente (`NotificationState.lastSeenEventId`). Vedi `apps/server/src/services/notificationService.ts`.

- Nessun fan-out: una riga di evento per azione, con al massimo un destinatario (`TaskEvent.recipientId`) deciso quando l'evento viene scritto.
- **Destinatario = l'assegnatario del task**, solo se esiste e non è lui l'autore dell'azione (nessuno riceve notifiche delle proprie azioni; le azioni via MCP notificano l'assegnatario). Admin e altri membri non ricevono notifiche: vedono tutto nel log attività.
  - `task.created`: all'assegnatario indicato alla creazione.
  - `task.assigned`: al nuovo assegnatario quando un task viene assegnato/riassegnato (nessuno se l'assegnatario viene tolto).
  - `task.status_changed`: all'assegnatario se lo stato lo cambia qualcun altro.
  - `comment.created`: all'assegnatario se commenta qualcun altro.
- Permessi di progetto applicati in lettura: un manager tolto dal progetto non vede più le notifiche relative. Gli eventi scritti prima di `recipientId` non generano notifiche.
- Eventi emessi dal service layer, quindi coprono REST Node, REST Cloudflare e MCP allo stesso modo. `TaskEvent` registra tutte le mutazioni dei task (log attività, §6quater); le notifiche e le email considerano solo `NOTIFICATION_EVENT_TYPES` (`@my-planner/core`).
- **Nessun tool MCP per le notifiche**: sono una vista per utente, il token MCP è di progetto.

### `GET /notifications?limit=30`
- Auth: JWT (qualsiasi utente autenticato)
- Restituisce gli eventi con `id > lastSeenEventId` destinati all'utente (`recipientId`), di progetti accessibili (admin: tutti; manager: assegnati) e non archiviati.
- 200: `{ items: NotificationItem[], unreadCount, lastSeenEventId, serverCursor }`
  - `NotificationItem`: `{ id, type: "task.created"|"task.status_changed"|"task.assigned"|"comment.created", projectId, projectName, taskId, taskTitle, actorId, actorName, actorType: "user"|"mcp"|"system", from, to, excerpt, createdAt }`
  - `taskTitle`/`excerpt` sono denormalizzati nell'evento: la notifica resta leggibile anche se il task non esiste più.
  - `serverCursor` è il max id visibile, da passare al mark-as-read.
  - Il cursore viene inizializzato alla creazione dell'utente (e, per utenti storici, alla prima lettura): nessun backlog di eventi precedenti.

### `POST /notifications/read`
- Auth: JWT
- Body: `{ upTo: number }` (tipicamente il `serverCursor` appena ricevuto)
- Sposta il cursore a `min(upTo, ultimo evento visibile)` — non può "leggere in anticipo" eventi non ancora restituiti.
- 200: `{ lastSeenEventId }`

### Email di notifica (SMTP)
Stessi eventi della campanella, inviati via SMTP se configurato da `/settings/email` (vedi `apps/server/src/services/emailNotificationService.ts`).
- Destinatario = lo stesso della notifica in-app (l'assegnatario, mai l'autore), solo se ha ancora accesso al progetto; progetti archiviati esclusi. Un messaggio per evento.
- **Mai bloccante**: senza config (nessuna riga, `enabled: false`, campi mancanti, password non decifrabile) non parte nulla; l'invio gira in background dopo la risposta (Worker: `ctx.waitUntil`), quindi errori SMTP o timeout (30s) vengono solo loggati e non toccano né la mutazione né l'evento in-app.

### `GET /settings/email` (admin)
- 200: `EmailSettings` — `{ enabled, configured, host, port, security: "tls"|"starttls"|"none", username, passwordSet, fromAddress, fromName, appUrl, updatedAt }`. La password non è mai restituita, solo `passwordSet`. `configured` = abilitata e completa (le email partono solo in quel caso). Senza riga salvata restituisce i default (`enabled: false`).

### `PUT /settings/email` (admin)
- Body: `{ enabled: boolean, host?, port: 1..65535, security, username?, password?, fromAddress?, fromName?, appUrl? }`
- `password` omessa/vuota → mantiene quella salvata; `username` vuoto → la password viene rimossa.
- La password è salvata cifrata (AES-256-GCM, chiave HKDF da `SETTINGS_ENCRYPTION_KEY`, fallback `JWT_SECRET`). Cambiando chiave la password va reinserita.
- 400 `VALIDATION_ERROR`: `enabled: true` senza `host`/`fromAddress`/password (se c'è `username`); credenziali con `security: "none"`; `fromAddress`/`host`/`appUrl` non validi.
- 200: `EmailSettings` aggiornato.

### `POST /settings/email/test` (admin)
- Body: `{ to?: string }` (default: email dell'admin che chiama).
- Usa la config **salvata**, anche se non ancora abilitata.
- 200: `{ ok: true, to }` · 400 `VALIDATION_ERROR` se la config è incompleta · 502 `EMAIL_SEND_FAILED` con il messaggio SMTP.

### Impostazioni Gemini: assistente vocale (Gemini Live) e pre-triage
Le impostazioni `/settings/voice*` (UI: Impostazioni → Gemini) contengono la chiave Google AI Studio **condivisa** dall'assistente vocale e dal pre-triage dei task (§4, "Pre-triage"), più interruttore e modello di ciascuno: il pre-triage usa un modello di testo separato da quello Live (audio) e può essere attivo anche ad assistente vocale spento.

Conversazione vocale con Gemini Live, **solo per gli admin** (vedi `apps/server/src/services/voiceService.ts` e `apps/web/src/lib/voice/`). La chiave Google AI Studio sta solo sul server, cifrata; il browser riceve un token effimero monouso (`auth_tokens`, API v1alpha, modello bloccato) e apre direttamente il WebSocket `BidiGenerateContentConstrained`. Gli strumenti che il modello chiama (leggere progetti/task, cambiare stato, modificare, commentare, creare) sono eseguiti **dal browser con le normali API REST e il JWT dell'utente**: stessi permessi dell'interfaccia. Le modifiche richiedono `confirmed: true`, che il modello passa solo dopo una conferma a voce; niente eliminazioni.

Interfaccia: pagina `/assistant` a schermo intero (solo admin) con avatar animato, input vocale e scritto (`realtimeInput.text`), e report mostrati a schermo. Strumenti di report lato browser: `portfolio_report` (tutti i progetti, da `GET /projects/:id/stats`), `project_report` (stats + board + attività), `recent_activity` (`GET /activity`), `show_on_screen` (markdown a schermo).

### `GET /settings/voice` (admin)
- 200: `VoiceSettings` — `{ enabled, configured, apiKeySet, model, voiceName, pretriageEnabled, pretriageModel, updatedAt }`. La chiave non è mai restituita, solo `apiKeySet`. `configured` = assistente vocale abilitato e con chiave. Default senza riga: `enabled: false`, `model: "gemini-3.8-live"`, `pretriageEnabled: false`, `pretriageModel: "gemini-flash-lite-latest"` (`DEFAULT_PRETRIAGE_MODEL`).

### `PUT /settings/voice` (admin)
- Body: `{ enabled: boolean, apiKey?, removeApiKey?: boolean, model?, voiceName?, pretriageEnabled?: boolean, pretriageModel? }`
- `apiKey` omessa/vuota → mantiene quella salvata; `removeApiKey: true` la cancella. Salvata cifrata come la password SMTP (`SETTINGS_ENCRYPTION_KEY`, fallback `JWT_SECRET`).
- `model` senza prefisso `models/` (viene tolto se presente); `voiceName` = voce predefinita Gemini (es. `Kore`) o null.
- `pretriageEnabled` / `pretriageModel` omessi → invariati; `pretriageModel` vuoto → default. Stesso formato di `model`.
- 400 `VALIDATION_ERROR`: `enabled: true` o `pretriageEnabled: true` senza chiave (ognuno richiede solo la chiave, non l'altro); modelli, voce o chiave non validi.
- 200: `VoiceSettings` aggiornato.

### `POST /settings/voice/test` (admin)
- Legge i metadati del modello salvato con la chiave salvata (`GET v1beta/models/{model}`, nessun costo di generazione).
- 200: `{ ok: true, model }` · 400 `VALIDATION_ERROR` senza chiave · 502 `VOICE_PROVIDER_ERROR` con il messaggio di Google.

### `POST /settings/voice/pretriage-test` (admin)
- Come `/settings/voice/test` ma con `pretriageModel` (`GET v1beta/models/{pretriageModel}`, nessun costo).
- 200: `{ ok: true, model }` · 400 `VALIDATION_ERROR` senza chiave · 502 `PRETRIAGE_PROVIDER_ERROR` con il messaggio di Google.

### `GET /voice/status` (admin)
- 200: `{ available: boolean }` — mostra o nasconde il pulsante microfono.

### `POST /voice/session` (admin)
- Crea un token effimero: 1 uso, da aprire entro 2 minuti, sessione valida al massimo 30 minuti.
- 200: `VoiceSession` — `{ token, wsUrl, model, voiceName, expiresAt }` (`wsUrl` include già il token).
- 503 `VOICE_UNAVAILABLE` se l'assistente non è attivo · 502 `VOICE_PROVIDER_ERROR` se Google rifiuta (es. chiave non valida).

## 6quater. REST — Log attività

Stessa tabella `TaskEvent` delle notifiche, esposta per intero (incluse le azioni dell'utente corrente). Vedi `apps/server/src/services/activityService.ts`.

Tipi evento (`TASK_EVENT_TYPES`): `task.created`, `task.updated`, `task.status_changed`, `task.assigned`, `task.deleted`, `comment.created`, `dependency.added`, `dependency.removed`, `attachment.added`, `attachment.deleted`.
- `task.updated` è emesso solo se almeno un campo cambia davvero (diff prima/dopo); `changes: [{ field, from, to }]` con `field` ∈ `title|description|type|priority|complexity|tags|dueDate|parentId`. Per `description` i valori non vengono salvati (`from`/`to` null). Valori troncati a 200 caratteri. Il cambio di assegnatario è l'evento `task.assigned` con `assigneeName` (null = assegnatario tolto).
- `dependency.*` è registrato sul task bloccato, con `relatedTaskId`/`relatedTaskTitle` del task che blocca.
- `attachment.*` riporta `fileName`.
- Riordino nella stessa colonna e `add_dependency` idempotente su dipendenza già esistente non generano eventi.

"Tempo reale" = polling con `afterId` (UI: 5s sulla pagina log, 10s nel drawer, solo con tab visibile). Niente SSE/WebSocket per lo stesso motivo delle notifiche (Workers/D1).

### `GET /activity`
- Auth: JWT (qualsiasi utente autenticato)
- Visibilità: admin tutti i progetti, manager solo quelli assegnati (archiviati inclusi). Un `projectId` non accessibile restituisce lista vuota, non 403. Il filtro `taskId` funziona anche su task eliminati.
- Query (tutti opzionali): `projectId`, `taskId`, `types` (CSV di tipi evento), `actor` (id utente, oppure `mcp` / `system`), `from`/`to` (ISO, estremi inclusivi su `createdAt`), `search` (testo su titolo task/estratto/nome file denormalizzati, max 200), `afterId` (solo eventi più nuovi), `beforeId` (solo più vecchi, per paginare), `limit` (1..200, default 50).
- 200: `{ items: ActivityLogItem[], hasMore }`, ordinati per `id` decrescente.
  - `ActivityLogItem` = `NotificationItem` + `{ changes, relatedTaskId, relatedTaskTitle, fileName, assigneeName }`.
- 400 `VALIDATION_ERROR` su tipi sconosciuti o date non valide.

### `GET /activity/actors`
- Auth: JWT
- 200: `[{ id, name }]` per il filtro autore: admin vede tutti gli utenti, manager gli admin e i manager che condividono almeno un suo progetto.
- **Nessun tool MCP** per il log (vista per utente).

---

## 6sexies. Workers AI e Vectorize (solo Worker Cloudflare)

Ricerca semantica sui task, avviso di duplicati alla creazione, note vocali trascritte con Whisper e riassunto dello standup. Usano i binding `AI` e `VECTORIZE` del Worker (`apps/server/wrangler.toml`), dentro la quota gratuita giornaliera di neuroni; su Node/Docker non ci sono e ogni funzione risponde `AI_UNAVAILABLE`. Codice: `services/semanticService.ts`, `services/voiceNoteService.ts`, `cf/standup.ts`.

Modelli: embedding `@cf/baai/bge-m3` (multilingue, 1024 dimensioni), trascrizione `@cf/openai/whisper-large-v3-turbo`, riassunto `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.

**Indice.** Vectorize `my-planner-tasks` (`--dimensions=1024 --metric=cosine`, indice di metadati `projectId` stringa). Un vettore per task, id = taskId, testo = titolo + descrizione (max 2000 caratteri). Si aggiorna in background (`waitUntil`) alla creazione di task e sotto-task, quando cambiano titolo o descrizione, e viene rimosso all'eliminazione. Lo stato del task non conta: la ricerca restituisce anche i completati.

### `GET /ai/features` (autenticato)
- 200: `{ semanticSearch: boolean, voiceNotes: boolean, standupSummary: boolean }` — la UI mostra i controlli solo se `true`. Anche sul server Node (tutto `false`).

### `GET /search/semantic?q=&projectIds=a,b&limit=20` (autenticato)
- Ricerca per significato. `projectIds` omesso = tutti i progetti accessibili (stessa regola di `GET /tasks/done`); i progetti non accessibili vengono ignorati.
- 200: `SemanticTaskMatch[]` = `{ taskId, projectId, title, status, score }`, ordinati per `score` (coseno, 0..1) decrescente, solo con `score >= 0.40`.
- **Tutte le ricerche sui task sono semantiche**: il parametro `search` di `GET /projects/:id/board`, `GET /board`, `GET /projects/:id/tasks` (e del tool MCP `list_tasks`) e `search`/`q` di `GET /tasks/done` passano per questa ricerca (fino a 100 risultati, `score >= 0.40`) e restituiscono i task trovati per significato. Solo se la ricerca semantica non esiste (Node/Docker) o non risponde (es. quota esaurita) si ripiega sulla ricerca testuale (titolo/descrizione; per `q` titolo/nome del progetto). Con una ricerca attiva la board mostra anche le sotto-task trovate come card.

### `POST /projects/:projectId/tasks/similar` (accesso al progetto)
- Body: `{ title, description?, excludeTaskId? }`.
- 200: fino a 5 `SemanticTaskMatch` dello stesso progetto con `score >= 0.72` (possibili duplicati). La modale "Nuovo task" lo chiama mentre si scrive (debounce 700 ms) e mostra un avviso non bloccante.

### `POST /tasks/:taskId/voice-notes` (accesso al task)
- `multipart/form-data`: `audio` (webm/ogg/mp4/m4a/mp3/wav/flac, max 10 MB) e `language` opzionale (codice ISO a 2 lettere, la UI manda la lingua dell'interfaccia).
- 201: `{ transcript, comment }` — la trascrizione diventa un commento `🎙️ **Nota vocale**` con l'attore di chi l'ha registrata. L'audio non viene conservato.
- 400 audio vuoto o nessuna parola riconosciuta; 413 troppo grande; 415 formato non audio.

### `POST /admin/reindex-search` (admin)
- Ricostruisce l'indice di tutti i task (task creati prima dell'attivazione o dopo un cambio di modello). 200: `{ indexed: number }`.

### Standup giornaliero
Il cron (e `POST /admin/run-standup`) chiede al modello un riassunto in prosa (3-6 frasi, italiano) e lo mette in testa alla mail, sopra il dettaglio per progetto. Best-effort: se il binding manca o la quota e' finita la mail parte con il solo dettaglio. `POST /admin/run-standup` restituisce anche `summary` (stringa o `null`).

## 6quinquies. Board in tempo reale (WebSocket, solo Worker Cloudflare)

`GET /realtime/projects/:projectId` con `Upgrade: websocket` (dal browser: `/api/realtime/projects/:projectId`, inoltrato dalla Pages Function).

- **Auth:** il browser non può mandare l'header `Authorization` su un WebSocket, quindi il JWT viaggia come secondo sottoprotocollo: `new WebSocket(url, ["my-planner.v1", jwt])`. Il server conferma solo `my-planner.v1`. Errori dell'handshake: 426 senza upgrade, 401 token assente o non valido, 403 progetto non accessibile (manager non assegnato), 404 progetto inesistente, 503 Durable Object non configurato.
- **Server:** un Durable Object `ProjectRealtime` per progetto (`idFromName(projectId)`, binding `PROJECT_REALTIME`) tiene i WebSocket con la Hibernation API. `emitEvent` (ogni evento di attività, da REST o da MCP) e il riordino nella stessa colonna gli inviano un avviso, in `waitUntil` dopo la risposta.
- **Messaggi server → client:** `{"type":"board.changed","projectId","taskId","event","actorType"}`. `event` è il tipo di evento di attività (es. `task.status_changed`) oppure `task.reordered`. Nessun dato del task: il client ricarica la board via REST, che applica i permessi correnti.
- **Keepalive:** il client manda `ping` ogni 30 s, il runtime risponde `pong` senza svegliare il Durable Object.
- **Stack Node/Docker:** l'endpoint non esiste. Il client ritenta con attesa crescente fino a 5 minuti e la board resta utilizzabile senza aggiornamenti automatici.

## 7. Tool MCP (B14/B15)

Tutti i tool sono registrati da `createProjectMcpServer(projectId)` e operano **esclusivamente** sul `projectId` risolto dal token. Nessun parametro `projectId` in input (implicito). Ogni tool richiama le stesse funzioni di `apps/server/src/services/*` usate da REST.

Convenzione di output: ogni tool ritorna `{ content: [{ type: "text", text: JSON.stringify(risultato) }] }` in caso di successo; in caso di errore `{ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }] }` (vedi §1).

### Progetti
**Decisione confermata:** `list_projects`, `create_project`, `update_project`, `archive_project`/`unarchive_project` **non sono esposti via MCP**. Il token è scoped a un solo progetto già esistente: creare/elencare/archiviare progetti non ha una semantica sensata in quello scope ed è comunque un'operazione di gestione, non di lavoro quotidiano sui task — resta **solo UI/JWT** (REST, §5-6), come già deciso per `get_aggregated_board`. Il set MCP v1 copre solo Task/Dipendenze/Commenti/Allegati/Board (sotto).

### Task

**`list_tasks`**
- Input: `{ status: z.string().optional() /* base o personalizzato */, priority: z.enum(["low","medium","high","urgent"]).optional(), tag: z.string().optional(), search: z.string().optional(), assigneeId: z.string().optional(), ownerId: z.string().optional() }`
- Output: `Task[]`

**`list_assignees`**
- Input: `{}`
- Output: `[{ id, email, name }]` — utenti assegnabili ai task del progetto (admin e membri), da usare come `assigneeId`

**`get_task`**
- Input: `{ taskId: z.string() }`
- Output: `Task` esteso (blockedBy, blocking, commentsCount, attachmentsCount, `subtaskCount`, `openSubtaskCount`, `subtaskStatusCounts`, `subtasks: { id, title, status }[]`) — cosi' un agente MCP distingue un task singolo (`subtaskCount: 0`) da uno con un gruppo di sotto-task senza dover interpretare testo libero
- Errori: `NOT_FOUND`, `FORBIDDEN` (task di altro progetto)

**`create_task`**
- Input:
```ts
z.object({
  title: z.string().min(1).max(300),
  description: z.string().default(""),
  type: z.enum(["bug","feature","analysis"]).default("feature"),
  priority: z.enum(["low","medium","high","urgent"]).default("medium"),
  complexity: z.union([z.literal(1),z.literal(2),z.literal(3),z.literal(5),z.literal(8),z.literal(13),z.literal(21)]).nullable().optional(),
  tags: z.array(z.string()).default([]),
  dueDate: z.string().datetime().nullable().optional(),
  parentId: z.string().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
})
```
- `assigneeId`: admin o manager del progetto (vedi `list_assignees`); omesso = non assegnato. I task creati via MCP hanno `ownerId: null`
- `parentId` crea direttamente una sotto-task di un task esistente (che non deve essere a sua volta una sotto-task: un solo livello di annidamento)
- Output: `Task`
- Errori: `VALIDATION_ERROR`, `NOT_FOUND` (`parentId` inesistente/altro progetto)

**`create_subtasks`**
- Input: `{ parentId: z.string(), subtasks: z.array({ title, description?, type?, priority?, complexity?, tags?, dueDate? }).min(1) }`
- Crea in blocco un gruppo di sotto-task sotto `parentId` in un'unica chiamata — pensato per scomporre un task grande (es. 13 elementi) senza 13 chiamate separate a `create_task`. Tutto o niente.
- Output: `Task[]`
- Errori: `VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN`

**`update_task`**
- Input: come `create_task` ma tutti i campi `.optional()` (no default) + `taskId: z.string()` obbligatorio; niente `status`
- `parentId: null` stacca la sotto-task e la rende di nuovo un task di primo livello
- Output: `Task`
- Errori: `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR` (annidamento >1 livello, self-parenting, o il task ha già proprie sotto-task)

**`delete_task`**
- Input: `{ taskId: z.string() }`
- Output: `{ id: string, deleted: true }`
- Errori: `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR` (ha ancora sotto-task: eliminale o riassegnale prima)

**`move_task`**
- Input: `{ taskId: z.string(), status: z.string() /* base, key o nome di uno stato personalizzato */, position: z.number().int().nonnegative().optional() }`
- Output: `Task`
- Errori: `DEPENDENCY_BLOCKED` (con `message` che elenca i blocker non risolti, identico a REST), `VALIDATION_ERROR` (stato sconosciuto nel progetto), `NOT_FOUND`, `FORBIDDEN`

`update_task` accetta anche `status` opzionale (stesso significato di `move_task`, validato prima di salvare gli altri campi).

**`list_statuses`**
- Input: `{}`
- Output: `ProjectStatus[]` — stati del progetto del token nell'ordine delle colonne (base + personalizzati).

### Dipendenze

**`add_dependency`**
- Input: `{ taskId: z.string(), blockedByTaskId: z.string() }`
- Output: `TaskDependency`
- Errori: `CIRCULAR_DEPENDENCY`, `VALIDATION_ERROR` (self-dependency), `FORBIDDEN`

**`remove_dependency`**
- Input: `{ taskId: z.string(), blockedByTaskId: z.string() }`
- Output: `{ deleted: true }`
- Errori: `NOT_FOUND`

**`list_blockers`**
- Input: `{ taskId: z.string() }`
- Output: `{ blockers: Task[], allResolved: boolean }`

### Commenti

**`add_comment`**
- Input: `{ taskId: z.string(), body: z.string().min(1) }`
- Output: `Comment`

**`list_comments`**
- Input: `{ taskId: z.string() }`
- Output: `Comment[]` (ordine cronologico crescente)

### Allegati

**`list_attachments`**
- Input: `{ taskId: z.string() }`
- Output: `Attachment[]`

**`attach_file`**
- Input: `{ taskId: z.string(), fileName: z.string(), mimeType: z.string(), contentBase64: z.string() }`
  (via MCP il file arriva come base64 inline — non c'è multipart; il limite 20MB (50MB per i video) si applica al contenuto decodificato)
- Output: `Attachment`
- Errori: `ATTACHMENT_TOO_LARGE`, `ATTACHMENT_TYPE_NOT_ALLOWED`

**`get_attachment_url`**
- Input: `{ attachmentId: z.string() }`
- Output: `{ url: string, expiresAt: string | null }`
- **Decisione confermata:** il download via MCP si autentica con lo **stesso token MCP** del progetto, nessun sistema di auth aggiuntivo. Per backend `local`, `url` punta a `GET /mcp/attachments/:attachmentId/download` (route dedicata, separata da `GET /attachments/:attachmentId/download` che richiede JWT) e accetta `Authorization: Bearer <project-token>`; `expiresAt: null`. Per backend `s3`, URL firmato temporaneo generato dal backend storage, con `expiresAt` valorizzato.

### Board

**`get_board`**
- Input: `{ priority: z.enum([...]).optional(), tag: z.string().optional(), search: z.string().optional() }`
- Output: `{ draft: Task[], todo: Task[], in_progress: Task[], <stati personalizzati>: Task[], testing: Task[], done: Task[] }` (chiavi nell'ordine delle colonne) — scoped al progetto del token. `subtaskStatusCounts` ha anche `custom` (sotto-task in stati personalizzati). Ogni `Task` include `subtaskCount`/`openSubtaskCount`/`subtaskStatusCounts` (0 se non ha sotto-task); la board resta piatta (non filtra le sotto-task fuori dalle colonne, quello e' un accorpamento lato frontend, vedi BACKLOG.md).
- **Nessun `get_aggregated_board` via MCP** (per costruzione: il token è scoped a un progetto).

---

### Gestione AI (tool `ai_*`, server di progetto e globale)
Il server decide le transizioni, l'agente non usa `move_task` sui task AI.
- `list_ai_tasks { step?, projectId? (solo globale) }` → `[{ taskId, projectId, projectName, repoUrl, title, status, step, priority, type, rejectCount, note, branch, prUrl }]` (`note` = nota dell'admin per l'agente, `null` se assente; `branch`/`prUrl` = lavoro del Coder, `null` se assente): task con un passo in attesa (triage su `draft`, coder su `todo` senza blocchi aperti, reviewer su `testing`), esclusi quelli presi in carico (blocco non scaduto), quelli in `in_progress` e quelli bloccati (anche per blocco scaduto: la coda li blocca prima di leggere) e i progetti archiviati; ordinati per priorità.
- `ai_start_step { taskId, step? }` → `Task`: prende in carico il passo in attesa (blocco 60 min rinnovabile con `ai_heartbeat`, evento `ai.step_started`). Il coder sposta il task da `todo` a `in_progress` (o lo prende in `in_progress` dopo un Rilancia). `step` accetta anche il maiuscolo del payload (`CODER`). `CONFLICT` se già in carico o bloccato, `DEPENDENCY_BLOCKED` per il coder con blocchi aperti, `VALIDATION_ERROR` se nessun passo è in attesa o `step` non coincide.
- `ai_heartbeat { taskId }` → `Task`: rinnova per altri 60 minuti il blocco del passo in corso (`ai.running.startedAt` = ora). `CONFLICT` se non c'è un passo in corso (mai preso, revocato da uno spostamento umano, chiuso), se è scaduto (il task diventa bloccato `lock_expired`) o se il task è bloccato o fuori dalla colonna del passo.
- `ai_complete_step { taskId, summary, branch?, prUrl? }` → `Task`: commento `🤖 <Passo> completato` + spostamento (triage → `todo`, coder `in_progress` → `testing`, reviewer → `done`, che azzera i rimandi). Funziona anche senza `ai_start_step` (passo in attesa della colonna), salvo dopo una revoca. Per il **coder** `branch` (`claude/<taskId>`) e `prUrl` (PR GitHub verso `develop`) sono obbligatori e vengono salvati in `ai.branch`/`ai.prUrl` (400 `VALIDATION_ERROR` se mancano o non validi); negli altri passi sono ignorati. Chiude la sessione aperta con esito `completed`. `CONFLICT` se il task non è più nella colonna del passo, se è bloccato, se il blocco è scaduto o se il passo è stato revocato da uno spostamento umano.
- `ai_reject { taskId, reason }` → `Task`: solo reviewer; commento + ritorno in `todo`, `rejectCount + 1`, sessione chiusa con esito `rejected`. Al 3° rimando il task **non si sposta**: resta in `testing`, bloccato con causa `max_rejects` (`ai.failed`); il coder non riparte.
- `ai_fail { taskId, reason, branch?, prUrl? }` → `Task`: commento; il task non si sposta mai e resta bloccato (causa `ai_fail`, `ai.blocked.step` = passo) nella colonna in cui si trova (Draft, In progress o Testing); sessione chiusa con esito `failed`. `CONFLICT` se il task è già bloccato o se il passo è stato revocato. `branch`/`prUrl` validi (lavoro parziale già pushato) vengono salvati; quelli non validi vengono ignorati. Evento `ai.failed` (notificabile: campanella, email, push) al destinatario della gestione AI, salvo `notify = none` o se è l'autore.
- Nuovi tipi di evento: `ai.step_started` (solo log), `ai.failed` (log + notifica). Gli item di notifiche e log hanno `aiStep`.

### Prompt MCP `work_ai_queue`
- Prompt MCP (server di progetto e globale; in Claude Code compare come comando slash del connector) con le istruzioni per lavorare la coda AI: flusso con i tool `ai_*`, regole (niente `move_task`, niente push su main o merge), guida dei passi triage / coder / reviewer.
- Argomenti: `step?` (`triage` | `coder` | `reviewer`), `projectId?` (solo globale, con verifica di accesso) per includere nome e repository del progetto.
- Istruzioni in `services/aiInstructions.ts`, allineate ai prompt delle routine globali (`services/routinePrompts.ts`): coder sempre su `claude/<taskId>` da `origin/develop` con PR verso `develop` (lavora in In progress e non torna mai in TODO), reviewer sulla PR del task, `ai_heartbeat` almeno ogni 20 minuti e prima dei comandi lunghi, `ai_fail` che lascia il task bloccato dov'è (push del branch prima), rilancio (`resume`).

### Routine AI globali (Claude Code, solo admin)
Quattro routine globali, una per passo, valide per tutti i progetti: `triage`, `coder`, `reviewer`, `interactive` (sessione interattiva). Non esistono più routine per progetto (`/projects/:projectId/ai-routine` GET/PUT/DELETE e `/run` rimossi, 404) né `Project.aiRoutineConfigured`.
- `GET /settings/ai-routines` → `AiRoutineConfig[]` nell'ordine triage, coder, reviewer, interactive: `{ step, configured, routineId, lastFiredAt, lastError, lastSessionUrl, prompt }`. `prompt` è il testo da incollare nella routine (`services/routinePrompts.ts`).
- `PUT /settings/ai-routines/:step` body `{ routineId, token? }` → `AiRoutineConfig`. `routineId` accetta l'ID `trig_…` o l'intera Fire URL (`https://api.anthropic.com/v1/claude_code/routines/trig_…/fire`), max 300 caratteri. Il token del trigger API è salvato cifrato (secretBox) e non viene mai restituito; omesso o `null` = resta quello salvato (obbligatorio alla prima configurazione). Passo sconosciuto o ID non valido → 400 `VALIDATION_ERROR`.
- `DELETE /settings/ai-routines/:step` → `AiRoutineConfig` non configurata.
- 401/403 per i non admin.
- Chiamata: `POST https://api.anthropic.com/v1/claude_code/routines/{trig}/fire` con header `Authorization: Bearer <token>`, `anthropic-version: 2023-06-01`, `anthropic-beta: experimental-cc-routine-2026-04-01` e body `{ text }`. `claude_code_session_url` della risposta viene salvato normalizzato (`cse_` → `session_`). Errori (token rifiutato, routine non trovata, 429 con `Retry-After`, rete) salvati in `lastError`; un avvio riuscito lo azzera e aggiorna `lastFiredAt`/`lastSessionUrl`.
- Payload dei passi (`text`): `My Planner: <passo>.` seguito su una nuova riga dal JSON `{ projectId, projectName, taskId, step: "TRIAGE"|"CODER"|"REVIEWER", attempt, resume, note, branch, prUrl, repos: [{ repo, url, baseBranch: "develop", primary: true }] }` (`repos` vuoto senza repository; `attempt` = rimandi del reviewer + 1; `resume` è `true` solo nel rilancio di un task bloccato, `POST /tasks/:taskId/ai/retry`, dove `note` è la nota del rilancio se data).
- Avvio automatico: dopo ogni cambio di stato o modifica della gestione AI di un task (da un utente o da un agente MCP, quindi anche alla chiusura di un passo), se almeno una routine di passo è configurata, il server avvia in background la routine del passo in attesa **di quel task**. Una sessione per task e passo: non riparte finché la sessione aperta del passo non viene chiusa da `ai_complete_step` (esito `completed`), `ai_reject` (`rejected`) o `ai_fail` (`failed`). Ogni avvio riuscito crea una voce in `Task.ai.sessions`. Nessun riavvio automatico a tempo: un passo non chiuso e non rinnovato diventa un blocco `lock_expired`. Coder e reviewer su un progetto senza repository bloccano il task (causa `no_repo`) con il motivo (non si toglie più il blocco alla rimozione del repository).
- `POST /projects/:projectId/ai-routine/session` body `{ message, taskId? }` → `{ sessionUrl }`: avvia una sessione interattiva con la routine globale `interactive` (l'utente prosegue su claude.ai). `message` stringa trim 1..4000; `taskId` facoltativo, deve appartenere al progetto (altrimenti 404 `NOT_FOUND`). Payload: `My Planner: sessione interattiva.` seguito dal JSON `{ projectId, projectName, taskId, note, branch, prUrl, repos, request }` (`taskId`, `note`, `branch`, `prUrl` `null` senza task). Con un task crea in `Task.ai.sessions` una voce `interactive` già chiusa (non blocca i passi). Routine non configurata → 400 `VALIDATION_ERROR` `Routine Sessione interattiva non configurata: configurala in Impostazioni > Routine AI`; avvio fallito → 400 `VALIDATION_ERROR` con il motivo. Solo admin (403 `FORBIDDEN`).

### Domande del triage (`ai_ask`) e commenti tipizzati
Il triage puo' fare domande bloccanti all'umano senza fallire il passo: il task resta in `draft` **in attesa di risposta** (non fermato) e il triage riparte da solo alla risposta.
- **Commenti** (`Comment`, REST `GET/POST /tasks/:taskId/comments` e MCP `list_comments`/`add_comment`): oltre a `{ id, taskId, body, createdAt }` hanno `kind` (`comment` | `ai_question` | `ai_answer` | `ai_complete` | `ai_reject` | `ai_fail`), `structured` (oggetto JSON o `null`) e `authorRole` (`admin` | `member` | `agent` | `system`; `null` per i commenti precedenti). I commenti di `ai_complete_step`, `ai_reject` e `ai_fail` hanno il kind corrispondente.
- **`Task.ai`** (REST e `get_task`) aggiunge `waiting: { commentId, round, askedAt } | null` e `askRounds` (round gia' fatti, max 3). Con `waiting` il task non ha passi in attesa: `list_ai_tasks` lo esclude, `ai_start_step` risponde `CONFLICT`, l'avvio della routine (anche `POST /tasks/:taskId/ai/dispatch`) non parte.
- **Tool MCP `ai_ask { taskId, summary, questions[] }`** → `{ ok: true, commentId, round }`. `summary` 1..1000; `questions` da 1 a 5, ognuna `{ id (unico), text (max 300), context (max 600), options: [{ id (unico), label (max 200), consequence (max 300) }] da 2 a 4, recommended (id di un'opzione), recommendationReason (max 300), allowFreeText? (default true) }`. Input non valido → `VALIDATION_ERROR` (niente salvato). Precondizioni: passo triage preso in carico con `ai_start_step` e non scaduto (`CONFLICT` altrimenti, e se c'e' gia' una domanda in attesa o il percorso e' fermato); solo il triage (`VALIDATION_ERROR` per coder/reviewer); al massimo 3 round (`MAX_ROUNDS`, HTTP 409: il modello chiude con `ai_fail`). Effetti: commento `ai_question` (`structured` = `{ summary, questions, round }`, `body` markdown leggibile con la consigliata marcata ⭐), `waiting` impostato, `askRounds + 1`, blocco del passo rilasciato, sessione aperta chiusa con esito `asked`, task fermo in `draft`; evento `ai.asked` (log + notifica: campanella, email, push) all'admin che segue l'AI, altrimenti a chi ha creato il task.
- **`POST /tasks/:taskId/ai/answer`** (membri e admin del progetto, Fastify e Worker) body `{ answers: [{ questionId, optionId: string | null, freeText? }] }` → 201 `{ comment, task }`. Crea un commento `ai_answer` con `structured` = `{ questionCommentId, round, answers }` e `body` con le risposte in chiaro (`q1: B – <label>`, `q2: Altro – <testo>`, domande senza risposta = vale la consigliata). `optionId: null` = risposta libera ("Altro"): richiede `freeText` e `allowFreeText`. `answers: []` = **Rilancia analisi** (valgono le consigliate). Domanda/opzione sconosciuta, risposta doppia, input non valido → 400 `VALIDATION_ERROR`; nessuna domanda in attesa → 409 `CONFLICT`; fuori progetto → 403.
- **Ripresa**: un commento di un utente (risposta dal modulo o commento libero, anche da REST) su un task in attesa e ancora in `draft` azzera `waiting` e avvia in background la routine Triage con `resume: true` nel payload. L'azzeramento e' condizionato: con piu' commenti di fila la routine parte una sola volta. I commenti degli agenti MCP non contano. Uno spostamento a mano del task azzera l'attesa senza riavviare il triage.
- Esito di sessione `asked` in `Task.ai.sessions[].outcome`; nuovo codice di errore `MAX_ROUNDS` (409); nuovo tipo di evento `ai.asked`.
- Schema: `Comment.kind` (default `comment`), `Comment.structured`, `Comment.authorId`, `Comment.authorRole`; `Task.aiWaitingCommentId`, `Task.aiWaitingRound`, `Task.aiAskedAt`, `Task.aiAskRounds` (Prisma `20261206150000_ai_ask`, D1 `0030_ai_ask.sql`).

### Repository GitHub del progetto
- `PATCH /projects/:projectId` accetta `{ name?, repoUrl?, groupName? }` (almeno uno). `groupName` (max 60, spazi compattati, `null`/`""` lo toglie) è solo visuale: nella sidebar i progetti con lo stesso gruppo stanno in un contenitore apribile; lo stato aperto/chiuso è salvato nel browser. `repoUrl` accetta `owner/repo`, `github.com/owner/repo`, URL https anche con `.git`; viene salvato come `https://github.com/owner/repo`. `null`/`""` lo toglie. `Project.repoUrl` è esposto da REST, `list_projects` e `list_ai_tasks`.

## 8. Modifiche allo schema Prisma

Applicate direttamente in `apps/server/prisma/schema.prisma`:

1. `ProjectToken.label` (String?, opzionale) — per permettere di distinguere più token dello stesso progetto in UI (creato ma non richiesto esplicitamente dal PRD; nome descrittivo mostrato in `GET /projects/:id/tokens`).
2. Nessun campo per il token in chiaro va persistito: **confermato** design esistente (`tokenHash` unico, mai il raw token salvato — corretto, nessuna modifica necessaria oltre `label`).
3. `Task.position` già presente — sufficiente per drag&drop manuale (nessuna modifica).
4. Indice esplicito per la ricerca full-text case-insensitive titolo+descrizione: SQLite + Prisma non hanno FTS nativo abilitato di default in questo schema; v1 userà `contains` case-insensitive lato Prisma (SQLite `LIKE` è case-insensitive per ASCII by default, sufficiente per v1). Nessuna modifica di schema necessaria; annotato qui per `coder`/`dev-ops` come nota implementativa, non un gap di schema.

5. `StorageSettings` (nuovo modello, singleton) — persiste la configurazione del servizio di storage allegati scelta da UI (filesystem locale o S3-compatibile/MinIO), vedi §6bis.

6. `TaskEvent` + `NotificationState` (nuovi modelli) — notifiche in-app (§6ter). `TaskEvent.id` è `Int @default(autoincrement())` e funge da cursore monotono; `actorId` è nullable (MCP/sistema) con `onDelete: SetNull`; `taskId` è uno scalare senza relation, così l'evento sopravvive alla delete del task (il titolo è denormalizzato in `data`). Migrazioni: `prisma/migrations/20261019140000_add_notifications` (Node/SQLite) e `apps/server/migrations/0006_add_notifications.sql` (D1).

7. Indice `TaskEvent(taskId, id)` per il log attività per task (§6quater). Migrazioni: `prisma/migrations/20261019200000_task_event_task_index` e `apps/server/migrations/0008_add_task_event_task_index.sql`.

8. `VoiceSettings.pretriageEnabled` (Boolean, default false) e `VoiceSettings.pretriageModel` (String, default `gemini-flash-lite-latest`) — pre-triage dei task con Gemini (§4). Migrazioni: `prisma/migrations/20261127180000_add_pretriage_settings` e `apps/server/migrations/0026_add_pretriage_settings.sql`.

Vedi diff applicato in coda al file schema.

---

## 9. Decisioni chiuse (ex domande aperte)

Tutti i punti sollevati in fase di revisione sono stati decisi dall'utente e recepiti nel contratto sopra:

1. **Tool progetto via MCP** → rimossi (`list_projects`/`create_project`/`update_project`/`archive_project`/`unarchive_project` restano solo REST/UI, §6).
2. **Transizioni di stato** → libere in entrambe le direzioni; unico vincolo è `DEPENDENCY_BLOCKED` per entrare in `in_progress` (§1, §7).
3. **Download allegati via MCP** → autenticato con lo stesso token MCP del progetto, via route dedicata `GET /mcp/attachments/:attachmentId/download` (§7).
4. **Ricerca full-text a scala futura** → `LIKE` case-insensitive su SQLite confermato sufficiente per v1, nessuna azione richiesta (§8, nota implementativa).
5. **Unarchive progetto** → aggiunto `POST /projects/:projectId/unarchive` (§6).
