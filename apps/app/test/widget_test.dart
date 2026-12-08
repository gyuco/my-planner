import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:my_planner_app/src/app.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/auth/auth_controller.dart';

import 'helpers.dart';

/// Backend finto per i widget test: login, progetti, board, stati, completati.
class FakeBackend {
  String role = 'admin';
  bool down = false;
  final calls = <Uri>[];

  Future<http.Response> handle(http.Request req) async {
    calls.add(req.url);
    if (down) throw http.ClientException('down');
    final path = req.url.path;
    Object? body;
    if (path == '/auth/login') {
      body = {'token': validJwt(), 'user': userJson(role: role)};
    } else if (path == '/auth/me') {
      body = userJson(role: role);
    } else if (path == '/projects') {
      body = [
        {'id': 'p1', 'name': 'Uno', 'archived': false},
        {'id': 'p2', 'name': 'Due', 'archived': false, 'groupName': 'Clienti'},
      ];
    } else if (path.endsWith('/statuses')) {
      body = [
        {'key': 'bloccante', 'label': 'Bloccante', 'builtIn': false},
      ];
    } else if (path == '/projects/p1/board') {
      // Come il server: gli stati personalizzati tra in_progress e testing.
      body = {
        'draft': [],
        'todo': [
          taskJson('a', title: 'Task A', priority: 'urgent', tags: ['ui']),
          taskJson(
            'b',
            title: 'Task B',
            priority: 'low',
            assigneeId: 'u1',
            assigneeName: 'Ada Lovelace',
          ),
        ],
        'in_progress': [],
        'bloccante': [],
        'testing': [],
        'done': [],
      };
    } else if (path == '/board') {
      body = boardJson({
        'todo': [
          taskJson(
            'c',
            title: 'Task C',
            priority: 'urgent',
            projectName: 'Due',
            projectId: 'p2',
          ),
        ],
      });
    } else if (path == '/tasks/done') {
      final limit = req.url.queryParameters['limit'];
      body = {
        'total': 2,
        'tasks': limit == '0'
            ? []
            : [
                taskJson('d1', title: 'Fatto 1', status: 'done'),
                taskJson('d2', title: 'Fatto 2', status: 'done'),
              ],
      };
    } else if (path == '/tasks/a') {
      body = {
        ...taskJson('a', title: 'Task A', priority: 'urgent', tags: ['ui']),
        'description': 'Testo della **descrizione**',
        'subtasks': [
          {'id': 's1', 'title': 'Primo passo', 'status': 'done'},
        ],
        'commentsCount': 2,
      };
    } else {
      return http.Response(
        '{"error":{"code":"NOT_FOUND","message":"no"}}',
        404,
      );
    }
    return http.Response(jsonEncode(body), 200);
  }
}

/// La colonna Done e' l'ultima: scorre la board in orizzontale fino a lei.
Future<void> scrollToDone(WidgetTester tester) async {
  await tester.scrollUntilVisible(
    find.textContaining('Completati'),
    300,
    scrollable: find
        .descendant(
          of: find.byKey(const Key('board-columns')),
          matching: find.byType(Scrollable),
        )
        .first,
  );
  await tester.ensureVisible(find.textContaining('Completati'));
  await tester.pumpAndSettle();
}

