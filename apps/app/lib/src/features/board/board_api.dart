import '../../core/api/api_client.dart';
import '../../core/models/board.dart';
import '../../core/models/project.dart';
import '../../core/models/task.dart';

/// Query di `GET /tasks/done`. `assigneeId: "none"` = non assegnati.
class DoneTasksQuery {
  const DoneTasksQuery({
    this.projectIds,
    this.search,
    this.tag,
    this.assigneeId,
    this.priorities,
    this.includeSubtasks = false,
    this.limit,
    this.offset,
  });

  final List<String>? projectIds;
  final String? search;
  final String? tag;
  final String? assigneeId;
  final List<String>? priorities;
  final bool includeSubtasks;
  final int? limit;
  final int? offset;

  DoneTasksQuery page({required int limit, int? offset}) => DoneTasksQuery(
    projectIds: projectIds,
    search: search,
    tag: tag,
    assigneeId: assigneeId,
    priorities: priorities,
    includeSubtasks: includeSubtasks,
    limit: limit,
    offset: offset,
  );
}

class DoneTasksPage {
  const DoneTasksPage(this.total, this.tasks);
  final int total;
  final List<Task> tasks;
}

/// Chiamate REST di progetti, board e task (stesse del frontend web).
class BoardApi {
  BoardApi(this._api, {required this._token});

  final ApiClient _api;
  final String? Function() _token;

  Future<Object?> _get(String path, [Map<String, String> query = const {}]) {
    final qs = query.isEmpty ? '' : '?${Uri(queryParameters: query).query}';
    return _api.get('$path$qs', token: _token());
  }

  Future<List<Project>> listProjects() async {
    final json = await _get('/projects', {'includeArchived': 'false'}) as List;
    return [
      for (final p in json)
        Project.fromJson((p as Map).cast<String, Object?>()),
    ];
  }

  /// Etichette degli stati personalizzati del progetto (chiave -> nome).
  Future<Map<String, String>> customStatusLabels(String projectId) async {
    final json = await _get(
      '/projects/${Uri.encodeComponent(projectId)}/statuses',
    ) as List;
    return {
      for (final s in json.cast<Map>())
        if (s['builtIn'] != true) s['key'] as String: s['label'] as String,
    };
  }

  Future<Board> projectBoard(
    String projectId, {
    String? search,
    String? tag,
  }) async {
    final json = await _get(
      '/projects/${Uri.encodeComponent(projectId)}/board',
      {
        if (search != null && search.isNotEmpty) 'search': search,
        'tag': ?tag,
        'includeDone': 'false',
      },
    );
    return Board.fromJson((json as Map).cast<String, Object?>());
  }

  Future<Board> aggregatedBoard({
    List<String>? projectIds,
    String? search,
    String? tag,
  }) async {
    final json = await _get('/board', {
      if (projectIds != null && projectIds.isNotEmpty)
        'projectIds': projectIds.join(','),
      if (search != null && search.isNotEmpty) 'search': search,
      'tag': ?tag,
      'includeDone': 'false',
    });
    return Board.fromJson((json as Map).cast<String, Object?>());
  }

  Future<DoneTasksPage> doneTasks(DoneTasksQuery q) async {
    final json = await _get('/tasks/done', {
      if (q.projectIds != null && q.projectIds!.isNotEmpty)
        'projectIds': q.projectIds!.join(','),
      if (q.search != null && q.search!.isNotEmpty) 'search': q.search!,
      if (q.tag != null) 'tag': q.tag!,
      if (q.assigneeId != null) 'assigneeId': q.assigneeId!,
      if (q.priorities != null && q.priorities!.isNotEmpty)
        'priorities': q.priorities!.join(','),
      if (q.includeSubtasks) 'includeSubtasks': 'true',
      if (q.limit != null) 'limit': '${q.limit}',
      if (q.offset != null && q.offset! > 0) 'offset': '${q.offset}',
    }) as Map;
    return DoneTasksPage((json['total'] as num).toInt(), [
      for (final t in json['tasks'] as List)
        Task.fromJson((t as Map).cast<String, Object?>()),
    ]);
  }

  Future<Task> task(String taskId) async {
    final json = await _get('/tasks/${Uri.encodeComponent(taskId)}');
    return Task.fromJson((json as Map).cast<String, Object?>());
  }
}
