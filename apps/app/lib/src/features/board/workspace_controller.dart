import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../core/api/api_client.dart';
import '../../core/models/board.dart';
import '../../core/models/project.dart';
import '../realtime/realtime_board.dart';
import 'board_api.dart';
import 'board_filters.dart';

/// Selezione della vista aggregata ("Tutti i progetti").
const allProjects = 'all';

/// Stato della schermata principale: progetti, progetto scelto, filtri e board.
/// Stessa logica di caricamento di `App.tsx` nel frontend web.
class WorkspaceController extends ChangeNotifier {
  WorkspaceController({
    required this._api,
    required this.currentUserId,
    this._onUnauthorized,
    RealtimeBoard Function(void Function(Set<String?> taskIds) onChange)?
    realtime,
  }) {
    _realtime = realtime?.call(_onRemoteChange);
  }

  late final RealtimeBoard? _realtime;
  final _taskChanges = StreamController<String?>.broadcast();

  /// Task cambiati altrove (altri utenti, agenti via MCP): le pagine aperte
  /// su quel task si ricaricano. `null` = cambiamenti sconosciuti.
  Stream<String?> get taskChanges => _taskChanges.stream;

  /// Progetti da ascoltare in tempo reale: quello aperto o, sulla vista
  /// aggregata, quelli inclusi (tutti i non archiviati), come nel web.
  List<String> get realtimeProjectIds {
    final id = selected;
    if (id == null) return const [];
    if (id != allProjects) return [id];
    final ids = aggregatedProjectIds;
    if (ids != null && ids.isNotEmpty) return ids;
    return [
      for (final p in projects)
        if (!p.archived) p.id,
    ];
  }

  /// App di nuovo in primo piano: riconnette subito il tempo reale.
  void wakeRealtime() => _realtime?.wake();

  void _onRemoteChange(Set<String?> taskIds) {
    if (_disposed) return;
    reload();
    taskIds.forEach(_taskChanges.add);
  }

  bool _disposed = false;

  @override
  void dispose() {
    _disposed = true;
    _realtime?.dispose();
    _taskChanges.close();
    super.dispose();
  }

  static const loadProjectsError = 'Impossibile caricare i progetti';
  static const loadBoardError = 'Impossibile caricare la board';
  static const moveError = 'Errore durante il cambio di stato';
  static const sendBackError = 'Errore nel rimettere in corso il task';

  final BoardApi _api;
  final String? currentUserId;
  final VoidCallback? _onUnauthorized;

  List<Project> projects = const [];
  bool projectsLoaded = false;
  String? projectsError;

  /// Id del progetto o [allProjects]; null finche' i progetti non sono caricati.
  String? selected;

  /// Progetti inclusi nella vista aggregata: null = tutti.
  List<String>? aggregatedProjectIds;

  BoardFilters filters = const BoardFilters();
  Board _board = Board.empty;
  bool boardLoading = false;
  String? boardError;
  Map<String, String> statusLabels = const {};
  int? doneCount;

  int _boardRequest = 0;
  int _doneRequest = 0;

  /// Chiamate REST, per le schermate aperte dalla board.
  BoardApi get api => _api;

  bool get isAggregated => selected == allProjects;

  Board get filteredBoard => filterBoard(_board, filters, currentUserId);
  List<String> get availableTags => collectTags(_board);
  List<AssigneeOption> get availableAssignees => collectAssignees(_board);

  Project? get selectedProject {
    for (final p in projects) {
      if (p.id == selected) return p;
    }
    return null;
  }

  bool isProjectIncluded(String id) =>
      aggregatedProjectIds == null || aggregatedProjectIds!.contains(id);

  /// Carica i progetti e apre il primo (o la vista aggregata se non ce ne sono).
  Future<void> init() async {
    try {
      projects = await _api.listProjects();
      projectsError = null;
    } on ApiException catch (e) {
      if (_handleUnauthorized(e)) return;
      projectsError = loadProjectsError;
    }
    projectsLoaded = true;
    notifyListeners();
    if (projectsError != null) return;
    await select(projects.isNotEmpty ? projects.first.id : allProjects);
  }

  Future<void> select(String id) async {
    selected = id;
    _board = Board.empty;
    statusLabels = const {};
    doneCount = null;
    notifyListeners();
    _realtime?.watch(realtimeProjectIds);
    await Future.wait([_loadStatuses(id), reload()]);
  }

