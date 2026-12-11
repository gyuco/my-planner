import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/api_client.dart';
import '../../core/models/ai.dart';
import '../board/board_api.dart';
import 'ai_strings.dart';
import 'task_ai_controller.dart';

String _fill(String template, Map<String, Object> values) {
  var out = template;
  values.forEach((k, v) => out = out.replaceAll('{$k}', '$v'));
  return out;
}

String _dateTime(DateTime? date) {
  if (date == null) return '';
  final d = date.toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(d.day)}/${two(d.month)} ${two(d.hour)}:${two(d.minute)}';
}

Future<void> _open(String href) =>
    launchUrl(Uri.parse(href), mode: LaunchMode.externalApplication);

/// Gestione AI di un task (porting di `TaskAiSection` del web, vista admin).
class TaskAiPage extends StatefulWidget {
  const TaskAiPage({
    super.key,
    required this.api,
    required this.taskId,
    required this.projectId,
    this.onChanged,
    this.changes,
  });

  /// Task cambiati altrove (tempo reale): la pagina si ricarica.
  final Stream<String?>? changes;

  final BoardApi api;
  final String taskId;
  final String projectId;

  /// Il task e' cambiato: la board va ricaricata.
  final VoidCallback? onChanged;

  @override
  State<TaskAiPage> createState() => _TaskAiPageState();
}

class _TaskAiPageState extends State<TaskAiPage> {
  late final TaskAiController _c = TaskAiController(
    api: widget.api,
    taskId: widget.taskId,
    onMessage: _toast,
    onChanged: widget.onChanged,
  );
  StreamSubscription<String?>? _changes;
  late final _note = TextEditingController();
  late final _retryNote = TextEditingController();

  @override
  void initState() {
    super.initState();
    _c.addListener(_sync);
    _c.load();
    _changes = widget.changes?.listen((id) {
      if (id == null || id == widget.taskId) _c.load();
    });
  }

  /// Allinea i campi di testo quando il controller li riporta al salvato.
  void _sync() {
    if (_note.text != _c.note) _note.text = _c.note;
    if (_retryNote.text != _c.retryNote) _retryNote.text = _c.retryNote;
  }

  @override
  void dispose() {
    _changes?.cancel();
    _c.removeListener(_sync);
    _c.dispose();
    _note.dispose();
    _retryNote.dispose();
    super.dispose();
  }

