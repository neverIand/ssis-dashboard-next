"""P5.2 change-stream prototype: admission, frame table, slots and lifetime, without a database."""
import json
import socket
import time
import unittest
from unittest import mock

from werkzeug.test import EnvironBuilder

from dashboard import create_app, stream
from dashboard.changes import Limits
from dashboard.stream import (HEARTBEAT, RETRY, STALE_RETRY, Slots, changes_data, enable_stream, frame, frames,
                              validate_config)
from tests.test_detector import CONFIG, Clock, Fake, Running

GEN = '0123456789abcdef'
HEALTHY = {'healthy': True, 'run': 1}
SICK = {'healthy': False, 'run': 1}


def cur(n):
    return f'{GEN}:{n}'


class Script:
    """read_with_health returning scripted results; records each (after, timeout)."""

    def __init__(self, clock, results, advance=0.0):
        """`advance`: seconds each read takes, one number or a list per read."""
        self.clock, self.results, self.calls = clock, list(results), []
        self.advance = list(advance) if isinstance(advance, list) else [advance] * len(self.results)

    def read_with_health(self, after, timeout):
        self.calls.append((after, timeout))
        self.clock.now += self.advance.pop(0) if self.results else timeout
        if not self.results:
            return {'events': [], 'next': cur(99), 'resync': False, 'health': SICK}
        return self.results.pop(0)


def result(events=(), n=1, resync=False, health=HEALTHY):
    return {'events': list(events), 'next': cur(n), 'resync': resync, 'health': health}


def changed(i):
    return {'kind': 'changed', 'execution_id': str(i), 'status': 7, 'ended_at': None}


def run(script, header=None, *, lifetime=100, heartbeat=10, names_ids=False):
    return list(frames(script, header, deadline=script.clock.now + lifetime, heartbeat=heartbeat,
                       names_ids=names_ids, clock=script.clock))


def parse(data):
    fields = {}
    for line in data.decode('utf-8').rstrip('\n').split('\n'):
        name, _, value = line.partition(':')
        fields[name] = value[1:] if value.startswith(' ') else value
    return fields


