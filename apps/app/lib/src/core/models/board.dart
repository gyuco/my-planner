import 'task.dart';

/// I 5 stati di base, sempre presenti sulla board.
const baseStatuses = ['draft', 'todo', 'in_progress', 'testing', 'done'];

const _baseLabels = {
  'draft': 'Draft',
  'todo': 'To do',
  'in_progress': 'In progress',
  'testing': 'Testing',
  'done': 'Done',
};

/// Etichetta di uno stato: fissa per i 5 di base, il nome scelto per quelli
/// personalizzati (la chiave se non e' noto, es. board aggregata).
String statusLabel(String key, [Map<String, String> custom = const {}]) =>
    _baseLabels[key] ?? custom[key] ?? key;

/// Colonne della board nell'ordine restituito dal server
/// (stati di base + personalizzati tra `in_progress` e `testing`).
class Board {
  Board(Map<String, List<Task>> columns)
    : _columns = {
        ...columns,
        for (final s in baseStatuses)
          if (!columns.containsKey(s)) s: const <Task>[],
      };

  factory Board.fromJson(Map<String, Object?> json) => Board({
    for (final e in json.entries)
      if (e.value is List)
        e.key: [
          for (final t in e.value as List)
            Task.fromJson((t as Map).cast<String, Object?>()),
        ],
  });

  static final empty = Board(const {});

  final Map<String, List<Task>> _columns;

  List<String> get statusKeys => _columns.keys.toList();

  List<Task> tasks(String status) => _columns[status] ?? const [];

  Iterable<Task> get allTasks => _columns.values.expand((t) => t);
}
