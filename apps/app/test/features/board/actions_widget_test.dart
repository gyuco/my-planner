import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:my_planner_app/src/app.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/auth/auth_controller.dart';

import '../../helpers.dart';

/// Backend finto per cambio di stato e gestione AI dalla board.
class ActionBackend {
  final requests = <http.Request>[];
  http.Response? moveReply;
  bool interactiveConfigured = false;

  /// Gestione AI di Task A: coder manuale in attesa (A e' in To do).
  Map<String, Object?> aiA = aiJson(
    pipeline: {'triage': 'auto', 'coder': 'manual', 'reviewer': 'auto'},
  );

  Map<String, Object?> taskA() => {
    ...taskJson('a', title: 'Task A'),
    'ai': aiA,
  };

  Map<String, Object?> taskW() => {
    ...taskJson('w', title: 'Task W', status: 'draft'),
    'ai': aiJson(waiting: {'commentId': 'c1', 'round': 1, 'askedAt': 'x'}),
  };

  Map<String, Object?> taskX() => {
    ...taskJson('x', title: 'Task X'),
    'ai': aiJson(
      failure: {'at': 'x', 'reason': 'r'},
      blocked: {
        'step': 'coder',
        'cause': 'ai_fail',
        'reason': 'I test di integrazione falliscono perche manca il database di test',
        'at': 'x',
        'sessionUrl': null,
      },
    ),
  };

  Object? _json(http.Request r) => r.body.isEmpty ? null : jsonDecode(r.body);

  Future<http.Response> handle(http.Request req) async {
    requests.add(req);
    final p = req.url.path;
    if ((p.endsWith('/move') || p.endsWith('/send-back')) &&
        moveReply != null) {
      return moveReply!;
    }
    Object? body;
    if (p == '/auth/me') {
      body = userJson(role: 'admin');
    } else if (p == '/projects') {
      body = [
        {'id': 'p1', 'name': 'Uno', 'archived': false},
      ];
    } else if (p.endsWith('/statuses')) {
      body = [
        for (final s in ['draft', 'todo', 'in_progress'])
          {'key': s, 'label': s, 'builtIn': true},
        {'key': 'bloccante', 'label': 'Bloccante', 'builtIn': false},
        for (final s in ['testing', 'done'])
          {'key': s, 'label': s, 'builtIn': true},
      ];
    } else if (p == '/projects/p1/board') {
      body = {
        'draft': [taskW()],
        'todo': [
          taskA(),
          taskX(),
          {
            ...taskJson('m', title: 'Task M', subtaskCount: 2),
            'subtaskStatusCounts': {'testing': 2},
          },
        ],
        'in_progress': [],
        'bloccante': [],
        'testing': [taskJson('t', title: 'Task T', status: 'testing')],
        'done': [],
      };
    } else if (p == '/tasks/done') {
      body = {'total': 0, 'tasks': []};
    } else if (p == '/tasks/a' || p == '/tasks/a/ai') {
      if (req.method == 'PUT') aiA = {...aiA, ...(_json(req)! as Map).cast()};
      body = taskA();
    } else if (p == '/tasks/w') {
      body = taskW();
    } else if (p == '/tasks/w/comments') {
      body = [questionComment('c1')];
    } else if (p == '/tasks/w/ai/answer') {
      body = {
        'comment': {'id': 'ans'},
        'task': taskW(),
      };
    } else if (p == '/tasks/a/ai/dispatch') {
      body = {
        'fired': true,
        'taskId': 'a',
        'step': 'coder',
        'sessionUrl': null,
        'reason': null,
      };
    } else if (p == '/settings/ai-routines') {
      body = [
        {'step': 'interactive', 'configured': interactiveConfigured},
      ];
    } else if (p.endsWith('/move') || p.endsWith('/send-back')) {
      body = taskJson('t');
    } else {
      return http.Response(
        '{"error":{"code":"NOT_FOUND","message":"no"}}',
        404,
      );
    }
    return http.Response(jsonEncode(body), 200);
  }

