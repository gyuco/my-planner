import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:my_planner_app/src/features/realtime/realtime_board.dart';

/// Socket finto: il test decide quando si apre, cosa riceve e quando cade.
class FakeSocket implements RealtimeSocket {
  FakeSocket(this.url, this.protocols);

  final Uri url;
  final List<String> protocols;
  final incoming = StreamController<Object?>();
  final sent = <String>[];
  bool closed = false;

  @override
  Stream<Object?> get stream => incoming.stream;

  @override
  void send(String message) => sent.add(message);

  @override
  Future<void> close() async {
    closed = true;
    await incoming.close();
  }

  void push(Map<String, Object?> msg) => incoming.add(jsonEncode(msg));
  void drop() => incoming.close();
}

Map<String, Object?> changed(String projectId, [String? taskId]) => {
  'type': 'board.changed',
  'projectId': projectId,
  'taskId': taskId,
  'event': 'task.status_changed',
  'actorType': 'agent',
};

void main() {
  late List<FakeSocket> sockets;
  late List<Set<String?>> changes;
  late bool refuse;
  String? token;

  RealtimeBoard make({String base = 'https://planner.example.com/api'}) =>
      RealtimeBoard(
        baseUrl: base,
        token: () => token,
        onChange: changes.add,
        connect: (url, protocols) async {
          if (refuse) throw Exception('426');
          final s = FakeSocket(url, protocols);
          sockets.add(s);
          return s;
        },
      );

  setUp(() {
    sockets = [];
    changes = [];
    refuse = false;
    token = 'jwt.abc';
  });

  test('un WebSocket per progetto, token come sottoprotocollo', () {
    fakeAsync((async) {
      final rt = make();
      rt.watch(['p1', 'p2']);
      async.flushMicrotasks();

      expect(sockets.map((s) => s.url.toString()), [
        'wss://planner.example.com/api/realtime/projects/p1',
        'wss://planner.example.com/api/realtime/projects/p2',
      ]);
      expect(sockets.first.protocols, ['my-planner.v1', 'jwt.abc']);
      rt.dispose();
    });
  });

  test('http -> ws per il server locale', () {
    fakeAsync((async) {
      final rt = make(base: 'http://localhost:3000/');
      rt.watch(['p 1']);
      async.flushMicrotasks();
      expect(
        sockets.single.url.toString(),
        'ws://localhost:3000/realtime/projects/p%201',
      );
      rt.dispose();
    });
  });

  test(
    'avvisi ravvicinati: una sola ricarica dopo 300 ms con i task coinvolti',
    () {
      fakeAsync((async) {
        final rt = make();
        rt.watch(['p1', 'p2']);
        async.flushMicrotasks();

        sockets[0].push(changed('p1', 't1'));
        async.elapse(const Duration(milliseconds: 100));
        sockets[1].push(changed('p2', 't2'));
        sockets[0].incoming.add('pong');
        sockets[0].incoming.add('{non json');
        sockets[0].push({'type': 'altro'});
        async.elapse(const Duration(milliseconds: 299));
        expect(changes, isEmpty);
        async.elapse(const Duration(milliseconds: 1));
        expect(changes, [
          {'t1', 't2'},
        ]);
        rt.dispose();
      });
    },
  );

  test('ping ogni 30 secondi', () {
    fakeAsync((async) {
      final rt = make();
      rt.watch(['p1']);
      async.flushMicrotasks();
      async.elapse(const Duration(seconds: 61));
      expect(sockets.single.sent, ['ping', 'ping']);
      rt.dispose();
    });
  });

  test(
    'caduta: riconnessione con attesa crescente e ricarica alla riconnessione',
    () {
      fakeAsync((async) {
        final rt = make();
        rt.watch(['p1']);
        async.flushMicrotasks();

        refuse = true;
        sockets.single.drop();
        async.flushMicrotasks();
        async.elapse(const Duration(seconds: 1)); // 1o tentativo: rifiutato
        async.elapse(const Duration(milliseconds: 1999));
        expect(sockets, hasLength(1));
        refuse = false;
        async.elapse(const Duration(milliseconds: 1)); // 2o tentativo dopo 2 s
        expect(sockets, hasLength(2));

        // Durante la caduta possono essersi persi avvisi: si ricarica tutto.
        async.elapse(const Duration(milliseconds: 300));
        expect(changes, [
          {null},
        ]);
        rt.dispose();
      });
    },
  );

  test('attesa massima 5 minuti', () {
    fakeAsync((async) {
      refuse = true;
      final rt = make();
      rt.watch(['p1']);
      async.elapse(const Duration(hours: 1));
      expect(rt.retryDelay('p1'), const Duration(minutes: 5));
      rt.dispose();
    });
  });

  test('wake: riprova subito i progetti non connessi', () {
    fakeAsync((async) {
      refuse = true;
      final rt = make();
      rt.watch(['p1']);
      async.elapse(const Duration(minutes: 10));
      refuse = false;

      rt.wake();
      async.flushMicrotasks();
      expect(sockets, hasLength(1));
      rt.dispose();
    });
  });

  test('watch cambia i progetti: chiude i vecchi, apre i nuovi', () {
    fakeAsync((async) {
      final rt = make();
      rt.watch(['p1', 'p2']);
      async.flushMicrotasks();
      rt.watch(['p2', 'p3']);
      async.flushMicrotasks();

      expect(sockets[0].closed, isTrue);
      expect(sockets[1].closed, isFalse);
      expect(sockets.map((s) => s.url.pathSegments.last), ['p1', 'p2', 'p3']);

      rt.dispose();
      async.flushMicrotasks();
      expect(sockets.every((s) => s.closed), isTrue);
      async.elapse(const Duration(minutes: 10));
      expect(sockets, hasLength(3)); // nessuna riconnessione dopo dispose
    });
  });

  test('senza token non si connette', () {
    fakeAsync((async) {
      token = null;
      final rt = make();
      rt.watch(['p1']);
      async.elapse(const Duration(minutes: 1));
      expect(sockets, isEmpty);
      rt.dispose();
    });
  });
}
