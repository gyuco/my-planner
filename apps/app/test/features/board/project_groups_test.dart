import 'package:flutter_test/flutter_test.dart';
import 'package:my_planner_app/src/core/models/project.dart';
import 'package:my_planner_app/src/features/board/project_groups.dart';

Project p(String id, [String? group]) =>
    Project(id: id, name: 'P$id', archived: false, groupName: group);

void main() {
  test(
    'i progetti dello stesso gruppo stanno insieme, nell\'ordine originale',
    () {
      final entries = groupProjects([
        p('1'),
        p('2', 'A'),
        p('3'),
        p('4', 'A'),
        p('5', ' '),
      ]);

      expect(entries.map((e) => e.groupName ?? e.project!.id), [
        '1',
        'A',
        '3',
        '5',
      ]);
      expect(entries[1].projects.map((x) => x.id), ['2', '4']);
    },
  );
}
