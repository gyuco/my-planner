import 'dart:convert';

import 'package:my_planner_app/src/features/auth/token_storage.dart';

/// JWT finto (firma non valida, il client non la verifica) con scadenza [exp].
String fakeJwt({DateTime? exp}) {
  String b64(Map<String, Object?> m) =>
      base64Url.encode(utf8.encode(jsonEncode(m))).replaceAll('=', '');
  final payload = <String, Object?>{'sub': 'u1', 'email': 'a@b.it'};
  if (exp != null) payload['exp'] = exp.millisecondsSinceEpoch ~/ 1000;
  return '${b64({'alg': 'HS256', 'typ': 'JWT'})}.${b64(payload)}.firma';
}

String validJwt() => fakeJwt(exp: DateTime.now().add(const Duration(days: 30)));

Map<String, Object?> userJson({String role = 'admin'}) => {
      'id': 'u1',
      'email': 'admin@example.com',
      'firstName': 'Ada',
      'lastName': 'Lovelace',
      'role': role,
      'projectIds': <String>[],
      'avatarVersion': null,
    };

class MemoryTokenStorage implements TokenStorage {
  MemoryTokenStorage([this.token]);

  String? token;

  @override
  Future<String?> read() async => token;

  @override
  Future<void> write(String value) async => token = value;

  @override
  Future<void> clear() async => token = null;
}