  void _toast(String message, {bool error = false}) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? Theme.of(context).colorScheme.error : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text(AiText.title)),
      body: ListenableBuilder(
        listenable: _c,
        builder: (context, _) {
          if (_c.loading && _c.task == null) {
            return const Center(child: CircularProgressIndicator());
          }
          if (_c.task == null) {
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(_c.loadError ?? AiText.loadError),
                  TextButton(onPressed: _c.load, child: const Text('Riprova')),
                ],
              ),
            );
          }
          return Align(
            alignment: Alignment.topCenter,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 760),
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: _content(context),
              ),
            ),
          );
        },
      ),
    );
  }

  List<Widget> _content(BuildContext context) {
    final theme = Theme.of(context);
    final c = _c;
    final ai = c.ai;
    final hint = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.outline,
    );
    final failure = c.failure;
    final pending = c.pending;
    final busy =
        c.saving || c.dispatching || c.unblocking != null || c.answering;

    final status = <Widget>[
      if (ai.enabled)
        Text(
          [
            if (failure == null && c.runningText == null) c.pendingText,
            if (ai.watcherName != null)
              _fill(AiText.watcher, {'name': ai.watcherName!}),
          ].join(' · '),
        ),
      if (ai.enabled && c.runningText != null) Text('🤖 ${c.runningText}'),
      if (ai.enabled && c.rejectsText != null)
        Text(c.rejectsText!, style: hint),
      if (c.failureText != null)
        Text(c.failureText!, style: TextStyle(color: theme.colorScheme.error)),
    ];

    return [
      Text(c.task!.title, style: theme.textTheme.titleLarge),
      const SizedBox(height: 8),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: const Text(AiText.enable),
        value: c.enabled,
        onChanged: busy ? null : c.setEnabled,
      ),
      if (c.enabled) ..._form(context, hint),
      if (status.isNotEmpty) ...[
        const Divider(height: 32),
        for (final w in status)
          Padding(padding: const EdgeInsets.only(bottom: 6), child: w),
      ],
      if (c.waiting != null) ..._waiting(context, hint),
      if (ai.enabled) _SessionLink(ai: ai, running: c.runningStep != null),
      _WorkInfo(ai: ai),
      if (ai.enabled &&
          failure == null &&
          c.waiting == null &&
          c.pendingManual &&
          pending != null) ...[
        const SizedBox(height: 8),
        Text(
          _fill(AiText.manualPending, {'step': aiStepLabel[pending]!}),
          style: hint,
        ),
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerLeft,
          child: FilledButton.icon(
            onPressed: c.dispatching ? null : () => c.dispatch(force: false),
            icon: const Icon(Icons.play_arrow),
            label: Text(
              c.dispatching
                  ? AiText.dispatching
                  : _fill(AiText.start, {'step': aiStepLabel[pending]!}),
            ),
          ),
        ),
      ],
      if (ai.enabled &&
          failure == null &&
          c.waiting == null &&
          !c.pendingManual) ...[
        const SizedBox(height: 8),
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton.icon(
            onPressed: c.dispatching ? null : c.dispatch,
            icon: const Icon(Icons.play_arrow),
            label: Text(c.dispatching ? AiText.dispatching : AiText.dispatch),
          ),
        ),
      ],
      if (failure != null) ..._unblock(context),
      if (!c.enabled && !ai.enabled) ...[
        const SizedBox(height: 8),
        Text(AiText.disabled, style: hint),
      ],
      if (c.error != null) ...[
        const SizedBox(height: 12),
        Text(c.error!, style: TextStyle(color: theme.colorScheme.error)),
      ],
      const SizedBox(height: 16),
      Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          FilledButton(
            onPressed: c.saving || c.unchanged ? null : c.save,
            child: Text(c.saving ? AiText.saving : AiText.save),
          ),
          OutlinedButton.icon(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => _ClaudeSessionDialog(
                controller: c,
                projectId: widget.projectId,
              ),
            ),
            icon: const Icon(Icons.terminal, size: 18),
            label: const Text(AiText.sessionForTask),
          ),
        ],
      ),
    ];
  }

  List<Widget> _form(BuildContext context, TextStyle? hint) {
    final theme = Theme.of(context);
    final c = _c;
    final choice = c.presetChoice;
    // Desktop: etichetta a sinistra e menu allineati; stretto: uno sotto l'altro.
    Widget modeRow(Widget label, Widget control) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: LayoutBuilder(
        builder: (context, box) => box.maxWidth >= 560
            ? Row(
                children: [
                  Expanded(child: label),
                  const SizedBox(width: 12),
                  SizedBox(width: 280, child: control),
                ],
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  label,
                  SizedBox(width: 280, child: control),
                ],
              ),
      ),
    );
    return [
      Text(AiText.modes, style: theme.textTheme.titleSmall),
      modeRow(
        const Text(AiText.preset),
        DropdownButton<String>(
          key: const Key('ai-preset'),
          isExpanded: true,
          value: choice,
          onChanged: (v) => v == null ? null : c.choosePreset(v),
          items: [
            if (c.useProjectPreset)
              DropdownMenuItem(
                value: 'project',
                child: _Ellipsis(aiPresetLabel['project']!),
              ),
            for (final p in aiPresets)
              DropdownMenuItem(value: p, child: _Ellipsis(aiPresetLabel[p]!)),
            if (choice == 'custom')
              DropdownMenuItem(
                value: 'custom',
                child: _Ellipsis(aiPresetLabel['custom']!),
              ),
          ],
        ),
      ),
      if (!c.useProjectPreset)
        for (final step in aiSteps)
          modeRow(
            Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: aiStepLabel[step],
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                  TextSpan(text: '  ${aiStepHint[step]}', style: hint),
                ],
              ),
            ),
            DropdownButton<String>(
              key: Key('ai-mode-$step'),
              isExpanded: true,
              value: c.pipeline[step],
              onChanged: (v) => v == null ? null : c.chooseMode(step, v),
              items: [
                for (final m in aiStepModes)
                  DropdownMenuItem(value: m, child: _Ellipsis(aiModeLabel[m]!)),
              ],
            ),
          ),
      Text(AiText.modesHint, style: hint),
      const SizedBox(height: 16),
      Text(AiText.notify, style: theme.textTheme.titleSmall),
      const SizedBox(height: 4),
      Wrap(
        spacing: 8,
        children: [
          for (final m in aiNotifyModes)
            ChoiceChip(
              label: Text(aiNotifyLabel[m]!),
              selected: c.notify == m,
              onSelected: (_) => c.setNotify(m),
            ),
        ],
      ),
      const SizedBox(height: 16),
      TextField(
        key: const Key('ai-note'),
        controller: _note,
        minLines: 3,
        maxLines: 8,
        maxLength: aiNoteMaxLength,
        onChanged: c.setNote,
        decoration: const InputDecoration(
          labelText: AiText.noteLabel,
          hintText: AiText.notePlaceholder,
          helperText: AiText.noteHint,
          helperMaxLines: 3,
          border: OutlineInputBorder(),
        ),
      ),
    ];
  }

  List<Widget> _waiting(BuildContext context, TextStyle? hint) {
    final c = _c;
    return [
      const SizedBox(height: 8),
      Text(c.waitingText!),
      const SizedBox(height: 8),
      Align(
        alignment: Alignment.centerLeft,
        child: OutlinedButton(
          onPressed: c.answering ? null : c.relaunch,
          child: const Text(AiText.relaunch),
        ),
      ),
      if (c.questions != null)
        _QuestionForm(
          key: ValueKey(c.questions!.commentId),
          set: c.questions!,
          sending: c.answering,
          onSend: c.answer,
        ),
    ];
  }

  List<Widget> _unblock(BuildContext context) {
    final c = _c;
    return [
      const SizedBox(height: 12),
      TextField(
        key: const Key('ai-retry-note'),
        controller: _retryNote,
        minLines: 2,
        maxLines: 5,
        maxLength: aiNoteMaxLength,
        onChanged: c.setRetryNote,
        decoration: const InputDecoration(
          labelText: AiText.retryNoteLabel,
          hintText: AiText.retryNotePlaceholder,
          border: OutlineInputBorder(),
        ),
      ),
      Wrap(
        spacing: 8,
        children: [
          FilledButton(
            onPressed: c.unblocking != null ? null : c.retry,
            child: Text(
              c.unblocking == 'retry' ? AiText.retrying : AiText.retry,
            ),
          ),
          OutlinedButton(
            onPressed: c.unblocking != null ? null : c.takeOver,
            child: const Text(AiText.takeOver),
          ),
        ],
      ),
    ];
  }
}