  Future<void> setFilters(BoardFilters next) async {
    final serverChanged =
        next.search != filters.search || next.tag != filters.tag;
    filters = next;
    notifyListeners();
    if (serverChanged) {
      await reload();
    } else {
      await _loadDoneCount();
    }
  }

  /// Include o esclude un progetto dalla vista aggregata (come la FilterBar web).
  Future<void> toggleAggregatedProject(String id) async {
    final all = [for (final p in projects) p.id];
    final current = aggregatedProjectIds ?? all;
    final next = current.contains(id)
        ? current.where((x) => x != id).toList()
        : [...current, id];
    final isAll = next.length == all.length && all.every(next.contains);
    aggregatedProjectIds = isAll ? null : next;
    notifyListeners();
    _realtime?.watch(realtimeProjectIds);
    await reload();
  }

  /// Ricarica board e conteggio dei completati per la selezione corrente.
  Future<void> reload() async {
    final id = selected;
    if (id == null) return;
    final request = ++_boardRequest;
    boardLoading = true;
    notifyListeners();
    try {
      final search = filters.search.trim();
      final board = id == allProjects
          ? await _api.aggregatedBoard(
              projectIds: aggregatedProjectIds,
              search: search,
              tag: filters.tag,
            )
          : await _api.projectBoard(id, search: search, tag: filters.tag);
      if (request != _boardRequest) return;
      _board = board;
      boardError = null;
    } on ApiException catch (e) {
      if (request != _boardRequest) return;
      if (_handleUnauthorized(e)) return;
      _board = Board.empty;
      boardError = loadBoardError;
    }
    boardLoading = false;
    notifyListeners();
    await _loadDoneCount();
  }

  /// Query dei completati con gli stessi filtri della board.
  DoneTasksQuery get doneQuery {
    final f = filters;
    final ids = isAggregated
        ? ((aggregatedProjectIds?.isNotEmpty ?? false)
              ? aggregatedProjectIds
              : null)
        : (selected != null ? [selected!] : null);
    return DoneTasksQuery(
      projectIds: ids,
      search: f.search.trim().isEmpty ? null : f.search.trim(),
      tag: f.tag,
      priorities: f.priorities.isEmpty
          ? null
          : [
              for (final p in priorities)
                if (f.priorities.contains(p)) p,
            ],
      assigneeId: f.assignedToMe
          ? currentUserId
          : f.assignee == unassignedFilter
          ? 'none'
          : f.assignee,
      includeSubtasks: f.showSubtasks || f.byPerson,
    );
  }

  Future<DoneTasksPage> loadDonePage({required int offset, int limit = 30}) =>
      _api.doneTasks(doneQuery.page(limit: limit, offset: offset));

  Future<void> _loadDoneCount() async {
    if (selected == null) return;
    final request = ++_doneRequest;
    try {
      final page = await _api.doneTasks(doneQuery.page(limit: 0));
      if (request != _doneRequest) return;
      doneCount = page.total;
    } on ApiException catch (e) {
      if (request != _doneRequest || _handleUnauthorized(e)) return;
      doneCount = null;
    }
    notifyListeners();
  }

  Future<void> _loadStatuses(String id) async {
    if (id == allProjects) return;
    try {
      final labels = await _api.customStatusLabels(id);
      if (selected == id) {
        statusLabels = labels;
        notifyListeners();
      }
    } on ApiException catch (e) {
      _handleUnauthorized(e);
    }
  }

  /// Sposta il task nello stato dato e ricarica la board.
  /// Restituisce il messaggio d'errore, null se riuscito.
  Future<String?> moveTask(String taskId, String status) =>
      _mutate(() => _api.moveTask(taskId, status), moveError);

  /// Testing -> In progress con il messaggio (aggiunto come commento).
  Future<String?> sendBack(String taskId, String message) =>
      _mutate(() => _api.sendBack(taskId, message.trim()), sendBackError);

  Future<String?> _mutate(
    Future<Object?> Function() call,
    String fallback,
  ) async {
    try {
      await call();
    } on ApiException catch (e) {
      if (_handleUnauthorized(e)) return null;
      return e.message ?? fallback;
    }
    await reload();
    return null;
  }

  bool _handleUnauthorized(ApiException e) {
    if (e.status != 401) return false;
    _onUnauthorized?.call();
    return true;
  }
}
