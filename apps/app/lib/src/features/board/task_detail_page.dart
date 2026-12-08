import 'dart:async';

import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/api/api_client.dart';
import '../../core/models/board.dart';
import '../../core/models/task.dart';
import 'board_api.dart';
import 'labels.dart';

/// Dettaglio del task (`GET /tasks/:taskId`): solo lettura, tranne lo stato.
class TaskDetailPage extends StatefulWidget {
  const TaskDetailPage({
    super.key,
    required this.api,
    required this.taskId,
    this.statusLabels = const {},
    this.onChanged,
    this.onOpenAi,
    this.changes,
  });

  /// Task cambiati altrove (tempo reale): il dettaglio si ricarica.
  final Stream<String?>? changes;

  final BoardApi api;
  final String taskId;
  final Map<String, String> statusLabels;

  /// Il task e' cambiato (stato): la board va ricaricata.
  final VoidCallback? onChanged;
  final ValueChanged<Task>? onOpenAi;

  @override
  State<TaskDetailPage> createState() => _TaskDetailPageState();
}

class _TaskDetailPageState extends State<TaskDetailPage> {
  late Future<Task> _task = widget.api.task(widget.taskId);
  bool _moving = false;
  StreamSubscription<String?>? _changes;

  @override
  void initState() {
    super.initState();
    _changes = widget.changes?.listen((id) {
      if (id != null && id != widget.taskId) return;
      setState(() {
        _task = widget.api.task(widget.taskId);
      });
    });
  }

  @override
  void dispose() {
    _changes?.cancel();
    super.dispose();
  }

  Future<void> _move(String status) async {
    setState(() => _moving = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await widget.api.moveTask(widget.taskId, status);
      messenger.showSnackBar(const SnackBar(content: Text('Stato aggiornato')));
      widget.onChanged?.call();
      if (mounted) {
        setState(() {
          _task = widget.api.task(widget.taskId);
        });
      }
    } on ApiException catch (e) {
      messenger.showSnackBar(
        SnackBar(
          content: Text(e.message ?? 'Errore durante il cambio di stato'),
        ),
      );
    }
    if (mounted) setState(() => _moving = false);
  }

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
          final task = snap.data!;
          return _Detail(
            task: task,
            statusLabels: widget.statusLabels,
            status: _StatusSelector(
              key: ValueKey('${task.id}-${task.status}'),
              api: widget.api,
              task: task,
              enabled: !_moving,
              onSelected: _move,
            ),
            onOpenAi: widget.onOpenAi == null
                ? null
                : () => widget.onOpenAi!(task),
          );
        },
      ),
    );
  }
}

/// Menu dello stato con gli stati del progetto (`GET /projects/:id/statuses`).
class _StatusSelector extends StatefulWidget {
  const _StatusSelector({
    super.key,
    required this.api,
    required this.task,
    required this.enabled,
    required this.onSelected,
  });

  final BoardApi api;
  final Task task;
  final bool enabled;
  final ValueChanged<String> onSelected;

  @override
  State<_StatusSelector> createState() => _StatusSelectorState();
}

class _StatusSelectorState extends State<_StatusSelector> {
  List<ProjectStatus>? _statuses;

  @override
  void initState() {
    super.initState();
    widget.api
        .projectStatuses(widget.task.projectId)
        .then(
          (s) {
            if (mounted) setState(() => _statuses = s);
          },
          onError: (_) {
            // Senza stati del progetto: solo i base.
            if (mounted) {
              setState(
                () => _statuses = [
                  for (final s in baseStatuses)
                    ProjectStatus(s, s, builtIn: true),
                ],
              );
            }
          },
        );
  }

  @override
  Widget build(BuildContext context) {
    final statuses = _statuses;
    if (statuses == null) return const Text('…');
    String label(ProjectStatus s) => s.builtIn ? statusLabel(s.key) : s.label;
    final current = widget.task.status;
    return Align(
      alignment: Alignment.centerLeft,
      child: DropdownButton<String>(
        key: const Key('detail-status'),
        value: current,
        isDense: true,
        onChanged: widget.enabled
            ? (v) {
                if (v != null && v != current) widget.onSelected(v);
              }
            : null,
        items: [
          for (final s in statuses)
            DropdownMenuItem(value: s.key, child: Text(label(s))),
          if (!statuses.any((s) => s.key == current))
            DropdownMenuItem(value: current, child: Text(statusLabel(current))),
        ],
      ),
    );
  }
}

class _Detail extends StatelessWidget {
  const _Detail({
    required this.task,
    required this.statusLabels,
    required this.status,
    this.onOpenAi,
  });

  final Task task;
  final Map<String, String> statusLabels;
  final Widget status;
  final VoidCallback? onOpenAi;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    Widget field(String label, Widget value) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          SizedBox(
            width: 130,
            child: Text(label, style: theme.textTheme.labelMedium),
          ),
          Expanded(child: value),
        ],
      ),
    );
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
            field('Stato', status),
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
            if (onOpenAi != null)
              field(
                'Gestione AI',
                Align(
                  alignment: Alignment.centerLeft,
                  child: OutlinedButton.icon(
                    onPressed: onOpenAi,
                    icon: const Icon(Icons.smart_toy_outlined, size: 18),
                    label: Text(
                      task.aiEnabled ? 'Attiva · Gestisci AI' : 'Gestisci AI',
                    ),
                  ),
                ),
              )
            else if (task.aiEnabled)
              row('Gestione AI', 'Attiva'),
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