/// Link alla sessione Claude dell'ultimo avvio (come `AiSessionLink`).
class _SessionLink extends StatelessWidget {
  const _SessionLink({required this.ai, required this.running});

  final TaskAi ai;
  final bool running;

  @override
  Widget build(BuildContext context) {
    final last = ai.sessions.isEmpty ? null : ai.sessions.first;
    final href = claudeSessionHref(last?.sessionUrl);
    if (last == null || href == null) return const SizedBox.shrink();
    final meta = [
      aiSessionStepLabel[last.step] ?? last.step,
      _dateTime(last.firedAt),
    ].where((s) => s.isNotEmpty).join(' · ');
    return Wrap(
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 8,
      children: [
        TextButton.icon(
          onPressed: () => _open(href),
          icon: const Text('🤖'),
          label: const Text(AiText.openSession),
        ),
        Text(meta, style: Theme.of(context).textTheme.bodySmall),
        if (running)
          const Chip(
            label: Text(AiText.sessionRunning),
            visualDensity: VisualDensity.compact,
          ),
      ],
    );
  }
}

/// Branch, PR e storico delle sessioni (come `AiWorkInfo`).
class _WorkInfo extends StatelessWidget {
  const _WorkInfo({required this.ai});

  final TaskAi ai;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final pr = githubPrHref(ai.prUrl);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (ai.branch != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(
              children: [
                const SizedBox(width: 70, child: Text(AiText.branch)),
                Expanded(
                  child: SelectableText(
                    ai.branch!,
                    style: const TextStyle(fontFamily: 'monospace'),
                  ),
                ),
              ],
            ),
          ),
        if (ai.prUrl != null)
          Row(
            children: [
              const SizedBox(width: 70, child: Text(AiText.pr)),
              Expanded(
                child: pr == null
                    ? SelectableText(ai.prUrl!)
                    : Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton(
                          onPressed: () => _open(pr),
                          child: Text(
                            pr.replaceFirst('https://github.com/', ''),
                          ),
                        ),
                      ),
              ),
            ],
          ),
        if (ai.sessions.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(AiText.sessions, style: theme.textTheme.titleSmall),
          for (final s in ai.sessions)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Wrap(
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: 8,
                children: [
                  Text(
                    aiSessionStepLabel[s.step] ?? s.step,
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                  Text(_dateTime(s.firedAt), style: theme.textTheme.bodySmall),
                  Text(aiOutcomeLabel[s.outcome ?? 'open'] ?? s.outcome!),
                  if (claudeSessionHref(s.sessionUrl) case final href?)
                    TextButton(
                      onPressed: () => _open(href),
                      child: const Text(AiText.sessionOpen),
                    ),
                ],
              ),
            ),
        ],
      ],
    );
  }
}

