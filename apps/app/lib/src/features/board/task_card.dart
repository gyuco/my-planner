import 'package:material_ui/material_ui.dart';

import '../../core/models/ai.dart';
import '../../core/models/board.dart';
import '../../core/models/task.dart';
import '../ai/ai_strings.dart';
import 'labels.dart';

/// Azioni della card: cambio di stato (mai l'assegnatario) e gestione AI.
class CardActions {
  const CardActions({
    this.moveTargets = const [],
    this.onMove,
    this.onComplete,
    this.onSendBack,
    this.onOpenAi,
  });

  /// Colonne in cui spostare il task: (stato, etichetta).
  final List<(String, String)> moveTargets;
  final ValueChanged<String>? onMove;

  /// Solo in Testing: "Fatto" e "Rimetti in corso".
  final VoidCallback? onComplete;
  final VoidCallback? onSendBack;
  final VoidCallback? onOpenAi;
}

/// Lunghezza massima del motivo del blocco nel badge.
const _blockedBadgeMax = 48;

/// Testo del badge AI: bloccato, domande, passo in corso o in attesa.
String aiBadgeText(Task task, [DateTime? now]) {
  final ai = task.ai;
  final running = aiRunningStep(task, now);
  final pending = aiPendingStep(task, now);
  String? label;
  if (ai.failure != null) {
    final reason = ai.blocked?.reason ?? ai.failure!.reason;
    final short = reason.length > _blockedBadgeMax
        ? '${reason.substring(0, _blockedBadgeMax - 1).trimRight()}…'
        : reason;
    label = AiText.blockedBadge.replaceAll('{reason}', short);
  } else if (ai.enabled && ai.waiting != null) {
    label = AiText.waitingBadge;
  } else if (running != null) {
    label = AiText.runningBadge.replaceAll('{step}', aiStepLabel[running]!);
  } else if (pending != null) {
    label = aiStepLabel[pending];
  }
  return label == null ? 'AI' : 'AI · $label';
}

/// Card del task sulla board (stesse informazioni della card web, solo lettura).
class TaskCard extends StatelessWidget {
  const TaskCard({
    super.key,
    required this.task,
    this.showProject = false,
    this.onTap,
    this.actions = const CardActions(),
  });