class FrameTableTests(unittest.TestCase):
    def test_frames_are_dispatchable_utf8_with_data_and_a_final_blank_line(self):
        self.assertEqual(frame('stale', {'reason': 'detector'}, cursor=''),
                         b'event: stale\nid:\ndata: {"reason":"detector"}\n\n')
        self.assertEqual(frame('changes', {'ids': []}, cursor=cur(3)),
                         b'event: changes\nid: 0123456789abcdef:3\ndata: {"ids":[]}\n\n')
        self.assertEqual((HEARTBEAT, RETRY, STALE_RETRY), (b':\n\n', b'retry: 1000\n\n', b'retry: 30000\n\n'))

    def test_an_unhealthy_detector_sends_stale_with_an_empty_id_and_ends(self):
        clock = Clock()
        script = Script(clock, [result(health=SICK)])
        out = run(script, cur(4))
        # The first probe backoff comes first, so a page that keeps the source open does not reconnect every second.
        self.assertEqual(out, [('stale', b'retry: 30000\n\nevent: stale\nid:\ndata: {"reason":"detector"}\n\n')])

    def test_opening_without_a_usable_cursor_resyncs_and_reads_at_once(self):
        for header, reason in ((None, 'subscribe'), ('garbage', 'subscribe'), (GEN.upper() + ':1', 'subscribe'),
                               (cur(7), 'cursor')):
            with self.subTest(header=header):
                script = Script(Clock(), [result(n=5, resync=True)])
                first = run(script, header)[0]
                self.assertEqual(parse(first[1]), {'event': 'resync', 'id': cur(5), 'data': json.dumps({'reason': reason}).replace(' ', '')})
                self.assertEqual(script.calls[0], (header if reason == 'cursor' else None, 0.0))

    def test_a_valid_cursor_with_nothing_new_opens_with_an_empty_acknowledgement(self):
        script = Script(Clock(), [result(n=4)])
        first = run(script, cur(4))[0]
        self.assertEqual(parse(first[1]), {'event': 'changes', 'id': cur(4), 'data': '{"ids":[]}'})

    def test_batches_are_anonymous_unless_names_are_allowed_and_safe(self):
        self.assertEqual(changes_data([changed(3), changed(2), changed(3)], False), {'ids': None})
        self.assertEqual(changes_data([changed(10), changed(9), changed(10)], True), {'ids': ['9', '10']})
        removed = {'kind': 'removed', 'execution_id': '4'}
        self.assertEqual(changes_data([changed(3), removed], True), {'ids': None})
        self.assertEqual(changes_data([changed(i) for i in range(1, stream.MAX_NAMED_IDS + 2)], True), {'ids': None})
        script = Script(Clock(), [result(n=4), result([changed(5)], n=6)])
        out = run(script, cur(4), names_ids=True)
        self.assertEqual(parse(out[1][1]), {'event': 'changes', 'id': cur(6), 'data': '{"ids":["5"]}'})

    def test_resyncs_mid_stream_and_detector_resync_events_send_one_resync(self):
        trimmed = Script(Clock(), [result(n=4), result(n=9, resync=True)])
        self.assertEqual(parse(run(trimmed, cur(4))[1][1]),
                         {'event': 'resync', 'id': cur(9), 'data': '{"reason":"cursor"}'})
        detector = Script(Clock(), [result(n=4), result([changed(5), {'kind': 'resync', 'reason': 'active-limit'}], n=7)])
        self.assertEqual(parse(run(detector, cur(4))[1][1]),
                         {'event': 'resync', 'id': cur(7), 'data': '{"reason":"detector"}'})

    def test_each_read_continues_from_the_cursor_sent_and_waits_for_the_heartbeat_or_lifetime(self):
        clock = Clock()
        script = Script(clock, [result(n=4), result([changed(5)], n=6), result(n=6)], advance=2)
        out = run(script, cur(4), lifetime=30, heartbeat=10)
        self.assertEqual([after for after, _ in script.calls[:3]], [cur(4), cur(4), cur(6)])
        self.assertEqual([timeout for _, timeout in script.calls[:3]], [0.0, 10.0, 10.0])
        self.assertEqual([parse(d).get('event') for _, d in out[:2]], ['changes', 'changes'])

    def test_an_empty_read_sends_a_heartbeat_only_when_due_and_the_lifetime_ends_with_retry(self):
        clock = Clock()
        script = Script(clock, [result(n=4)] + [result(n=4) for _ in range(20)], advance=5)
        out = run(script, cur(4), lifetime=30, heartbeat=10)
        self.assertEqual(out[0][0], None)
        self.assertEqual([d for _, d in out[1:-1]], [HEARTBEAT, HEARTBEAT])
        self.assertEqual(out[-1], ('lifetime', RETRY))

    def test_a_read_that_crosses_the_deadline_after_the_opening_frame_sends_retry_instead(self):
        clock = Clock()
        script = Script(clock, [result(n=4), result([changed(5)], n=6)], advance=[0, 50])
        out = run(script, cur(4), lifetime=30, heartbeat=10)
        self.assertEqual(parse(out[0][1])['data'], '{"ids":[]}', 'the opening frame went out first')
        self.assertEqual(out[1:], [('lifetime', RETRY)])

    def test_the_deadline_is_checked_after_the_frame_is_built(self):
        # Codex P5.2 prototype round 1: a read returning at 9.9 s whose encoding ends past 10 s.
        clock = Clock()
        script = Script(clock, [result(n=4), result([changed(5)], n=6)], advance=[0, 9.9])
        encode = stream.changes_data

        def slow(events, names_ids):
            clock.now += 0.2
            return encode(events, names_ids)
        with mock.patch.object(stream, 'changes_data', slow):
            out = run(script, cur(4), lifetime=10, heartbeat=10)
        self.assertEqual(out[1:], [('lifetime', RETRY)])

    def test_a_reader_that_has_gone_ends_a_waiting_stream_without_writing_and_waits_are_sliced(self):
        # P5.3d: a leader handover closes a stream; its slot must not wait for the next heartbeat write.
        clock = Clock()
        states = iter(['open', 'open', 'gone'])
        script = Script(clock, [result(n=4)] + [result(n=4)] * 5, advance=[0, 1, 1, 1, 1, 1])
        out = list(frames(script, cur(4), deadline=clock.now + 100, heartbeat=10, names_ids=False, clock=clock,
                          reader_state=lambda: next(states)))
        self.assertEqual(parse(out[0][1])['data'], '{"ids":[]}', 'the opening frame is never held back')
        self.assertEqual(out[1:], [('reader_closed', None)])
        self.assertEqual([timeout for _, timeout in script.calls], [0.0, 1, 1], 'waits of at most a second')
        # Without the check (any host but the development server) a wait lasts until the heartbeat.
        script = Script(Clock(), [result(n=4), result(n=4)], advance=[0, 10])
        run(script, cur(4), lifetime=15, heartbeat=10)
        self.assertEqual(script.calls[1][1], 10)

    def test_an_end_of_file_is_answered_once_with_a_heartbeat_then_checked_again_soon(self):
        clock = Clock()
        states = iter(['eof', 'eof', 'gone'])        # a reader that closed: the heartbeat brought its reset
        script = Script(clock, [result(n=4)] + [result(n=4)] * 5, advance=[0, 0.1, 0.1])
        out = list(frames(script, cur(4), deadline=clock.now + 100, heartbeat=10, names_ids=False, clock=clock,
                          reader_state=lambda: next(states)))
        self.assertEqual(out[1:], [(None, HEARTBEAT), ('reader_closed', None)])
        self.assertEqual([timeout for _, timeout in script.calls], [0.0, stream.READER_PROBE_SECONDS])
        # A reader that only half-closed reads on: one heartbeat, then the stream goes on as before.
        clock = Clock()
        script = Script(clock, [result(n=4)] + [result(n=4)] * 30, advance=[0] + [1] * 30)
        out = list(frames(script, cur(4), deadline=clock.now + 25, heartbeat=10, names_ids=False, clock=clock,
                          reader_state=lambda: 'eof'))
        self.assertEqual([data for _, data in out[1:]], [HEARTBEAT, HEARTBEAT, HEARTBEAT, RETRY])
        self.assertEqual(out[-1][0], 'lifetime')

    def test_the_port_tells_a_quiet_reader_from_one_at_its_end_or_gone_without_consuming_or_waiting(self):
        import socket
        server, client = socket.socketpair()
        self.addCleanup(server.close)
        server.settimeout(3.0)
        port = stream._Port(server)
        began = time.monotonic()
        self.assertEqual(port.reader_state(), 'open')
        self.assertLess(time.monotonic() - began, 0.5, 'a quiet reader is not waited for')
        client.sendall(b'x')
        self.assertEqual(port.reader_state(), 'open', 'data waiting is not an end of file')
        self.assertEqual(server.recv(1), b'x', 'and nothing was consumed')
        client.shutdown(socket.SHUT_WR)
        self.assertEqual(port.reader_state(), 'eof')
        self.assertEqual(server.gettimeout(), 3.0, "the writer's timeout is restored")
        client.close()
        server.sendall(b':\n\n')                    # the heartbeat a closed reader answers with a reset
        end = time.monotonic() + 5
        while port.reader_state() != 'gone' and time.monotonic() < end:
            time.sleep(0.01)
        self.assertEqual(port.reader_state(), 'gone')
        server.close()
        self.assertEqual(port.reader_state(), 'gone', 'a closed socket counts as gone')

    def test_a_stream_ends_stale_when_the_detector_run_it_opened_under_has_ended(self):
        restarted = {'healthy': True, 'run': 2}
        script = Script(Clock(), [result(n=4), result(n=4, health=restarted)], advance=10)
        out = run(script, cur(4), lifetime=100, heartbeat=10)
        self.assertEqual([end for end, _ in out], [None, 'stale'])

    def test_a_real_detector_feeds_the_table(self):
        fake, clock = Fake({1: (2, None)}), Clock()
        d = Running(CONFIG, read_seed=fake.read_seed, read_poll=fake.read_poll, clock=clock,
                    limits=Limits(gap_seconds=30))
        self.assertEqual(parse(next(frames(d, None, deadline=clock.now + 100, heartbeat=10, names_ids=True, clock=clock))[1])['event'],
                         'stale', 'no poll yet')
        d.poll_once()
        d.poll_once()
        opening = next(frames(d, None, deadline=clock.now + 100, heartbeat=10, names_ids=True, clock=clock))[1]
        cursor = parse(opening)['id']
        fake.ops[1] = (7, None)
        d.poll_once()
        out = next(frames(d, cursor, deadline=clock.now + 100, heartbeat=10, names_ids=True, clock=clock))[1]
        self.assertEqual(parse(out)['data'], '{"ids":["1"]}', 'the replay is the opening frame for a valid cursor')


def stream_app(enable=True, **config):
    app = create_app({'LIVE_UPDATES_ENABLED': True, **config})
    fake = Fake({1: (2, None)})
    d = app.extensions['change_detector']
    d._read_seed, d._read_poll = fake.read_seed, fake.read_poll
    if enable:
        enable_stream(app)
    return app, d


def wsgi(app, method='GET', **headers):
    """Call the WSGI app directly: (status, headers, iterable), nothing iterated yet."""
    environ = EnvironBuilder(path='/api/v1/changes', method=method, headers=headers,
                             environ_base={'REMOTE_ADDR': '127.0.0.1'}).get_environ()
    captured = {}

    def start_response(status, response_headers, exc_info=None):
        captured.update(status=status, headers=dict(response_headers))
    iterable = app(environ, start_response)
    return captured, iterable