/// Modulo delle domande del triage (come `AiQuestionForm` del web).
class _QuestionForm extends StatefulWidget {
  const _QuestionForm({
    super.key,
    required this.set,
    required this.sending,
    required this.onSend,
  });

  final AiQuestionSet set;
  final bool sending;
  final Future<void> Function(List<AiAnswer>) onSend;

  @override
  State<_QuestionForm> createState() => _QuestionFormState();
}

class _QuestionFormState extends State<_QuestionForm> {
  late final Map<String, String> _choices = defaultChoices(widget.set);
  final Map<String, String> _free = {};
  String? _error;

  void _submit() {
    try {
      final answers = buildAnswers(widget.set, _choices, _free);
      setState(() => _error = null);
      widget.onSend(answers);
    } on AnswerError catch (e) {
      setState(() => _error = e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final hint = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.outline,
    );
    final set = widget.set;
    return Card(
      margin: const EdgeInsets.only(top: 12),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _fill(AiText.questionsTitle, {
                'round': set.round,
                'max': aiAskMaxRounds,
              }),
              style: theme.textTheme.titleSmall,
            ),
            if (set.summary.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(set.summary),
              ),
            for (final (i, q) in set.questions.indexed) ...[
              const SizedBox(height: 12),
              Text(
                '${i + 1}. ${q.text}',
                style: const TextStyle(fontWeight: FontWeight.bold),
              ),
              if (q.context.isNotEmpty) Text(q.context, style: hint),
              RadioGroup<String>(
                groupValue: _choices[q.id],
                onChanged: (v) {
                  if (v != null) setState(() => _choices[q.id] = v);
                },
                child: Column(
                  children: [
                    for (final o in q.options)
                      RadioListTile<String>(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        value: o.id,
                        title: Text('${o.id}. ${o.label}'),
                        subtitle: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (o.consequence.isNotEmpty) Text(o.consequence),
                            if (o.id == q.recommended)
                              Text(
                                '⭐ ${AiText.recommended}: ${q.recommendationReason}',
                                style: TextStyle(
                                  color: theme.colorScheme.primary,
                                ),
                              ),
                          ],
                        ),
                      ),
                    if (q.allowFreeText)
                      const RadioListTile<String>(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        value: otherChoice,
                        title: Text(AiText.other),
                      ),
                  ],
                ),
              ),
              if (_choices[q.id] == otherChoice)
                TextField(
                  maxLength: 2000,
                  decoration: const InputDecoration(
                    hintText: AiText.otherPlaceholder,
                  ),
                  onChanged: (v) => setState(() {
                    _free[q.id] = v;
                    _error = null;
                  }),
                ),
            ],
            const SizedBox(height: 8),
            Text(AiText.questionsHint, style: hint),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  _error!,
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton(
                  onPressed: widget.sending ? null : _submit,
                  child: Text(
                    widget.sending ? AiText.sending : AiText.submitAnswers,
                  ),
                ),
                OutlinedButton(
                  onPressed: widget.sending
                      ? null
                      : () => widget.onSend([
                          for (final q in set.questions)
                            AiAnswer(q.id, q.recommended),
                        ]),
                  child: const Text(AiText.acceptAll),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Sessione Claude interattiva sul task (come `ClaudeSessionModal`).
class _ClaudeSessionDialog extends StatefulWidget {
  const _ClaudeSessionDialog({
    required this.controller,
    required this.projectId,
  });

  final TaskAiController controller;
  final String projectId;

  @override
  State<_ClaudeSessionDialog> createState() => _ClaudeSessionDialogState();
}

class _ClaudeSessionDialogState extends State<_ClaudeSessionDialog> {
  late final Future<bool> _configured = widget.controller
      .interactiveConfigured();
  final _message = TextEditingController();
  bool _busy = false;
  bool _started = false;
  String? _href;
  String? _error;

  @override
  void dispose() {
    _message.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final href = await widget.controller.startSession(
        widget.projectId,
        _message.text,
      );
      setState(() {
        _started = true;
        _href = href;
      });
    } on ApiException catch (e) {
      setState(() => _error = e.message ?? AiText.sessionError);
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return AlertDialog(
      title: const Text(AiText.sessionTitle),
      content: SizedBox(
        width: 480,
        child: FutureBuilder<bool>(
          future: _configured,
          builder: (context, snap) {
            if (!snap.hasData && !snap.hasError) {
              return const SizedBox(
                height: 60,
                child: Center(child: CircularProgressIndicator()),
              );
            }
            if (snap.data != true) {
              return const Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(AiText.sessionNotConfigured),
                  SizedBox(height: 4),
                  Text(AiText.sessionConfigure),
                ],
              );
            }
            if (_started) {
              return Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(AiText.sessionStarted),
                  if (_href != null)
                    TextButton(
                      onPressed: () => _open(_href!),
                      child: const Text(AiText.sessionOpenLink),
                    )
                  else
                    const Text(AiText.sessionNoUrl),
                ],
              );
            }
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                TextField(
                  controller: _message,
                  autofocus: true,
                  minLines: 3,
                  maxLines: 6,
                  onChanged: (_) => setState(() {}),
                  decoration: const InputDecoration(
                    labelText: AiText.sessionLabel,
                    hintText: AiText.sessionPlaceholder,
                    helperText: AiText.sessionHint,
                    helperMaxLines: 3,
                    border: OutlineInputBorder(),
                  ),
                ),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      _error!,
                      style: TextStyle(color: theme.colorScheme.error),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(),
          child: const Text('Chiudi'),
        ),
        FutureBuilder<bool>(
          future: _configured,
          builder: (context, snap) => snap.data == true && !_started
              ? FilledButton(
                  onPressed: _busy || _message.text.trim().isEmpty
                      ? null
                      : _start,
                  child: Text(
                    _busy ? AiText.dispatching : AiText.sessionSubmit,
                  ),
                )
              : const SizedBox.shrink(),
        ),
      ],
    );
  }
}

class _Ellipsis extends StatelessWidget {
  const _Ellipsis(this.text);
  final String text;

  @override
  Widget build(BuildContext context) =>
      Text(text, overflow: TextOverflow.ellipsis);
}
