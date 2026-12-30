"""Change stream: GET /api/v1/changes as Server-Sent Events, notification-only (Phase 5, P5.3).

Development server only, loopback peers only, off by default (LIVE_UPDATES_ENABLED). A stream holds a
thread but never a database connection: it waits on the detector's condition and picks one frame per
read by the order that the contract states (docs/API_CONTRACT.md, Change stream).
StreamingRequestHandler, which runserver.py passes to app.run, owns an accepted stream's write path.
"""

import itertools
import json
import logging
import os
import re
import socket
import struct
import threading
import time

from flask import current_app, request
from werkzeug.exceptions import Forbidden, NotFound
from werkzeug.serving import WSGIRequestHandler

from dashboard.observability import log_event, request_id

_CURSOR = re.compile(r'[0-9a-f]{16}:[0-9]{1,18}')
_LOOPBACK = frozenset({'127.0.0.1', '::1'})
RETRY_MILLISECONDS = 1000
STALE_RETRY_MILLISECONDS = 30000   # the first probe backoff (budget 15), for a page that does not close the source
PROGRESS_SECONDS = 30               # budget 12: each write must complete within this of the last completed write
RECLAIM_SECONDS = 30                # budget 13: a stream's connection is gone within this of the stream ending
CLOSE_WAIT_SECONDS = 5              # after a complete stream, how long the reader has to close before the reset
READER_CHECK_SECONDS = 1            # how often a waiting stream checks whether its reader has gone (P5.3d)
READER_PROBE_SECONDS = 0.1          # the next check after a heartbeat sent to a reader at its end of file
SLOT_WAIT_SECONDS = 2               # how long a stream may wait for a slot that a departed reader is freeing
MAX_STREAM_BYTES = 256 * 1024   # end with a retry hint before this much output
MAX_NAMED_IDS = 100             # a larger batch asks for a refresh of everything shown
_SETTINGS = {  # name: (lowest, highest)
    'CHANGE_STREAM_MAX_STREAMS': (1, 64),
    'CHANGE_STREAM_LIFETIME_SECONDS': (10, 3600),
    'CHANGE_STREAM_HEARTBEAT_SECONDS': (1, PROGRESS_SECONDS - 1),   # an idle stream must write before its deadline
}


def validate_config(config):
    if type(config['CHANGE_STREAM_NAMES_IDS']) is not bool:
        raise ValueError('CHANGE_STREAM_NAMES_IDS must be a Boolean.')
    for name, (low, high) in _SETTINGS.items():
        value = config[name]
        if type(value) is not int or not low <= value <= high:
            raise ValueError(f'{name} must be an integer from {low} to {high}.')
    if config['CHANGE_STREAM_HEARTBEAT_SECONDS'] >= config['CHANGE_STREAM_LIFETIME_SECONDS']:
        raise ValueError('CHANGE_STREAM_HEARTBEAT_SECONDS must be shorter than the stream lifetime.')


class Slots:
    """Concurrent streams per process; each slot is released exactly once."""

    def __init__(self, limit):
        self.limit = limit
        self.open = 0
        self.released = 0
        self._free = threading.Condition()

    def acquire(self, wait=0.0):
        """A slot, or None when every slot stays taken for `wait` seconds (none by default)."""
        deadline = time.monotonic() + wait
        with self._free:
            while self.open >= self.limit:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None
                self._free.wait(remaining)
            self.open += 1
        return _Slot(self)

    def _release(self):
        with self._free:
            self.open -= 1
            self.released += 1
            self._free.notify()


class _Slot:
    def __init__(self, slots):
        self._slots = slots
        self._lock = threading.Lock()
        self._held = True

    def release(self):
        with self._lock:
            if not self._held:
                return False
            self._held = False
        self._slots._release()
        return True


def frame(event, data, *, cursor=None):
    """One dispatchable frame; cursor '' sends an empty id field, which clears the browser's cursor."""
    lines = [f'event: {event}']
    if cursor is not None:
        lines.append(f'id: {cursor}' if cursor else 'id:')
    lines.append('data: ' + json.dumps(data, separators=(',', ':')))
    return ('\n'.join(lines) + '\n\n').encode('utf-8')


HEARTBEAT = b':\n\n'
RETRY = f'retry: {RETRY_MILLISECONDS}\n\n'.encode('ascii')
STALE_RETRY = f'retry: {STALE_RETRY_MILLISECONDS}\n\n'.encode('ascii')


