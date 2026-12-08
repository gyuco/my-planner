/// Dove viene conservato il JWT tra un avvio e l'altro.
abstract class TokenStorage {
  Future<String?> read();
  Future<void> write(String value);
  Future<void> clear();
}
