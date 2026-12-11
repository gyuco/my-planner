/// Progetto (`GET /projects`).
class Project {
  const Project({
    required this.id,
    required this.name,
    required this.archived,
    this.groupName,
  });

  factory Project.fromJson(Map<String, Object?> json) => Project(
    id: json['id'] as String,
    name: json['name'] as String,
    archived: json['archived'] as bool? ?? false,
    groupName: json['groupName'] as String?,
  );

  final String id;
  final String name;
  final bool archived;

  /// Gruppo solo visuale: i progetti con lo stesso gruppo stanno insieme.
  final String? groupName;
}
