import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:my_planner_app/src/core/api/api_client.dart';
import 'package:my_planner_app/src/core/models/ai.dart';
import 'package:my_planner_app/src/core/models/task.dart';
import 'package:my_planner_app/src/features/ai/task_ai_controller.dart';
import 'package:my_planner_app/src/features/board/board_api.dart';

import '../../helpers.dart';

/// Server finto per la gestione AI: registra le chiamate e risponde per path.
class AiServer {
  final requests = <http.Request>[];
  Map<String, Object?> ai = aiJson();
  String status = 'draft';
  Object? dispatchReply = {
    'fired': true,
    'taskId': 't1',
    'step': 'triage',
    'sessionUrl': null,
    'reason': null,
  };
  http.Response? failWith;
  List<Map<String, Object?>> comments = [];
  bool interactiveConfigured = true;

  Map<String, Object?> task() => {...taskJson('t1', status: status), 'ai': ai};

  Future<http.Response> handle(http.Request req) async {
    requests.add(req);
    if (failWith != null) return failWith!;
    final p = req.url.path;
    Object? body;
    if (p == '/tasks/t1' ||
        p == '/tasks/t1/ai' ||
        p == '/tasks/t1/ai/take-over') {
      body = task();
    } else if (p == '/tasks/t1/ai/dispatch' || p == '/tasks/t1/ai/retry') {
      body = dispatchReply;
    } else if (p == '/tasks/t1/ai/answer') {
      body = {
        'comment': {'id': 'a1'},
        'task': task(),
      };
    } else if (p == '/tasks/t1/comments') {
      body = comments;
    } else if (p == '/settings/ai-routines') {
      body = [
        {'step': 'interactive', 'configured': interactiveConfigured},
      ];
    } else if (p == '/projects/p1/ai-routine/session') {
      body = {'sessionUrl': 'https://claude.ai/code/cse_new'};
    }
    return http.Response(jsonEncode(body), 200);
  }

  http.Request last(String path) =>
      requests.lastWhere((r) => r.url.path == path);
  Object? lastBody(String path) {
    final b = last(path).body;
    return b.isEmpty ? null : jsonDecode(b);
  }
}

