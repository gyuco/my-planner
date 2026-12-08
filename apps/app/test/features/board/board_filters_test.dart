import 'package:flutter_test/flutter_test.dart';
import 'package:my_planner_app/src/core/models/board.dart';
import 'package:my_planner_app/src/features/board/board_filters.dart';

import '../../helpers.dart';

Board sample() => Board.fromJson(
  boardJson({
    'todo': [
      taskJson(
        'parent',
        title: 'Padre',
        tags: ['ui'],
        assigneeId: 'u2',
        assigneeName: 'Bruno',
      ),
      taskJson(
        'sub',
        title: 'Figlio',
        parentId: 'parent',
        assigneeId: 'me',
        assigneeName: 'Io',
      ),
      taskJson('urgent', priority: 'urgent', tags: ['api', 'ui']),
    ],
    'in_progress': [
      taskJson(
        'blocked',
        blockedByOpenCount: 1,
        assigneeId: 'me',
        assigneeName: 'Io',
      ),
    ],
  }),
);

List<String> ids(Board b) => [
  for (final k in b.statusKeys) ...b.tasks(k).map((t) => t.id),
];

void main() {
  const none = BoardFilters();

  test('di default le sotto-task sono nascoste', () {
    expect(ids(filterBoard(sample(), none, 'me')), [
      'parent',
      'urgent',
      'blocked',
    ]);
  });

  test('Mostra sotto-task: compaiono con il titolo del padre', () {
    final b = filterBoard(sample(), none.copyWith(showSubtasks: true), 'me');
    expect(ids(b), ['parent', 'sub', 'urgent', 'blocked']);
    expect(b.tasks('todo')[1].parentTitle, 'Padre');
  });

  test('Assegnati a me include le mie sotto-task', () {
    expect(
      ids(filterBoard(sample(), none.copyWith(assignedToMe: true), 'me')),
      ['sub', 'blocked'],
    );
  });

  test('assegnatario specifico e non assegnati', () {
    expect(ids(filterBoard(sample(), none.copyWith(assignee: 'u2'), 'me')), [
      'parent',
    ]);
    expect(
      ids(
        filterBoard(sample(), none.copyWith(assignee: unassignedFilter), 'me'),
      ),
      ['urgent'],
    );
  });

  test('con una ricerca le sotto-task compaiono come card', () {
    expect(ids(filterBoard(sample(), none.copyWith(search: 'x'), 'me')), [
      'parent',
      'sub',
      'urgent',
      'blocked',
    ]);
  });

  test('priorita\' multiple, solo bloccati, tag', () {
    expect(
      ids(filterBoard(sample(), none.copyWith(priorities: {'urgent'}), 'me')),
      ['urgent'],
    );
    expect(ids(filterBoard(sample(), none.copyWith(blockedOnly: true), 'me')), [
      'blocked',
    ]);
    expect(ids(filterBoard(sample(), none.copyWith(tag: 'api'), 'me')), [
      'urgent',
    ]);
  });

  test('conteggio dei filtri attivi (senza la ricerca)', () {
    expect(none.activeCount, 0);
    expect(
      none
          .copyWith(
            assignedToMe: true,
            priorities: {'low', 'high'},
            tag: 'ui',
            search: 'abc',
          )
          .activeCount,
      4,
    );
  });

  test('copyWith puo\' azzerare tag e assegnatario', () {
    final f = none.copyWith(tag: 'ui', assignee: 'u2');
    expect(f.copyWith(tag: null).tag, isNull);
    expect(f.copyWith(assignee: null).assignee, isNull);
    expect(f.copyWith(search: 'a').tag, 'ui');
  });

  test('tag e assegnatari disponibili, ordinati', () {
    expect(collectTags(sample()), ['api', 'ui']);
    expect(collectAssignees(sample()).map((a) => '${a.id}:${a.name}'), [
      'u2:Bruno',
      'me:Io',
    ]);
  });
}
