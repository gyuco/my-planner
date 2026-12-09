import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../core/api/api_client.dart';
import 'auth_user.dart';
import 'token_storage.dart';

enum AuthStatus {
  /// Controllo del token salvato in corso (avvio).
  checking,
  unauthenticated,

  /// C'e' un token ma il server non risponde: si puo' riprovare.
  unreachable,
  authenticated,
}

/// Stato di autenticazione dell'app. Solo gli utenti `admin` possono entrare:
/// il controllo e' lato client, il backend resta invariato.
class AuthController extends ChangeNotifier {
  AuthController({required this._api, required this._storage});

  static const adminOnlyMessage = 'Accesso riservato agli amministratori';
  static const invalidCredentialsMessage = 'Credenziali non valide';
  static const unreachableMessage = 'Impossibile contattare il server';
  static const sessionExpiredMessage =
      'Sessione scaduta, effettua di nuovo il login';

  final ApiClient _api;
  final TokenStorage _storage;

  AuthStatus _status = AuthStatus.checking;
  AuthUser? _user;
  String? _token;
  String? _error;
  bool _busy = false;

  AuthStatus get status => _status;
  AuthUser? get user => _user;
  String? get token => _token;
  String? get error => _error;

  /// Login in corso.
  bool get busy => _busy;

  /// All'avvio: riprende la sessione dal token salvato, se valido e admin.
  Future<void> restore() async {
    _set(AuthStatus.checking, error: null);
    final token = await _storage.read();
    if (token == null) return _set(AuthStatus.unauthenticated);
    if (_isExpired(token)) {
      await _storage.clear();
      return _set(AuthStatus.unauthenticated);
    }

    try {
      final json = await _api.get('/auth/me', token: token);
      final user = AuthUser.fromJson((json as Map).cast<String, Object?>());
      if (!user.isAdmin) {
        await _storage.clear();
        return _set(AuthStatus.unauthenticated, error: adminOnlyMessage);
      }
      _token = token;
      _user = user;
      _set(AuthStatus.authenticated);
    } on ApiException catch (e) {
      if (e.isNetworkError) {
        return _set(AuthStatus.unreachable, error: unreachableMessage);
      }
      await _storage.clear();
      _set(
        AuthStatus.unauthenticated,
        error: e.status == 401 ? sessionExpiredMessage : e.message,
      );
    }
  }

  Future<void> login(String email, String password) async {
    _busy = true;
    _error = null;
    notifyListeners();
    try {
      final json = await _api.post(
        '/auth/login',
        body: {'email': email, 'password': password},
      ) as Map;
      final user = AuthUser.fromJson(
        (json['user'] as Map).cast<String, Object?>(),
      );
      if (!user.isAdmin) {
        return _set(AuthStatus.unauthenticated, error: adminOnlyMessage);
      }
      final token = json['token'] as String;
      await _storage.write(token);
      _token = token;
      _user = user;
      _set(AuthStatus.authenticated);
    } on ApiException catch (e) {
      _set(
        AuthStatus.unauthenticated,
        error: e.isNetworkError
            ? unreachableMessage
            : (e.message ?? invalidCredentialsMessage),
      );
    } finally {
      _busy = false;
      notifyListeners();
    }
  }

  /// Il server ha rifiutato il token durante l'uso (401): torna al login.
  Future<void> expireSession() async {
    await _storage.clear();
    _set(AuthStatus.unauthenticated, error: sessionExpiredMessage);
  }

  Future<void> logout() async {
    await _storage.clear();
    _set(AuthStatus.unauthenticated);
  }

  void _set(AuthStatus status, {String? error}) {
    _status = status;
    _error = error;
    if (status != AuthStatus.authenticated) {
      _user = null;
      _token = null;
    }
    notifyListeners();
  }

  /// Legge `exp` dal payload senza verificare la firma: il server la verifica
  /// sempre; qui serve solo a non usare un token gia' scaduto.
  static bool _isExpired(String token) {
    try {
      final parts = token.split('.');
      if (parts.length < 2) return true;
      final payload = jsonDecode(
        utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))),
      );
      final exp = payload is Map ? payload['exp'] : null;
      if (exp is! num) return false;
      return DateTime.fromMillisecondsSinceEpoch(exp.toInt() * 1000)
          .isBefore(DateTime.now());
    } catch (_) {
      return true;
    }
  }
}
