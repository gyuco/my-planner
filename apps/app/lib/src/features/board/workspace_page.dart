import 'package:material_ui/material_ui.dart';

import '../../core/api/api_client.dart';
import '../../core/models/task.dart';
import '../auth/auth_controller.dart';
import 'board_api.dart';
import 'board_view.dart';
import 'done_tasks_page.dart';
import 'filter_bar.dart';
import 'project_list.dart';
import 'task_detail_page.dart';
import 'workspace_controller.dart';

/// Schermata principale: progetti, filtri e board.
/// Da 900px in su la lista progetti e' fissa a sinistra, sotto sta in un menu.
class WorkspacePage extends StatefulWidget {
  const WorkspacePage({super.key, required this.auth, required this.api});

  final AuthController auth;
  final ApiClient api;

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
  );
  final _scaffoldKey = GlobalKey<ScaffoldState>();

  @override
  void initState() {
    super.initState();
    _ws.init();
  }

  @override
  void dispose() {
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
        ),
      ),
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
