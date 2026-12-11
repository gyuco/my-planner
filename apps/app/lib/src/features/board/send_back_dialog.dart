import 'package:material_ui/material_ui.dart';

/// Testing -> In progress: chiede cosa va sistemato (obbligatorio) e lo invia
/// con [send]. [send] restituisce l'errore da mostrare, null se riuscito.
Future<bool> showSendBackDialog(
  BuildContext context,
  Future<String?> Function(String message) send,
) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (_) => _SendBackDialog(send: send),
  );
  return ok ?? false;
}

class _SendBackDialog extends StatefulWidget {
  const _SendBackDialog({required this.send});

  final Future<String?> Function(String message) send;

  @override
  State<_SendBackDialog> createState() => _SendBackDialogState();
}

class _SendBackDialogState extends State<_SendBackDialog> {
  final _text = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    final error = await widget.send(_text.text.trim());
    if (!mounted) return;
    if (error == null) {
      Navigator.of(context).pop(true);
    } else {
      setState(() {
        _sending = false;
        _error = error;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final canSend = !_sending && _text.text.trim().isNotEmpty;
    return AlertDialog(
      title: const Text('Rimetti in In progress'),
      content: SizedBox(
        width: 480,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            TextField(
              key: const Key('send-back-message'),
              controller: _text,
              autofocus: true,
              minLines: 3,
              maxLines: 6,
              onChanged: (_) => setState(() {}),
              decoration: const InputDecoration(
                labelText: 'Cosa va sistemato?',
                hintText: 'Descrivi cosa non ha superato il test…',
                helperText:
                    'Il messaggio viene aggiunto al task come commento.',
                helperMaxLines: 2,
                border: OutlineInputBorder(),
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(
                _error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _sending ? null : () => Navigator.of(context).pop(false),
          child: const Text('Annulla'),
        ),
        FilledButton(
          onPressed: canSend ? _submit : null,
          child: Text(_sending ? 'Invio…' : 'Rimetti in corso'),
        ),
      ],
    );
  }
}
