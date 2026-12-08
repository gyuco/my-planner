# My Planner — app Flutter

Frontend Flutter di My Planner per mobile (iOS, Android) e desktop (macOS, Windows, Linux).
Usa la stessa REST API del frontend web (`apps/server`), senza modifiche al backend.

Stato: login (solo utenti `admin`) e consultazione di progetti e task con i filtri (sola lettura).

## Progetti, board e filtri

Stesse chiamate e stessa logica del frontend web (`App.tsx`, `FilterBar.tsx`):

- Lista progetti con i gruppi (`groupName`) e la vista "Tutti i progetti" (`GET /board`), con la scelta dei progetti inclusi. All'avvio si apre il primo progetto.
- Board a colonne nell'ordine del server, stati personalizzati compresi (etichette da `GET /projects/:id/statuses`; sulla vista aggregata si vede la chiave, come nel web). La colonna Done mostra il conteggio e apre l'archivio dei completati (`GET /tasks/done`, a pagine).
- Filtri: Assegnati a me, priorita' (piu' di una), Solo bloccati, Mostra sotto-task, tag, assegnatario (anche "Non assegnato"). Ricerca e tag vanno al server, il resto si applica lato client; di default le sotto-task sono nascoste, tranne con un filtro per persona o una ricerca.
- Card con tipo, priorita', complessita', AI, padre, progetto (vista aggregata), avanzamento delle sotto-task, blocco, scadenza e assegnatario. Il tocco apre il dettaglio in sola lettura (`GET /tasks/:id`) con la descrizione in markdown.
- Da 900px la lista progetti e i filtri stanno sempre a schermo; sotto, progetti nel menu laterale e filtri nel pannello "Filtri".
- Non ancora presenti: modifica dei task, aggiornamento in tempo reale (si usa il pulsante Aggiorna), statistiche, testi in inglese/spagnolo.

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
  src/core/models/          Project, Task, Board
  src/features/auth/        login, sessione, portachiavi
  src/features/board/       progetti, board, filtri, dettaglio, completati
```

L'app non fa parte dei workspace npm: non ha `package.json` e non entra in `npm run test` / `typecheck`.
