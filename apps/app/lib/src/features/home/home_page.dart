import 'package:material_ui/material_ui.dart';

import '../../config/app_config.dart';
import '../auth/auth_controller.dart';

/// Pagina segnaposto dopo il login: verrà sostituita dalla lista dei task.
class HomePage extends StatelessWidget {
  const HomePage({super.key, required this.auth});

  final AuthController auth;

  @override
  Widget build(BuildContext context) {
    final user = auth.user;
    return Scaffold(
      appBar: AppBar(
        title: const Text('My Planner'),
        actions: [
          IconButton(
            tooltip: 'Esci',
            icon: const Icon(Icons.logout),
            onPressed: auth.logout,
          ),
        ],
      ),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('Ciao ${user?.displayName ?? ''}'),
            const SizedBox(height: 8),
            Text(
              'API: ${AppConfig.apiBaseUrl}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ],
        ),
      ),
    );
  }
}