def changes_data(events, names_ids):
    """`ids` for a batch with events: named only when allowed, no event is `removed`, and the set is small."""
    if not names_ids or any(e['kind'] == 'removed' for e in events):
        return {'ids': None}
    ids = sorted({e['execution_id'] for e in events}, key=int)
    return {'ids': ids if len(ids) <= MAX_NAMED_IDS else None}


def frames(detector, header_cursor, *, deadline, heartbeat, names_ids, clock=time.monotonic, reader_state=None):
    """Yield (outcome, bytes) pairs in the contract's order until `deadline` (a `clock` time);
    outcome is None while the stream continues.

    With `reader_state` (the development server's check: 'open', 'eof' or 'gone'), waits last at most
    READER_CHECK_SECONDS, so a reader that has gone does not hold its slot until the next write. A reset or unusable
    connection ends the stream with ('reader_closed', None), which writes nothing. The first end of file is answered
    with a heartbeat, checked again after READER_PROBE_SECONDS: a reader that closed resets on it, and one that only
    half-closed reads on."""
    cursor = header_cursor if isinstance(header_cursor, str) and _CURSOR.fullmatch(header_cursor) else None
    last_write = clock()
    opening = True
    run = None   # the detector run this stream opened under; a stop and restart ends the stream
    probed = False
    check = READER_CHECK_SECONDS
    while True:
        now = clock()
        if now >= deadline:
            yield 'lifetime', RETRY
            return
        if not opening and reader_state is not None:
            state = reader_state()
            if state == 'gone':
                yield 'reader_closed', None
                return
            if state == 'eof' and not probed:
                probed = True
                yield None, HEARTBEAT
                last_write = clock()
                check = READER_PROBE_SECONDS
                continue
        timeout = 0.0 if opening else max(0.0, min(last_write + heartbeat, deadline) - now)
        if reader_state is not None:
            timeout, check = min(timeout, check), READER_CHECK_SECONDS
        result = detector.read_with_health(cursor, timeout)
        health = result['health']
        if run is None:
            run = health['run']
        if not health['healthy'] or health['run'] != run:
            data, end = STALE_RETRY + frame('stale', {'reason': 'detector'}, cursor=''), 'stale'
        else:
            end = None
            events = result['events']
            if result['resync'] or any(e['kind'] == 'resync' for e in events):
                if any(e['kind'] == 'resync' for e in events):
                    reason = 'detector'
                elif opening and cursor is None:
                    reason = 'subscribe'
                else:
                    reason = 'cursor'
                data = frame('resync', {'reason': reason}, cursor=result['next'])
            elif events:
                data = frame('changes', changes_data(events, names_ids), cursor=result['next'])
            elif opening:
                data = frame('changes', {'ids': []}, cursor=result['next'])
            elif clock() - last_write >= heartbeat:
                data = HEARTBEAT
            else:
                continue
        if clock() >= deadline:
            yield 'lifetime', RETRY        # nothing read here is lost: the browser's cursor has not moved
            return
        yield end, data
        if end is not None:
            return
        cursor = result['next']
        opening = False
        last_write = clock()


# Room kept for the longest frame that ends a stream, so the total never passes MAX_STREAM_BYTES.
_FINAL_RESERVE = max(len(RETRY), len(STALE_RETRY + frame('stale', {'reason': 'detector'}, cursor='')))


class _Stream:
    """One stream's slot and log line: finish() logs once, whichever path ends it, and releases the slot unless
    the development server's request handler holds it until its teardown (deferred), which then calls release()."""

    def __init__(self, app, slot):
        self.app, self.slot = app, slot
        self.request_id = request_id()
        self.began = time.monotonic()
        # One deadline for the frame source and the body, so no frame is sent after it.
        self.deadline = self.began + app.config['CHANGE_STREAM_LIFETIME_SECONDS']
        self.sent = self.count = 0
        self.ended = None           # monotonic time of the first finish()
        self.deferred = False
        self.reader_gone = False    # the development server then writes nothing more, not even the terminal chunk
        self._done = threading.Lock()
        self._finished = False

    def release(self):
        self.slot.release()         # acts once

    def finish(self, outcome):
        with self._done:
            if self._finished:
                return
            self._finished = True
            self.ended = time.monotonic()
        if not self.deferred:
            self.release()
        with self.app.app_context():
            log_event('change_stream_closed', level=logging.INFO, request_id=self.request_id, outcome=outcome,
                      frames=self.count, bytes=self.sent,
                      duration_ms=round((time.monotonic() - self.began) * 1000, 3))

    def body(self, first, rest):
        outcome = 'closed'
        try:
            for end, data in itertools.chain([first], rest):
                if data is None:                     # the reader has gone: nothing more is written
                    self.reader_gone = True
                    outcome = end
                    return
                if data is not RETRY and time.monotonic() >= self.deadline:
                    end, data = 'lifetime', RETRY    # e.g. the opening frame, built before the body started
                elif end is None and self.sent + len(data) + _FINAL_RESERVE > MAX_STREAM_BYTES:
                    end, data = 'output', RETRY
                self.sent += len(data)
                self.count += 1
                yield data
                if end is not None:
                    outcome = end
                    return
        except Exception:
            outcome = 'error'
            raise
        finally:
            self.finish(outcome)


