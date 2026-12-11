import '../../core/models/project.dart';

/// Voce della lista progetti: un progetto singolo o un gruppo.
class ProjectEntry {
  const ProjectEntry.project(Project this.project)
    : groupName = null,
      projects = const [];
  const ProjectEntry.group(String this.groupName, this.projects)
    : project = null;

  final Project? project;
  final String? groupName;
  final List<Project> projects;
}

/// Progetti nell'ordine originale; quelli con lo stesso `groupName` stanno
/// insieme, nella posizione del primo del gruppo (come la sidebar web).
List<ProjectEntry> groupProjects(List<Project> projects) {
  final entries = <Object>[];
  final groups = <String, List<Project>>{};
  for (final p in projects) {
    final name = p.groupName?.trim() ?? '';
    if (name.isEmpty) {
      entries.add(p);
      continue;
    }
    final group = groups[name];
    if (group == null) {
      groups[name] = [p];
      entries.add(name);
    } else {
      group.add(p);
    }
  }
  return [
    for (final e in entries)
      e is Project
          ? ProjectEntry.project(e)
          : ProjectEntry.group(e as String, groups[e]!),
  ];
}
