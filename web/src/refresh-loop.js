import { changeCursor } from './api.js';

// Scheduling owns one timer; data requests belong to the mounted screen's owner.
//
// With a change stream (P5.3e) a frame asks for a refresh. Frames are counted. The owner reports a full read of its
// page explicitly: begin() when it starts, observe(mark, response) for each of its responses and complete(mark) when
// it succeeds. That read serves the frames counted at its start and confirms the stream token taken then, so a
// partial, cancelled or failed read serves nothing. A frame not yet served makes the next refresh due at once, after
// the current one, unless a failure's backoff holds; nothing runs while paused, hidden, blocked or ineligible. While
// the stream covers the page and it shows no active row, the timed refresh waits the calibration interval.
//
// A frame carries its stream position (cursor), and every response the change-log position taken before its SQL ran
// (X-Change-Cursor); a full read reflects the oldest position among its responses. A read that reflects a frame's
// position already holds every change the detector had seen by then, and each later change comes as a later frame.
// So the frames not yet served, in order and as far as each is reflected, are served by the full read that just
// succeeded, or (as they arrive) by the last one while no other has begun or failed since; the last frame so served
// confirms coverage with its token. A frame without a position, or from another detector run, stops that: it waits
// for a read begun after it. An opening resync (or a tab's join) that arrives after a read began thus costs no second
// read only when a successful full read reflects it and every frame still pending before it; a later position, or a
// read or frame without a comparable position (such as an Overview first page whose window end the browser fixed),
// costs one.
//
// Every time here is the page's monotonic clock (`now`), so a change of the system clock moves no refresh.

// Whether data read at the change-log position `read` reflects the frame at `frame`: the same detector, no later.
function reflects(read, frame) {
  if (typeof read !== 'string' || typeof frame !== 'string') return false;
  const [readRun, readAt] = read.split(':'), [frameRun, frameAt] = frame.split(':');
  return readRun === frameRun && BigInt(frameAt) <= BigInt(readAt);
}

