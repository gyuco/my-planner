import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../core/api/api_client.dart';
import '../../core/models/ai.dart';
import '../../core/models/task.dart';
import '../board/board_api.dart';
import 'ai_strings.dart';

/// Messaggio a comparsa (toast del web): [error] per quelli rossi.
typedef AiMessage = void Function(String message, {bool error});

/// Scelta "Altro" (testo libero) nel modulo delle domande del triage.
const otherChoice = '__other__';

/// Scelte iniziali del modulo: la consigliata di ogni domanda.
Map<String, String> defaultChoices(AiQuestionSet set) => {
  for (final q in set.questions) q.id: q.recommended,
};

class AnswerError implements Exception {
  const AnswerError(this.message);
  final String message;
}

/// Risposte dal modulo; "Altro" senza testo -> [AnswerError].
List<AiAnswer> buildAnswers(
  AiQuestionSet set,
  Map<String, String> choices,
  Map<String, String> freeText,
) {
  final answers = <AiAnswer>[];
  for (final q in set.questions) {
    final selected = choices[q.id];
    if (selected == otherChoice) {
      final text = (freeText[q.id] ?? '').trim();
      if (text.isEmpty) throw const AnswerError(AiText.otherRequired);
      answers.add(AiAnswer(q.id, null, text));
    } else if (selected != null) {
      answers.add(AiAnswer(q.id, selected));
    }
  }
  return answers;
}

String _fill(String template, Map<String, Object> values) {
  var out = template;
  values.forEach((k, v) => out = out.replaceAll('{$k}', '$v'));
  return out;
}

