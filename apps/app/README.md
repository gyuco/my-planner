# My Planner — app Flutter

Frontend Flutter di My Planner per mobile (iOS, Android) e desktop (macOS, Windows, Linux).
Usa la stessa REST API del frontend web (`apps/server`), senza modifiche al backend.

Stato: solo scaffolding (pagina segnaposto).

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
