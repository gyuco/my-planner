import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/auth/auth_controller.dart';

import '../../helpers.dart';

AuthController controllerWith(
  MockClientHandler handler, {
  MemoryTokenStorage? storage,
}) => AuthController(
  api: ApiClient(baseUrl: 'http://x', httpClient: MockClient(handler)),
  storage: storage ?? MemoryTokenStorage(),
);

http.Response json(Object body, [int status = 200]) => http.Response(
  jsonEncode(body),
  status,
  headers: {'content-type': 'application/json'},
);

void main() {
  group('login', () {
    test('admin: autenticato e token salvato', () async {
      final storage = MemoryTokenStorage();
      final token = validJwt();
      final auth = controllerWith(
        (_) async => json({'token': token, 'user': userJson()}),
        storage: storage,
      );

      await auth.login('admin@example.com', 'segreta');

      expect(auth.status, AuthStatus.authenticated);
      expect(auth.user?.email, 'admin@example.com');
      expect(auth.error, isNull);
      expect(storage.token, token);
    });

    test('manager: accesso negato e token non salvato', () async {
      final storage = MemoryTokenStorage();
      final auth = controllerWith(
        (_) async =>
            json({'token': validJwt(), 'user': userJson(role: 'manager')}),
        storage: storage,
      );

      await auth.login('m@example.com', 'segreta');

      expect(auth.status, AuthStatus.unauthenticated);
      expect(auth.user, isNull);
      expect(auth.error, 'Accesso riservato agli amministratori');
      expect(storage.token, isNull);
    });

    test('credenziali errate: messaggio del server', () async {
      final auth = controllerWith(
        (_) async => json({
          'error': {
            'code': 'UNAUTHORIZED',
            'message': 'Credenziali non valide',
          },
        }, 401),
      );

      await auth.login('a', 'b');

      expect(auth.status, AuthStatus.unauthenticated);
      expect(auth.error, 'Credenziali non valide');
    });

    test('server irraggiungibile', () async {
      final auth = controllerWith(
        (_) async => throw http.ClientException('down'),
      );

      await auth.login('a', 'b');

      expect(auth.status, AuthStatus.unauthenticated);
      expect(auth.error, 'Impossibile contattare il server');
    });
  });

  group('restore all\'avvio', () {
    test('nessun token: login', () async {
      final auth = controllerWith((_) async => fail('nessuna chiamata attesa'));

      await auth.restore();

      expect(auth.status, AuthStatus.unauthenticated);
      expect(auth.error, isNull);
    });

    test('token valido e admin: autenticato', () async {
      final token = validJwt();
      late http.Request sent;
      final auth = controllerWith((req) async {
        sent = req;
        return json(userJson());
      }, storage: MemoryTokenStorage(token));

      await auth.restore();

      expect(sent.url.path, '/auth/me');
      expect(sent.headers['Authorization'], 'Bearer $token');
      expect(auth.status, AuthStatus.authenticated);
    });

    test('token scaduto: cancellato senza chiamare il server', () async {
      final storage = MemoryTokenStorage(
        fakeJwt(exp: DateTime.now().subtract(const Duration(minutes: 1))),
      );
      final auth = controllerWith(
        (_) async => fail('nessuna chiamata attesa'),
        storage: storage,
      );

      await auth.restore();

      expect(auth.status, AuthStatus.unauthenticated);
      expect(storage.token, isNull);
    });

    test('non piu\' admin: token cancellato e messaggio', () async {
      final storage = MemoryTokenStorage(validJwt());
      final auth = controllerWith(
        (_) async => json(userJson(role: 'manager')),
        storage: storage,
      );

      await auth.restore();

      expect(auth.status, AuthStatus.unauthenticated);
      expect(auth.error, 'Accesso riservato agli amministratori');
      expect(storage.token, isNull);
    });

    test('401: sessione scaduta', () async {
      final storage = MemoryTokenStorage(validJwt());
      final auth = controllerWith(
        (_) async => json({
          'error': {'code': 'UNAUTHORIZED', 'message': 'x'},
        }, 401),
        storage: storage,
      );

      await auth.restore();

      expect(auth.status, AuthStatus.unauthenticated);
      expect(auth.error, 'Sessione scaduta, effettua di nuovo il login');
      expect(storage.token, isNull);
    });

    test('server irraggiungibile: token tenuto, si puo\' riprovare', () async {
      final storage = MemoryTokenStorage(validJwt());
      var calls = 0;
      final auth = controllerWith((_) async {
        calls++;
        if (calls == 1) throw http.ClientException('down');
        return json(userJson());
      }, storage: storage);

      await auth.restore();
      expect(auth.status, AuthStatus.unreachable);
      expect(auth.error, 'Impossibile contattare il server');
      expect(storage.token, isNotNull);

      await auth.restore();
      expect(auth.status, AuthStatus.authenticated);
    });
  });

  test('logout: token cancellato', () async {
    final storage = MemoryTokenStorage();
    final auth = controllerWith(
      (_) async => json({'token': validJwt(), 'user': userJson()}),
      storage: storage,
    );
    await auth.login('a', 'b');

    await auth.logout();

    expect(auth.status, AuthStatus.unauthenticated);
    expect(auth.user, isNull);
    expect(storage.token, isNull);
  });

  test('sessione scaduta durante l\'uso: login con messaggio', () async {
    final storage = MemoryTokenStorage();
    final auth = controllerWith(
      (_) async => json({'token': validJwt(), 'user': userJson()}),
      storage: storage,
    );
    await auth.login('a', 'b');

    await auth.expireSession();

    expect(auth.status, AuthStatus.unauthenticated);
    expect(auth.error, 'Sessione scaduta, effettua di nuovo il login');
    expect(storage.token, isNull);
  });
}