/// Gestione AI di un task (porting di `TaskAiSection` del web, vista admin):
/// configurazione, avvio dei passi, sblocco, domande del triage.
class TaskAiController extends ChangeNotifier {
  TaskAiController({
    required this._api,
    required this.taskId,
    required this._onMessage,
    this._onChanged,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final BoardApi _api;
  final String taskId;
  final AiMessage _onMessage;
  final VoidCallback? _onChanged;
  final DateTime Function() _clock;

  Task? task;
  bool loading = true;
  String? loadError;

  // Modulo di configurazione.
  bool enabled = false;
  AiPipeline pipeline = aiPipelineOff;
  bool useProjectPreset = false;
  String notify = 'end';
  String note = '';
  String retryNote = '';

  String? error;
  bool saving = false;
  bool dispatching = false;

  /// 'retry', 'takeOver' o null.
  String? unblocking;
  bool answering = false;

  AiQuestionSet? questions;
  String? _configKey;
  String? _waitingKey;

  TaskAi get ai => task?.ai ?? const TaskAi();

  Future<void> load() async {
    loading = true;
    loadError = null;
    notifyListeners();
    try {
      await _setTask(await _api.task(taskId));
    } on ApiException catch (e) {
      loadError = e.message ?? AiText.loadError;
    }
    loading = false;
    notifyListeners();
  }

  Future<void> _setTask(Task t, {bool changed = false}) async {
    task = t;
    final a = t.ai;
    final key = jsonEncode([a.enabled, a.steps, a.pipeline, a.notify, a.note]);
    if (key != _configKey) {
      _configKey = key;
      enabled = a.enabled;
      pipeline = Map.of(a.pipeline);
      useProjectPreset = false;
      notify = a.notify;
      note = a.note ?? '';
      error = null;
    }
    final waiting = a.enabled ? a.waiting : null;
    final waitingKey = waiting == null
        ? null
        : '${waiting.commentId}:${waiting.round}';
    if (waitingKey != _waitingKey) {
      _waitingKey = waitingKey;
      questions = null;
      if (waiting != null) {
        try {
          final comments = await _api.comments(t.id);
          for (final c in comments) {
            if (c['id'] == waiting.commentId) {
              questions = AiQuestionSet.fromComment(c);
            }
          }
        } on ApiException {
          questions = null;
        }
      }
    }
    if (changed) _onChanged?.call();
    notifyListeners();
  }

  // --- Stato derivato --------------------------------------------------------

  bool get unchanged =>
      enabled == ai.enabled &&
      !useProjectPreset &&
      aiSteps.every((s) => pipeline[s] == ai.pipeline[s]) &&
      notify == ai.notify &&
      note.trim() == (ai.note ?? '');

  bool get noteTooLong => note.trim().length > aiNoteMaxLength;

  /// Preset, 'custom' o 'project' (preset predefinito del progetto).
  String get presetChoice =>
      useProjectPreset ? 'project' : aiPresetOf(pipeline) ?? 'custom';

  String? get pending => task == null ? null : aiPendingStep(task!, _clock());

  bool get pendingManual => pending != null && ai.pipeline[pending] == 'manual';

  String get pendingText => pending == null
      ? AiText.noPending
      : _fill(AiText.pending, {'step': aiStepLabel[pending]!});

  String? get runningStep =>
      task == null ? null : aiRunningStep(task!, _clock());

  String? get runningText {
    final step = runningStep;
    final running = ai.running;
    if (step == null || running == null) return null;
    final elapsed = _clock().difference(running.startedAt).inSeconds;
    final minutes = (elapsed / 60).round();
    return _fill(AiText.running, {
      'step': aiStepLabel[step]!,
      'minutes': minutes < 1 ? 1 : minutes,
    });
  }

  String? get rejectsText => ai.rejectCount > 0
      ? _fill(AiText.rejects, {'count': ai.rejectCount, 'max': aiMaxRejects})
      : null;

  AiFailure? get failure => ai.enabled ? ai.failure : null;

  String? get failureText {
    final f = failure;
    if (f == null) return null;
    final b = ai.blocked;
    if (b != null) {
      final template = b.step != null
          ? _fill(AiText.blocked, {'step': aiStepLabel[b.step] ?? b.step!})
          : AiText.blockedUnknownStep;
      return _fill(template, {
        'cause': aiBlockedCause[b.cause] ?? b.cause,
        'reason': b.reason,
      });
    }
    return _fill(AiText.failed, {'reason': f.reason});
  }

  AiWaiting? get waiting => ai.enabled ? ai.waiting : null;

  String? get waitingText {
    final w = waiting;
    return w == null
        ? null
        : _fill(AiText.waiting, {'round': w.round, 'max': aiAskMaxRounds});
  }

  // --- Modulo ----------------------------------------------------------------

  void setEnabled(bool value) {
    enabled = value;
    // Task mai configurato: si propone il preset predefinito del progetto.
    if (value && aiPipelineSteps(pipeline).isEmpty) useProjectPreset = true;
    error = null;
    notifyListeners();
  }

  void choosePreset(String value) {
    error = null;
    if (value == 'project') {
      useProjectPreset = true;
    } else {
      useProjectPreset = false;
      if (value != 'custom') pipeline = Map.of(aiPresetPipelines[value]!);
    }
    notifyListeners();
  }

  void chooseMode(String step, String mode) {
    useProjectPreset = false;
    pipeline = {...pipeline, step: mode};
    error = null;
    notifyListeners();
  }

  void setNotify(String value) {
    notify = value;
    notifyListeners();
  }

  void setNote(String value) {
    note = value;
    error = null;
    notifyListeners();
  }

  void setRetryNote(String value) {
    retryNote = value;
    notifyListeners();
  }

  // --- Azioni ----------------------------------------------------------------

  Future<void> save() async {
    if (enabled && !useProjectPreset && aiPipelineSteps(pipeline).isEmpty) {
      error = AiText.needStep;
      notifyListeners();
      return;
    }
    if (noteTooLong) {
      error = _fill(AiText.noteTooLong, {'max': aiNoteMaxLength});
      notifyListeners();
      return;
    }
    saving = true;
    error = null;
    notifyListeners();
    try {
      final trimmed = note.trim();
      final updated = await _api.setTaskAi(taskId, {
        'enabled': enabled,
        if (!useProjectPreset) 'pipeline': pipeline,
        'notify': notify,
        'note': trimmed.isEmpty ? null : trimmed,
      });
      _configKey = null; // il modulo riparte da quanto salvato
      await _setTask(updated, changed: true);
      _onMessage(AiText.saved);
    } on ApiException catch (e) {
      error = e.message ?? AiText.saveError;
    }
    saving = false;
    notifyListeners();
  }

  /// "Avvia ora" ([force]) o "Avvia {passo}" di un passo manuale.
  Future<void> dispatch({bool force = true}) async {
    dispatching = true;
    error = null;
    notifyListeners();
    try {
      final res = await _api.dispatchAi(taskId, force: force);
      if (res.fired) {
        _onMessage(AiText.dispatched);
      } else {
        _onMessage(
          _fill(AiText.notDispatched, {'reason': res.reason ?? '?'}),
          error: true,
        );
      }
      await _setTask(await _api.task(taskId), changed: true);
    } on ApiException catch (e) {
      error = e.message ?? AiText.dispatchError;
    }
    dispatching = false;
    notifyListeners();
  }

  /// Rilancia lo stesso passo, con la nota per questo avvio.
  Future<void> retry() async {
    unblocking = 'retry';
    error = null;
    notifyListeners();
    try {
      final trimmed = retryNote.trim();
      final res = await _api.retryAi(taskId, trimmed.isEmpty ? null : trimmed);
      if (res.fired) {
        _onMessage(AiText.retried);
        retryNote = '';
      } else {
        _onMessage(
          _fill(AiText.notRetried, {'reason': res.reason ?? '?'}),
          error: true,
        );
      }
      await _setTask(await _api.task(taskId), changed: true);
    } on ApiException catch (e) {
      error = e.message ?? AiText.retryError;
    }
    unblocking = null;
    notifyListeners();
  }

  /// Prendo io: il passo bloccato esce dalla gestione AI.
  Future<void> takeOver() async {
    unblocking = 'takeOver';
    error = null;
    notifyListeners();
    try {
      await _setTask(await _api.takeOverAi(taskId), changed: true);
      _onMessage(AiText.tookOver);
    } on ApiException catch (e) {
      error = e.message ?? AiText.takeOverError;
    }
    unblocking = null;
    notifyListeners();
  }

  /// Risposte alle domande del triage.
  Future<void> answer(List<AiAnswer> answers) =>
      _answer(answers, AiText.answersSent, AiText.answersError);

  /// Rilancia l'analisi senza risposte: valgono le consigliate.
  Future<void> relaunch() =>
      _answer(const [], AiText.relaunched, AiText.relaunchError);

  Future<void> _answer(
    List<AiAnswer> answers,
    String ok,
    String fallback,
  ) async {
    answering = true;
    error = null;
    notifyListeners();
    try {
      await _setTask(await _api.answerAi(taskId, answers), changed: true);
      _onMessage(ok);
    } on ApiException catch (e) {
      error = e.message ?? fallback;
    }
    answering = false;
    notifyListeners();
  }

  /// True se la routine "Sessione interattiva" e' configurata.
  Future<bool> interactiveConfigured() => _api.interactiveRoutineConfigured();

  /// Avvia una sessione Claude sul task; URL https://claude.ai/code/... o null.
  Future<String?> startSession(String projectId, String message) async =>
      claudeSessionHref(
        await _api.startClaudeSession(projectId, message.trim(), taskId),
      );
}