def closed_lines(logs):
    return [json.loads(line.split(':', 2)[2]) for line in logs.output if 'change_stream_closed' in line]


class EndpointTests(unittest.TestCase):
    def test_disabled_by_default_validated_and_absent_from_a_wsgi_host(self):
        self.assertEqual(create_app({}).test_client().get('/api/v1/changes').status_code, 404)
        app, _ = stream_app(enable=False)          # dashboard/wsgi.py never calls enable_stream()
        self.assertEqual(app.test_client().get('/api/v1/changes').status_code, 404)
        self.assertFalse(enable_stream(create_app({})), 'the flag is off')
        app, _ = stream_app()
        self.assertFalse(enable_stream(app), 'once per application')
        base = {'CHANGE_STREAM_NAMES_IDS': False,
                'CHANGE_STREAM_MAX_STREAMS': 4, 'CHANGE_STREAM_LIFETIME_SECONDS': 300, 'CHANGE_STREAM_HEARTBEAT_SECONDS': 15}
        validate_config(base)
        for bad in ({'CHANGE_STREAM_NAMES_IDS': 'no'},
                    {'CHANGE_STREAM_MAX_STREAMS': 0}, {'CHANGE_STREAM_MAX_STREAMS': 65},
                    {'CHANGE_STREAM_LIFETIME_SECONDS': 9}, {'CHANGE_STREAM_HEARTBEAT_SECONDS': 300},
                    {'CHANGE_STREAM_HEARTBEAT_SECONDS': 1.5}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_config({**base, **bad})

    def test_runserver_passes_the_streaming_handler_only_with_the_stream_enabled(self):
        import runserver
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                app = create_app({'LIVE_UPDATES_ENABLED': enabled})
                d = app.extensions.get('change_detector')
                if d is not None:
                    d._read_seed, d._read_poll = Fake().read_seed, Fake().read_poll
                calls = []
                listener = socket.socket()  # the reloader child serves the socket its watcher bound
                self.addCleanup(listener.close)
                listener.bind(('127.0.0.1', 0))
                listener.listen()
                detector = runserver.serve(app, env={'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': str(listener.fileno())},
                                           run=lambda *a, **k: calls.append(k), register_exit=lambda f: None)
                if detector is not None:
                    self.assertTrue(detector.stop(timeout=5))
                self.assertEqual(calls[0].get('request_handler'), stream.StreamingRequestHandler if enabled else None)

    def test_runserver_listens_on_loopback_port_5000_unless_the_environment_says_otherwise(self):
        import runserver
        app = create_app({})
        for env, address in (({}, ('127.0.0.1', 5000)), ({'SERVER_PORT': '5050'}, ('127.0.0.1', 5050)),
                             ({'SERVER_HOST': '127.0.0.1', 'SERVER_PORT': 'x'}, ('127.0.0.1', 5000))):
            with self.subTest(env=env):
                calls = []
                runserver.serve(app, env=env, run=lambda *a, **k: calls.append(a), register_exit=lambda f: None)
                self.assertEqual(calls[0], address)

    def test_runserver_refuses_a_non_loopback_address_before_anything_starts(self):
        # R-11 of the 12 December review: SERVER_HOST (from the environment, .env or .flaskenv) reached app.run
        # unchanged, so a wildcard or another interface exposed the unauthenticated development server.
        import runserver
        for host in ('0.0.0.0', '::', '', '192.0.2.1', '10.1.2.3', '::ffff:192.0.2.1'):
            with self.subTest(host=host), mock.patch.object(runserver, 'start_for_process') as start, \
                    mock.patch.object(runserver, 'enable_stream') as enable:
                calls = []
                with self.assertRaises(SystemExit) as raised:
                    runserver.serve(create_app({'LIVE_UPDATES_ENABLED': True}), env={'SERVER_HOST': host},
                                    run=lambda *a, **k: calls.append(a), register_exit=lambda f: None)
                self.assertIn('not a loopback address', str(raised.exception.code))
                self.assertEqual((calls, start.call_count, enable.call_count), ([], 0, 0))
        # A name passes only when every address it resolves to is loopback; the port is passed through.
        def resolver(*answers, error=None):
            def resolve(host, port, type):
                if error:
                    raise error
                return [(None, type, 0, '', (address, port) if '.' in address else (address, port, 0, scope))
                        for address, scope in (answer if isinstance(answer, tuple) else (answer, 0)
                                               for answer in answers)]
            return resolve
        # The numeric address checked is returned for binding: IPv4 first, as Werkzeug prefers, and a mapped
        # loopback as its IPv4 address; an IPv6-only name binds IPv6.
        for answers, error, bound in ((['127.0.0.1', '::1'], None, '127.0.0.1'), (['::1', '127.0.0.1'], None, '127.0.0.1'),
                                      (['127.8.9.10'], None, '127.8.9.10'), (['::1'], None, '::1'),
                                      (['::1%1'], None, '::1%1'), ([('::1', 1)], None, '::1%1'),
                                      (['::ffff:127.0.0.1'], None, '127.0.0.1'), ([('fe80::1', 3)], None, None),
                                      (['127.0.0.1', '192.0.2.1'], None, None), (['fe80::1%3'], None, None),
                                      (['::ffff:192.0.2.1'], None, None), ([], None, None),
                                      ([], OSError('no such name'), None), ([], UnicodeError('label'), None)):
            with self.subTest(answers=answers, error=error):
                if bound:
                    self.assertEqual(runserver.loopback_host('dev.test', 5050, resolver(*answers, error=error)), bound)
                else:
                    with self.assertRaises(SystemExit):
                        runserver.loopback_host('dev.test', 5050, resolver(*answers, error=error))

    def test_runserver_binds_the_address_it_checked_and_checks_an_inherited_socket(self):
        import runserver
        app = create_app({})
        # The name is resolved once, by the check; Werkzeug gets the numeric loopback, so a second lookup
        # that answered differently cannot move the listener.
        answers = iter([[(socket.AF_INET6, socket.SOCK_STREAM, 0, '', ('::1', 5050, 0, 0))],
                        [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('192.0.2.1', 5050))]])
        calls = []
        with mock.patch.object(runserver.socket, 'getaddrinfo', side_effect=lambda *a, **k: next(answers)) as lookup:
            runserver.serve(app, env={'SERVER_HOST': 'dev.test', 'SERVER_PORT': '5050'},
                            run=lambda *a, **k: calls.append(a), register_exit=lambda f: None)
        self.assertEqual((calls, lookup.call_count), ([('::1', 5050)], 1))
        # The server starts without reading the dotenv files again, even with FLASK_SKIP_DOTENV=0, which makes
        # app.run read them whatever its load_dotenv argument says: the launcher read them before the check.
        with mock.patch.dict('os.environ', {'FLASK_SKIP_DOTENV': '0'}), \
                mock.patch('flask.cli.load_dotenv') as reread, mock.patch.object(runserver, 'load_dotenv') as early, \
                mock.patch.object(runserver, 'run_simple') as run_simple, mock.patch.object(runserver, 'show_server_banner'):
            runserver.serve(app, env={'SERVER_PORT': '5050'}, register_exit=lambda f: None)
        self.assertEqual((reread.call_count, early.call_count), (0, 0))
        run_simple.assert_called_once_with('127.0.0.1', 5050, app, use_debugger=False, threaded=True, use_reloader=False)
        # With debug on, the debugger trusts the bound address and the checked SERVER_HOST name, as it trusted
        # the name when app.run bound it; Werkzeug's own localhost names stay trusted.
        with mock.patch.object(runserver, 'run_simple') as run_simple, mock.patch.object(runserver, 'show_server_banner'), \
                mock.patch.object(runserver, 'start_for_process', return_value=None), \
                mock.patch.dict('os.environ', {'FLASK_DEBUG': '1'}), \
                mock.patch.object(runserver.socket, 'getaddrinfo',
                                  return_value=[(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('127.0.0.1', 5050))]):
            runserver.serve(app, env={'SERVER_HOST': 'dash.test', 'SERVER_PORT': '5050', 'FLASK_DEBUG': '1'},
                            register_exit=lambda f: None)
        (host, port, debugged), options = run_simple.call_args
        self.assertEqual((host, port, options), ('127.0.0.1', 5050, {'use_debugger': False, 'threaded': True,
                                                                     'use_reloader': True}))
        self.assertIs(debugged.app, app)
        self.assertEqual(debugged.trusted_hosts, ['.localhost', '127.0.0.1', 'dash.test'])
        # The reloader's child trusts the name its watcher checked, not a SERVER_HOST a reload's .env added; with
        # no name handed over it trusts only the inherited address.
        listener = socket.socket()
        self.addCleanup(listener.close)
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        watcher = {'FLASK_DEBUG': '1'}
        with mock.patch.dict('os.environ', {'FLASK_DEBUG': '1'}), mock.patch.object(runserver, 'start_for_process'):
            runserver.serve(app, env=watcher, run=lambda *a, **k: None, register_exit=lambda f: None)
            self.assertEqual(watcher[runserver.CHECKED_HOST], '127.0.0.1', 'the implicit default is handed over too')
            for handed, trusted in (({runserver.CHECKED_HOST: '127.0.0.1'}, '127.0.0.1'), ({}, '127.0.0.1'),
                                    ({runserver.CHECKED_HOST: 'dash.test'}, 'dash.test')):
                with self.subTest(handed=handed):
                    calls = []
                    child = {'FLASK_DEBUG': '1', 'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': str(listener.fileno()),
                             'SERVER_HOST': 'added-by-dotenv.test', **handed}
                    runserver.serve(app, env=child, run=lambda *a, **k: calls.append(k), register_exit=lambda f: None)
                    self.assertEqual(calls[0]['alias'], trusted)
        # A call from the flask CLI starts nothing, as app.run would.
        with mock.patch.object(runserver, 'run_simple') as run_simple, \
                mock.patch.object(runserver, 'start_for_process') as start:
            self.assertIsNone(runserver.serve(app, env={'FLASK_RUN_FROM_CLI': 'true', 'SERVER_HOST': '0.0.0.0'},
                                              register_exit=lambda f: None))
        self.assertEqual((run_simple.call_count, start.call_count), (0, 0))
        # Werkzeug serves an inherited socket only when WERKZEUG_RUN_MAIN is 'true'; a stray descriptor otherwise
        # is ignored and the address is checked and bound, and a child without a usable descriptor stops.
        calls = []
        runserver.serve(app, env={'WERKZEUG_SERVER_FD': '-1'}, run=lambda *a, **k: calls.append(a),
                        register_exit=lambda f: None)
        self.assertEqual(calls, [('127.0.0.1', 5000)])
        # A socket that is bound but not listening cannot serve either.
        unlistened = socket.socket()
        self.addCleanup(unlistened.close)
        unlistened.bind(('127.0.0.1', 0))
        datagram = socket.socket(type=socket.SOCK_DGRAM)
        self.addCleanup(datagram.close)
        datagram.bind(('127.0.0.1', 0))
        for env in ({'WERKZEUG_RUN_MAIN': 'true'}, {'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': 'x'},
                    {'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': '-1'},
                    {'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': str(2**80)},
                    {'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': str(unlistened.fileno())},
                    {'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': str(datagram.fileno())}):
            with self.subTest(env=env), self.assertRaises(SystemExit):
                runserver.serve(app, env=env, run=lambda *a, **k: self.fail('served'), register_exit=lambda f: None)
        # The reloader's serving child checks the socket its watcher bound, without a lookup, and leaves it open.
        listener = socket.socket()
        self.addCleanup(listener.close)
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        calls = []
        with mock.patch.object(runserver.socket, 'getaddrinfo', side_effect=OSError('no lookup')) as lookup:
            runserver.serve(app, env={'SERVER_HOST': 'dev.test', 'WERKZEUG_RUN_MAIN': 'true',
                                      'WERKZEUG_SERVER_FD': str(listener.fileno())},
                            run=lambda *a, **k: calls.append(a), register_exit=lambda f: None)
        self.assertEqual((calls, lookup.call_count), ([('127.0.0.1', 5000)], 0))
        self.assertEqual(listener.getsockname()[0], '127.0.0.1', 'the inherited socket stays open')
        inherited = mock.Mock(family=socket.AF_INET, type=socket.SOCK_STREAM,
                              **{'getsockname.return_value': ('192.0.2.1', 5000), 'getsockopt.return_value': 1})
        with mock.patch.object(runserver.socket, 'socket', return_value=inherited), \
                mock.patch.object(runserver, 'start_for_process') as start, self.assertRaises(SystemExit) as raised:
            runserver.serve(app, env={'WERKZEUG_RUN_MAIN': 'true', 'WERKZEUG_SERVER_FD': '7'},
                            run=lambda *a, **k: self.fail('served'),
                            register_exit=lambda f: None)
        self.assertIn('192.0.2.1', str(raised.exception.code))
        self.assertEqual((start.call_count, inherited.detach.call_count), (0, 1))

    def test_meta_reports_the_stream_only_where_it_is_served(self):
        def flag(app):
            return app.test_client().get('/api/v1/meta').json['data']['capabilities']['change_stream']
        self.assertFalse(flag(create_app({})))
        self.assertFalse(flag(stream_app(enable=False)[0]), 'configured but not served, as under dashboard/wsgi.py')
        app, _ = stream_app()
        self.assertTrue(flag(app))
        self.assertEqual(app.test_client().head('/api/v1/changes').status_code, 200)

    def test_api_responses_carry_the_change_cursor_taken_before_their_view_runs(self):
        app, d = stream_app()
        d.poll_once()
        d.poll_once()
        before = d.cursor()
        self.assertRegex(before, r'^[0-9a-f]{16}:[1-9][0-9]*$')
        view = app.view_functions['api.metadata']

        def publishing():
            # An event published while the view reads: the response reflects only the position before it.
            d._publish([{'kind': 'resync', 'reason': 'start'}], state=d._state, polled=True)
            return view()
        app.view_functions['api.metadata'] = publishing
        client = app.test_client()
        response = client.get('/api/v1/meta')
        self.assertEqual(response.headers['X-Change-Cursor'], before)
        after = d.cursor()
        self.assertNotEqual(after, before)
        self.assertEqual(client.head('/api/v1/meta').headers['X-Change-Cursor'], after, 'HEAD has the same headers')
        self.assertNotIn('X-Change-Cursor', client.get('/api/v1/meta?unknown=1').headers, 'not on a problem')
        self.assertNotIn('X-Change-Cursor', client.head('/api/v1/changes').headers, 'the stream reads no cursor')
        with app.app_context():                 # requests that share one application context
            self.assertIn('X-Change-Cursor', client.get('/api/v1/meta').headers)
            self.assertNotIn('X-Change-Cursor', client.head('/api/v1/changes').headers)
        for other in (create_app({}), stream_app(enable=False)[0]):
            with self.subTest(app=other):
                self.assertNotIn('X-Change-Cursor', other.test_client().get('/api/v1/meta').headers)

    def test_admission_comes_first_for_every_method_and_head_and_options_take_no_slot(self):
        app, _ = stream_app()
        client = app.test_client()
        slots = app.extensions['change_stream']['slots']
        remote = {'REMOTE_ADDR': '192.0.2.8'}
        for method in ('GET', 'HEAD', 'OPTIONS'):
            with self.subTest(method=method):
                self.assertEqual(client.open('/api/v1/changes', method=method, environ_base=remote).status_code, 404)
                self.assertEqual(client.open('/api/v1/changes?cursor=1', method=method, environ_base=remote,
                                             headers={'Sec-Fetch-Site': 'cross-site'}).status_code, 404,
                                 'a remote peer is refused before the query and Fetch Metadata checks')
                for site in ('same-site', 'cross-site', 'none'):
                    self.assertEqual(client.open('/api/v1/changes', method=method,
                                                 headers={'Sec-Fetch-Site': site}).status_code, 403)
        self.assertEqual(client.get('/api/v1/changes?cursor=1').status_code, 400)
        head = client.head('/api/v1/changes', headers={'Sec-Fetch-Site': 'same-origin'})
        options = client.options('/api/v1/changes')
        self.assertEqual((head.status_code, head.mimetype, head.data), (200, 'text/event-stream', b''))
        self.assertEqual((options.status_code, slots.open, slots.released), (200, 0, 0))
        self.assertIn('GET', options.headers['Allow'])
        ipv6 = client.get('/api/v1/changes', environ_base={'REMOTE_ADDR': '::1'}, buffered=False)
        self.assertEqual(ipv6.status_code, 200)
        ipv6.close()

    def test_a_stopped_detector_opens_stale_and_the_response_headers_suit_a_stream(self):
        app, _ = stream_app()
        response = app.test_client().get('/api/v1/changes')
        self.assertEqual((response.status_code, response.mimetype, response.headers['Cache-Control'],
                          response.headers['X-Accel-Buffering']), (200, 'text/event-stream', 'no-store', 'no'))
        self.assertTrue(response.headers['X-Request-ID'])
        self.assertEqual(response.data, STALE_RETRY + frame('stale', {'reason': 'detector'}, cursor=''))

    def test_capacity_is_refused_before_any_frame(self):
        app, _ = stream_app(CHANGE_STREAM_MAX_STREAMS=1)
        client = app.test_client()
        held = client.get('/api/v1/changes', buffered=False)
        refused = client.get('/api/v1/changes')
        body = refused.get_json()
        self.assertEqual((refused.status_code, refused.mimetype, body['code'], refused.headers['Retry-After']),
                         (503, 'application/problem+json', 'stream_capacity', '5'))
        held.close()
        self.assertEqual(app.extensions['change_stream']['slots'].open, 0)

    def test_every_way_of_ending_returns_one_slot_and_logs_once(self):
        app, _ = stream_app(CHANGE_STREAM_MAX_STREAMS=1)
        slots = app.extensions['change_stream']['slots']
        with self.assertLogs(app.logger, 'INFO') as logs:
            _, iterable = wsgi(app)                   # closed without a single iteration
            iterable.close()
            self.assertEqual((slots.open, slots.released), (0, 1))
            _, iterable = wsgi(app)                   # a client gone after the first frame
            next(iter(iterable))
            iterable.close()
            self.assertEqual((slots.open, slots.released), (0, 2))
            _, iterable = wsgi(app)                   # stale, then the generator ends by itself
            self.assertIn(b'stale', b''.join(iterable))
            iterable.close()
            self.assertEqual((slots.open, slots.released), (0, 3))
        self.assertEqual([line['outcome'] for line in closed_lines(logs)], ['not_started', 'closed', 'stale'])

    def test_a_failing_opening_read_is_a_problem_response_and_a_later_failure_releases_once(self):
        app, d = stream_app(CHANGE_STREAM_NAMES_IDS=True)
        slots = app.extensions['change_stream']['slots']
        with mock.patch.object(type(d), 'read_with_health', side_effect=RuntimeError('boom')), \
                self.assertLogs(app.logger, 'INFO') as logs:
            captured, iterable = wsgi(app)
            body = b''.join(iterable)
            iterable.close()
        self.assertTrue(captured['status'].startswith('500'))
        self.assertEqual((captured['headers']['Content-Type'], captured['headers']['Cache-Control']),
                         ('application/problem+json', 'no-store'))
        self.assertEqual(json.loads(body)['request_id'], captured['headers']['X-Request-ID'])
        self.assertEqual((slots.open, slots.released, [line['outcome'] for line in closed_lines(logs)]),
                         (0, 1, ['error']))
        reads = iter([result(n=4)])

        def later(self, after, timeout):
            try:
                return next(reads)
            except StopIteration:
                raise RuntimeError('boom') from None
        with mock.patch.object(type(d), 'read_with_health', later), self.assertLogs(app.logger, 'INFO') as logs:
            _, iterable = wsgi(app, **{'Last-Event-ID': cur(4)})
            frames_seen = iter(iterable)
            next(frames_seen)
            with self.assertRaises(RuntimeError):
                next(frames_seen)
            iterable.close()
        self.assertEqual((slots.open, slots.released, [line['outcome'] for line in closed_lines(logs)]),
                         (0, 2, ['error']))

    def test_an_opening_frame_built_before_the_deadline_is_not_sent_after_it(self):
        # Codex P5.2 prototype round 2: the view builds the opening frame; the body may start later.
        app, d = stream_app(CHANGE_STREAM_LIFETIME_SECONDS=10, CHANGE_STREAM_HEARTBEAT_SECONDS=5)
        for name, opening in (('resync', result(n=4, resync=True)), ('stale', result(health=SICK))):
            with self.subTest(opening=name), \
                    mock.patch.object(type(d), 'read_with_health', lambda self, after, timeout: opening):
                _, iterable = wsgi(app)
                later = time.monotonic() + 10.001
                with mock.patch.object(stream.time, 'monotonic', lambda: later):
                    body = b''.join(iterable)
                iterable.close()
            self.assertEqual(body, RETRY, 'a stale frame would also clear the cursor after the deadline')
        self.assertEqual(app.extensions['change_stream']['slots'].open, 0)

    def test_the_wait_never_passes_the_shared_deadline(self):
        clock = Clock()
        script = Script(clock, [result(n=4), result(n=4)], advance=[0, 0])
        list(frames(script, cur(4), deadline=1.0, heartbeat=10, names_ids=False, clock=clock))
        self.assertEqual(script.calls[1], (cur(4), 1.0))

    def test_a_slot_can_wait_for_a_release(self):
        import threading
        slots = Slots(1)
        held = slots.acquire()
        began = time.monotonic()
        self.assertIsNone(slots.acquire(0.2), 'a full cap answers after the wait')
        self.assertGreaterEqual(time.monotonic() - began, 0.2)
        threading.Timer(0.2, held.release).start()
        began = time.monotonic()
        self.assertIsNotNone(slots.acquire(5))
        self.assertLess(time.monotonic() - began, 2, 'the release wakes the waiter')
        self.assertEqual(slots.open, 1)

    def test_the_slot_counter_and_each_slot_release_once(self):
        slots = Slots(2)
        a, b = slots.acquire(), slots.acquire()
        self.assertIsNone(slots.acquire())
        self.assertEqual((a.release(), a.release(), slots.open), (True, False, 1))
        self.assertIsNotNone(slots.acquire())
        self.assertEqual((b.release(), slots.released), (True, 2))

    def test_output_never_passes_the_cap_whichever_frame_ends_the_stream(self):
        app, d = stream_app(CHANGE_STREAM_NAMES_IDS=True)
        healthy = [{'events': [changed(i)], 'next': cur(i), 'resync': False, 'health': HEALTHY} for i in range(1, 50)]
        sizes = [len(frame('changes', {'ids': [str(i)]}, cursor=cur(i))) for i in (1, 2)]
        cap = sum(sizes) + stream._FINAL_RESERVE      # room for two frames and the longest final frame
        for name, reads in (('retry', healthy), ('stale', healthy[:2] + [result(health=SICK)])):
            with self.subTest(end=name):
                batches = iter(reads)
                with mock.patch.object(type(d), 'read_with_health', lambda self, after, timeout: next(batches)), \
                        mock.patch.object(stream, 'MAX_STREAM_BYTES', cap):
                    data = app.test_client().get('/api/v1/changes', headers={'Last-Event-ID': cur(0)}).data
                self.assertLessEqual(len(data), cap)
                self.assertEqual(data.count(b'event: changes'), 2)
                self.assertTrue(data.endswith(RETRY if name == 'retry' else b'{"reason":"detector"}\n\n'))
        self.assertEqual(app.extensions['change_stream']['slots'].open, 0)