def _admit():
    """Before Fetch Metadata and query checks, for every method on this route: loopback, same origin."""
    if request.routing_exception is not None or request.endpoint != 'api.changes':
        return
    if request.remote_addr not in _LOOPBACK:
        raise NotFound()
    if request.headers.get('Sec-Fetch-Site', 'same-origin') != 'same-origin':
        raise Forbidden()


def changes():
    app = current_app._get_current_object()
    if request.method == 'HEAD':
        return app.response_class(mimetype='text/event-stream')
    port = request.environ.get(_PORT)
    # On the development server a departed reader's slot comes back within about a second, so a stream opened just
    # after another closed (a leader handover) waits for it instead of getting 503.
    slot = app.extensions['change_stream']['slots'].acquire(SLOT_WAIT_SECONDS if port is not None else 0.0)
    if slot is None:
        from dashboard.api import problem_response
        refused = problem_response(503, capacity=True)
        refused.headers['Retry-After'] = '5'
        return refused
    stream = _Stream(app, slot)
    config = app.config
    rest = frames(app.extensions['change_detector'], request.headers.get('Last-Event-ID'),
                  deadline=stream.deadline,
                  heartbeat=config['CHANGE_STREAM_HEARTBEAT_SECONDS'], names_ids=config['CHANGE_STREAM_NAMES_IDS'],
                  reader_state=port.reader_state if port is not None else None)
    try:
        # The opening read happens here, so a failure is an ordinary Problem response with its headers.
        first = next(rest)
    except Exception:
        stream.finish('error')
        raise
    response = app.response_class(stream.body(first, rest), mimetype='text/event-stream')
    response.headers['X-Accel-Buffering'] = 'no'
    # A response that is never iterated still returns its slot and logs; finish() acts once.
    response.call_on_close(lambda: stream.finish('not_started'))
    # Only an accepted stream gets the development server's write path; an error above is an ordinary response.
    if port is not None:
        port.attach(stream)
    return response


_PORT = 'dashboard.change_stream_port'
_TERMINAL_CHUNK = b'0\r\n\r\n'   # Werkzeug ends every chunked response with it


class _Port:
    """Links the development server's request handler with the stream its request opened (if any)."""

    def __init__(self, connection=None):
        self.connection = connection
        self.stream = None
        self.progress = None            # monotonic time of the last completed write
        self.terminal_written = False

    def attach(self, stream):
        stream.deferred = True      # the handler holds the slot until its teardown, so the cap counts it
        self.stream, self.progress = stream, time.monotonic()

    def reader_state(self):
        """'open', 'eof' (the reader closed or half-closed its sending side) or 'gone' (reset or unusable), from a
        non-blocking peek that consumes nothing. The writer sets its own timeout before each write."""
        sock = self.connection
        try:
            timeout = sock.gettimeout()
            sock.settimeout(0)
            try:
                data = sock.recv(1, socket.MSG_PEEK)
            finally:
                sock.settimeout(timeout)
        except BlockingIOError:
            return 'open'       # nothing to read, as for any EventSource after its request
        except OSError:
            return 'gone'
        return 'open' if data else 'eof'


class _StreamWriter:
    """The handler's socket writer. Once a stream is attached, every write gets what remains of the progress
    deadline since the last completed write as its send timeout; time with nothing to write uses it up too, and a
    write whose deadline is already spent ends the stream unwritten. Werkzeug writes a chunk with up to four
    writes, and each is bounded this way."""

    def __init__(self, handler, inner):
        self.handler, self.inner = handler, inner

    def write(self, data):
        port = self.handler.stream_port
        if port.stream is None:
            return self.inner.write(data)
        if port.stream.reader_gone:
            return len(data)                # e.g. the terminal chunk: the connection is reset at once instead
        remaining = port.progress + self.handler.progress_seconds - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('change stream progress deadline')   # Werkzeug drops the connection
        self.handler.connection.settimeout(remaining)
        result = self.inner.write(data)     # TimeoutError past the deadline, as above
        port.progress = time.monotonic()
        if data == _TERMINAL_CHUNK:
            port.terminal_written = True
        return result

    def flush(self):
        return self.inner.flush()

    def close(self):
        return self.inner.close()

    @property
    def closed(self):
        return self.inner.closed


