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

/// `ai` di un task come lo restituisce il server.
Map<String, Object?> aiJson({
  bool enabled = true,
  List<String> steps = const ['triage', 'coder', 'reviewer'],
  Map<String, String>? pipeline,
  String notify = 'end',
  String? note,
  String? watcherName = 'Giulia Rossi',
  Map<String, Object?>? running,
  int rejectCount = 0,
  Map<String, Object?>? failure,
  Map<String, Object?>? blocked,
  String? branch,
  String? prUrl,
  List<Map<String, Object?>> sessions = const [],
  Map<String, Object?>? waiting,
}) =>
    {
      'enabled': enabled,
      'steps': steps,
      'pipeline': pipeline ??
          {
            for (final s in ['triage', 'coder', 'reviewer']) s: steps.contains(s) ? 'auto' : 'off',
          },
      'notify': notify,
      'watcherId': 'u1',
      'watcherName': watcherName,
      'note': note,
      'running': running,
      'rejectCount': rejectCount,
      'failure': failure,
      'blocked': blocked,
      'branch': branch,
      'prUrl': prUrl,
      'sessions': sessions,
      'waiting': waiting,
      'askRounds': waiting == null ? 0 : 1,
    };

Map<String, Object?> questionComment(String id) => {
      'id': id,
      'taskId': 't1',
      'body': 'domande',
      'createdAt': '2026-12-08T10:00:00.000Z',
      'kind': 'ai_question',
      'authorRole': 'agent',
      'structured': {
        'summary': 'Serve chiarire due punti',
        'round': 1,
        'questions': [
          {
            'id': 'q1',
            'text': 'Quale database?',
            'context': 'Il progetto non lo dice',
            'options': [
              {'id': 'A', 'label': 'PostgreSQL', 'consequence': 'Migrazioni SQL'},
              {'id': 'B', 'label': 'SQLite', 'consequence': 'Piu semplice'},
            ],
            'recommended': 'A',
            'recommendationReason': 'Gia usato altrove',
            'allowFreeText': true,
          },
          {
            'id': 'q2',
            'text': 'Serve la paginazione?',
            'context': 'Liste lunghe',
            'options': [
              {'id': 'A', 'label': 'Si', 'consequence': 'Piu lavoro'},
              {'id': 'B', 'label': 'No', 'consequence': 'Piu rapido'},
            ],
            'recommended': 'B',
            'recommendationReason': 'Pochi elementi',
            'allowFreeText': false,
          },
        ],
      },
    };