void main() {
  late AiServer server;
  late List<String> messages;
  late int changed;

  Future<TaskAiController> make({
    Map<String, Object?>? ai,
    String status = 'draft',
    DateTime? now,
  }) async {
    if (ai != null) server.ai = ai;
    server.status = status;
    final api = BoardApi(
      ApiClient(baseUrl: 'http://x', httpClient: MockClient(server.handle)),
      token: () => 't',
    );
    final c = TaskAiController(
      api: api,
      taskId: 't1',
      onMessage: (m, {error = false}) => messages.add(error ? 'ERR $m' : m),
      onChanged: () => changed++,
      clock: () => now ?? DateTime.now(),
    );
    await c.load();
    return c;
  }

  setUp(() {
    server = AiServer();
    messages = [];
    changed = 0;
  });

  test(
    'carica il task e il modulo riparte dalla configurazione salvata',
    () async {
      final c = await make(
        ai: aiJson(
          pipeline: {'triage': 'auto', 'coder': 'manual', 'reviewer': 'auto'},
          notify: 'each',
          note: 'nota',
        ),
      );
      expect(c.enabled, isTrue);
      expect(c.pipeline, {
        'triage': 'auto',
        'coder': 'manual',
        'reviewer': 'auto',
      });
      expect(c.presetChoice, 'full_approval');
      expect(c.notify, 'each');
      expect(c.note, 'nota');
      expect(c.unchanged, isTrue);
    },
  );

  test(
    'attivare un task mai configurato propone il preset del progetto',
    () async {
      final c = await make(ai: aiJson(enabled: false, steps: []));
      c.setEnabled(true);
      expect(c.presetChoice, 'project');
      expect(c.unchanged, isFalse);

      await c.save();
      expect(server.lastBody('/tasks/t1/ai'), {
        'enabled': true,
        'notify': 'end',
        'note': null,
      });
      expect(server.last('/tasks/t1/ai').method, 'PUT');
      expect(messages, ['Gestione AI aggiornata']);
      expect(changed, 1);
    },
  );

  test('preset e modalita\' dei passi', () async {
    final c = await make();
    c.choosePreset('triage_only');
    expect(c.pipeline, {'triage': 'auto', 'coder': 'off', 'reviewer': 'off'});
    c.chooseMode('coder', 'manual');
    expect(c.presetChoice, 'custom');

    c.setNote('  ciao  ');
    c.setNotify('none');
    await c.save();
    expect(server.lastBody('/tasks/t1/ai'), {
      'enabled': true,
      'pipeline': {'triage': 'auto', 'coder': 'manual', 'reviewer': 'off'},
      'notify': 'none',
      'note': 'ciao',
    });
  });

  test(
    'nessun passo attivo o nota troppo lunga: errore senza chiamata',
    () async {
      final c = await make();
      final before = server.requests.length;
      for (final s in aiSteps) {
        c.chooseMode(s, 'off');
      }
      await c.save();
      expect(c.error, 'Scegli almeno un passo');

      c.chooseMode('triage', 'auto');
      c.setNote('x' * 4001);
      expect(c.noteTooLong, isTrue);
      await c.save();
      expect(c.error, 'La nota supera i 4000 caratteri');
      expect(server.requests.length, before);
    },
  );

  test('errore del server nel salvataggio', () async {
    final c = await make();
    c.setNotify('none');
    server.failWith = http.Response(
      '{"error":{"code":"FORBIDDEN","message":"Solo admin"}}',
      403,
    );
    await c.save();
    expect(c.error, 'Solo admin');
    expect(c.saving, isFalse);
  });

  test('Avvia ora e Avvia di un passo manuale', () async {
    final c = await make(
      status: 'todo',
      ai: aiJson(
        pipeline: {'triage': 'auto', 'coder': 'manual', 'reviewer': 'auto'},
      ),
    );
    expect(c.pending, 'coder');
    expect(c.pendingManual, isTrue);

    await c.dispatch(force: false);
    expect(server.lastBody('/tasks/t1/ai/dispatch'), {'force': false});
    expect(messages.last, 'Routine avviata');

    server.dispatchReply = {
      'fired': false,
      'taskId': 't1',
      'step': null,
      'sessionUrl': null,
      'reason': 'Routine Coder non configurata',
    };
    await c.dispatch();
    expect(server.lastBody('/tasks/t1/ai/dispatch'), isNull);
    expect(messages.last, 'ERR Non avviata: Routine Coder non configurata');
    expect(changed, 2);
  });

  test('task bloccato: testo, Rilancia con nota e Prendo io', () async {
    final c = await make(
      ai: aiJson(
        failure: {'at': '2026-12-08T11:00:00.000Z', 'reason': 'test rossi'},
        blocked: {
          'step': 'coder',
          'cause': 'ai_fail',
          'reason': 'test rossi',
          'at': '2026-12-08T11:00:00.000Z',
          'sessionUrl': null,
        },
      ),
    );
    expect(
      c.failureText,
      "⛔ Bloccato nel passo Coder (l'agente non ha potuto completare il passo): test rossi",
    );

    c.setRetryNote('  usa docker  ');
    await c.retry();
    expect(server.lastBody('/tasks/t1/ai/retry'), {'note': 'usa docker'});
    expect(messages.last, 'Passo rilanciato');
    expect(c.retryNote, '');

    server.dispatchReply = {
      'fired': false,
      'taskId': 't1',
      'step': null,
      'sessionUrl': null,
      'reason': 'boh',
    };
    await c.retry();
    expect(server.lastBody('/tasks/t1/ai/retry'), {'note': null});
    expect(messages.last, 'ERR Non rilanciato: boh');

    await c.takeOver();
    expect(server.last('/tasks/t1/ai/take-over').method, 'POST');
    expect(
      messages.last,
      "Il task e' tuo: il passo bloccato non e' piu' gestito dall'AI",
    );
  });

  test('blocco senza passo e percorso fermato senza dettagli', () async {
    var c = await make(
      ai: aiJson(
        failure: {'at': 'x', 'reason': 'r'},
        blocked: {
          'step': null,
          'cause': 'lock_expired',
          'reason': 'Sessione interrotta senza chiusura',
          'at': 'x',
          'sessionUrl': null,
        },
      ),
    );
    expect(
      c.failureText,
      '⛔ Bloccato (sessione interrotta): Sessione interrotta senza chiusura',
    );
    c = await make(ai: aiJson(failure: {'at': 'x', 'reason': 'r'}));
    expect(c.failureText, 'Percorso AI fermato: r');
  });

  test('passo in corso e rimandi', () async {
    final c = await make(
      now: DateTime.utc(2026, 12, 8, 12),
      ai: aiJson(
        running: {'step': 'reviewer', 'startedAt': '2026-12-08T11:48:00.000Z'},
        rejectCount: 1,
      ),
      status: 'testing',
    );
    expect(c.runningText, 'Reviewer in corso da 12 min');
    expect(c.rejectsText, 'Rimandi del reviewer: 1/3');
    expect(c.pending, isNull);
  });

  test('domande del triage: carica il modulo, risponde e rilancia', () async {
    server.comments = [questionComment('c0'), questionComment('c1')];
    final c = await make(
      ai: aiJson(waiting: {'commentId': 'c1', 'round': 1, 'askedAt': 'x'}),
    );
    expect(c.questions?.round, 1);
    expect(
      c.waitingText,
      "❓ Il triage aspetta le risposte alle sue domande (round 1 di 3): rispondi dal modulo nei commenti, oppure rilancia l'analisi.",
    );

    await c.answer([const AiAnswer('q1', 'B')]);
    expect(server.lastBody('/tasks/t1/ai/answer'), {
      'answers': [
        {'questionId': 'q1', 'optionId': 'B'},
      ],
    });
    expect(messages.last, 'Risposte inviate: il triage riparte');

    await c.relaunch();
    expect(server.lastBody('/tasks/t1/ai/answer'), {'answers': []});
    expect(messages.last, 'Analisi rilanciata');
  });

  test('sessione Claude: routine configurata e avvio', () async {
    final c = await make();
    expect(await c.interactiveConfigured(), isTrue);
    final url = await c.startSession('p1', '  analizza  ');
    expect(url, 'https://claude.ai/code/session_new');
    expect(server.lastBody('/projects/p1/ai-routine/session'), {
      'message': 'analizza',
      'taskId': 't1',
    });
    server.interactiveConfigured = false;
    expect(await c.interactiveConfigured(), isFalse);
  });

  group('risposte del modulo', () {
    final set = AiQuestionSet.fromComment(questionComment('c1'))!;

    test('di default le consigliate', () {
      expect(defaultChoices(set), {'q1': 'A', 'q2': 'B'});
    });

    test('scelte e Altro', () {
      final answers = buildAnswers(
        set,
        {'q1': otherChoice, 'q2': 'A'},
        {'q1': '  MySQL '},
      );
      expect(answers.map((a) => a.toJson()), [
        {'questionId': 'q1', 'optionId': null, 'freeText': 'MySQL'},
        {'questionId': 'q2', 'optionId': 'A'},
      ]);
    });

    test('Altro vuoto: errore', () {
      expect(
        () => buildAnswers(set, {'q1': otherChoice}, {}),
        throwsA(
          isA<AnswerError>().having(
            (e) => e.message,
            'message',
            "Scrivi la risposta in \"Altro\" o scegli un'opzione",
          ),
        ),
      );
    });
  });

  test('Task.fromJson tiene ai completo', () {
    final t = Task.fromJson({...taskJson('t1'), 'ai': aiJson(note: 'n')});
    expect(t.ai.note, 'n');
  });
}
