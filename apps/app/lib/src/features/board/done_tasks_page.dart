import 'package:material_ui/material_ui.dart';

import '../../core/models/task.dart';
import 'board_api.dart';
import 'labels.dart';

/// Archivio dei completati con gli stessi filtri della board (`GET /tasks/done`).
class DoneTasksScreen extends StatefulWidget {
  const DoneTasksScreen({
    super.key,
    required this.loadPage,
    required this.onOpenTask,
  });

  /// Carica una pagina a partire da `offset`.
  final Future<DoneTasksPage> Function(int offset) loadPage;
  final ValueChanged<Task> onOpenTask;

  @override
  State<DoneTasksScreen> createState() => _DoneTasksScreenState();
}

class _DoneTasksScreenState extends State<DoneTasksScreen> {
  final _tasks = <Task>[];
  int? _total;
  bool _loading = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _more();
  }

  Future<void> _more() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await widget.loadPage(_tasks.length);
      if (!mounted) return;
      setState(() {
        _tasks.addAll(page.tasks);
        _total = page.total;
      });
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Impossibile caricare i completati.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final remaining = (_total ?? 0) - _tasks.length;
    return Scaffold(
      appBar: AppBar(title: const Text('Task completati')),
      body: ListView(
        children: [
          for (final t in _tasks)
            ListTile(
              title: Text(t.title),
              subtitle: Text(
                [
                  if (t.projectName != null) t.projectName!,
                  priorityLabels[t.priority] ?? t.priority,
                  if (t.updatedAt != null) formatDate(t.updatedAt!),
                ].join(' · '),
              ),
              onTap: () => widget.onOpenTask(t),
            ),
          if (_error != null)
            Padding(padding: const EdgeInsets.all(16), child: Text(_error!)),
          if (!_loading && _total == 0)
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text('Nessun task completato.'),
            ),
          if (_loading)
            const Padding(
              padding: EdgeInsets.all(16),
              child: Center(child: CircularProgressIndicator()),
            ),
          if (!_loading && remaining > 0)
            Padding(
              padding: const EdgeInsets.all(16),
              child: OutlinedButton(
                onPressed: _more,
                child: Text('Altri ($remaining)'),
              ),
            ),
        ],
      ),
    );
  }
}
