import 'package:material_ui/material_ui.dart';

import 'features/realtime/realtime_board.dart';

import 'features/auth/auth_controller.dart';
import 'features/auth/login_page.dart';
import 'core/api/api_client.dart';
import 'features/board/workspace_page.dart';

/// Radice dell'app: tema e scelta tra login e home in base all'autenticazione.
class MyPlannerApp extends StatefulWidget {
  const MyPlannerApp({
    super.key,
    required this.auth,
    required this.api,
    this.realtime,
  });

  final AuthController auth;
  final ApiClient api;

  /// Connettore della board in tempo reale; null = disattivata (test).
  final RealtimeConnector? realtime;

  @override
  State<MyPlannerApp> createState() => _MyPlannerAppState();
}

class _MyPlannerAppState extends State<MyPlannerApp> {
  @override
  void initState() {
    super.initState();
    widget.auth.restore();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'My Planner',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: Colors.indigo),
      ),
      darkTheme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: Colors.indigo,
          brightness: Brightness.dark,
        ),
      ),
      home: ListenableBuilder(
        listenable: widget.auth,
        builder: (context, _) => switch (widget.auth.status) {
          AuthStatus.checking => const Scaffold(
            body: Center(child: CircularProgressIndicator()),
          ),
          AuthStatus.unreachable => _UnreachablePage(auth: widget.auth),
          AuthStatus.unauthenticated => LoginPage(auth: widget.auth),
          AuthStatus.authenticated => WorkspacePage(
            auth: widget.auth,
            api: widget.api,
            realtime: widget.realtime,
          ),
        },
      ),
    );
  }
}

class _UnreachablePage extends StatelessWidget {
  const _UnreachablePage({required this.auth});

  final AuthController auth;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(auth.error ?? AuthController.unreachableMessage),
            const SizedBox(height: 16),
            FilledButton(onPressed: auth.restore, child: const Text('Riprova')),
            TextButton(onPressed: auth.logout, child: const Text('Esci')),
          ],
        ),
      ),
    );
  }
}
