import '../../core/api/api_client.dart';
import '../../core/models/ai.dart';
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

/// Stato di un progetto (`GET /projects/:id/statuses`).
class ProjectStatus {
  const ProjectStatus(this.key, this.label, {this.builtIn = false});
  final String key;
  final String label;
  final bool builtIn;
}

/// Esito di un avvio di routine (`dispatch`, `retry`).
class AiDispatchResult {
  const AiDispatchResult({required this.fired, this.reason, this.sessionUrl});
  final bool fired;
  final String? reason;
  final String? sessionUrl;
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

  /// Stati del progetto, nell'ordine delle colonne.
  Future<List<ProjectStatus>> projectStatuses(String projectId) async {
    final json = await _get('/projects/${_id(projectId)}/statuses') as List;
    return [
      for (final s in json.cast<Map>())
        ProjectStatus(
          s['key'] as String,
          s['label'] as String,
          builtIn: s['builtIn'] == true,
        ),
    ];
  }

  /// Etichette degli stati personalizzati del progetto (chiave -> nome).
  Future<Map<String, String>> customStatusLabels(String projectId) async => {
    for (final s in await projectStatuses(projectId))
      if (!s.builtIn) s.key: s.label,
  };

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

  String _id(String id) => Uri.encodeComponent(id);

  Future<Task> _taskFrom(Object? json) async =>
      Task.fromJson((json as Map).cast<String, Object?>());

  /// Cambio di stato (`POST /tasks/:id/move`).
  Future<Task> moveTask(String taskId, String status) async => _taskFrom(
    await _api.post(
      '/tasks/${_id(taskId)}/move',
      body: {'status': status},
      token: _token(),
    ),
  );

  /// Testing -> In progress con il messaggio per chi lavora il task.
  Future<Task> sendBack(String taskId, String message) async => _taskFrom(
    await _api.post(
      '/tasks/${_id(taskId)}/send-back',
      body: {'message': message},
      token: _token(),
    ),
  );

  /// Configurazione della gestione AI (`PUT /tasks/:id/ai`).
  Future<Task> setTaskAi(String taskId, Map<String, Object?> body) async =>
      _taskFrom(
        await _api.put('/tasks/${_id(taskId)}/ai', body: body, token: _token()),
      );

  AiDispatchResult _dispatch(Object? json) {
    final m = json as Map;
    return AiDispatchResult(
      fired: m['fired'] == true,
      reason: m['reason'] as String?,
      sessionUrl: m['sessionUrl'] as String?,
    );
  }

  /// "Avvia ora" (force, senza corpo) o "Avvia" di un passo manuale.
  Future<AiDispatchResult> dispatchAi(
    String taskId, {
    bool force = true,
  }) async => _dispatch(
    await _api.post(
      '/tasks/${_id(taskId)}/ai/dispatch',
      body: force ? null : {'force': false},
      token: _token(),
    ),
  );

  Future<AiDispatchResult> retryAi(String taskId, String? note) async =>
      _dispatch(
        await _api.post(
          '/tasks/${_id(taskId)}/ai/retry',
          body: {'note': note},
          token: _token(),
        ),
      );

  Future<Task> takeOverAi(String taskId) async => _taskFrom(
    await _api.post('/tasks/${_id(taskId)}/ai/take-over', token: _token()),
  );

  /// Risposte alle domande del triage; lista vuota = rilancia l'analisi.
  Future<Task> answerAi(String taskId, List<AiAnswer> answers) async {
    final json = await _api.post(
      '/tasks/${_id(taskId)}/ai/answer',
      body: {
        'answers': [for (final a in answers) a.toJson()],
      },
      token: _token(),
    ) as Map;
    return _taskFrom(json['task']);
  }

  Future<List<Map<String, Object?>>> comments(String taskId) async {
    final json = await _get('/tasks/${_id(taskId)}/comments') as List;
    return [for (final c in json) (c as Map).cast<String, Object?>()];
  }

  /// True se la routine "Sessione interattiva" e' configurata.
  Future<bool> interactiveRoutineConfigured() async {
    final json = await _get('/settings/ai-routines') as List;
    return json.cast<Map>().any(
      (r) => r['step'] == 'interactive' && r['configured'] == true,
    );
  }

  /// Avvia una sessione Claude interattiva sul task; restituisce l'URL.
  Future<String?> startClaudeSession(
    String projectId,
    String message,
    String taskId,
  ) async {
    final json = await _api.post(
      '/projects/${_id(projectId)}/ai-routine/session',
      body: {'message': message, 'taskId': taskId},
      token: _token(),
    ) as Map;
    return json['sessionUrl'] as String?;
  }
}
