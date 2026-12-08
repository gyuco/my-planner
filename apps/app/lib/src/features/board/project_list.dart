import 'package:material_ui/material_ui.dart';

import '../../core/models/project.dart';
import 'project_groups.dart';
import 'workspace_controller.dart';

/// Lista dei progetti (sidebar su desktop, menu laterale su mobile).
class ProjectList extends StatelessWidget {
  const ProjectList({super.key, required this.ws, required this.onSelected});

  final WorkspaceController ws;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    Widget tile(Project p, {double indent = 0}) => ListTile(
      contentPadding: EdgeInsets.only(left: 16 + indent, right: 16),
      dense: true,
      title: Text(p.name, overflow: TextOverflow.ellipsis),
      selected: ws.selected == p.id,
      onTap: () => onSelected(p.id),
    );

    return ListView(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
          child: Text(
            'Progetti',
            style: Theme.of(context).textTheme.titleSmall,
          ),
        ),
        ListTile(
          dense: true,
          leading: const Icon(Icons.dashboard_outlined),
          title: const Text('Tutti i progetti'),
          selected: ws.isAggregated,
          onTap: () => onSelected(allProjects),
        ),
        if (ws.projectsError != null)
          Padding(
            padding: const EdgeInsets.all(16),
            child: Text(ws.projectsError!),
          ),
        for (final e in groupProjects(ws.projects))
          if (e.project != null)
            tile(e.project!)
          else
            ExpansionTile(
              dense: true,
              initiallyExpanded: true,
              shape: const Border(),
              collapsedShape: const Border(),
              leading: const Icon(Icons.folder_outlined),
              title: Text(e.groupName!),
              children: [for (final p in e.projects) tile(p, indent: 16)],
            ),
      ],
    );
  }
}
