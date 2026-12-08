import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/ai/task_ai_page.dart';
import 'package:my_planner_app/src/features/board/board_api.dart';
import 'package:my_planner_app/src/features/board/task_detail_page.dart';

import '../board/actions_widget_test.dart' show ActionBackend;

void main() {
  late ActionBackend backend;
  late StreamController<String?> changes;

  BoardApi api() => BoardApi(
    ApiClient(baseUrl: 'http://x', httpClient: MockClient(backend.handle)),
    token: () => 't',
  );

  int taskLoads() =>
      backend.requests.where((r) => r.url.path == '/tasks/a').length;

  setUp(() {
    backend = ActionBackend();
    changes = StreamController<String?>.broadcast();
  });

  tearDown(() => changes.close());

  Future<void> expectRefreshes(WidgetTester tester) async {
    final before = taskLoads();
    changes.add('altro');
    await tester.pumpAndSettle();
    expect(taskLoads(), before);

    changes.add('a');
    await tester.pumpAndSettle();
    expect(taskLoads(), before + 1);

    changes.add(null); // riconnessione: avvisi persi, si ricarica
    await tester.pumpAndSettle();
    expect(taskLoads(), before + 2);
  }

  testWidgets('Gestione AI: si aggiorna quando il task cambia altrove', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        home: TaskAiPage(
          api: api(),
          taskId: 'a',
          projectId: 'p1',
          changes: changes.stream,
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Avvia Coder'), findsOneWidget);

    backend.aiA = {
      ...backend.aiA,
      'running': {
        'step': 'coder',
        'startedAt': DateTime.now().toUtc().toIso8601String(),
      },
    };
    await expectRefreshes(tester);
    expect(find.text('Avvia Coder'), findsNothing);
    expect(find.text('🤖 Coder in corso da 1 min'), findsOneWidget);
  });

  testWidgets('dettaglio: si aggiorna senza tornare allo spinner', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: TaskDetailPage(api: api(), taskId: 'a', changes: changes.stream),
      ),
    );
    await tester.pumpAndSettle();

    await expectRefreshes(tester);
    expect(find.text('Task A'), findsOneWidget);
  });
}
