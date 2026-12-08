import 'package:flutter_test/flutter_test.dart';
import 'package:my_planner_app/src/app.dart';

void main() {
  testWidgets('mostra la pagina iniziale con l\'URL della API', (tester) async {
    await tester.pumpWidget(const MyPlannerApp());

    expect(find.text('My Planner'), findsOneWidget);
    expect(find.text('App in costruzione'), findsOneWidget);
    expect(find.text('API: http://localhost:3000'), findsOneWidget);
  });
}
