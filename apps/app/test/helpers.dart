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

Map<String, Object?> taskJson(
  String id, {
  String title = 'Task',
  String status = 'todo',
  String priority = 'medium',
  String type = 'feature',
  List<String> tags = const [],
  String? assigneeId,
  String? assigneeName,
  String? parentId,
  int blockedByOpenCount = 0,
  int subtaskCount = 0,
  String projectId = 'p1',
  String? projectName,
  int? complexity,
  String? dueDate,
  bool aiEnabled = false,
}) => {
  'id': id,
  'projectId': projectId,
  'title': title,
  'description': 'Descrizione di $title',
  'status': status,
  'type': type,
  'priority': priority,
  'complexity': complexity,
  'tags': tags,
  'dueDate': dueDate,
  'assigneeId': assigneeId,
  'assigneeName': assigneeName,
  'ownerId': null,
  'ownerName': null,
  'createdAt': '2026-12-01T10:00:00.000Z',
  'updatedAt': '2026-12-01T10:00:00.000Z',
  'projectName': ?projectName,
  'blockedByOpenCount': blockedByOpenCount,
  'parentId': parentId,
  'subtaskCount': subtaskCount,
  'openSubtaskCount': subtaskCount,
  'ai': {'enabled': aiEnabled, 'steps': <String>[]},
};

Map<String, Object?> boardJson(
  Map<String, List<Map<String, Object?>>> columns,
) => {
  'draft': <Object?>[],
  'todo': <Object?>[],
  'in_progress': <Object?>[],
  'testing': <Object?>[],
  'done': <Object?>[],
  ...columns,
};
