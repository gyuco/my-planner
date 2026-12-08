/// Configurazione letta a build time con `--dart-define`.
///
/// Esempio: `flutter run --dart-define=API_BASE_URL=https://my-planner.example.com/api`
class AppConfig {
  const AppConfig._();

  /// URL base della REST API di My Planner (stesso backend del frontend web).
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://localhost:3000',
  );
}
