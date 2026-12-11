import 'dart:async';
import 'dart:convert';

import 'package:web_socket_channel/web_socket_channel.dart';

/// Connessione WebSocket minima: quella reale o una finta nei test.
abstract class RealtimeSocket {
  Stream<Object?> get stream;
  void send(String message);
  Future<void> close();
}

/// Apre il WebSocket (gia' pronto) o lancia un'eccezione.
typedef RealtimeConnector = Future<RealtimeSocket> Function(
  Uri url,
  List<String> protocols,
);

class _ChannelSocket implements RealtimeSocket {
  _ChannelSocket(this._channel);
  final WebSocketChannel _channel;

  @override
  Stream<Object?> get stream => _channel.stream;

  @override
  void send(String message) => _channel.sink.add(message);

  @override
  Future<void> close() => _channel.sink.close(1000);
}

/// Connettore reale (`web_socket_channel`).
Future<RealtimeSocket> connectRealtime(Uri url, List<String> protocols) async {
  final channel = WebSocketChannel.connect(url, protocols: protocols);
  await channel.ready;
  return _ChannelSocket(channel);
}

/// Board in tempo reale, come `apps/web/src/lib/realtime.ts`: un WebSocket per
/// progetto verso `/realtime/projects/:id` (API_CONTRACT.md §6quinquies).
/// Ogni avviso `board.changed` chiama [onChange] con i task coinvolti,
/// raggruppando gli avvisi ravvicinati; `null` = cambiamenti sconosciuti
/// (riconnessione dopo una caduta).
///
/// Il token viaggia come secondo sottoprotocollo, come nel web. Se il server
/// non offre il tempo reale (stack Node/Docker) la connessione fallisce e
/// viene ritentata con attesa crescente fino a 5 minuti.
class RealtimeBoard {
  RealtimeBoard({
    required String baseUrl,
    required this._token,
    required this.onChange,
    RealtimeConnector? connect,
  }) : _baseUrl = baseUrl.endsWith('/')
           ? baseUrl.substring(0, baseUrl.length - 1)
           : baseUrl,
       _connector = connect ?? connectRealtime;

  static const protocol = 'my-planner.v1';
  static const debounce = Duration(milliseconds: 300);
  static const pingEvery = Duration(seconds: 30);
  static const minRetry = Duration(seconds: 1);
  static const maxRetry = Duration(minutes: 5);

  final String _baseUrl;
  final String? Function() _token;
  final RealtimeConnector _connector;
  final void Function(Set<String?> taskIds) onChange;

  final _connections = <String, _Connection>{};
  final _pending = <String?>{};
  Timer? _debounce;

  Uri urlFor(String projectId) {
    final base = Uri.parse(_baseUrl);
    return base.replace(
      scheme: base.scheme == 'https' ? 'wss' : 'ws',
      path: '${base.path}/realtime/projects/${Uri.encodeComponent(projectId)}',
    );
  }

  /// Tiene aperti i WebSocket dei progetti dati e chiude gli altri.
  void watch(List<String> projectIds) {
    final wanted = projectIds.toSet();
    for (final id in _connections.keys.toList()) {
      if (!wanted.contains(id)) _connections.remove(id)!.dispose();
    }
    for (final id in wanted) {
      _connections.putIfAbsent(id, () => _Connection(this, id)..open());
    }
  }

  /// App di nuovo in primo piano o rete tornata: riprova subito.
  void wake() {
    for (final c in _connections.values) {
      c.wake();
    }
  }

  /// Prossima attesa prima di riconnettere il progetto (per i test).
  Duration? retryDelay(String projectId) => _connections[projectId]?.delay;

  void dispose() {
    _debounce?.cancel();
    for (final c in _connections.values) {
      c.dispose();
    }
    _connections.clear();
  }

  void _trigger(String? taskId) {
    _pending.add(taskId);
    _debounce?.cancel();
    _debounce = Timer(debounce, () {
      final ids = Set.of(_pending);
      _pending.clear();
      onChange(ids);
    });
  }
}

class _Connection {
  _Connection(this._board, this.projectId);

  final RealtimeBoard _board;
  final String projectId;

  RealtimeSocket? _socket;
  StreamSubscription<Object?>? _sub;
  Timer? _ping;
  Timer? _retry;
  Duration delay = RealtimeBoard.minRetry;
  bool _connecting = false;
  bool _wasOpen = false;
  bool _disposed = false;

  Future<void> open() async {
    final token = _board._token();
    if (_disposed || token == null || _connecting) return;
    _connecting = true;
    final RealtimeSocket socket;
    try {
      socket = await _board._connector(_board.urlFor(projectId), [
        RealtimeBoard.protocol,
        token,
      ]);
    } catch (_) {
      _connecting = false;
      _schedule();
      return;
    }
    _connecting = false;
    if (_disposed) {
      unawaited(socket.close());
      return;
    }
    _socket = socket;
    delay = RealtimeBoard.minRetry;
    // Durante la disconnessione possono essere andati persi degli avvisi.
    if (_wasOpen) _board._trigger(null);
    _wasOpen = true;
    _ping = Timer.periodic(RealtimeBoard.pingEvery, (_) => socket.send('ping'));
    _sub = socket.stream.listen(
      _onMessage,
      onDone: () => _onClosed(socket),
      onError: (Object _) => _onClosed(socket),
      cancelOnError: true,
    );
  }

  void _onMessage(Object? data) {
    if (data is! String || data == 'pong') return;
    try {
      final msg = jsonDecode(data);
      if (msg is Map && msg['type'] == 'board.changed') {
        _board._trigger(msg['taskId'] as String?);
      }
    } catch (_) {
      // Messaggio non riconosciuto: ignorato.
    }
  }

  void _onClosed(RealtimeSocket socket) {
    if (_socket != socket) return;
    _ping?.cancel();
    _socket = null;
    _schedule();
  }

  void _schedule() {
    if (_disposed) return;
    _retry?.cancel();
    _retry = Timer(delay, open);
    final next = delay * 2;
    delay = next > RealtimeBoard.maxRetry ? RealtimeBoard.maxRetry : next;
  }

  void wake() {
    if (_disposed || _socket != null || _connecting) return;
    delay = RealtimeBoard.minRetry;
    _retry?.cancel();
    open();
  }

  void dispose() {
    _disposed = true;
    _retry?.cancel();
    _ping?.cancel();
    _sub?.cancel();
    final socket = _socket;
    _socket = null;
    if (socket != null) unawaited(socket.close());
  }
}
