import 'package:flutter_test/flutter_test.dart';
import 'package:my_planner_app/src/core/models/board.dart';
import 'package:my_planner_app/src/core/models/project.dart';
import 'package:my_planner_app/src/core/models/task.dart';

import '../../helpers.dart';

void main() {
  test('Task.fromJson legge i campi della card', () {
    final t = Task.fromJson(
      taskJson(
        't1',
        title: 'Login',
        priority: 'urgent',
        type: 'bug',
        tags: ['api'],
        assigneeId: 'u1',
        assigneeName: 'Ada',
        parentId: 'p',
        blockedByOpenCount: 2,
        subtaskCount: 3,
        complexity: 5,
        dueDate: '2026-12-31T00:00:00.000Z',
        projectName: 'Mia',
        aiEnabled: true,
      ),
    );

    expect(t.title, 'Login');
    expect(t.priority, 'urgent');
    expect(t.type, 'bug');
    expect(t.tags, ['api']);
    expect(t.assigneeName, 'Ada');
    expect(t.parentId, 'p');
    expect(t.blockedByOpenCount, 2);
    expect(t.subtaskCount, 3);
    expect(t.complexity, 5);
    expect(t.dueDate, DateTime.utc(2026, 12, 31));
    expect(t.projectName, 'Mia');
    expect(t.aiEnabled, isTrue);
  });

  test('Task.fromJson tollera i campi opzionali assenti', () {
    final t = Task.fromJson({
      'id': 't',
      'projectId': 'p',
      'title': 'x',
      'description': '',
      'status': 'todo',
      'type': 'feature',
      'priority': 'low',
      'tags': [],
    });
    expect(t.blockedByOpenCount, 0);
    expect(t.subtaskCount, 0);
    expect(t.parentId, isNull);
    expect(t.aiEnabled, isFalse);
  });

  test('Board.fromJson tiene l\'ordine del server e gli stati di base', () {
    final board = Board.fromJson({
      'draft': [],
      'todo': [taskJson('a')],
      'in_progress': [],
      'bloccante': [taskJson('b', status: 'bloccante')],
      'testing': [],
    });

    expect(board.statusKeys, [
      'draft',
      'todo',
      'in_progress',
      'bloccante',
      'testing',
      'done',
    ]);
    expect(board.tasks('bloccante').single.id, 'b');
    expect(board.tasks('done'), isEmpty);
  });

  test('statusLabel: stati di base tradotti, personalizzati dal progetto', () {
    expect(statusLabel('in_progress'), 'In progress');
    expect(statusLabel('todo'), 'To do');
    expect(statusLabel('bloccante', {'bloccante': 'Bloccante'}), 'Bloccante');
    expect(statusLabel('bloccante'), 'bloccante');
  });

  test('Project.fromJson con gruppo', () {
    final p = Project.fromJson({
      'id': 'p',
      'name': 'Mia',
      'archived': false,
      'groupName': 'Clienti',
    });
    expect(p.name, 'Mia');
    expect(p.groupName, 'Clienti');
  });
}
