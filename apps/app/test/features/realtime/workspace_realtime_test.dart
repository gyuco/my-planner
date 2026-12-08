import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/board/board_api.dart';
import 'package:my_planner_app/src/features/board/workspace_controller.dart';
import 'package:my_planner_app/src/features/realtime/realtime_board.dart';

import '../../helpers.dart';

/// RealtimeBoard che registra i progetti ascoltati, senza rete.
class RecordingRealtime extends RealtimeBoard {
  RecordingRealtime(void Function(Set<String?>) onChange)
    : super(baseUrl: 'http://x', token: () => null, onChange: onChange);

  final watched = <List<String>>[];
  bool disposed = false;

  @override
  void watch(List<String> projectIds) => watched.add(List.of(projectIds));

  @override
  void dispose() => disposed = true;
}

void main() {
  late List<http.Request> requests;
  late RecordingRealtime realtime;

  WorkspaceController make() => WorkspaceController(
    api: BoardApi(
      ApiClient(
        baseUrl: 'http://x',
        httpClient: MockClient((req) async {
          requests.add(req);
          final p = req.url.path;
          Object? body;
          if (p == '/projects') {
            body = [
              {'id': 'p1', 'name': 'Uno', 'archived': false},
              {'id': 'p2', 'name': 'Due', 'archived': false},
              {'id': 'p3', 'name': 'Tre', 'archived': true},
            ];
          } else if (p.endsWith('/statuses')) {
            body = [];
          } else if (p == '/tasks/done') {
            body = {'total': 0, 'tasks': []};
          } else {
            body = boardJson({});
          }
          return http.Response(jsonEncode(body), 200);
        }),
      ),
      token: () => 't',
    ),
    currentUserId: 'me',
    realtime: (onChange) => realtime = RecordingRealtime(onChange),
  );

  setUp(() => requests = []);

  int boardLoads() =>
      requests.where((r) => r.url.path.endsWith('board')).length;

  test('ascolta il progetto aperto, o quelli della vista aggregata', () async {
    final ws = make();
    await ws.init();
    expect(realtime.watched.last, ['p1']);

    await ws.select(allProjects);
    expect(realtime.watched.last, ['p1', 'p2']);

    await ws.toggleAggregatedProject('p2');
    expect(realtime.watched.last, ['p1', 'p3']);

    ws.dispose();
    expect(realtime.disposed, isTrue);
  });

  test(
    'vista aggregata con tutti inclusi: solo i progetti non archiviati',
    () async {
      final ws = make();
      await ws.init();
      await ws.select(allProjects);
      // `projects` arriva con includeArchived=false: l'archiviato del finto server
      // e' solo per verificare il filtro, come `projects.filter(!archived)` nel web.
      expect(ws.realtimeProjectIds, ['p1', 'p2']);
    },
  );

  test(
    'avviso dal server: ricarica la board e avvisa le pagine aperte',
    () async {
      final ws = make();
      await ws.init();
      final before = boardLoads();
      final seen = <String?>[];
      final sub = ws.taskChanges.listen(seen.add);

      realtime.onChange({'t1', null});
      await pumpEventQueue();

      expect(boardLoads(), before + 1);
      expect(seen, unorderedEquals(['t1', null]));
      await sub.cancel();
      ws.dispose();
    },
  );
}