class _StreamReader:
    """The handler's read file. Once a stream is attached it reads as at its end, so Werkzeug's post-response
    drain, which would wait under the send timeout, returns at once; a stream request has no body."""

    def __init__(self, handler, inner):
        self.handler, self.inner = handler, inner

    def read(self, *args):
        return b'' if self.handler.stream_port.stream is not None else self.inner.read(*args)

    def __getattr__(self, name):
        return getattr(self.inner, name)


def _linger_zero(sock):
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('HH' if os.name == 'nt' else 'ii', 1, 0))


class StreamingRequestHandler(WSGIRequestHandler):
    """Development-server handler that owns the teardown of an accepted change stream (docs/API_CONTRACT.md, Slow readers and the end of a stream).

    After a complete stream (its terminal chunk written) the reader gets until CLOSE_WAIT_SECONDS, and never past
    RECLAIM_SECONDS after the stream ended, to close its end, as EventSource does once the terminal chunk arrives.
    Then, and at once for a stream that did not complete, the connection closes abortively: an end of file shows
    only that the reader stopped sending, so a graceful close could leave unsent bytes behind a reader that
    half-closed and stopped reading. The reset needs linger 0 and a close before socketserver's shutdown(): on
    Windows a linger-0 close after shutdown() is graceful. The handler holds the stream's slot until then, so the
    per-process cap also counts connections in the close wait, and it releases the slot even where Werkzeug skips
    the response's close(). Other requests are unaffected."""

    progress_seconds = PROGRESS_SECONDS
    reclaim_seconds = RECLAIM_SECONDS
    close_wait_seconds = CLOSE_WAIT_SECONDS

    def setup(self):
        super().setup()
        self.stream_port = _Port(self.connection)
        self.wfile = _StreamWriter(self, self.wfile)
        self.rfile = _StreamReader(self, self.rfile)

    def make_environ(self):
        environ = super().make_environ()
        environ[_PORT] = self.stream_port
        return environ

    def run_wsgi(self):
        try:
            super().run_wsgi()
        finally:
            # A stream request is the connection's last, even when Werkzeug dropped it before sending
            # "Connection: close"; otherwise the handler would wait for another request with the slot held.
            if self.stream_port.stream is not None:
                self.close_connection = True

    def _reader_closed(self, stream):
        """Wait, within the close wait and the reclaim deadline, for the reader's end of file."""
        now = time.monotonic()
        deadline = min(now + self.close_wait_seconds, (stream.ended or now) + self.reclaim_seconds)
        try:
            while (remaining := deadline - time.monotonic()) > 0:
                self.connection.settimeout(remaining)
                if not self.connection.recv(4096):
                    return True
        except OSError:
            pass
        return False

    def finish(self):
        stream = self.stream_port.stream
        try:
            if stream is not None:
                if self.stream_port.terminal_written:
                    self._reader_closed(stream)
                try:
                    _linger_zero(self.connection)
                    # The read file still holds the socket, so the real close happens in super().finish(),
                    # before socketserver's shutdown(), which then fails on the closed socket (ignored).
                    self.connection.close()
                except OSError:
                    pass
        finally:
            try:
                super().finish()
            finally:
                if stream is not None:
                    stream.finish('handler')    # logs only if nothing else ended the stream
                    stream.release()


def register_stream(app):
    """Validate the settings and add the admission check; the route itself comes from enable_stream()."""
    validate_config(app.config)
    app.before_request(_admit)


def enable_stream(app):
    """Add /api/v1/changes when LIVE_UPDATES_ENABLED. Only the development entry point (runserver.py),
    the local harness and tests call this, so a WSGI host such as dashboard/wsgi.py never serves it."""
    if not app.config['LIVE_UPDATES_ENABLED'] or 'change_stream' in app.extensions:
        return False
    # The route first: /meta reports the stream from this extension, so a refused registration leaves no flag.
    app.add_url_rule('/api/v1/changes', 'api.changes', changes, methods=['GET'], merge_slashes=False)
    app.extensions['change_stream'] = {'slots': Slots(app.config['CHANGE_STREAM_MAX_STREAMS'])}
    return True