  Object? lastBody(String path) =>
      _json(requests.lastWhere((r) => r.url.path == path));

  bool called(String path) => requests.any((r) => r.url.path == path);
}

Future<ActionBackend> pumpBoard(
  WidgetTester tester, {
  Size size = const Size(1600, 1000),
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final backend = ActionBackend();
  final api = ApiClient(
    baseUrl: 'http://x',
    httpClient: MockClient(backend.handle),
  );
  final auth = AuthController(
    api: api,
    storage: MemoryTokenStorage(validJwt()),
  );
  await tester.pumpWidget(MyPlannerApp(auth: auth, api: api));
  await tester.pumpAndSettle();
  return backend;
}

/// Apre la pagina Gestione AI dal pulsante della card.
Future<void> openAi(WidgetTester tester, String taskId) async {
  final button = find.byKey(Key('ai-$taskId'));
  await tester.ensureVisible(button);
  await tester.pumpAndSettle();
  await tester.tap(button);
  await tester.pumpAndSettle();
}

void main() {
  group('cambio di stato', () {
    testWidgets('Sposta in…: tutte le colonne tranne quella corrente', (
      tester,
    ) async {
      final backend = await pumpBoard(tester);

      await tester.tap(find.byKey(const Key('move-a')));
      await tester.pumpAndSettle();
      expect(
        find.text('Bloccante'),
        findsNWidgets(2),
      ); // colonna + voce del menu
      expect(find.widgetWithText(PopupMenuItem<String>, 'To do'), findsNothing);
      await tester.tap(find.widgetWithText(PopupMenuItem<String>, 'Bloccante'));
      await tester.pumpAndSettle();

      expect(backend.lastBody('/tasks/a/move'), {'status': 'bloccante'});
    });

    testWidgets('spostamento rifiutato: messaggio del server', (tester) async {
      final backend = await pumpBoard(tester);
      backend.moveReply = http.Response(
        '{"error":{"code":"DEPENDENCY_BLOCKED","message":"Task bloccato da 1 task non completati: Setup DB"}}',
        409,
      );

      await tester.tap(find.byKey(const Key('move-a')));
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(PopupMenuItem<String>, 'In progress'),
      );
      await tester.pumpAndSettle();

      expect(
        find.text('Task bloccato da 1 task non completati: Setup DB'),
        findsOneWidget,
      );
    });

    testWidgets(
      'Testing: Fatto e Rimetti in corso con messaggio obbligatorio',
      (tester) async {
        final backend = await pumpBoard(tester);

        await tester.ensureVisible(
          find.widgetWithText(TextButton, 'Rimetti in corso'),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(TextButton, 'Fatto'));
        await tester.pumpAndSettle();
        expect(backend.lastBody('/tasks/t/move'), {'status': 'done'});

        await tester.tap(find.widgetWithText(TextButton, 'Rimetti in corso'));
        await tester.pumpAndSettle();
        expect(find.text('Rimetti in In progress'), findsOneWidget);
        expect(find.text('Cosa va sistemato?'), findsOneWidget);
        final confirm = find.widgetWithText(FilledButton, 'Rimetti in corso');
        expect(tester.widget<FilledButton>(confirm).onPressed, isNull);

        await tester.enterText(
          find.byKey(const Key('send-back-message')),
          '  manca il test ',
        );
        await tester.pump();
        await tester.tap(confirm);
        await tester.pumpAndSettle();

        expect(backend.lastBody('/tasks/t/send-back'), {
          'message': 'manca il test',
        });
        expect(find.text('Rimetti in In progress'), findsNothing);
      },
    );

    testWidgets(
      'stato non allineato alle sotto-task: sposta nello stato suggerito',
      (tester) async {
        final backend = await pumpBoard(tester);

        final align = find.byTooltip(
          'Stato non allineato alle sotto-task: sposta in Testing',
        );
        expect(align, findsOneWidget);
        await tester.tap(align);
        await tester.pumpAndSettle();

        expect(backend.lastBody('/tasks/m/move'), {'status': 'testing'});
      },
    );

    testWidgets('dettaglio: cambio di stato dal menu', (tester) async {
      final backend = await pumpBoard(tester);

      await tester.tap(find.text('Task A'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('detail-status')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Bloccante').last);
      await tester.pumpAndSettle();

      expect(backend.lastBody('/tasks/a/move'), {'status': 'bloccante'});
      expect(find.text('Stato aggiornato'), findsOneWidget);
    });
  });

  group('gestione AI', () {
    testWidgets('badge sulle card: passo in attesa, bloccato, domande', (
      tester,
    ) async {
      await pumpBoard(tester);

      expect(find.text('AI · Coder'), findsOneWidget);
      expect(find.text('AI · ❓ In attesa di risposta'), findsOneWidget);
      expect(
        find.text(
          'AI · ⛔ Bloccato: I test di integrazione falliscono perche manca…',
        ),
        findsOneWidget,
      );
    });

    testWidgets('pagina AI: Avvia del passo manuale e salvataggio del preset', (
      tester,
    ) async {
      final backend = await pumpBoard(tester);
      await openAi(tester, 'a');

      expect(find.text('Gestione AI'), findsWidgets);
      expect(
        find.text('Passo in attesa: Coder · Avvisi a Giulia Rossi'),
        findsOneWidget,
      );
      expect(find.text('Completo con approvazione'), findsOneWidget);

      await tester.tap(find.widgetWithText(FilledButton, 'Avvia Coder'));
      await tester.pumpAndSettle();
      expect(backend.lastBody('/tasks/a/ai/dispatch'), {'force': false});
      expect(find.text('Routine avviata'), findsOneWidget);

      final save = find.widgetWithText(FilledButton, 'Salva gestione AI');
      expect(tester.widget<FilledButton>(save).onPressed, isNull);
      await tester.tap(find.byKey(const Key('ai-preset')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Solo analisi').last);
      await tester.pumpAndSettle();
      await tester.ensureVisible(save);
      await tester.tap(save);
      await tester.pumpAndSettle();

      expect(backend.lastBody('/tasks/a/ai'), {
        'enabled': true,
        'pipeline': {'triage': 'auto', 'coder': 'off', 'reviewer': 'off'},
        'notify': 'end',
        'note': null,
      });
      expect(find.text('Gestione AI aggiornata'), findsOneWidget);
    });

    testWidgets('pagina AI: domande del triage e invio delle risposte', (
      tester,
    ) async {
      final backend = await pumpBoard(tester);
      await openAi(tester, 'w');

      expect(find.text('Domande del triage (round 1 di 3)'), findsOneWidget);
      expect(find.text('1. Quale database?'), findsOneWidget);
      await tester.ensureVisible(find.text('B. SQLite'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('B. SQLite'));
      await tester.pump();
      final submit = find.widgetWithText(FilledButton, 'Invia risposte');
      await tester.ensureVisible(submit);
      await tester.tap(submit);
      await tester.pumpAndSettle();

      expect(backend.lastBody('/tasks/w/ai/answer'), {
        'answers': [
          {'questionId': 'q1', 'optionId': 'B'},
          {'questionId': 'q2', 'optionId': 'B'},
        ],
      });
      expect(find.text('Risposte inviate: il triage riparte'), findsOneWidget);
    });

    testWidgets('sessione Claude: routine non configurata', (tester) async {
      await pumpBoard(tester);
      await openAi(tester, 'a');

      final open = find.text('Apri sessione Claude su questa task');
      await tester.ensureVisible(open);
      await tester.tap(open);
      await tester.pumpAndSettle();

      expect(
        find.text('La routine Sessione interattiva non è configurata.'),
        findsOneWidget,
      );
    });

    testWidgets('mobile: pagina AI senza overflow', (tester) async {
      await pumpBoard(tester, size: const Size(375, 800));
      await openAi(tester, 'a');

      await tester.scrollUntilVisible(
        find.text('Avvia Coder'),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      expect(find.text('Avvia Coder'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });
}
