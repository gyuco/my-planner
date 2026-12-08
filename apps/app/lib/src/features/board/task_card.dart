import 'package:material_ui/material_ui.dart';

import '../../core/models/task.dart';
import 'labels.dart';

/// Card del task sulla board (stesse informazioni della card web, solo lettura).
class TaskCard extends StatelessWidget {
  const TaskCard({
    super.key,
    required this.task,
    this.showProject = false,
    this.onTap,
  });

  final Task task;
  final bool showProject;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final small = theme.textTheme.labelSmall;
    final doneSubtasks = task.subtaskCount - task.openSubtaskCount;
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
              Wrap(
                spacing: 4,
                runSpacing: 4,
                children: [
                  _Badge(typeLabels[task.type] ?? task.type),
                  _Badge(
                    priorityLabels[task.priority] ?? task.priority,
                    color: priorityColor(task.priority),
                  ),
                  if (task.complexity != null) _Badge('${task.complexity}'),
                  if (task.aiEnabled)
                    const _Badge('AI', icon: Icons.auto_awesome),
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
              if (task.isBlocked ||
                  task.dueDate != null ||
                  task.assigneeName != null) ...[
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
