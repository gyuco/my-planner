import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/api/api_client.dart';
import '../../core/models/board.dart';
import '../../core/models/task.dart';
import 'board_api.dart';
import 'labels.dart';

/// Dettaglio del task in sola lettura (`GET /tasks/:taskId`).
class TaskDetailPage extends StatefulWidget {
  const TaskDetailPage({
    super.key,
    required this.api,
    required this.taskId,
    this.statusLabels = const {},
  });

  final BoardApi api;
  final String taskId;
  final Map<String, String> statusLabels;

  @override
  State<TaskDetailPage> createState() => _TaskDetailPageState();
}

class _TaskDetailPageState extends State<TaskDetailPage> {
  late Future<Task> _task = widget.api.task(widget.taskId);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Task')),
      body: FutureBuilder<Task>(
        future: _task,
        builder: (context, snap) {
          if (snap.hasError) {
            final e = snap.error;
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    e is ApiException && e.status == 404
                        ? 'Task non trovato o non accessibile'
                        : 'Impossibile caricare il task',
                  ),
                  TextButton(
                    onPressed: () =>
                        setState(() => _task = widget.api.task(widget.taskId)),
                    child: const Text('Riprova'),
                  ),
                ],
              ),
            );
          }
          if (!snap.hasData) {
            return const Center(child: CircularProgressIndicator());
          }
          return _Detail(task: snap.data!, statusLabels: widget.statusLabels);
        },
      ),
    );
  }
}

class _Detail extends StatelessWidget {
  const _Detail({required this.task, required this.statusLabels});

  final Task task;
  final Map<String, String> statusLabels;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    Widget row(String label, String value) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 130,
            child: Text(label, style: theme.textTheme.labelMedium),
          ),
          Expanded(child: Text(value)),
        ],
      ),
    );

    return Align(
      alignment: Alignment.topCenter,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 800),
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            SelectableText(task.title, style: theme.textTheme.headlineSmall),
            const SizedBox(height: 12),
            row('Stato', statusLabel(task.status, statusLabels)),
            row('Tipo', typeLabels[task.type] ?? task.type),
            row('Priorità', priorityLabels[task.priority] ?? task.priority),
            if (task.complexity != null)
              row('Complessità', '${task.complexity}'),
            row('Assegnatario', task.assigneeName ?? 'Non assegnato'),
            if (task.ownerName != null) row('Creato da', task.ownerName!),
            if (task.dueDate != null)
              row('Scadenza', formatDate(task.dueDate!)),
            if (task.isBlocked)
              row(
                'Bloccato da',
                '${task.blockedByOpenCount} task non completati',
              ),
            if (task.aiEnabled) row('Gestione AI', 'Attiva'),
            if (task.commentsCount != null)
              row('Commenti', '${task.commentsCount}'),
            if (task.attachmentsCount != null)
              row('Allegati', '${task.attachmentsCount}'),
            if (task.tags.isNotEmpty) ...[
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final t in task.tags)
                    Chip(
                      label: Text('#$t'),
                      visualDensity: VisualDensity.compact,
                    ),
                ],
              ),
            ],
            const Divider(height: 32),
            Text('Descrizione', style: theme.textTheme.titleSmall),
            const SizedBox(height: 8),
            // Markdown come nel web; l'HTML grezzo non viene interpretato.
            if (task.description.isEmpty)
              const Text('—')
            else
              MarkdownBody(data: task.description, selectable: true),
            if (task.subtasks.isNotEmpty) ...[
              const Divider(height: 32),
              Text('Sotto-task', style: theme.textTheme.titleSmall),
              for (final s in task.subtasks)
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(
                    s.status == 'done'
                        ? Icons.check_circle
                        : Icons.radio_button_unchecked,
                    size: 20,
                  ),
                  title: Text(s.title),
                  trailing: Text(statusLabel(s.status, statusLabels)),
                ),
            ],
          ],
        ),
      ),
    );
  }
}
