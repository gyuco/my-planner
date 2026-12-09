/// Gestione AI di un task: modelli e regole condivise con il web
/// (`packages/core`: AI_STEPS, AI_PRESET_PIPELINES, aiPendingStep, ...).
library;

import 'task.dart';

const aiSteps = ['triage', 'coder', 'reviewer'];
const aiStepModes = ['auto', 'manual', 'off'];
const aiNotifyModes = ['end', 'each', 'none'];
const aiPresets = [
  'full',
  'full_approval',
  'triage_only',
  'coder_only',
  'reviewer_only',
  'triage_review',
];

/// Rimandi del reviewer dopo i quali il percorso si ferma.
const aiMaxRejects = 3;

/// Lunghezza massima della nota per l'agente.
const aiNoteMaxLength = 4000;

/// Round di domande del triage ammessi.
const aiAskMaxRounds = 3;

/// Un passo preso in carico dura 60 minuti dall'ultimo rinnovo.
const aiRunTtl = Duration(minutes: 60);

/// Colonna da cui parte ciascun passo.
const aiStepStatus = {
  'triage': 'draft',
  'coder': 'todo',
  'reviewer': 'testing',
};

typedef AiPipeline = Map<String, String>;

const aiPipelineOff = {'triage': 'off', 'coder': 'off', 'reviewer': 'off'};

const aiPresetPipelines = <String, AiPipeline>{
  'full': {'triage': 'auto', 'coder': 'auto', 'reviewer': 'auto'},
  'full_approval': {'triage': 'auto', 'coder': 'manual', 'reviewer': 'auto'},
  'triage_only': {'triage': 'auto', 'coder': 'off', 'reviewer': 'off'},
  'coder_only': {'triage': 'off', 'coder': 'auto', 'reviewer': 'off'},
  'reviewer_only': {'triage': 'off', 'coder': 'off', 'reviewer': 'auto'},
  'triage_review': {'triage': 'auto', 'coder': 'off', 'reviewer': 'auto'},
};

/// Preset che corrisponde esattamente alla pipeline, null se personalizzata.
String? aiPresetOf(AiPipeline pipeline) {
  for (final preset in aiPresets) {
    if (aiSteps.every((s) => aiPresetPipelines[preset]![s] == pipeline[s])) {
      return preset;
    }
  }
  return null;
}

/// Passi attivi (non off), in ordine canonico.
List<String> aiPipelineSteps(AiPipeline pipeline) => [
  for (final s in aiSteps)
    if (pipeline[s] != 'off') s,
];

/// Pipeline dai passi (risposte senza pipeline): presenti `auto`, assenti `off`.
AiPipeline aiPipelineFromSteps(
  List<String> steps, [
  AiPipeline base = aiPipelineOff,
]) => {
  for (final s in aiSteps)
    s: steps.contains(s) ? (base[s] != 'off' ? base[s]! : 'auto') : 'off',
};

class AiRunning {
  const AiRunning(this.step, this.startedAt);
  final String step;
  final DateTime startedAt;
}

class AiFailure {
  const AiFailure(this.reason);
  final String reason;
}

class AiBlock {
  const AiBlock({
    this.step,
    required this.cause,
    required this.reason,
    this.sessionUrl,
  });
  final String? step;

  /// `ai_fail`, `lock_expired`, `max_rejects` o `no_repo`.
  final String cause;
  final String reason;
  final String? sessionUrl;
}

class AiSession {
  const AiSession({
    required this.step,
    this.sessionUrl,
    this.firedAt,
    this.outcome,
  });

  /// `triage`, `coder`, `reviewer` o `interactive`.
  final String step;
  final String? sessionUrl;
  final DateTime? firedAt;

  /// null = sessione aperta.
  final String? outcome;
}

class AiWaiting {
  const AiWaiting(this.commentId, this.round);
  final String commentId;
  final int round;
}

