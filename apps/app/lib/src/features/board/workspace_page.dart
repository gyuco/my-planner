import 'package:material_ui/material_ui.dart';

import '../../core/api/api_client.dart';
import '../../core/models/board.dart';
import '../../core/models/task.dart';
import '../ai/task_ai_page.dart';
import '../auth/auth_controller.dart';
import '../realtime/realtime_board.dart';
import 'board_api.dart';
import 'board_view.dart';
import 'done_tasks_page.dart';
import 'filter_bar.dart';
import 'project_list.dart';
import 'send_back_dialog.dart';
import 'task_card.dart';
import 'task_detail_page.dart';
import 'workspace_controller.dart';

/// Schermata principale: progetti, filtri e board.
/// Da 900px in su la lista progetti e' fissa a sinistra, sotto sta in un menu.
class WorkspacePage extends StatefulWidget {
  const WorkspacePage({
    super.key,
    required this.auth,
    required this.api,
    this.realtime,
  });

  final AuthController auth;
  final ApiClient api;

  /// Connettore della board in tempo reale; null = disattivata.
  final RealtimeConnector? realtime;

  @override
  State<WorkspacePage> createState() => _WorkspacePageState();
}

class _WorkspacePageState extends State<WorkspacePage> {
  static const _wideBreakpoint = 900.0;

  late final BoardApi _boardApi = BoardApi(
    widget.api,
    token: () => widget.auth.token,
  );
  late final WorkspaceController _ws = WorkspaceController(
    api: _boardApi,
    currentUserId: widget.auth.user?.id,
    onUnauthorized: widget.auth.expireSession,
    realtime: widget.realtime == null
        ? null
        : (onChange) => RealtimeBoard(
            baseUrl: widget.api.baseUrl,
            token: () => widget.auth.token,
            onChange: onChange,
            connect: widget.realtime,
          ),
  );
  // Tornando in primo piano (mobile, desktop) si riconnette subito.
  late final _lifecycle = AppLifecycleListener(onResume: _ws.wakeRealtime);
  final _scaffoldKey = GlobalKey<ScaffoldState>();

  @override
  void initState() {
    super.initState();
    _lifecycle;
    _ws.init();
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _ws.dispose();
    super.dispose();
  }

  void _openTask(Task task) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => TaskDetailPage(
          api: _boardApi,
          taskId: task.id,
          statusLabels: _ws.isAggregated ? const {} : _ws.statusLabels,
          onChanged: _ws.reload,
          onOpenAi: _openAi,
          changes: _ws.taskChanges,
        ),
      ),
    );
  }

  void _toast(String message, {bool error = false}) {
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? Theme.of(context).colorScheme.error : null,
      ),
    );
  }

  Future<void> _move(Task task, String status) async {
    final error = await _ws.moveTask(task.id, status);
    if (error != null && mounted) _toast(error, error: true);
  }

  Future<void> _sendBack(Task task) =>
      showSendBackDialog(context, (message) => _ws.sendBack(task.id, message));

  void _openAi(Task task) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => TaskAiPage(
          api: _boardApi,
          taskId: task.id,
          projectId: task.projectId,
          onChanged: _ws.reload,
          changes: _ws.taskChanges,
        ),
      ),
    );
  }

  /// Azioni della card: "Sposta in…" verso le altre colonne, Fatto e
  /// Rimetti in corso in Testing, gestione AI.
  CardActions _actionsFor(Task task, String column, List<String> columns) {
    final labels = _ws.isAggregated
        ? const <String, String>{}
        : _ws.statusLabels;
    return CardActions(
      moveTargets: [
        for (final s in columns)
          if (s != column) (s, statusLabel(s, labels)),
      ],
      onMove: (status) => _move(task, status),
      onComplete: column == 'testing' ? () => _move(task, 'done') : null,
      onSendBack: column == 'testing' ? () => _sendBack(task) : null,
      onOpenAi: () => _openAi(task),
    );
  }

  void _openDone() {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => DoneTasksScreen(
          loadPage: (offset) => _ws.loadDonePage(offset: offset),
          onOpenTask: _openTask,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= _wideBreakpoint;
        return ListenableBuilder(
          listenable: _ws,
          builder: (context, _) {
            final title = _ws.isAggregated
                ? 'Tutti i progetti'
                : (_ws.selectedProject?.name ?? 'My Planner');
            final projects = ProjectList(
              ws: _ws,
              onSelected: (id) {
                if (!wide) _scaffoldKey.currentState?.closeDrawer();
                _ws.select(id);
              },
            );
            final body = !_ws.projectsLoaded
                ? const Center(child: CircularProgressIndicator())
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      FilterBar(ws: _ws, compact: !wide),
                      Expanded(
                        child: BoardView(
                          ws: _ws,
                          onOpenTask: _openTask,
                          onOpenDone: _openDone,
                          actionsFor: _actionsFor,
                        ),
                      ),
                    ],
                  );
            return Scaffold(
              key: _scaffoldKey,
              appBar: AppBar(
                automaticallyImplyLeading: false,
                leading: wide
                    ? null
                    : IconButton(
                        tooltip: 'Progetti',
                        icon: const Icon(Icons.menu),
                        onPressed: () =>
                            _scaffoldKey.currentState?.openDrawer(),
                      ),
                title: Text(title),
                actions: [
                  IconButton(
                    tooltip: 'Aggiorna',
                    icon: const Icon(Icons.refresh),
                    onPressed: _ws.reload,
                  ),
                  IconButton(
                    tooltip: 'Esci',
                    icon: const Icon(Icons.logout),
                    onPressed: widget.auth.logout,
                  ),
                ],
              ),
              drawer: wide ? null : Drawer(child: SafeArea(child: projects)),
              body: wide
                  ? Row(
                      children: [
                        SizedBox(width: 260, child: projects),
                        const VerticalDivider(width: 1),
                        Expanded(child: body),
                      ],
                    )
                  : body,
            );
          },
        );
      },
    );
  }
}
