import 'ai.dart';

/// Task come lo restituiscono board, liste e dettaglio (API_CONTRACT.md §4-5).
/// Contiene i campi usati dall'app; il resto resta sul server.
class Task {
  const Task({
    required this.id,
    required this.projectId,
    required this.title,
    required this.description,
    required this.status,
    required this.type,
    required this.priority,
    required this.tags,
    this.complexity,
    this.dueDate,
    this.assigneeId,
    this.assigneeName,
    this.ownerName,
    this.projectName,
    this.parentId,
    this.parentTitle,
    this.blockedByOpenCount = 0,
    this.subtaskCount = 0,
    this.openSubtaskCount = 0,
    this.subtaskStatusCounts = const {},
    this.subtasks = const [],
    this.commentsCount,
    this.attachmentsCount,
    this.ai = const TaskAi(),
    this.createdAt,
    this.updatedAt,
  });

  factory Task.fromJson(Map<String, Object?> json) {
    final ai = json['ai'];
    final counts = json['subtaskStatusCounts'];
    return Task(
      id: json['id'] as String,
      projectId: json['projectId'] as String,
      title: json['title'] as String,
      description: json['description'] as String? ?? '',
      status: json['status'] as String,
      type: json['type'] as String? ?? 'feature',
      priority: json['priority'] as String? ?? 'medium',
      tags: (json['tags'] as List?)?.cast<String>() ?? const [],
      complexity: (json['complexity'] as num?)?.toInt(),
      dueDate: _date(json['dueDate']),
      assigneeId: json['assigneeId'] as String?,
      assigneeName: json['assigneeName'] as String?,
      ownerName: json['ownerName'] as String?,
      projectName: json['projectName'] as String?,
      parentId: json['parentId'] as String?,
      blockedByOpenCount: (json['blockedByOpenCount'] as num?)?.toInt() ?? 0,
      subtaskCount: (json['subtaskCount'] as num?)?.toInt() ?? 0,
      openSubtaskCount: (json['openSubtaskCount'] as num?)?.toInt() ?? 0,
      subtaskStatusCounts: counts is Map
          ? {
              for (final e in counts.entries)
                e.key as String: (e.value as num).toInt(),
            }
          : const {},
      subtasks: [
        for (final s in (json['subtasks'] as List?) ?? const [])
          SubtaskSummary.fromJson((s as Map).cast<String, Object?>()),
      ],
      commentsCount: (json['commentsCount'] as num?)?.toInt(),
      attachmentsCount: (json['attachmentsCount'] as num?)?.toInt(),
      ai: ai is Map
          ? TaskAi.fromJson(ai.cast<String, Object?>())
          : const TaskAi(),
      createdAt: _date(json['createdAt']),
      updatedAt: _date(json['updatedAt']),
    );
  }

  final String id;
  final String projectId;
  final String title;

  /// Markdown grezzo.
  final String description;
  final String status;

  /// `bug`, `feature` o `analysis`.
  final String type;

  /// `low`, `medium`, `high` o `urgent`.
  final String priority;
  final List<String> tags;
  final int? complexity;
  final DateTime? dueDate;
  final String? assigneeId;
  final String? assigneeName;
  final String? ownerName;

  /// Solo sulla board aggregata.
  final String? projectName;
  final String? parentId;

  /// Titolo del padre, calcolato lato client dalla board.
  final String? parentTitle;
  final int blockedByOpenCount;
  final int subtaskCount;
  final int openSubtaskCount;
  final Map<String, int> subtaskStatusCounts;

  /// Solo nel dettaglio.
  final List<SubtaskSummary> subtasks;
  final int? commentsCount;
  final int? attachmentsCount;
  final TaskAi ai;

  bool get aiEnabled => ai.enabled;
  final DateTime? createdAt;
  final DateTime? updatedAt;

  bool get isBlocked => blockedByOpenCount > 0;

  Task withParentTitle(String? title) => Task(
    id: id,
    projectId: projectId,
    title: this.title,
    description: description,
    status: status,
    type: type,
    priority: priority,
    tags: tags,
    complexity: complexity,
    dueDate: dueDate,
    assigneeId: assigneeId,
    assigneeName: assigneeName,
    ownerName: ownerName,
    projectName: projectName,
    parentId: parentId,
    parentTitle: title,
    blockedByOpenCount: blockedByOpenCount,
    subtaskCount: subtaskCount,
    openSubtaskCount: openSubtaskCount,
    subtaskStatusCounts: subtaskStatusCounts,
    subtasks: subtasks,
    commentsCount: commentsCount,
    attachmentsCount: attachmentsCount,
    ai: ai,
    createdAt: createdAt,
    updatedAt: updatedAt,
  );

  static DateTime? _date(Object? value) =>
      value is String ? DateTime.tryParse(value) : null;
}

class SubtaskSummary {
  const SubtaskSummary({
    required this.id,
    required this.title,
    required this.status,
  });

  factory SubtaskSummary.fromJson(Map<String, Object?> json) => SubtaskSummary(
    id: json['id'] as String,
    title: json['title'] as String,
    status: json['status'] as String,
  );

  final String id;
  final String title;
  final String status;
}