/// `Task.ai` (API_CONTRACT.md §4, gestione AI).
class TaskAi {
  const TaskAi({
    this.enabled = false,
    this.steps = const [],
    this.pipeline = aiPipelineOff,
    this.notify = 'end',
    this.watcherName,
    this.note,
    this.running,
    this.rejectCount = 0,
    this.failure,
    this.blocked,
    this.branch,
    this.prUrl,
    this.sessions = const [],
    this.waiting,
  });

  factory TaskAi.fromJson(Map<String, Object?> json) {
    final steps = (json['steps'] as List?)?.cast<String>() ?? const <String>[];
    final pipeline = json['pipeline'];
    final running = json['running'];
    final failure = json['failure'];
    final blocked = json['blocked'];
    final waiting = json['waiting'];
    return TaskAi(
      enabled: json['enabled'] == true,
      steps: steps,
      pipeline: pipeline is Map
          ? {for (final s in aiSteps) s: (pipeline[s] as String?) ?? 'off'}
          : aiPipelineFromSteps(steps),
      notify: json['notify'] as String? ?? 'end',
      watcherName: json['watcherName'] as String?,
      note: json['note'] as String?,
      running:
          running is Map && DateTime.tryParse('${running['startedAt']}') != null
          ? AiRunning(
              running['step'] as String,
              DateTime.parse(running['startedAt'] as String),
            )
          : null,
      rejectCount: (json['rejectCount'] as num?)?.toInt() ?? 0,
      failure: failure is Map
          ? AiFailure(failure['reason'] as String? ?? '')
          : null,
      blocked: blocked is Map
          ? AiBlock(
              step: blocked['step'] as String?,
              cause: blocked['cause'] as String? ?? 'ai_fail',
              reason: blocked['reason'] as String? ?? '',
              sessionUrl: blocked['sessionUrl'] as String?,
            )
          : null,
      branch: json['branch'] as String?,
      prUrl: json['prUrl'] as String?,
      sessions: [
        for (final s in (json['sessions'] as List?) ?? const [])
          if (s is Map)
            AiSession(
              step: s['step'] as String,
              sessionUrl: s['sessionUrl'] as String?,
              firedAt: DateTime.tryParse('${s['firedAt']}'),
              outcome: s['outcome'] as String?,
            ),
      ],
      waiting: waiting is Map
          ? AiWaiting(
              waiting['commentId'] as String,
              (waiting['round'] as num?)?.toInt() ?? 1,
            )
          : null,
    );
  }

  final bool enabled;
  final List<String> steps;
  final AiPipeline pipeline;
  final String notify;
  final String? watcherName;
  final String? note;
  final AiRunning? running;
  final int rejectCount;
  final AiFailure? failure;
  final AiBlock? blocked;
  final String? branch;
  final String? prUrl;

  /// Piu' recenti prima.
  final List<AiSession> sessions;
  final AiWaiting? waiting;
}

/// Passo in corso (preso in carico e non scaduto), se c'e'.
String? aiRunningStep(Task task, [DateTime? now]) => _running(task.ai, now);

String? _running(TaskAi ai, DateTime? now) {
  final running = ai.enabled ? ai.running : null;
  if (running == null) return null;
  final elapsed = (now ?? DateTime.now()).difference(running.startedAt);
  return elapsed < aiRunTtl ? running.step : null;
}

/// Passo in attesa: quello che parte dalla colonna in cui si trova il task.
String? aiPendingStep(Task task, [DateTime? now]) {
  final ai = task.ai;
  if (!ai.enabled || ai.failure != null || ai.waiting != null) return null;
  if (_running(ai, now) != null) return null;
  for (final s in ai.steps) {
    if (aiStepStatus[s] == task.status) return s;
  }
  return null;
}

