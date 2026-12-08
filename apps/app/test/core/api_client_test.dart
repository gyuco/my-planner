import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';

void main() {
  test('unisce base URL e path e manda il Bearer token', () async {
    late http.Request sent;
    final client = ApiClient(
      baseUrl: 'https://host/api/',
      httpClient: MockClient((req) async {
        sent = req;
        return http.Response('{"ok":true}', 200);
      }),
    );

    final body = await client.get('/auth/me', token: 'abc');

    expect(sent.url.toString(), 'https://host/api/auth/me');
    expect(sent.headers['Authorization'], 'Bearer abc');
    expect(body, {'ok': true});
  });

  test('POST invia JSON', () async {
    late http.Request sent;
    final client = ApiClient(
      baseUrl: 'http://localhost:3000',
      httpClient: MockClient((req) async {
        sent = req;
        return http.Response('{}', 200);
      }),
    );

    await client.post('/auth/login', body: {'email': 'e', 'password': 'p'});

    expect(sent.method, 'POST');
    expect(sent.headers['Content-Type'], startsWith('application/json'));
    expect(jsonDecode(sent.body), {'email': 'e', 'password': 'p'});
  });

  test('legge code e message dall\'envelope di errore', () async {
    final client = ApiClient(
      baseUrl: 'http://x',
      httpClient: MockClient(
        (_) async => http.Response(
          '{"error":{"code":"UNAUTHORIZED","message":"Credenziali non valide"}}',
          401,
        ),
      ),
    );

    expect(
      () => client.get('/auth/me'),
      throwsA(
        isA<ApiException>()
            .having((e) => e.status, 'status', 401)
            .having((e) => e.code, 'code', 'UNAUTHORIZED')
            .having((e) => e.message, 'message', 'Credenziali non valide'),
      ),
    );
  });

  test('errore di rete -> ApiException.isNetworkError', () async {
    final client = ApiClient(
      baseUrl: 'http://x',
      httpClient: MockClient((_) async => throw http.ClientException('down')),
    );

    expect(
      () => client.get('/auth/me'),
      throwsA(
        isA<ApiException>().having((e) => e.isNetworkError, 'network', true),
      ),
    );
  });
}
