import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart' show Key;
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/app.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/features/auth/auth_controller.dart';

import 'helpers.dart';

AuthController controller(MockClientHandler handler, [String? token]) =>
    AuthController(
      api: ApiClient(baseUrl: 'http://x', httpClient: MockClient(handler)),
      storage: MemoryTokenStorage(token),
    );

void main() {
  testWidgets('senza token mostra il login', (tester) async {
    await tester.pumpWidget(MyPlannerApp(auth: controller((_) async => fail('no'))));
    await tester.pumpAndSettle();

    expect(find.text('Accedi'), findsOneWidget);
  });

  testWidgets('login admin porta alla home, Esci torna al login', (tester) async {
    final auth = controller((_) async => http.Response(
        jsonEncode({'token': validJwt(), 'user': userJson()}), 200));
    await tester.pumpWidget(MyPlannerApp(auth: auth));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('login-email')), 'admin@example.com');
    await tester.enterText(find.byKey(const Key('login-password')), 'segreta');
    await tester.tap(find.text('Accedi'));
    await tester.pumpAndSettle();

    expect(find.textContaining('Ada Lovelace'), findsOneWidget);

    await tester.tap(find.byTooltip('Esci'));
    await tester.pumpAndSettle();
    expect(find.text('Accedi'), findsOneWidget);
  });

  testWidgets('login manager mostra l\'errore e resta sul login', (tester) async {
    final auth = controller((_) async => http.Response(
        jsonEncode({'token': validJwt(), 'user': userJson(role: 'manager')}), 200));
    await tester.pumpWidget(MyPlannerApp(auth: auth));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('login-email')), 'm@example.com');
    await tester.enterText(find.byKey(const Key('login-password')), 'segreta');
    await tester.tap(find.text('Accedi'));
    await tester.pumpAndSettle();

    expect(find.text('Accesso riservato agli amministratori'), findsOneWidget);
    expect(find.text('Accedi'), findsOneWidget);
  });

  testWidgets('server irraggiungibile all\'avvio: pulsante Riprova', (tester) async {
    final auth = controller(
        (_) async => throw http.ClientException('down'), validJwt());
    await tester.pumpWidget(MyPlannerApp(auth: auth));
    await tester.pumpAndSettle();

    expect(find.text('Impossibile contattare il server'), findsOneWidget);
    expect(find.text('Riprova'), findsOneWidget);
  });
}