export function createRefreshLoop({ refresh, publish, intervalMs = 30000, maxIntervalMs = 300000,
  calibrationMs = 300000, stream = null, paused = false, visible = true, now = () => performance.now() }) {
  let timer = null, nextAt = null, generation = 0;
  let busy = false, eligible = false, blocked = false, disposed = false, active = true, confirming = false;
  let failures = 0, started = null, lastCompleted = null, lastFull = null, elapsedMs = 0, delayMs = intervalMs;
  // The frames counted after `served`, oldest first, each with its number, position and token (at most the last 64:
  // a dropped one leaves a hole no position bridges), and the position of the last successful full read while no
  // other full read has begun and no read has failed since.
  let requests = 0, served = 0, pending = [], shown = null;

  function snapshot() {
    const mode = disposed || !eligible ? 'idle' : paused ? 'paused' : !visible ? 'hidden'
      : busy ? 'updating' : blocked ? 'blocked' : nextAt !== null ? 'scheduled' : 'idle';
    return { mode, paused, visible, failures, delayMs, nextAt, stream: stream?.snapshot() ?? null };
  }

  function clear() {
    generation += 1;
    if (timer !== null) clearTimeout(timer);
    timer = nextAt = null;
  }

  const runnable = () => !disposed && eligible && !paused && visible && !blocked;

  // The first current token among these confirms coverage. A change of state it causes is left to the caller.
  function confirm(...tokens) {
    if (stream === null) return;
    confirming = true;
    try {
      tokens.some(token => token !== null && stream.confirm(token));
    } finally {
      confirming = false;
    }
  }
  const notify = () => publish(snapshot());

  const calibrating = () => !failures && !active && stream?.snapshot().covered === true;

  // The wait after a completed refresh: the interval, or the calibration while the stream covers a page with no active
  // row, stretched by a slow refresh. After a failure the backoff runs from the interval.
  function delay() {
    const base = calibrating() ? calibrationMs : intervalMs;
    return Math.min(Math.max(maxIntervalMs, base), Math.max(base, Math.ceil(elapsedMs * 5),
      failures ? intervalMs * 2 ** Math.min(failures - 1, 10) : 0));
  }

  function schedule(at) {
    clear();
    const current = generation;
    nextAt = at;
    timer = setTimeout(() => {
      if (disposed || current !== generation) return;
      timer = nextAt = null;
      if (runnable() && !busy) void refresh();
    }, Math.max(0, at - now()));
  }

  // The next refresh: at once while a frame is not yet served and no failure holds it back, otherwise at `regular`. A
  // timer already set for that time is kept.
  function plan(regular) {
    if (busy || !runnable()) {
      clear();
      return;
    }
    const at = requests > served && !failures ? now() : regular;
    if (timer === null || at !== nextAt) schedule(at);
  }

  // The regular time after the last completed read; the calibration counts from the last successful full read, so a
  // partial read (a timeline, a section) does not postpone it.
  const regularAt = () => (calibrating() && lastFull !== null ? lastFull : lastCompleted) + delayMs;

  // Serves the pending frames, in order, while `position` reflects each; returns the token of the last one served.
  function serveTo(position) {
    let token = null;
    while (pending.length && pending[0].number === served + 1 && reflects(position, pending[0].cursor)) {
      const frame = pending.shift();
      served = frame.number;
      token = frame.token;
    }
    return token;
  }

  // After a change of the stream's state or coverage: the next timed refresh waits for it, unless one is already due.
  function followStream() {
    delayMs = delay();
    if (!busy && runnable() && lastCompleted !== null && !(nextAt !== null && nextAt <= now())) {
      plan(Math.max(now(), regularAt()));
    }
    notify();
  }

  return {
    snapshot,
    update({ busy: nextBusy, eligible: nextEligible, failed = false, retryable = true, active: nextActive = true }) {
      if (disposed) return snapshot();
      const finished = busy && !nextBusy;
      if (nextBusy && (!busy || started === null)) started = now();
      busy = nextBusy;
      eligible = nextEligible;
      active = nextActive;
      if (finished) {
        lastCompleted = now();
        elapsedMs = started === null ? 0 : Math.max(0, lastCompleted - started);
        started = null;
        failures = failed ? failures + 1 : 0;
        if (failed) shown = null;
        blocked = failed && !retryable;
        delayMs = delay();
        plan(regularAt());
      } else if (busy || !runnable()) clear();
      else if (timer === null) plan(now() + delayMs);
      return snapshot();
    },
    // A full read of the owner's page starts: it will serve the frames counted so far and confirm today's token.
    begin() {
      shown = null;
      return { requests, token: stream?.token() ?? null, cursor: undefined };
    },
    // A response of that read: the read reflects the change log up to the oldest position its responses carry. One
    // without a position, or from another detector run, leaves it none.
    observe(mark, response) {
      if (!mark) return;
      const cursor = changeCursor(response);
      if (mark.cursor === undefined) mark.cursor = cursor;
      else if (cursor === null || mark.cursor === null) mark.cursor = null;
      else if (reflects(mark.cursor, cursor)) mark.cursor = cursor;   // the older of the two
      else if (!reflects(cursor, mark.cursor)) mark.cursor = null;    // another detector run
    },
    // That read succeeded. Call it before the update that ends the read, which plans the next refresh.
    complete(mark) {
      if (disposed) return;
      served = Math.max(served, mark.requests);
      pending = pending.filter(frame => frame.number > served);
      shown = typeof mark.cursor === 'string' ? mark.cursor : null;
      const token = serveTo(shown);
      lastFull = now();
      confirm(token, mark.token);
    },
    // A frame asks for a refresh: now if one could run, after the current one, or at the backoff's next retry. One
    // that the page's last full read already reflects asks for none.
    request(frame = null) {
      if (disposed) return;
      requests += 1;
      pending.push({ number: requests, cursor: typeof frame?.cursor === 'string' ? frame.cursor : null,
        token: frame?.token ?? null });
      if (pending.length > 64) pending.shift();
      const token = serveTo(shown);
      if (served === requests) {
        confirm(token);
        followStream();
        return;
      }
      if (!busy && runnable() && !failures) schedule(now());
    },
    // The stream's state changed: coverage sets how long the next timed refresh waits and which read it counts from.
    // A refresh already due (a frame, a resume) stays due. A change from complete() is left to the owner's next update.
    streamChanged() {
      if (disposed || confirming) return;
      followStream();
    },
    // The read in flight was abandoned (its section closed): its time does not stretch the next wait.
    abandon() {
      started = null;
    },
    // The failure behind a backoff is gone (a failed timeline was closed): the next refresh is due as after a success,
    // the calibration included.
    clearBackoff() {
      if (disposed || (!failures && !blocked)) return;
      failures = 0;
      blocked = false;
      delayMs = delay();
      if (!busy && runnable() && lastCompleted !== null) plan(Math.max(now(), regularAt()));
    },
    // Of two failures the one that stopped the refresh is gone (that timeline was closed): the other keeps its backoff.
    unblock() {
      if (disposed || !blocked) return;
      blocked = false;
      if (!busy && runnable() && lastCompleted !== null) plan(Math.max(now(), regularAt()));
    },
    // A new scope: the timing starts again, but the last successful full read still dates the calibration until the
    // next one.
    reset() {
      clear();
      shown = null;
      failures = 0;
      blocked = false;
      started = lastCompleted = null;
      elapsedMs = 0;
      delayMs = intervalMs;
    },
    setPaused(value) {
      if (disposed || paused === value) return;
      paused = value;
      clear();
      if (!paused) {
        blocked = false;
        failures = 0;
        if (runnable() && !busy) schedule(now());
      }
      notify();
    },
    togglePaused() { this.setPaused(!paused); },
    setVisible(value) {
      if (disposed || visible === value) return;
      visible = value;
      clear();
      if (runnable() && !busy) plan(lastCompleted === null ? now() : Math.max(now(), regularAt()));
      notify();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
    },
  };
}
