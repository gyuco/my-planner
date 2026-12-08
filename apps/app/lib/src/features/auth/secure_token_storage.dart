import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'token_storage.dart';

/// JWT nel portachiavi del sistema (Keychain, Keystore, libsecret, DPAPI).
class SecureTokenStorage implements TokenStorage {
  SecureTokenStorage([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  static const _key = 'my-planner:jwt';
  final FlutterSecureStorage _storage;

  @override
  Future<String?> read() => _storage.read(key: _key);

  @override
  Future<void> write(String value) => _storage.write(key: _key, value: value);

  @override
  Future<void> clear() => _storage.delete(key: _key);
}
