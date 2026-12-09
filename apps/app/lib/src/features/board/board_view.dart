import 'dart:ui' show PointerDeviceKind;

import 'package:material_ui/material_ui.dart';

import '../../core/models/board.dart';
import '../../core/models/task.dart';
import 'task_card.dart';
import 'workspace_controller.dart';

/// Colonne della board in orizzontale. La colonna Done mostra solo il
/// pulsante dei completati: la board non li carica (come il web).
class BoardView extends StatefulWidget {
  const BoardView({
    super.key,
    required this.ws,
    required this.onOpenTask,
    required this.onOpenDone,
    this.actionsFor,
  });

  final WorkspaceController ws;
  final ValueChanged<Task> onOpenTask;
  final VoidCallback onOpenDone;

  /// Azioni della card nella colonna data (cambio di stato, AI).
  final CardActions Function(Task task, String column, List<String> columns)?
  actionsFor;

  @override
  State<BoardView> createState() => _BoardViewState();
}

class _BoardViewState extends State<BoardView> {
  final _scroll = ScrollController();

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ws = widget.ws;
    if (ws.boardError != null) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(ws.boardError!),
            const SizedBox(height: 8),
            TextButton(onPressed: ws.reload, child: const Text('Riprova')),
          ],
        ),
      );
    }
    final board = ws.filteredBoard;
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth < 600
            ? constraints.maxWidth * 0.85
            : 300.0;
        return Stack(
          children: [
            // Barra di scorrimento sempre visibile e trascinamento anche col mouse:
            // su desktop le colonne oltre lo schermo devono essere raggiungibili.
            ScrollConfiguration(
              behavior: ScrollConfiguration.of(context).copyWith(
                dragDevices: {
                  PointerDeviceKind.touch,
                  PointerDeviceKind.mouse,
                  PointerDeviceKind.trackpad,
                  PointerDeviceKind.stylus,
                },
              ),
              child: Scrollbar(
                controller: _scroll,
                thumbVisibility: true,
                child: ListView.separated(
                  key: const Key('board-columns'),
                  controller: _scroll,
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.fromLTRB(12, 12, 12, 20),
                  itemCount: board.statusKeys.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 12),
                  itemBuilder: (context, i) {
                    final status = board.statusKeys[i];
                    return SizedBox(
                      width: width,
                      child: _Column(
                        title: statusLabel(status, ws.statusLabels),
                        tasks: board.tasks(status),
                        isDone: status == 'done',
                        doneCount: ws.doneCount,
                        showProject: ws.isAggregated,
                        onOpenTask: widget.onOpenTask,
                        onOpenDone: widget.onOpenDone,
                        actionsFor: widget.actionsFor == null
                            ? null
                            : (t) => widget.actionsFor!(
                                t,
                                status,
                                board.statusKeys,
                              ),
                      ),
                    );
                  },
                ),
              ),
            ),
            if (ws.boardLoading) const LinearProgressIndicator(),
          ],
        );
      },
    );
  }
}

class _Column extends StatelessWidget {
  const _Column({
    required this.title,
    required this.tasks,
    required this.isDone,
    required this.doneCount,
    required this.showProject,
    required this.onOpenTask,
    required this.onOpenDone,
    this.actionsFor,
  });

  final CardActions Function(Task task)? actionsFor;
  final String title;
  final List<Task> tasks;
  final bool isDone;
  final int? doneCount;
  final bool showProject;
  final ValueChanged<Task> onOpenTask;
  final VoidCallback onOpenDone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerLow,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
            child: Row(
              children: [
                Expanded(child: Text(title, style: theme.textTheme.titleSmall)),
                if (!isDone)
                  Text('${tasks.length}', style: theme.textTheme.labelMedium),
              ],
            ),
          ),
          if (isDone)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: OutlinedButton.icon(
                onPressed: onOpenDone,
                icon: const Icon(Icons.inventory_2_outlined, size: 18),
                label: Text(
                  doneCount == null ? 'Completati' : 'Completati ($doneCount)',
                ),
              ),
            )
          else
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
                children: [
                  for (final t in tasks)
                    TaskCard(
                      task: t,
                      showProject: showProject,
                      onTap: () => onOpenTask(t),
                      actions: actionsFor?.call(t) ?? const CardActions(),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