Future<FakeBackend> pumpApp(
  WidgetTester tester, {
  Size size = const Size(1400, 900),
  bool login = true,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final backend = FakeBackend();
  final api = ApiClient(
    baseUrl: 'http://x',
    httpClient: MockClient(backend.handle),
  );
  final auth = AuthController(
    api: api,
    storage: MemoryTokenStorage(login ? validJwt() : null),
  );
  await tester.pumpWidget(MyPlannerApp(auth: auth, api: api));
  await tester.pumpAndSettle();
  return backend;
}

void main() {
  group('login', () {
    testWidgets(
      'senza token mostra il login; admin entra, Esci torna al login',
      (tester) async {
        await pumpApp(tester, login: false);
        expect(find.text('Accedi'), findsOneWidget);

        await tester.enterText(
          find.byKey(const Key('login-email')),
          'admin@example.com',
        );
        await tester.enterText(
          find.byKey(const Key('login-password')),
          'segreta',
        );
        await tester.tap(find.text('Accedi'));
        await tester.pumpAndSettle();
        expect(find.text('Task A'), findsOneWidget);

        await tester.tap(find.byTooltip('Esci'));
        await tester.pumpAndSettle();
        expect(find.text('Accedi'), findsOneWidget);
      },
    );

    testWidgets('login manager mostra l\'errore e resta sul login', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1400, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..role = 'manager';
      final api = ApiClient(
        baseUrl: 'http://x',
        httpClient: MockClient(backend.handle),
      );
      await tester.pumpWidget(
        MyPlannerApp(
          auth: AuthController(api: api, storage: MemoryTokenStorage()),
          api: api,
        ),
      );
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('login-email')),
        'm@example.com',
      );
      await tester.enterText(
        find.byKey(const Key('login-password')),
        'segreta',
      );
      await tester.tap(find.text('Accedi'));
      await tester.pumpAndSettle();

      expect(
        find.text('Accesso riservato agli amministratori'),
        findsOneWidget,
      );
    });

    testWidgets('server irraggiungibile all\'avvio: pulsante Riprova', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1400, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final backend = FakeBackend()..down = true;
      final api = ApiClient(
        baseUrl: 'http://x',
        httpClient: MockClient(backend.handle),
      );
      await tester.pumpWidget(
        MyPlannerApp(
          auth: AuthController(
            api: api,
            storage: MemoryTokenStorage(validJwt()),
          ),
          api: api,
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Impossibile contattare il server'), findsOneWidget);
      expect(find.text('Riprova'), findsOneWidget);
    });
  });

  group('board (desktop)', () {
    testWidgets('progetti, gruppi, colonne con stati personalizzati e card', (
      tester,
    ) async {
      await pumpApp(tester);

      expect(find.text('Tutti i progetti'), findsWidgets);
      expect(find.text('Uno'), findsWidgets);
      expect(find.text('Clienti'), findsOneWidget);
      expect(find.text('To do'), findsOneWidget);
      expect(find.text('Bloccante'), findsOneWidget);
      expect(find.text('Task A'), findsOneWidget);
      expect(find.text('Task B'), findsOneWidget);
      expect(find.text('Urgente'), findsWidgets);
      expect(find.text('AL'), findsOneWidget); // iniziali dell'assegnatario
      await scrollToDone(tester);
      expect(find.text('Completati (2)'), findsOneWidget);
    });

    testWidgets('filtro priorita\' e tag lato client', (tester) async {
      final backend = await pumpApp(tester);

      await tester.tap(find.widgetWithText(FilterChip, 'Bassa'));
      await tester.pumpAndSettle();
      expect(find.text('Task A'), findsNothing);
      expect(find.text('Task B'), findsOneWidget);
      expect(backend.calls.where((u) => u.path.endsWith('/board')).length, 1);

      await tester.tap(find.widgetWithText(FilterChip, 'Bassa'));
      await tester.pumpAndSettle();
      expect(find.text('Task A'), findsOneWidget);
    });

    testWidgets('la ricerca va al server dopo una pausa', (tester) async {
      final backend = await pumpApp(tester);

      await tester.enterText(find.byKey(const Key('board-search')), 'login');
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pumpAndSettle();

      final last = backend.calls.lastWhere((u) => u.path.endsWith('/board'));
      expect(last.queryParameters['search'], 'login');
    });

    testWidgets('Tutti i progetti: board aggregata con il nome del progetto', (
      tester,
    ) async {
      await pumpApp(tester);

      await tester.tap(find.text('Tutti i progetti').first);
      await tester.pumpAndSettle();

      expect(find.text('Task C'), findsOneWidget);
      expect(find.text('Due'), findsWidgets);
      expect(find.text('Progetti inclusi:'), findsOneWidget);
    });

    testWidgets('dettaglio del task', (tester) async {
      await pumpApp(tester);

      await tester.tap(find.text('Task A'));
      await tester.pumpAndSettle();

      // Markdown formattato, come nel web.
      expect(
        find.textContaining('Testo della descrizione', findRichText: true),
        findsOneWidget,
      );
      expect(find.textContaining('**', findRichText: true), findsNothing);
      expect(find.text('Primo passo'), findsOneWidget);
      expect(find.text('#ui'), findsOneWidget);
    });

    testWidgets('completati', (tester) async {
      await pumpApp(tester);
      await scrollToDone(tester);

      await tester.tap(find.text('Completati (2)'));
      await tester.pumpAndSettle();

      expect(find.text('Fatto 1'), findsOneWidget);
      expect(find.text('Fatto 2'), findsOneWidget);
    });
  });

  group('board (mobile)', () {
    testWidgets('progetti nel menu e filtri in un pannello', (tester) async {
      await pumpApp(tester, size: const Size(375, 800));

      expect(find.text('Task A'), findsOneWidget);
      expect(find.widgetWithText(FilterChip, 'Bassa'), findsNothing);

      await tester.tap(find.text('Filtri'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilterChip, 'Urgente'));
      await tester.pumpAndSettle();
      await tester.tapAt(const Offset(10, 10)); // chiude il pannello
      await tester.pumpAndSettle();
      expect(find.text('Task B'), findsNothing);
      expect(find.text('Filtri (1)'), findsOneWidget);

      await tester.tap(find.byTooltip('Progetti'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Tutti i progetti').last);
      await tester.pumpAndSettle();
      expect(find.text('Task C'), findsOneWidget);
    });
  });
}
