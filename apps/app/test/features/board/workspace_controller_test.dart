import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/board/board_api.dart';
import 'package:my_planner_app/src/features/board/board_filters.dart';
import 'package:my_planner_app/src/features/board/workspace_controller.dart';

import '../../helpers.dart';

/// Server finto: risponde in base al path, registra le chiamate.
class FakeServer {
  final calls = <Uri>[];
  List<Map<String, Object?>> projects = [
    {'id': 'p1', 'name': 'Uno', 'archived': false},
    {'id': 'p2', 'name': 'Due', 'archived': false},
  ];
  final boards = <String, Map<String, Object?>>{};
  final pending = <String, Completer<void>>{};
  int status = 200;

  Future<http.Response> handle(http.Request req) async {
    calls.add(req.url);
    final path = req.url.path;
    final wait = pending[path];
    if (wait != null) await wait.future;
    if (status != 200 && path.endsWith('/board')) {
      return http.Response('{"error":{"code":"X","message":"x"}}', status);
    }
    Object? body;
    if (path == '/projects') {
      body = projects;
    } else if (path.endsWith('/statuses')) {
      body = [
        {'key': 'todo', 'label': 'todo', 'builtIn': true},
        {'key': 'bloccante', 'label': 'Bloccante', 'builtIn': false},
      ];
    } else if (path == '/tasks/done') {
      body = {'total': 3, 'tasks': []};
    } else {
      body = boards[path] ?? boardJson({});
    }
    return http.Response(jsonEncode(body), 200);
  }

  List<Uri> boardCalls() =>
      calls.where((u) => u.path.endsWith('board')).toList();
}

void main() {
  late FakeServer server;
  late int unauthorized;

  WorkspaceController make() => WorkspaceController(
    api: BoardApi(
      ApiClient(baseUrl: 'http://x', httpClient: MockClient(server.handle)),
      token: () => 't',
    ),
    currentUserId: 'me',
    onUnauthorized: () => unauthorized++,
  );

  setUp(() {
    server = FakeServer();
    unauthorized = 0;
  });

  test('avvio: primo progetto, board, stati e conteggio completati', () async {
    server.boards['/projects/p1/board'] = boardJson({
      'todo': [taskJson('a')],
    });
    final ws = make();

    await ws.init();

    expect(ws.projects.map((p) => p.id), ['p1', 'p2']);
    expect(ws.selected, 'p1');
    expect(ws.boardLoading, isFalse);
    expect(ws.filteredBoard.tasks('todo').single.id, 'a');
    expect(ws.statusLabels, {'bloccante': 'Bloccante'});
    expect(ws.doneCount, 3);
    final done = server.calls.firstWhere((u) => u.path == '/tasks/done');
    expect(done.queryParameters, {'projectIds': 'p1', 'limit': '0'});
  });

  test('nessun progetto: vista aggregata', () async {
    server.projects = [];
    final ws = make();

    await ws.init();

    expect(ws.selected, allProjects);
    expect(server.boardCalls().single.path, '/board');
  });

  test(
    'Tutti i progetti: board aggregata, nessuna etichetta personalizzata',
    () async {
      final ws = make();
      await ws.init();

      await ws.select(allProjects);

      expect(server.boardCalls().last.path, '/board');
      expect(ws.statusLabels, isEmpty);
      expect(ws.isAggregated, isTrue);
    },
  );

  test('filtri lato client non ricaricano la board', () async {
    final ws = make();
    await ws.init();
    final before = server.boardCalls().length;

    await ws.setFilters(
      ws.filters.copyWith(priorities: {'urgent'}, assignee: unassignedFilter),
    );

    expect(server.boardCalls().length, before);
    final done = server.calls.lastWhere((u) => u.path == '/tasks/done');
    expect(done.queryParameters['priorities'], 'urgent');
    expect(done.queryParameters['assigneeId'], 'none');
    expect(done.queryParameters['includeSubtasks'], 'true');
  });

  test('ricerca e tag vanno al server', () async {
    final ws = make();
    await ws.init();

    await ws.setFilters(ws.filters.copyWith(search: 'login', tag: 'ui'));

    expect(server.boardCalls().last.queryParameters, {
      'search': 'login',
      'tag': 'ui',
      'includeDone': 'false',
    });
  });

  test('Assegnati a me: il conteggio usa il mio id', () async {
    final ws = make();
    await ws.init();

    await ws.setFilters(ws.filters.copyWith(assignedToMe: true));

    final done = server.calls.lastWhere((u) => u.path == '/tasks/done');
    expect(done.queryParameters['assigneeId'], 'me');
  });

  test(
    'una risposta vecchia non sovrascrive il progetto scelto dopo',
    () async {
      server.boards['/projects/p1/board'] = boardJson({
        'todo': [taskJson('vecchio')],
      });
      server.boards['/projects/p2/board'] = boardJson({
        'todo': [taskJson('nuovo')],
      });
      final ws = make();
      await ws.init();

      final slow = Completer<void>();
      server.pending['/projects/p1/board'] = slow;
      final first = ws.reload();
      await ws.select('p2');
      slow.complete();
      await first;

      expect(ws.selected, 'p2');
      expect(ws.filteredBoard.tasks('todo').single.id, 'nuovo');
    },
  );

  test('errore della board: messaggio e board vuota', () async {
    server.status = 500;
    final ws = make();

    await ws.init();

    expect(ws.boardError, 'Impossibile caricare la board');
    expect(ws.boardLoading, isFalse);
    expect(ws.filteredBoard.tasks('todo'), isEmpty);
  });

  test('401: si torna al login', () async {
    server.status = 401;
    final ws = make();

    await ws.init();

    expect(unauthorized, 1);
  });

  test('progetti inclusi nella vista aggregata', () async {
    server.projects = [
      {'id': 'a', 'name': 'A', 'archived': false},
      {'id': 'b', 'name': 'B', 'archived': false},
      {'id': 'c', 'name': 'C', 'archived': false},
    ];
    final ws = make();
    await ws.init();
    await ws.select(allProjects);

    await ws.toggleAggregatedProject('b');
    expect(ws.aggregatedProjectIds, ['a', 'c']);
    expect(server.boardCalls().last.queryParameters['projectIds'], 'a,c');
    expect(ws.isProjectIncluded('b'), isFalse);

    await ws.toggleAggregatedProject('b');
    expect(ws.aggregatedProjectIds, isNull);
    expect(ws.isProjectIncluded('b'), isTrue);
  });
}
