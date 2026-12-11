import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/board/board_api.dart';

import '../../helpers.dart';

void main() {
  late List<Uri> calls;
  late Object? reply;

  BoardApi api() => BoardApi(
    ApiClient(
      baseUrl: 'http://x',
      httpClient: MockClient((req) async {
        calls.add(req.url);
        expect(req.headers['Authorization'], 'Bearer tok');
        return http.Response(jsonEncode(reply), 200);
      }),
    ),
    token: () => 'tok',
  );

  setUp(() => calls = []);

  test('progetti non archiviati', () async {
    reply = [
      {'id': 'p1', 'name': 'Uno', 'archived': false},
    ];
    final list = await api().listProjects();
    expect(calls.single.toString(), 'http://x/projects?includeArchived=false');
    expect(list.single.name, 'Uno');
  });

  test('board di progetto senza completati, con ricerca e tag', () async {
    reply = boardJson({});
    await api().projectBoard('p 1', search: 'login', tag: 'ui');
    final u = calls.single;
    expect(u.path, '/projects/p%201/board');
    expect(u.queryParameters, {
      'search': 'login',
      'tag': 'ui',
      'includeDone': 'false',
    });
  });

  test('board aggregata con sottoinsieme di progetti', () async {
    reply = boardJson({});
    await api().aggregatedBoard(projectIds: ['a', 'b']);
    expect(calls.single.path, '/board');
    expect(calls.single.queryParameters, {
      'projectIds': 'a,b',
      'includeDone': 'false',
    });
  });

  test('stati del progetto -> etichette personalizzate', () async {
    reply = [
      {'key': 'todo', 'label': 'todo', 'builtIn': true},
      {'key': 'bloccante', 'label': 'Bloccante', 'builtIn': false},
    ];
    expect(await api().customStatusLabels('p1'), {'bloccante': 'Bloccante'});
    expect(calls.single.path, '/projects/p1/statuses');
  });

  test('completati: filtri della board e paginazione', () async {
    reply = {
      'total': 7,
      'tasks': [taskJson('d', status: 'done')],
    };
    final page = await api().doneTasks(
      const DoneTasksQuery(
        projectIds: ['p1'],
        search: 's',
        tag: 't',
        priorities: ['high', 'urgent'],
        assigneeId: 'none',
        includeSubtasks: true,
        limit: 20,
        offset: 40,
      ),
    );
    expect(page.total, 7);
    expect(page.tasks.single.id, 'd');
    expect(calls.single.path, '/tasks/done');
    expect(calls.single.queryParameters, {
      'projectIds': 'p1',
      'search': 's',
      'tag': 't',
      'assigneeId': 'none',
      'priorities': 'high,urgent',
      'includeSubtasks': 'true',
      'limit': '20',
      'offset': '40',
    });
  });

  test('dettaglio del task', () async {
    reply = taskJson('t1', title: 'Dettaglio');
    final t = await api().task('t1');
    expect(calls.single.path, '/tasks/t1');
    expect(t.title, 'Dettaglio');
  });
}
