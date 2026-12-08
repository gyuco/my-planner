import 'package:material_ui/material_ui.dart';

import '../../config/app_config.dart';

/// Pagina segnaposto: verrà sostituita da login e lista dei task.
class HomePage extends StatelessWidget {
  const HomePage({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('My Planner')),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('App in costruzione'),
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