class _Connection:
    """A socket stand-in for the request handler: records timeouts, options and close; recv() is scripted."""

    def __init__(self, recv=()):
        self.timeouts, self.options, self.closed, self._recv = [], [], False, list(recv)

    def settimeout(self, value):
        self.timeouts.append(value)

    def setsockopt(self, *args):
        self.options.append(args)

    def close(self):
        self.closed = True

    def recv(self, size):
        result = self._recv.pop(0)          # an unscripted recv() is a test failure (IndexError)
        if isinstance(result, BaseException):
            raise result
        return result


class _Inner:
    """The wrapped socket writer: each write takes `seconds` on the clock or raises."""

    def __init__(self, clock, steps):
        self.clock, self.steps, self.closed, self.calls = clock, list(steps), False, 0

    def write(self, data):
        self.calls += 1
        step = self.steps.pop(0)
        if isinstance(step, BaseException):
            raise step
        self.clock.now += step
        return len(data)

    def flush(self):
        pass

    def close(self):
        self.closed = True


class _Handler:
    progress_seconds = 30

    def __init__(self):
        self.stream_port, self.connection = stream._Port(), _Connection()


class _Attached:
    deferred = False
    reader_gone = False


class WritePathTests(unittest.TestCase):
    """The development-server write path (docs/API_CONTRACT.md, Change stream): StreamingRequestHandler, its writer and its reader."""

    def writer(self, steps, *, idle=0.0):
        clock = Clock()
        handler = _Handler()
        inner = _Inner(clock, steps)
        writer = stream._StreamWriter(handler, inner)
        with mock.patch.object(stream.time, 'monotonic', clock):
            handler.stream_port.attach(_Attached())
        clock.now += idle
        return clock, handler, writer, inner

    def test_each_write_gets_what_remains_of_the_deadline_since_the_last_completed_write(self):
        # Idle for a heartbeat interval, then a chunk whose first write takes 10 s and whose second blocks.
        clock, handler, writer, _ = self.writer([10.0, TimeoutError('timed out')], idle=15.0)
        with mock.patch.object(stream.time, 'monotonic', clock):
            writer.write(b'3\r\n')
            with self.assertRaises(TimeoutError):
                writer.write(b':\n\n')
        self.assertEqual(handler.connection.timeouts, [15.0, 30.0])
        self.assertEqual(handler.stream_port.progress, 25.0, 'a failed write is no progress')

    def test_a_spent_deadline_ends_the_stream_without_writing_and_only_a_written_terminal_chunk_counts(self):
        clock, handler, writer, inner = self.writer([], idle=30.0)
        with mock.patch.object(stream.time, 'monotonic', clock), self.assertRaises(TimeoutError):
            writer.write(b':\n\n')
        self.assertEqual((handler.connection.timeouts, inner.calls), ([], 0))
        clock, handler, writer, _ = self.writer([TimeoutError('timed out'), 0.0])
        with mock.patch.object(stream.time, 'monotonic', clock):
            with self.assertRaises(TimeoutError):
                writer.write(b'0\r\n\r\n')
            self.assertFalse(handler.stream_port.terminal_written)
            writer.write(b'0\r\n\r\n')
        self.assertTrue(handler.stream_port.terminal_written)

    def test_requests_without_a_stream_are_written_and_read_as_before(self):
        clock, handler = Clock(), _Handler()
        writer = stream._StreamWriter(handler, _Inner(clock, [1.0]))
        inner = mock.Mock(read=mock.Mock(return_value=b'body'), readline=mock.Mock(return_value=b'GET / HTTP/1.1\r\n'))
        reader = stream._StreamReader(handler, inner)
        writer.write(b'HTTP/1.1 200 OK\r\n')
        self.assertEqual((handler.connection.timeouts, reader.read(10), reader.readline(65537)),
                         ([], b'body', b'GET / HTTP/1.1\r\n'))
        handler.stream_port.attach(_Attached())
        self.assertEqual(reader.read(10_000_000), b'', "after a stream, Werkzeug's drain ends at once")
        self.assertEqual(inner.read.call_count, 1)

    def test_the_heartbeat_must_be_shorter_than_the_progress_deadline(self):
        base = {'CHANGE_STREAM_NAMES_IDS': False,
                'CHANGE_STREAM_MAX_STREAMS': 4, 'CHANGE_STREAM_LIFETIME_SECONDS': 300, 'CHANGE_STREAM_HEARTBEAT_SECONDS': 29}
        validate_config(base)
        with self.assertRaisesRegex(ValueError, 'HEARTBEAT'):
            validate_config({**base, 'CHANGE_STREAM_HEARTBEAT_SECONDS': stream.PROGRESS_SECONDS})

    def teardown(self, connection, *, terminal, ended_ago=0.0, generator_end=True):
        """Run the handler's finish() on stand-ins: (slots open before it, after it, connection, outcomes)."""
        app, _ = stream_app()
        slots = app.extensions['change_stream']['slots']
        handler = stream.StreamingRequestHandler.__new__(stream.StreamingRequestHandler)
        handler.connection, handler.close_wait_seconds = connection, 0.2
        handler.wfile, handler.rfile = _Inner(Clock(), []), _Inner(Clock(), [])
        handler.stream_port = stream._Port()
        with app.test_request_context('/api/v1/changes'):
            handler.stream_port.attach(stream._Stream(app, slots.acquire()))
        handler.stream_port.terminal_written = terminal
        with self.assertLogs(app.logger, level='INFO') as logs:
            if generator_end:
                handler.stream_port.stream.finish('lifetime')
                handler.stream_port.stream.ended -= ended_ago
            before = slots.open
            handler.finish()
        return before, slots.open, connection, [line['outcome'] for line in closed_lines(logs)]

    def test_a_stream_without_its_terminal_chunk_is_reset_at_once_and_its_slot_released(self):
        # Also a response that was never iterated and never closed: only the handler ends and releases it.
        before, after, connection, outcomes = self.teardown(_Connection(), terminal=False, generator_end=False)
        self.assertEqual((before, after, connection.closed, outcomes), (1, 0, True, ['handler']))
        self.assertEqual(connection.options[0][:2], (stream.socket.SOL_SOCKET, stream.socket.SO_LINGER))

    def test_a_complete_stream_holds_its_slot_through_the_close_wait_and_is_reset_in_every_case(self):
        for reader in (b'', TimeoutError('timed out'), ConnectionResetError()):
            with self.subTest(reader=reader):
                before, after, connection, outcomes = self.teardown(_Connection([reader]), terminal=True)
                self.assertEqual((before, after, connection.closed, outcomes), (1, 0, True, ['lifetime']))
                self.assertEqual(len(connection.options), 1, 'linger 0')

    def test_the_close_wait_never_passes_the_reclaim_deadline(self):
        # The stream ended 30 s ago (a terminal chunk that took the whole progress deadline): no wait at all.
        before, after, connection, _ = self.teardown(_Connection(), terminal=True, ended_ago=30.0)
        self.assertEqual((before, after, connection.closed, connection.timeouts), (1, 0, True, []))


