import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/board/board_api.dart';
import 'package:my_planner_app/src/features/board/workspace_controller.dart';

import '../../helpers.dart';

void main() {
  late List<http.Request> requests;
  http.Response? moveReply;

  WorkspaceController make() => WorkspaceController(
    api: BoardApi(
      ApiClient(
        baseUrl: 'http://x',
        httpClient: MockClient((req) async {
          requests.add(req);
          final p = req.url.path;
          if ((p.endsWith('/move') || p.endsWith('/send-back')) &&
              moveReply != null) {
            return moveReply!;
          }
          Object? body;
          if (p == '/projects') {
            body = [
              {'id': 'p1', 'name': 'Uno', 'archived': false},
            ];
          } else if (p.endsWith('/statuses')) {
            body = [
              {'key': 'draft', 'label': 'draft', 'builtIn': true},
              {'key': 'todo', 'label': 'todo', 'builtIn': true},
              {'key': 'bloccante', 'label': 'Bloccante', 'builtIn': false},
            ];
          } else if (p == '/tasks/done') {
            body = {'total': 0, 'tasks': []};
          } else if (p.endsWith('/move') || p.endsWith('/send-back')) {
            body = taskJson('t1');
          } else {
            body = boardJson({});
          }
          return http.Response(jsonEncode(body), 200);
        }),
      ),
      token: () => 't',
    ),
    currentUserId: 'me',
  );

  setUp(() {
    requests = [];
    moveReply = null;
  });

  int boardLoads() =>
      requests.where((r) => r.url.path.endsWith('/board')).length;

  test('Sposta in: POST move e ricarica la board', () async {
    final ws = make();
    await ws.init();
    final before = boardLoads();

    final error = await ws.moveTask('t1', 'bloccante');

    expect(error, isNull);
    final move = requests.lastWhere((r) => r.url.path == '/tasks/t1/move');
    expect(move.method, 'POST');
    expect(jsonDecode(move.body), {'status': 'bloccante'});
    expect(boardLoads(), before + 1);
  });

  test(
    'spostamento rifiutato: messaggio del server, nessuna ricarica',
    () async {
      final ws = make();
      await ws.init();
      final before = boardLoads();
      moveReply = http.Response(
        '{"error":{"code":"DEPENDENCY_BLOCKED","message":"Task bloccato da 1 task non completati: Setup DB"}}',
        409,
      );

      final error = await ws.moveTask('t1', 'in_progress');

      expect(error, 'Task bloccato da 1 task non completati: Setup DB');
      expect(boardLoads(), before);
    },
  );

  test('Rimetti in corso con il messaggio', () async {
    final ws = make();
    await ws.init();

    final error = await ws.sendBack('t1', '  manca il test  ');

    expect(error, isNull);
    final req = requests.lastWhere((r) => r.url.path == '/tasks/t1/send-back');
    expect(jsonDecode(req.body), {'message': 'manca il test'});
  });

  test('errore generico: messaggio di ripiego', () async {
    final ws = make();
    await ws.init();
    moveReply = http.Response('boom', 500);

    expect(
      await ws.sendBack('t1', 'x'),
      'Errore nel rimettere in corso il task',
    );
    expect(
      await ws.moveTask('t1', 'done'),
      'Errore durante il cambio di stato',
    );
  });

  test('stati del progetto per il cambio di stato nel dettaglio', () async {
    final ws = make();
    final statuses = await ws.api.projectStatuses('p1');
    expect(statuses.map((s) => s.key), ['draft', 'todo', 'bloccante']);
    expect(statuses.last.label, 'Bloccante');
  });
}
