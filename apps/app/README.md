# My Planner — app Flutter

Frontend Flutter di My Planner per mobile (iOS, Android) e desktop (macOS, Windows, Linux).
Usa la stessa REST API del frontend web (`apps/server`), senza modifiche al backend.

Stato: login (solo utenti `admin`) e pagina segnaposto.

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
  src/features/<feature>/   una cartella per funzionalità (pagine, widget, stato)
```

L'app non fa parte dei workspace npm: non ha `package.json` e non entra in `npm run test` / `typecheck`.