class _Flood:
    """A detector stand-in: an opening resync, then one change on every read, at once."""

    def __init__(self):
        self.n = 0

    def read_with_health(self, after, timeout):
        self.n += 1
        return {'events': [] if after is None else [changed(1)], 'next': cur(self.n), 'resync': after is None,
                'health': HEALTHY}


class _Quiet:
    """A detector stand-in that opens with a resync, then has nothing new and waits out each timeout."""

    def read_with_health(self, after, timeout):
        time.sleep(timeout)
        return {'events': [], 'next': cur(1), 'resync': after is None, 'health': HEALTHY}


class LoopbackWritePathTests(unittest.TestCase):
    """StreamingRequestHandler on a real loopback server: a 1 s progress deadline (unless a test asks for another), a
    0.5 s close wait and 16 KiB socket buffers, so a reader that stops fills them quickly. Teardown is observed through
    shutdown_request()."""

    def serve(self, detector, *, close_wait=0.5, progress=1.0, **config):
        import socket
        import threading

        from werkzeug.serving import make_server

        class Handler(stream.StreamingRequestHandler):
            progress_seconds = progress
            close_wait_seconds = close_wait
            seen = []
            waiting = threading.Event()             # set when a handler enters its close wait

            def setup(self):
                super().setup()
                self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 16384)

            def _reader_closed(self, stream_):
                self.waiting.set()
                closed = super()._reader_closed(stream_)
                self.seen.append(closed)
                return closed

        app, _ = stream_app(**config)
        app.extensions['change_detector'] = detector
        server = make_server('127.0.0.1', 0, app, threaded=True, request_handler=Handler)
        done = []
        shutdown_request = server.shutdown_request

        def recorded(request):
            shutdown_request(request)
            done.append(time.monotonic())
        server.shutdown_request = recorded
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.server, self.done, self.seen, self.waiting = server, done, Handler.seen, Handler.waiting
        return app.extensions['change_stream']['slots']

    def reader(self):
        import socket
        sock = socket.socket()
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 16384)
        sock.connect(('127.0.0.1', self.server.server_port))
        self.addCleanup(sock.close)
        sock.sendall(b'GET /api/v1/changes HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')
        return sock

    def torn_down(self, count, seconds):
        end = time.monotonic() + seconds
        while len(self.done) < count and time.monotonic() < end:
            time.sleep(0.02)
        return len(self.done) >= count

    def read_to_end(self, sock):
        """Read to the terminal chunk, which ends the response for a browser, or to the connection's end."""
        sock.settimeout(5)
        data = b''
        while not data.endswith(b'\r\n0\r\n\r\n') and (chunk := sock.recv(1 << 20)):
            data += chunk
        return data

    def test_a_reader_that_stops_reading_is_reset_after_the_progress_deadline(self):
        slots = self.serve(_Flood())
        began = time.monotonic()
        with mock.patch.object(stream, 'MAX_STREAM_BYTES', 1 << 30):
            sock = self.reader()
            self.assertTrue(self.torn_down(1, 20), 'the blocked stream was never torn down')
        self.assertLess(self.done[0] - began, 10)
        self.assertEqual((slots.open, self.seen), (0, []), 'no close wait for a stream without its terminal chunk')
        with self.assertRaises(ConnectionResetError):
            self.read_to_end(sock)
            sock.recv(1)

    def test_a_complete_stream_waits_for_the_reader_to_close_and_resets_one_that_does_not(self):
        sick = Script(Clock(), [result(health=SICK)] * 2)
        slots = self.serve(sick)
        sock = self.reader()
        data = self.read_to_end(sock)
        self.assertTrue(data.endswith(b'retry: 30000\n\n'
                                      b'event: stale\nid:\ndata: {"reason":"detector"}\n\n\r\n0\r\n\r\n'), data[-120:])
        sock.close()                              # as EventSource does once the terminal chunk arrives
        self.assertTrue(self.torn_down(1, 5))
        self.assertEqual((self.seen, slots.open), ([True], 0))
        quiet = self.reader()                     # never read and never closed
        began = time.monotonic()
        self.assertTrue(self.torn_down(2, 5))
        self.assertGreaterEqual(self.done[1] - began, 0.4, 'the close wait came first')
        self.assertEqual((self.seen, slots.open), ([True, False], 0))
        with self.assertRaises(ConnectionResetError):
            self.read_to_end(quiet)               # Windows drops the unread bytes with the reset
            quiet.recv(1)                         # elsewhere they may still arrive first

    @mock.patch.object(stream, 'SLOT_WAIT_SECONDS', 0.3)
    def test_the_cap_counts_a_connection_in_its_close_wait(self):
        sick = Script(Clock(), [result(health=SICK)] * 3)
        slots = self.serve(sick, close_wait=2.0, CHANGE_STREAM_MAX_STREAMS=1)
        self.reader()                             # completes at once, then waits for a close that never comes
        self.assertTrue(self.waiting.wait(5), 'the first stream never reached its close wait')
        second = self.reader()
        self.assertIn(b' 503 ', self.read_to_end(second).split(b'\r\n', 1)[0] + b' ')
        self.assertTrue(self.torn_down(2, 5))
        self.assertEqual(slots.open, 0)

    def opened(self, sock):
        """Read the response head and the opening frame."""
        sock.settimeout(5)
        data = b''
        while b'\n\n' not in data:
            data += sock.recv(4096)
        return data

    def test_a_reader_that_closes_while_the_stream_waits_frees_its_slot_without_a_terminal_chunk(self):
        slots = self.serve(_Quiet(), progress=30, CHANGE_STREAM_HEARTBEAT_SECONDS=25)
        app = self.server.app
        with self.assertLogs(app.logger, 'INFO') as logs:
            sock = self.reader()
            self.assertIn(b'event: resync', self.opened(sock))
            self.assertEqual(slots.open, 1)
            closed = time.monotonic()
            sock.close()                          # as EventSource.close() does on a leader handover
            self.assertTrue(self.torn_down(1, 10), 'the stream was never torn down')
        self.assertLess(self.done[0] - closed, stream.READER_CHECK_SECONDS + 1, 'not held until the 25 s heartbeat')
        self.assertEqual((slots.open, self.seen), (0, []), 'no terminal chunk, so no close wait')
        # The end of file is answered with a heartbeat. Either the next check finds the reset ('reader_closed') or a
        # write of that heartbeat chunk already fails on it and the server drops the response ('closed').
        [outcome] = [line['outcome'] for line in closed_lines(logs)]
        self.assertIn(outcome, ('reader_closed', 'closed'))

    def test_a_reader_that_only_half_closes_keeps_its_stream_until_a_write_finds_it_gone(self):
        import socket
        slots = self.serve(_Quiet(), progress=30, CHANGE_STREAM_HEARTBEAT_SECONDS=4)
        sock = self.reader()
        self.opened(sock)
        sock.shutdown(socket.SHUT_WR)
        sock.settimeout(5)
        data = b''
        while b':\n\n' not in data:
            data += sock.recv(4096)               # its end of file is answered with a heartbeat at once
        time.sleep(stream.READER_CHECK_SECONDS * 2.5)
        self.assertEqual((slots.open, len(self.done)), (1, 0), 'and the stream goes on')
        # Its end of file was already answered, so a later close is found by the next heartbeat, as before P5.3d.
        sock.close()
        self.assertTrue(self.torn_down(1, 4 + stream.READER_CHECK_SECONDS + 2))
        self.assertEqual(slots.open, 0)

    def test_streams_opened_as_quickly_as_others_close_never_meet_the_cap(self):
        # Codex P5.3d round 1: five handovers within milliseconds against a cap of four.
        slots = self.serve(_Quiet(), progress=30, CHANGE_STREAM_HEARTBEAT_SECONDS=25, CHANGE_STREAM_MAX_STREAMS=4)
        statuses = []
        for _ in range(6):
            sock = self.reader()
            head = self.opened(sock)
            statuses.append(head.split(b' ', 2)[1])
            time.sleep(0.05)                      # the stream is waiting on the detector
            sock.close()
        self.assertEqual(statuses, [b'200'] * 6)
        self.assertTrue(self.torn_down(6, 10))
        self.assertEqual(slots.open, 0)

    def test_a_failing_opening_read_reaches_the_client_as_an_ordinary_problem_response(self):
        class Broken:
            def read_with_health(self, after, timeout):
                raise RuntimeError('opening read failed')
        slots = self.serve(Broken())
        sock = self.reader()
        sock.settimeout(5)
        data = b''
        while chunk := sock.recv(65536):
            data += chunk
        self.assertTrue(data.startswith(b'HTTP/1.1 500'), data[:60])
        self.assertIn(b'"code":"internal_error"', data)
        self.assertEqual((slots.open, self.seen), (0, []))

    def test_a_stream_dropped_before_its_first_write_still_ends_its_request_loop(self):
        slots = self.serve(_Flood())
        app = self.server.app
        inner = app.wsgi_app

        def failing(environ, start_response):
            inner(environ, start_response)        # the view attaches its stream, then the server fails
            raise TimeoutError('dropped before the first write')
        app.wsgi_app = failing
        sock = self.reader()                      # keeps its end open and sends nothing more
        self.assertTrue(self.torn_down(1, 5), 'the handler waited for another request with the slot held')
        self.assertEqual(slots.open, 0)
        sock.close()


if __name__ == '__main__':
    unittest.main()
