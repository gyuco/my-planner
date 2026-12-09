import '../../core/models/board.dart';
import '../../core/models/task.dart';

/// Valore del filtro assegnatario per i task senza assegnatario.
const unassignedFilter = '__unassigned__';

const priorities = ['low', 'medium', 'high', 'urgent'];

const _keep = Object();

/// Filtri della board, come la FilterBar del frontend web.
/// Ricerca e tag vanno al server; il resto si applica lato client.
class BoardFilters {
  const BoardFilters({
    this.assignedToMe = false,
    this.assignee,
    this.priorities = const {},
    this.blockedOnly = false,
    this.search = '',
    this.tag,
    this.showSubtasks = false,
  });

  /// Solo i task assegnati all'utente corrente.
  final bool assignedToMe;

  /// Id dell'assegnatario, [unassignedFilter] per i non assegnati, null = tutti.
  final String? assignee;
  final Set<String> priorities;
  final bool blockedOnly;
  final String search;
  final String? tag;

  /// Mostra le sotto-task come card (di default sono nascoste).
  final bool showSubtasks;

  /// Filtri attivi, senza la ricerca (badge del pulsante Filtri).
  int get activeCount =>
      (assignedToMe ? 1 : 0) +
      priorities.length +
      (blockedOnly ? 1 : 0) +
      (showSubtasks ? 1 : 0) +
      (tag != null ? 1 : 0) +
      (assignee != null ? 1 : 0);

  /// Filtro per persona o ricerca: le sotto-task compaiono come card.
  bool get byPerson =>
      assignedToMe || assignee != null || search.trim().isNotEmpty;

  BoardFilters copyWith({
    bool? assignedToMe,
    Object? assignee = _keep,
    Set<String>? priorities,
    bool? blockedOnly,
    String? search,
    Object? tag = _keep,
    bool? showSubtasks,
  }) => BoardFilters(
    assignedToMe: assignedToMe ?? this.assignedToMe,
    assignee: identical(assignee, _keep) ? this.assignee : assignee as String?,
    priorities: priorities ?? this.priorities,
    blockedOnly: blockedOnly ?? this.blockedOnly,
    search: search ?? this.search,
    tag: identical(tag, _keep) ? this.tag : tag as String?,
    showSubtasks: showSubtasks ?? this.showSubtasks,
  );
}

/// Applica i filtri lato client (stessa logica di `filterBoard` nel web).
Board filterBoard(Board board, BoardFilters f, String? currentUserId) {
  final titles = {for (final t in board.allTasks) t.id: t.title};

  bool matches(Task t) {
    if (t.parentId != null && !f.showSubtasks && !f.byPerson) return false;
    if (f.assignedToMe &&
        (currentUserId == null || t.assigneeId != currentUserId)) {
      return false;
    }
    if (f.assignee == unassignedFilter
        ? t.assigneeId != null
        : f.assignee != null && t.assigneeId != f.assignee) {
      return false;
    }
    if (f.priorities.isNotEmpty && !f.priorities.contains(t.priority)) {
      return false;
    }
    if (f.blockedOnly && !t.isBlocked) return false;
    if (f.tag != null && !t.tags.contains(f.tag)) return false;
    return true;
  }

  return Board({
    for (final s in board.statusKeys)
      s: [
        for (final t in board.tasks(s))
          if (matches(t))
            t.parentId != null ? t.withParentTitle(titles[t.parentId]) : t,
      ],
  });
}

class AssigneeOption {
  const AssigneeOption(this.id, this.name);
  final String id;
  final String name;
}

/// Tag presenti nei task caricati, ordinati.
List<String> collectTags(Board board) =>
    ({for (final t in board.allTasks) ...t.tags}.toList()..sort());

/// Assegnatari presenti nei task caricati, ordinati per nome.
List<AssigneeOption> collectAssignees(Board board) {
  final map = <String, String>{};
  for (final t in board.allTasks) {
    if (t.assigneeId != null) {
      map[t.assigneeId!] = t.assigneeName ?? t.assigneeId!;
    }
  }
  return [for (final e in map.entries) AssigneeOption(e.key, e.value)]
    ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
}