/// URL della sessione Claude da rendere cliccabile: solo https://claude.ai/code/...
String? claudeSessionHref(String? url) {
  final value = url?.trim();
  if (value == null || value.isEmpty) return null;
  final normalized = value.replaceFirst(
    RegExp(r'/code/cse_'),
    '/code/session_',
  );
  final uri = Uri.tryParse(normalized);
  if (uri == null || uri.scheme != 'https' || uri.host != 'claude.ai') {
    return null;
  }
  if (uri.hasPort || uri.userInfo.isNotEmpty) return null;
  if (!RegExp(r'^/code/[^/]+').hasMatch(uri.path)) return null;
  return uri.toString();
}

final _githubPr = RegExp(r'^https://github\.com/[^/]+/[^/]+/pull/\d+$');

/// Link della PR solo se e' una pull request GitHub.
String? githubPrHref(String? url) =>
    url != null && _githubPr.hasMatch(url) ? url : null;

/// Stato suggerito per un padre in base alle sotto-task (null se non ne ha).
String? suggestParentStatus(Map<String, int> counts) {
  int c(String k) => counts[k] ?? 0;
  final custom = c('custom');
  final total =
      c('draft') +
      c('todo') +
      c('in_progress') +
      c('testing') +
      c('done') +
      custom;
  if (total == 0) return null;
  if (c('done') == total) return 'done';
  if (c('testing') + c('done') == total) return 'testing';
  if (c('in_progress') + c('testing') + c('done') + custom > 0) {
    return 'in_progress';
  }
  if (c('draft') == total) return 'draft';
  return 'todo';
}

// --- Domande del triage (ai_ask) ---------------------------------------------

class AiQuestionOption {
  const AiQuestionOption(this.id, this.label, this.consequence);
  final String id;
  final String label;
  final String consequence;
}

class AiQuestion {
  const AiQuestion({
    required this.id,
    required this.text,
    required this.context,
    required this.options,
    required this.recommended,
    required this.recommendationReason,
    required this.allowFreeText,
  });

  final String id;
  final String text;
  final String context;
  final List<AiQuestionOption> options;
  final String recommended;
  final String recommendationReason;
  final bool allowFreeText;
}

class AiQuestionSet {
  const AiQuestionSet({
    required this.commentId,
    required this.summary,
    required this.questions,
    required this.round,
  });

  /// Domande di un commento `ai_question`, null se assenti o non valide.
  static AiQuestionSet? fromComment(Map<String, Object?> comment) {
    final s = comment['kind'] == 'ai_question' ? comment['structured'] : null;
    if (s is! Map ||
        s['questions'] is! List ||
        (s['questions'] as List).isEmpty) {
      return null;
    }
    try {
      return AiQuestionSet(
        commentId: comment['id'] as String,
        summary: s['summary'] as String? ?? '',
        round: (s['round'] as num?)?.toInt() ?? 1,
        questions: [
          for (final q in (s['questions'] as List).cast<Map>())
            AiQuestion(
              id: q['id'] as String,
              text: q['text'] as String? ?? '',
              context: q['context'] as String? ?? '',
              options: [
                for (final o in (q['options'] as List).cast<Map>())
                  AiQuestionOption(
                    o['id'] as String,
                    o['label'] as String? ?? '',
                    o['consequence'] as String? ?? '',
                  ),
              ],
              recommended: q['recommended'] as String,
              recommendationReason: q['recommendationReason'] as String? ?? '',
              allowFreeText: q['allowFreeText'] != false,
            ),
        ],
      );
    } catch (_) {
      return null;
    }
  }

  final String commentId;
  final String summary;
  final List<AiQuestion> questions;
  final int round;
}

class AiAnswer {
  const AiAnswer(this.questionId, this.optionId, [this.freeText]);

  final String questionId;

  /// null = risposta libera ("Altro").
  final String? optionId;
  final String? freeText;

  Map<String, Object?> toJson() => {
    'questionId': questionId,
    'optionId': optionId,
    'freeText': ?freeText,
  };
}