  final Task task;
  final bool showProject;
  final VoidCallback? onTap;
  final CardActions actions;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final small = theme.textTheme.labelSmall;
    final doneSubtasks = task.subtaskCount - task.openSubtaskCount;
    final counts = task.subtaskStatusCounts;
    final suggested = counts.isEmpty ? null : suggestParentStatus(counts);
    // Un padre in uno stato personalizzato e' una scelta esplicita: nessun suggerimento.
    final mismatch =
        suggested != null &&
        baseStatuses.contains(task.status) &&
        suggested != task.status;
    final a = actions;
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Wrap(
                      spacing: 4,
                      runSpacing: 4,
                      children: [
                        _Badge(typeLabels[task.type] ?? task.type),
                        _Badge(
                          priorityLabels[task.priority] ?? task.priority,
                          color: priorityColor(task.priority),
                        ),
                        if (task.complexity != null)
                          _Badge('${task.complexity}'),
                        if (task.aiEnabled)
                          _Badge(
                            aiBadgeText(task),
                            icon: Icons.auto_awesome,
                            color: task.ai.failure != null
                                ? theme.colorScheme.error
                                : theme.colorScheme.primary,
                          ),
                        if (task.parentId != null)
                          _Badge(
                            task.parentTitle ?? 'Sotto-task',
                            icon: Icons.subdirectory_arrow_right,
                          ),
                        if (showProject && task.projectName != null)
                          _Badge(
                            task.projectName!,
                            color: theme.colorScheme.tertiary,
                          ),
                      ],
                    ),
                  ),
                  if (a.onMove != null && a.moveTargets.isNotEmpty)
                    SizedBox(
                      width: 28,
                      height: 24,
                      child: PopupMenuButton<String>(
                        key: Key('move-${task.id}'),
                        tooltip: 'Sposta in…',
                        padding: EdgeInsets.zero,
                        iconSize: 18,
                        icon: const Icon(Icons.more_horiz),
                        onSelected: a.onMove,
                        itemBuilder: (_) => [
                          for (final (status, label) in a.moveTargets)
                            PopupMenuItem(value: status, child: Text(label)),
                        ],
                      ),
                    ),
                ],
              ),
              const SizedBox(height: 8),
              Text(task.title, style: theme.textTheme.bodyMedium),
              if (task.subtaskCount > 0) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    Icon(
                      Icons.checklist,
                      size: 14,
                      color: theme.colorScheme.outline,
                    ),
                    const SizedBox(width: 4),
                    Text('$doneSubtasks/${task.subtaskCount}', style: small),
                    const SizedBox(width: 8),
                    Expanded(
                      child: LinearProgressIndicator(
                        value: doneSubtasks / task.subtaskCount,
                        minHeight: 4,
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ],
                ),
              ],
              if (mismatch && a.onMove != null) ...[
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerLeft,
                  child: Tooltip(
                    message:
                        'Stato non allineato alle sotto-task: sposta in ${statusLabel(suggested, const {})}',
                    child: TextButton.icon(
                      style: TextButton.styleFrom(
                        foregroundColor: Colors.orange.shade800,
                        visualDensity: VisualDensity.compact,
                      ),
                      onPressed: () => a.onMove!(suggested),
                      icon: const Icon(Icons.warning_amber, size: 16),
                      label: Text(statusLabel(suggested, const {})),
                    ),
                  ),
                ),
              ],
              if (a.onComplete != null || a.onSendBack != null) ...[
                const SizedBox(height: 4),
                Wrap(
                  spacing: 4,
                  children: [
                    if (a.onComplete != null)
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          visualDensity: VisualDensity.compact,
                        ),
                        onPressed: a.onComplete,
                        icon: const Icon(Icons.check, size: 16),
                        label: const Text('Fatto'),
                      ),
                    if (a.onSendBack != null)
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          visualDensity: VisualDensity.compact,
                        ),
                        onPressed: a.onSendBack,
                        icon: const Icon(Icons.undo, size: 16),
                        label: const Text('Rimetti in corso'),
                      ),
                  ],
                ),
              ],
              if (task.isBlocked ||
                  task.dueDate != null ||
                  task.assigneeName != null ||
                  a.onOpenAi != null) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    if (task.isBlocked)
                      Tooltip(
                        message: 'Task bloccato da dipendenze non risolte',
                        child: Row(
                          children: [
                            Icon(
                              Icons.lock,
                              size: 14,
                              color: theme.colorScheme.error,
                            ),
                            Text(
                              ' ${task.blockedByOpenCount}',
                              style: small?.copyWith(
                                color: theme.colorScheme.error,
                              ),
                            ),
                            const SizedBox(width: 8),
                          ],
                        ),
                      ),
                    if (task.dueDate != null)
                      Text(formatDate(task.dueDate!), style: small),
                    const Spacer(),
                    if (a.onOpenAi != null)
                      SizedBox(
                        width: 32,
                        height: 28,
                        child: IconButton(
                          key: Key('ai-${task.id}'),
                          tooltip: "Gestisci l'AI di questa task",
                          padding: EdgeInsets.zero,
                          iconSize: 18,
                          color: task.aiEnabled
                              ? theme.colorScheme.primary
                              : theme.colorScheme.outline,
                          onPressed: a.onOpenAi,
                          icon: const Icon(Icons.smart_toy_outlined),
                        ),
                      ),
                    if (task.assigneeName != null)
                      Tooltip(
                        message: 'Assegnato a ${task.assigneeName}',
                        child: CircleAvatar(
                          radius: 12,
                          child: Text(
                            initials(task.assigneeName!),
                            style: const TextStyle(fontSize: 10),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge(this.label, {this.color, this.icon});

  final String label;
  final Color? color;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final c = color ?? Theme.of(context).colorScheme.outline;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: c.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: 12, color: c),
            const SizedBox(width: 2),
          ],
          Flexible(
            child: Text(
              label,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.labelSmall?.copyWith(color: c),
            ),
          ),
        ],
      ),
    );
  }
}
