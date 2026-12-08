import 'package:flutter_test/flutter_test.dart';
import 'package:my_planner_app/src/core/models/ai.dart';
import 'package:my_planner_app/src/core/models/task.dart';

import '../../helpers.dart';

Task taskWith(
  Map<String, Object?> ai, {
  String status = 'draft',
  Map<String, Object?> extra = const {},
}) => Task.fromJson({...taskJson('t1', status: status), 'ai': ai, ...extra});

void main() {
  final now = DateTime.utc(2026, 12, 8, 12);

  test('TaskAi.fromJson legge configurazione e stato di esecuzione', () {
    final ai = TaskAi.fromJson(
      aiJson(
        pipeline: {'triage': 'auto', 'coder': 'manual', 'reviewer': 'off'},
        steps: ['triage', 'coder'],
        notify: 'each',
        note: 'attenzione',
        running: {'step': 'coder', 'startedAt': '2026-12-08T11:50:00.000Z'},
        rejectCount: 2,
        blocked: {
          'step': 'coder',
          'cause': 'ai_fail',
          'reason': 'test rossi',
          'at': '2026-12-08T11:00:00.000Z',
          'sessionUrl': null,
        },
        failure: {'at': '2026-12-08T11:00:00.000Z', 'reason': 'test rossi'},
        branch: 'claude/t1',
        prUrl: 'https://github.com/o/r/pull/3',
        sessions: [
          {
            'step': 'coder',
            'sessionUrl': 'https://claude.ai/code/cse_abc',
            'firedAt': '2026-12-08T11:00:00.000Z',
            'outcome': null,
            'closedAt': null,
          },
        ],
        waiting: {
          'commentId': 'c1',
          'round': 1,
          'askedAt': '2026-12-08T11:00:00.000Z',
        },
      ),
    );

    expect(ai.enabled, isTrue);
    expect(ai.steps, ['triage', 'coder']);
    expect(ai.pipeline, {
      'triage': 'auto',
      'coder': 'manual',
      'reviewer': 'off',
    });
    expect(ai.notify, 'each');
    expect(ai.note, 'attenzione');
    expect(ai.watcherName, 'Giulia Rossi');
    expect(ai.running?.step, 'coder');
    expect(ai.rejectCount, 2);
    expect(ai.failure?.reason, 'test rossi');
    expect(ai.blocked?.cause, 'ai_fail');
    expect(ai.branch, 'claude/t1');
    expect(ai.sessions.single.outcome, isNull);
    expect(ai.waiting?.commentId, 'c1');
  });

  test('task senza ai: gestione spenta', () {
    final t = Task.fromJson(taskJson('t'));
    expect(t.ai.enabled, isFalse);
    expect(t.aiEnabled, isFalse);
  });

  test('passo in attesa: quello che parte dalla colonna corrente', () {
    expect(aiPendingStep(taskWith(aiJson(), status: 'draft'), now), 'triage');
    expect(aiPendingStep(taskWith(aiJson(), status: 'todo'), now), 'coder');
    expect(
      aiPendingStep(taskWith(aiJson(), status: 'testing'), now),
      'reviewer',
    );
    expect(
      aiPendingStep(taskWith(aiJson(), status: 'in_progress'), now),
      isNull,
    );
    expect(
      aiPendingStep(taskWith(aiJson(steps: ['coder']), status: 'draft'), now),
      isNull,
    );
    expect(aiPendingStep(taskWith(aiJson(enabled: false)), now), isNull);
    expect(
      aiPendingStep(taskWith(aiJson(failure: {'at': 'x', 'reason': 'r'})), now),
      isNull,
    );
    expect(
      aiPendingStep(
        taskWith(
          aiJson(waiting: {'commentId': 'c', 'round': 1, 'askedAt': 'x'}),
        ),
        now,
      ),
      isNull,
    );
  });

  test('passo in corso valido per 60 minuti', () {
    final fresh = taskWith(
      aiJson(
        running: {'step': 'triage', 'startedAt': '2026-12-08T11:30:00.000Z'},
      ),
    );
    final old = taskWith(
      aiJson(
        running: {'step': 'triage', 'startedAt': '2026-12-08T10:30:00.000Z'},
      ),
    );
    expect(aiRunningStep(fresh, now), 'triage');
    expect(aiPendingStep(fresh, now), isNull);
    expect(aiRunningStep(old, now), isNull);
    expect(aiPendingStep(old, now), 'triage');
  });

  test('preset e pipeline', () {
    expect(
      aiPresetOf({'triage': 'auto', 'coder': 'manual', 'reviewer': 'auto'}),
      'full_approval',
    );
    expect(
      aiPresetOf({'triage': 'manual', 'coder': 'manual', 'reviewer': 'auto'}),
      isNull,
    );
    expect(
      aiPipelineSteps({'triage': 'off', 'coder': 'manual', 'reviewer': 'auto'}),
      ['coder', 'reviewer'],
    );
    expect(aiPipelineFromSteps(['reviewer', 'triage']), {
      'triage': 'auto',
      'coder': 'off',
      'reviewer': 'auto',
    });
    expect(aiPresets, [
      'full',
      'full_approval',
      'triage_only',
      'coder_only',
      'reviewer_only',
      'triage_review',
    ]);
  });

  test('pipeline mancante: dai passi', () {
    final json = aiJson(steps: ['coder']);
    json.remove('pipeline');
    expect(TaskAi.fromJson(json).pipeline, {
      'triage': 'off',
      'coder': 'auto',
      'reviewer': 'off',
    });
  });

  test(
    'link della sessione Claude solo verso claude.ai/code, cse_ normalizzato',
    () {
      expect(
        claudeSessionHref('https://claude.ai/code/cse_abc'),
        'https://claude.ai/code/session_abc',
      );
      expect(
        claudeSessionHref('https://claude.ai/code/session_x'),
        'https://claude.ai/code/session_x',
      );
      expect(claudeSessionHref('https://evil.test/code/session_x'), isNull);
      expect(claudeSessionHref('http://claude.ai/code/session_x'), isNull);
      expect(claudeSessionHref('https://u:p@claude.ai/code/session_x'), isNull);
      expect(
        claudeSessionHref('https://claude.ai:8443/code/session_x'),
        isNull,
      );
      expect(claudeSessionHref('https://claude.ai/other'), isNull);
      expect(claudeSessionHref(null), isNull);
    },
  );

  test('link della PR solo se e\' una pull request GitHub', () {
    expect(
      githubPrHref('https://github.com/o/r/pull/12'),
      'https://github.com/o/r/pull/12',
    );
    expect(githubPrHref('https://github.com/o/r/issues/12'), isNull);
    expect(githubPrHref(null), isNull);
  });

  test('stato suggerito per il padre dalle sotto-task', () {
    Map<String, int> c({
      int draft = 0,
      int todo = 0,
      int ip = 0,
      int testing = 0,
      int done = 0,
      int custom = 0,
    }) => {
      'draft': draft,
      'todo': todo,
      'in_progress': ip,
      'testing': testing,
      'done': done,
      'custom': custom,
    };
    expect(suggestParentStatus(c()), isNull);
    expect(suggestParentStatus(c(done: 2)), 'done');
    expect(suggestParentStatus(c(testing: 1, done: 1)), 'testing');
    expect(suggestParentStatus(c(todo: 1, ip: 1)), 'in_progress');
    expect(suggestParentStatus(c(todo: 1, custom: 1)), 'in_progress');
    expect(suggestParentStatus(c(draft: 2)), 'draft');
    expect(suggestParentStatus(c(draft: 1, todo: 1)), 'todo');
  });

  test('domande del triage da un commento ai_question', () {
    final set = AiQuestionSet.fromComment(questionComment('c1'));
    expect(set, isNotNull);
    expect(set!.summary, 'Serve chiarire due punti');
    expect(set.round, 1);
    expect(set.questions.first.options.map((o) => o.label), [
      'PostgreSQL',
      'SQLite',
    ]);
    expect(set.questions.first.recommended, 'A');
    expect(set.questions.last.allowFreeText, isFalse);
    expect(
      AiQuestionSet.fromComment({...questionComment('c2'), 'kind': 'comment'}),
      isNull,
    );
    expect(
      AiQuestionSet.fromComment({...questionComment('c3'), 'structured': null}),
      isNull,
    );
  });
}
