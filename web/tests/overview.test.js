import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDisplay } from '../src/display.js';
import { createOverview, readExecutionPage, readSummary } from '../src/overview.js';
import { defaultSelection, validateSelection } from '../src/selection.js';
import { deferred, envelope, metadata, requestId, wireTime } from './fixtures.js';

const settings = metadata();
settings.execution_statuses = [{ code: 1, name: 'created' }, { code: 2, name: 'running' },
  { code: 4, name: 'failed' }, { code: 7, name: 'succeeded' }];
const display = createDisplay({ timeZone: settings.display_timezone, locale: 'en-GB' });
const selection = (changes = {}) => validateSelection({ ...defaultSelection(settings), ...changes }, settings);
const from = '2026-10-17T00:00:00.0000001Z', to = '2026-10-17T18:00:00.1234567Z';
const row = (changes = {}) => ({ execution_id: '9007199254740993', folder_name: '<b>影狼 + /</b>',
  project_name: 'all', package_name: 'Probe.dtsx', status: { code: 2, name: 'running' },
  created_at: '2026-10-17T12:00:00.1234567Z', started_at: '2026-10-17T12:00:01.1234567Z',
  ended_at: null, duration_seconds: null, elapsed_seconds: 0.0000001, estimate: null, warning_count: 0, error_count: 1, ...changes });
function page(rows = [row()], changes = {}) {
  return { ...envelope(rows), meta: { ...envelope().meta, from, to, as_of: wireTime,
    upper_id: '9223372036854775807', consistency: 'live',
    limit: 50, sort: 'execution_id', direction: 'desc', has_more: false, next_cursor: null, ...changes } };
}
function summary(changes = {}, meta = {}) {
  return { ...envelope({ total: 10, by_status: [{ code: 1, name: 'created', count: 0 },
    { code: 2, name: 'running', count: 1 }, { code: 4, name: 'failed', count: 2 },
    { code: 7, name: 'succeeded', count: 3 }, { code: 42, name: 'unknown', count: 4 }], ...changes }),
  meta: { ...envelope().meta, from, to, status_scope: 'all', ...meta } };
}
const setup = (get) => {
  const states = [];
  return { states, owner: createOverview({ api: { get }, metadata: settings,
    publish: (state) => states.push(state), locale: 'en-GB', autoRefresh: false }) };
};

test('list establishes exact bounds before all-status summary, without changing wire data', async () => {
  const calls = [], response = page(), before = JSON.stringify(response);
  const { owner, states } = setup(async (resource, options) => {
    calls.push({ resource, ...options });
    return resource === 'executions' ? response : summary();
  });
  await owner.apply(selection({ status: [2], folder: 'all + / 影狼' }));
  assert.deepEqual(calls.map((call) => call.resource), ['executions', 'metrics/summary']);
  assert.equal(calls[0].params.status, '2');
  assert.deepEqual(calls[1].params, { folder: 'all + / 影狼', project: null, package: null, from, to });
  assert.equal('status' in calls[1].params, false);
  assert.equal(JSON.stringify(response), before);
  assert.deepEqual(states.map((state) => state.phase), ['loading-list', 'loading-summary', 'ready']);
  assert.equal(states.at(-1).page.data.length, 1);
  assert.equal(states.at(-1).summary.data.total, 10);
  owner.dispose();
});

test('an empty selected-status list still requests the all-status cohort summary', async () => {
  const calls = [];
  const { owner, states } = setup(async (resource) => { calls.push(resource); return resource === 'executions' ? page([]) : summary(); });
  await owner.apply(selection({ status: [7] }));
  assert.equal(states.at(-1).page.data.length, 0);
  assert.equal(states.at(-1).summary.data.total, 10);
  assert.equal(calls.length, 2);
  owner.dispose();
});

test('typed rows retain BIGINT, literal text, unknown codes, NULL observations and zero', () => {
  const rows = [row({ execution_id: '9223372036854775807', folder_name: '😀'.repeat(64),
    package_name: 'a'.repeat(260), status: { code: 42, name: 'unknown' } }),
  row({ execution_id: '5', started_at: null, ended_at: null, elapsed_seconds: null,
    status: { code: 1, name: 'created' }, estimate: null, warning_count: 0, error_count: 0 }),
  row({ execution_id: '4', ended_at: '2026-10-17T12:00:01.1234567Z', duration_seconds: 0, elapsed_seconds: 0 })];
  const result = page(rows);
  assert.equal(readExecutionPage(result, selection(), settings, display), result);
  assert.equal(result.data[0].execution_id, '9223372036854775807');
  assert.equal(result.data[1].duration_seconds, null);
  assert.equal(result.data[2].duration_seconds, 0);
});

test('malformed rows and mismatched cohort/order metadata fail with a safe request ID', () => {
  const invalid = [page([row({ execution_id: 42 })]), page([row(), row()]),
    page([row({ status: null })]), page([row({ created_at: to })]), page([row({ created_at: null })]),
    page([row({ warning_count: null })]), page([row({ elapsed_seconds: -1 })]),
    page([row({ started_at: null, elapsed_seconds: 0 })]), page([row({ duration_seconds: 0 })]),
    page([row({ folder_name: '' })]), page([], { limit: 25 }), page([], { sort: 'created_at' }),
    page([], { direction: 'asc' }), page([], { to: from }), page([], { next_cursor: 'unexpected' }),
    page([], { has_more: true, next_cursor: 'opaque' }), page([], { consistency: 'snapshot' }),
    page(undefined, { upper_id: null }), page([], { upper_id: '01' }),
    page(undefined, { has_more: true, next_cursor: 'x'.repeat(settings.limits.max_cursor_characters + 1) })];
  for (const response of invalid) {
    assert.throws(() => readExecutionPage(response, selection(), settings, display), (error) =>
      error.kind === 'invalid_response' && error.requestId === requestId);
  }
  // R-08 (12 December review): a row above the fence and a status name that is not its code's (an unknown code
  // is named unknown) are refused; a row at the fence is accepted.
  for (const response of [page([row({ execution_id: '10' })], { upper_id: '9' }),
    page([row({ execution_id: '8' }), row({ execution_id: '10' })], { upper_id: '9' }),
    page([row({ status: { code: 7, name: 'failed' } })]), page([row({ status: { code: 7, name: 'unknown' } })]),
    page([row({ status: { code: 42, name: 'running' } })])]) {
    assert.throws(() => readExecutionPage(response, selection(), settings, display), ApiError);
  }
  const fenced = page([row({ execution_id: '9' })], { upper_id: '9' });
  assert.equal(readExecutionPage(fenced, selection(), settings, display), fenced);
  // Review N-01: status is live, so a row outside the selected statuses is a valid page, not a malformed response.
  assert.equal(readExecutionPage(page(), selection({ status: [7] }), settings, display).data.length, page().data.length);
  assert.throws(() => readExecutionPage(page(), selection({ from: '2026-10-17T00:00:00.0000002Z' }), settings, display), ApiError);
  assert.equal(readExecutionPage(page(), selection({ from: '2026-10-17T01:00:00.0000001+01:00' }), settings, display).meta.from, from);
});

test('summary validates exact bounds, all scope, known zeros, unknown counts and safe totals', () => {
  const response = summary();
  assert.equal(readSummary(response, page(), settings, display), response);
  for (const invalid of [summary({ total: 9 }), summary({ total: null }),
    summary({}, { from: '2026-10-17T00:00:00.0000002Z' }), summary({}, { status_scope: 'selected' }),
    summary({ by_status: response.data.by_status.slice(1) }),
    summary({ by_status: [...response.data.by_status, response.data.by_status[0]] }),
    summary({ by_status: response.data.by_status.map((item) => ({ ...item, count: '0' })) })]) {
    assert.throws(() => readSummary(invalid, page(), settings, display), ApiError);
  }
});

test('list failure issues no summary and waits for a manual retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const { owner, states } = setup(async (resource) => {
    calls.push(resource);
    if (calls.length === 1) throw new ApiError('http', { status: 503, requestId });
    return resource === 'executions' ? page() : summary();
  });
  await owner.apply(selection());
  assert.equal(states.at(-1).phase, 'list-error');
  assert.equal(states.at(-1).page, null);
  t.mock.timers.tick(60000);
  assert.deepEqual(calls, ['executions']);
  await owner.retryList();
  assert.deepEqual(calls, ['executions', 'executions', 'metrics/summary']);
  assert.equal(states.at(-1).phase, 'ready');
  owner.dispose();
});

test('summary failure retains current rows and retries only the exact summary request', async () => {
  const calls = [];
  const { owner, states } = setup(async (resource, { params }) => {
    calls.push({ resource, params });
    if (calls.length === 2) throw new ApiError('http', { status: 503, requestId });
    return resource === 'executions' ? page() : summary();
  });
  await owner.apply(selection());
  const retained = states.at(-1).page;
  assert.equal(states.at(-1).phase, 'summary-error');
  assert.equal(states.at(-1).summary, null);
  await owner.retrySummary();
  assert.equal(states.at(-1).page, retained);
  assert.equal(states.at(-1).phase, 'ready');
  assert.deepEqual(calls.map((call) => call.resource), ['executions', 'metrics/summary', 'metrics/summary']);
  assert.deepEqual(calls[1].params, calls[2].params);
  owner.dispose();
});

test('denied summary access clears rows and cards and requires an execution retry', async () => {
  const { owner, states } = setup(async (resource) => {
    if (resource !== 'executions') throw new ApiError('http', { status: 403, requestId });
    return page();
  });
  await owner.apply(selection());
  assert.equal(states.at(-1).phase, 'list-error');
  assert.equal(states.at(-1).page, null);
  assert.equal(states.at(-1).summary, null);
  assert.equal(states.at(-1).error.status, 403);
  owner.dispose();
});

test('new selection cancels old list and ignores late success or failure', async () => {
  for (const reject of [false, true]) {
    const old = deferred(), current = deferred(), calls = [];
    const { owner, states } = setup((resource, options) => {
      calls.push({ resource, ...options });
      if (resource !== 'executions') return Promise.resolve(summary());
      return options.params.folder === 'Old' ? old.promise : current.promise;
    });
    const first = owner.apply(selection({ folder: 'Old' }));
    const second = owner.apply(selection({ folder: 'New' }));
    assert.equal(calls[0].signal.aborted, true);
    current.resolve(page());
    await second;
    if (reject) old.reject(new ApiError('http', { status: 403 }));
    else old.resolve(page());
    await first;
    assert.equal(states.at(-1).selection.folder, 'New');
    assert.equal(states.at(-1).phase, 'ready');
    assert.equal(calls.filter((call) => call.resource === 'metrics/summary').length, 1);
    owner.dispose();
  }
});

test('a retired summary cannot replace or deny a newer cohort', async () => {
  const pending = deferred();
  let summaryCount = 0, oldSignal;
  const { owner, states } = setup(async (resource, options) => {
    if (resource === 'executions') return page();
    if (++summaryCount === 1) { oldSignal = options.signal; return pending.promise; }
    return summary();
  });
  const first = owner.apply(selection({ folder: 'Old' }));
  // Bounded microtask waits: a missing step fails instead of hanging the suite.
  for (let turn = 0; turn < 1000 && !oldSignal; turn += 1) await Promise.resolve();
  assert.ok(oldSignal, 'the first summary read started');
  await owner.apply(selection({ folder: 'New' }));
  assert.equal(oldSignal.aborted, true);
  pending.reject(new ApiError('http', { status: 403 }));
  await first;
  assert.equal(states.at(-1).selection.folder, 'New');
  assert.equal(states.at(-1).phase, 'ready');
  owner.dispose();
});

test('invalid selection and disposal clear data, cancel work and ignore late results', async () => {
  const pending = deferred();
  let signal;
  const { owner, states } = setup((resource, options) => { signal = options.signal; return pending.promise; });
  const first = owner.apply(selection());
  await owner.apply(null);
  assert.equal(signal.aborted, true);
  assert.equal(states.at(-1).phase, 'idle');
  assert.equal(states.at(-1).page, null);
  owner.dispose();
  const length = states.length;
  owner.dispose();
  pending.resolve(page());
  await first;
  await owner.apply(selection());
  assert.equal(states.length, length);
});

test('deadline stops the current request without retry loops and duplicate apply coalesces', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, signal;
  const { owner, states } = setup((resource, options) => {
    calls += 1;
    signal = options.signal;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  });
  const first = owner.apply(selection());
  await owner.apply(selection());
  await owner.retryList();
  assert.equal(calls, 1);
  t.mock.timers.tick(30000);
  await first;
  assert.equal(signal.aborted, true);
  assert.equal(states.at(-1).error.kind, 'timeout');
  t.mock.timers.tick(60000);
  assert.equal(calls, 1);
  owner.dispose();
});

test('Next and Previous replay opaque entry cursors with exact cohort bounds', async () => {
  const calls = [], opaque = 'opaque+/%=影狼';
  const { owner, states } = setup(async (resource, { params }) => {
    calls.push({ resource, params });
    if (resource !== 'executions') return summary();
    return params.cursor ? page([row({ execution_id: '8' }), row({ execution_id: '5' })])
      : page([row({ execution_id: '9' }), row({ execution_id: '2' })], { has_more: true, next_cursor: opaque });
  });
  await owner.apply(selection({ folder: 'all + / 影狼', status: [2] }));
  assert.equal(states.at(-1).pageNumber, 1);
  assert.equal(states.at(-1).hasPrevious, false);
  await owner.previous();
  assert.equal(calls.length, 2);
  await owner.next();
  const continuation = calls[2].params;
  assert.equal(continuation.cursor, opaque);
  assert.equal(continuation.from, from);
  assert.equal(continuation.to, to);
  assert.equal(continuation.folder, 'all + / 影狼');
  assert.equal(continuation.status, '2');
  assert.equal(states.at(-1).pageNumber, 2);
  assert.deepEqual(states.at(-1).page.data.map((item) => item.execution_id), ['8', '5']);
  assert.equal(states.at(-1).hasPrevious, true);
  assert.equal(states.at(-1).hasNext, false);
  await owner.next();
  assert.equal(calls.length, 4);
  await owner.previous();
  assert.equal(calls[4].params.cursor, undefined);
  assert.equal(calls[4].params.from, from);
  assert.equal(calls[4].params.to, to);
  assert.equal(states.at(-1).pageNumber, 1);
  owner.dispose();
});

test('a page move keeps the shown rows until its page arrives; a new selection or a failed move drops them', async () => {
  let pending = null;
  const run = setup(async (resource, { params }) => {
    if (resource !== 'executions') return summary();
    if (pending) return pending.promise;
    return params.cursor ? page([row({ execution_id: '5' })], { has_more: true, next_cursor: 'second' })
      : page([row({ execution_id: '9' })], { has_more: true, next_cursor: 'first' });
  });
  const moving = async (action, expected) => {
    pending = deferred();
    const shown = run.states.at(-1).page, shownNumber = run.states.at(-1).pageNumber;
    const done = action();
    const loading = run.states.at(-1);
    assert.equal(loading.phase, 'loading-list');
    assert.equal(loading.page, shown, 'the previous rows stay on view');
    assert.equal(loading.pageStale, false, 'not a refresh: the status says the page loads');
    assert.equal(loading.hasNext, false, 'no second move while one is loading');
    assert.equal(loading.pageNumber, shownNumber, 'the number of the page on view');
    const next = pending; pending = null;
    next.resolve(page([row({ execution_id: expected })], { has_more: true, next_cursor: 'later' }));
    await done;
    assert.deepEqual(run.states.at(-1).page.data.map(item => item.execution_id), [expected]);
    assert.equal(run.states.at(-1).pageStale, false);
  };
  await run.owner.apply(selection());
  await moving(() => run.owner.next(), '5');
  await moving(() => run.owner.previous(), '9');
  await moving(() => run.owner.next(), '5');
  await moving(() => run.owner.latest(), '9');
  // Another selection starts without the old rows.
  pending = deferred();
  const other = run.owner.apply(selection({ status: [2] }));
  assert.equal(run.states.at(-1).page, null);
  pending.resolve(page([row({ execution_id: '7' })], { has_more: true, next_cursor: 'other' })); pending = null;
  await other;
  // A move that fails drops the rows it kept, as before: the page number names the requested page.
  const shown = run.states.at(-1).page;
  pending = deferred();
  const failing = run.owner.next();
  assert.equal(run.states.at(-1).phase, 'loading-list');
  assert.equal(run.states.at(-1).page, shown);
  pending.reject(new ApiError('http', { status: 503 })); pending = null;
  await failing;
  assert.equal(run.states.at(-1).phase, 'list-error');
  assert.equal(run.states.at(-1).page, null);
  run.owner.dispose();
});

test('transient continuation failure retries that entry rather than silently starting over', async () => {
  const calls = [];
  let failures = 0;
  const run = setup(async (resource, { params }) => {
    if (resource !== 'executions') return summary();
    calls.push(params);
    if (params.cursor && !failures++) throw new ApiError('http', { status: 503 });
    return params.cursor ? page() : page(undefined, { has_more: true, next_cursor: 'entry' });
  });
  await run.owner.apply(selection());
  await run.owner.next();
  assert.equal(run.states.at(-1).phase, 'list-error');
  assert.equal(run.states.at(-1).hasPrevious, true);
  await run.owner.retryList();
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(run.states.at(-1).pageNumber, 2);
  run.owner.dispose();
});

test('invalid and expired continuations reset once, visibly, without retry loops', async () => {
  for (const code of ['invalid_cursor', 'cursor_expired']) {
    for (const fallbackFails of [false, true]) {
      const calls = [];
      const { owner, states } = setup(async (resource, { params }) => {
        if (resource !== 'executions') return summary();
        calls.push(params);
        if (params.cursor || (calls.length === 3 && fallbackFails)) throw new ApiError('http', { status: 400, code });
        return page(undefined, { has_more: true, next_cursor: 'invalid-entry' });
      });
      await owner.apply(selection());
      await owner.next();
      assert.equal(calls.length, 3);
      assert.equal(calls[2].cursor, undefined);
      assert.equal(calls[2].from, null);
      assert.equal(calls[2].to, null);
      assert.equal(states.at(-1).pageNumber, 1);
      assert.match(states.at(-1).notice, /expired/);
      assert.equal(states.at(-1).phase, fallbackFails ? 'list-error' : 'ready');
      owner.dispose();
    }
  }
});

test('continuation cannot change any cohort bound, as_of or upper fence', async () => {
  for (const changes of [{ from: '2026-10-17T00:00:00.0000002Z' },
    { to: '2026-10-17T18:00:00.1234568Z' }, { as_of: from }, { upper_id: '99' }]) {
    const { owner, states } = setup(async (resource, { params }) => resource !== 'executions' ? summary()
      : params.cursor ? page(undefined, changes) : page(undefined, { has_more: true, next_cursor: 'entry' }));
    await owner.apply(selection());
    await owner.next();
    assert.equal(states.at(-1).phase, 'list-error');
    assert.equal(states.at(-1).error.kind, 'invalid_response');
    assert.equal(states.at(-1).page, null);
    owner.dispose();
  }
});

test('an empty retained page keeps its page number and offers Previous or a fresh latest cohort', async () => {
  const calls = [];
  const { owner, states } = setup(async (resource, { params }) => {
    if (resource !== 'executions') return summary();
    calls.push(params);
    return params.cursor ? page([]) : page(undefined, { has_more: true, next_cursor: 'retained' });
  });
  await owner.apply(selection());
  await owner.next();
  assert.equal(states.at(-1).page.data.length, 0);
  assert.equal(states.at(-1).pageNumber, 2);
  assert.equal(states.at(-1).hasPrevious, true);
  assert.equal(states.at(-1).hasNext, false);
  await owner.latest();
  assert.equal(states.at(-1).pageNumber, 1);
  assert.equal(calls.at(-1).from, null);
  assert.equal(calls.at(-1).cursor, undefined);
  owner.dispose();
});

test('history replays an in-memory entry without rows; new Apply and fresh owners start on page one', async () => {
  const calls = [];
  const api = async (resource, { params }) => {
    if (resource !== 'executions') return summary();
    calls.push(params);
    return page(undefined, { has_more: true, next_cursor: params.cursor ? 'third' : 'second' });
  };
  const { owner, states } = setup(api);
  const first = selection({ folder: 'First' }), second = selection({ folder: 'Second' });
  await owner.apply(first);
  await owner.next();
  await owner.next();
  await owner.apply(second);
  await owner.apply(first, { restore: true });
  assert.equal(calls.at(-1).cursor, 'third');
  assert.equal(states.at(-1).pageNumber, 3);
  await owner.previous();
  assert.equal(calls.at(-1).cursor, 'second');
  await owner.apply(first);
  assert.equal(calls.at(-1).cursor, undefined);
  assert.equal(calls.at(-1).from, null);
  owner.dispose();
  const fresh = setup(api);
  await fresh.owner.apply(first, { restore: true });
  assert.equal(calls.at(-1).cursor, undefined);
  fresh.owner.dispose();
});

test('a sort or size change aborts an old page, resets the path and rejects late denial', async () => {
  const pending = deferred(), calls = [];
  const { owner, states } = setup(async (resource, options) => {
    if (resource !== 'executions') return summary();
    calls.push(options);
    if (options.params.cursor) return pending.promise;
    return page(undefined, { sort: options.params.sort, direction: options.params.direction,
      limit: options.params.limit, has_more: true, next_cursor: 'entry' });
  });
  await owner.apply(selection());
  const old = owner.next();
  await owner.next();
  assert.equal(calls.length, 2);
  await owner.apply(selection({ sort: 'created_at', direction: 'asc', limit: 200 }));
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(calls[2].params.cursor, undefined);
  assert.equal(calls[2].params.limit, 200);
  pending.reject(new ApiError('http', { status: 403 }));
  await old;
  assert.equal(states.at(-1).phase, 'ready');
  assert.equal(states.at(-1).pageNumber, 1);
  assert.equal(states.at(-1).selection.sort, 'created_at');
  owner.dispose();
});

test('access denial discards retained paging contexts and removes continuation controls', async () => {
  let denied = false;
  const calls = [];
  const { owner, states } = setup(async (resource, { params }) => {
    if (resource !== 'executions') return summary();
    calls.push(params);
    if (denied) throw new ApiError('http', { status: 403 });
    return page(undefined, { has_more: true, next_cursor: 'entry' });
  });
  const first = selection({ folder: 'First' });
  await owner.apply(first);
  await owner.next();
  denied = true;
  await owner.apply(selection({ folder: 'Denied' }));
  assert.equal(states.at(-1).hasPrevious, false);
  assert.equal(states.at(-1).hasNext, false);
  assert.equal(states.at(-1).page, null);
  denied = false;
  await owner.apply(first, { restore: true });
  assert.equal(calls.at(-1).cursor, undefined);
  owner.dispose();
});

test('first-page refresh retains data while pending and resolves a new default window and fence', async () => {
  const pending = deferred(), calls = [];
  const nextFrom = '2026-10-17T00:01:00.0000002Z', nextTo = '2026-10-17T18:01:00.1234568Z';
  const renewed = { from: nextFrom, to: nextTo, as_of: nextTo, upper_id: '9223372036854775806' };
  let lists = 0;
  const { owner, states } = setup(async (resource, { params }) => {
    calls.push({ resource, params });
    if (resource === 'executions') {
      if (++lists === 2) return pending.promise;
      if (params.cursor) return page(undefined, renewed);
      return page(undefined, { has_more: true, next_cursor: 'old-fence' });
    }
    return summary({}, { from: params.from, to: params.to });
  });
  await owner.apply(selection());
  const previous = states.at(-1);
  const refresh = owner.refresh();
  assert.equal(states.at(-1).page, previous.page);
  assert.equal(states.at(-1).summary, previous.summary);
  assert.equal(states.at(-1).pageStale, true);
  assert.equal(states.at(-1).busy, true);
  assert.equal(calls.at(-1).params.from, null);
  assert.equal(calls.at(-1).params.to, null);
  pending.resolve(page(undefined, { ...renewed, has_more: true, next_cursor: 'new-fence' }));
  await refresh;
  assert.equal(states.at(-1).pageStale, false);
  assert.equal(states.at(-1).summaryStale, false);
  assert.equal(states.at(-1).page.meta.from, nextFrom);
  assert.deepEqual(calls.at(-1).params, { folder: null, project: null, package: null, from: nextFrom, to: nextTo });
  await owner.next();
  assert.equal(calls.at(-2).params.cursor, 'new-fence');
  assert.equal(states.at(-1).pageNumber, 2);
  owner.dispose();
});

test('first-page refresh preserves explicit seven-digit bounds and leaves an omitted bound for the server', async () => {
  for (const bounds of [{ from, to }, { from }, { to }]) {
    const calls = [];
    const { owner } = setup(async (resource, { params }) => {
      calls.push({ resource, params });
      return resource === 'executions' ? page(undefined, { sort: 'created_at', direction: 'asc', limit: 25 }) : summary();
    });
    await owner.apply(selection({ ...bounds, folder: 'Exact + / 影狼', status: [2], sort: 'created_at', direction: 'asc', limit: 25 }));
    await owner.refresh();
    assert.deepEqual(calls[2].params, calls[0].params);
    assert.equal(calls[2].params.from, bounds.from ?? null);
    assert.equal(calls[2].params.to, bounds.to ?? null);
    assert.equal(calls[2].params.cursor, undefined);
    owner.dispose();
  }
});

test('deeper refresh replays the same exact entry and coalesces refresh and paging actions', async () => {
  const pending = deferred(), calls = [];
  let lists = 0;
  const { owner, states } = setup(async (resource, { params }) => {
    calls.push({ resource, params });
    if (resource !== 'executions') return summary();
    if (++lists === 3) return pending.promise;
    return page(undefined, { has_more: true, next_cursor: lists === 1 ? 'entry-two+/%=' : 'entry-three' });
  });
  await owner.apply(selection());
  await owner.next();
  const refresh = owner.refresh();
  for (const action of ['refresh', 'next', 'previous', 'latest', 'retryList', 'retrySummary']) await owner[action]();
  assert.equal(lists, 3);
  assert.deepEqual(calls[4].params, calls[2].params);
  pending.resolve(page([row({ warning_count: 8 })], { has_more: true, next_cursor: 'updated-entry-three' }));
  await refresh;
  assert.equal(states.at(-1).pageNumber, 2);
  assert.equal(states.at(-1).page.data[0].warning_count, 8);
  await owner.next();
  assert.equal(calls.at(-2).params.cursor, 'updated-entry-three');
  assert.equal(states.at(-1).pageNumber, 3);
  owner.dispose();
});

test('transient refresh failure retains only the same scoped observations with stale flags and retries the entry', async () => {
  for (const error of [new ApiError('network'), new ApiError('timeout'), new ApiError('http', { status: 503 })]) {
    let lists = 0;
    const calls = [];
    const { owner, states } = setup(async (resource, { params }) => {
      if (resource !== 'executions') return summary();
      calls.push(params);
      if (++lists === 3) throw error;
      return page(undefined, { has_more: true, next_cursor: 'entry' });
    });
    await owner.apply(selection());
    await owner.next();
    const previous = states.at(-1);
    await owner.refresh();
    assert.equal(states.at(-1).phase, 'list-error');
    assert.equal(states.at(-1).page, previous.page);
    assert.equal(states.at(-1).summary, previous.summary);
    assert.equal(states.at(-1).pageStale, true);
    assert.equal(states.at(-1).summaryStale, true);
    assert.equal(states.at(-1).page.meta.generated_at, previous.page.meta.generated_at);
    await owner.retryList();
    assert.deepEqual(calls[2], calls[3]);
    assert.equal(states.at(-1).phase, 'ready');
    assert.equal(states.at(-1).pageNumber, 2);
    assert.equal(states.at(-1).pageStale, false);
    owner.dispose();
  }
});

test('malformed, rejected and denied refreshes do not leave protected or invalid data displayed', async () => {
  for (const error of [new ApiError('invalid_response'), new ApiError('http', { status: 400 }),
    new ApiError('http', { status: 401 }), new ApiError('http', { status: 403 })]) {
    let lists = 0;
    const { owner, states } = setup(async (resource) => {
      if (resource !== 'executions') return summary();
      if (++lists === 2) throw error;
      return page();
    });
    await owner.apply(selection());
    await owner.refresh();
    assert.equal(states.at(-1).page, null);
    assert.equal(states.at(-1).summary, null);
    assert.equal(states.at(-1).pageStale, false);
    assert.equal(states.at(-1).hasNext, false);
    owner.dispose();
  }
});

test('a transient summary refresh failure keeps old counts only for identical bounds and retries just summary', async () => {
  for (const changedBounds of [false, true]) {
    let lists = 0, summaries = 0;
    const calls = [], until = changedBounds ? '2026-10-17T18:01:00.1234567Z' : to;
    const { owner, states } = setup(async (resource, { params }) => {
      calls.push({ resource, params });
      if (resource === 'executions') return page(undefined, { to: ++lists > 1 ? until : to });
      if (++summaries === 2) throw new ApiError('http', { status: 503 });
      return summary({}, { to: params.to });
    });
    await owner.apply(selection());
    const previous = states.at(-1).summary;
    await owner.refresh();
    assert.equal(states.at(-1).phase, 'summary-error');
    assert.equal(states.at(-1).summary, changedBounds ? null : previous);
    assert.equal(states.at(-1).summaryStale, !changedBounds);
    assert.equal(states.at(-1).pageStale, false);
    await owner.retrySummary();
    assert.equal(lists, 2);
    assert.deepEqual(calls[3].params, calls[4].params);
    assert.equal(states.at(-1).phase, 'ready');
    owner.dispose();
  }
});

test('changed selection cancels a refresh and rejects both late success and denial', async () => {
  for (const denied of [false, true]) {
    const pending = deferred();
    let lists = 0, signal;
    const { owner, states } = setup(async (resource, options) => {
      if (resource !== 'executions') return summary();
      if (++lists === 2) { signal = options.signal; return pending.promise; }
      return page(undefined, { limit: options.params.limit, sort: options.params.sort, direction: options.params.direction });
    });
    await owner.apply(selection({ folder: 'Old' }));
    const refreshing = owner.refresh();
    await owner.apply(selection({ folder: 'New', sort: 'created_at', direction: 'asc', limit: 25 }));
    assert.equal(signal.aborted, true);
    assert.equal(states.at(-1).selection.folder, 'New');
    if (denied) pending.reject(new ApiError('http', { status: 403 }));
    else pending.resolve(page());
    await refreshing;
    assert.equal(states.at(-1).phase, 'ready');
    assert.equal(states.at(-1).selection.folder, 'New');
    owner.dispose();
  }
});

test('explicit Apply during a deeper refresh cancels it and starts page one even for the same selection', async () => {
  const pending = deferred(), calls = [];
  let lists = 0, signal;
  const { owner, states } = setup(async (resource, options) => {
    if (resource !== 'executions') return summary();
    calls.push(options.params);
    if (++lists === 3) { signal = options.signal; return pending.promise; }
    return page(undefined, { has_more: true, next_cursor: 'entry' });
  });
  await owner.apply(selection());
  await owner.next();
  const refresh = owner.refresh();
  await owner.apply(selection());
  assert.equal(signal.aborted, true);
  assert.equal(calls.at(-1).cursor, undefined);
  assert.equal(calls.at(-1).from, null);
  pending.resolve(page());
  await refresh;
  assert.equal(states.at(-1).pageNumber, 1);
  owner.dispose();
});

test('expired deeper refresh clears stale rows before its single new-cohort fallback', async () => {
  const fallback = deferred();
  let lists = 0;
  const { owner, states } = setup(async (resource) => {
    if (resource !== 'executions') return summary();
    if (++lists === 3) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
    if (lists === 4) return fallback.promise;
    return page(undefined, { has_more: true, next_cursor: 'entry' });
  });
  await owner.apply(selection());
  await owner.next();
  const refreshing = owner.refresh();
  for (let turn = 0; turn < 1000 && lists < 4; turn += 1) await Promise.resolve();
  assert.equal(lists, 4, 'the expired cursor starts one fallback read');
  assert.equal(states.at(-1).pageNumber, 1);
  assert.equal(states.at(-1).page, null);
  assert.equal(states.at(-1).summaryStale, true, 'the counts wait for the new ones');
  fallback.reject(new ApiError('http', { status: 503 }));
  await refreshing;
  assert.equal(lists, 4);
  assert.equal(states.at(-1).summary, null, 'and go with rows that could not be read');
  assert.equal(states.at(-1).pageStale, false);
  assert.equal(states.at(-1).phase, 'list-error');
  owner.dispose();
});

test('refresh can return an empty deeper page without jumping to another page', async () => {
  let lists = 0;
  const { owner, states } = setup(async (resource) => resource !== 'executions' ? summary()
    : ++lists === 3 ? page([]) : page(undefined, { has_more: true, next_cursor: 'entry' }));
  await owner.apply(selection());
  await owner.next();
  await owner.refresh();
  assert.equal(states.at(-1).pageNumber, 2);
  assert.equal(states.at(-1).page.data.length, 0);
  assert.equal(states.at(-1).hasPrevious, true);
  assert.equal(states.at(-1).hasNext, false);
  owner.dispose();
});

test('disposal aborts a pending refresh, clears stale state and ignores late completion', async () => {
  const pending = deferred();
  let lists = 0, signal;
  const { owner, states } = setup(async (resource, options) => {
    if (resource !== 'executions') return summary();
    if (++lists === 2) { signal = options.signal; return pending.promise; }
    return page();
  });
  await owner.apply(selection());
  const refreshing = owner.refresh();
  owner.dispose();
  const length = states.length;
  assert.equal(signal.aborted, true);
  assert.equal(states.at(-1).pageStale, false);
  pending.resolve(page());
  await refreshing;
  await owner.refresh();
  assert.equal(states.length, length);
});

const estimateSettings = { ...metadata(), execution_statuses: settings.execution_statuses };
const estimateDisplay = createDisplay({ timeZone: estimateSettings.display_timezone, locale: 'en-GB' });
// wireTime is 2026-10-17T16:00:00Z; a 25-minute typical run ends 16:25.
const estimate = (changes = {}) => ({ method: 'mean_last_5_successful', sample_count: 5, duration_seconds: 1500,
  ended_at: '2026-10-17T16:25:00.0000000Z', ...changes });
const item = (id, changes = {}) => ({ execution_id: id, folder_name: 'Folder', project_name: 'Project',
  package_name: 'Probe.dtsx', status: { code: 2, name: 'running' }, created_at: wireTime, started_at: wireTime,
  ended_at: null, duration_seconds: null, elapsed_seconds: 600, estimate: estimate(), warning_count: 0, error_count: 0,
  ...changes });
const estimatePage = rows => ({ ...envelope(rows), meta: { ...envelope().meta, from, to, as_of: wireTime,
  upper_id: '99', consistency: 'live', sort: 'execution_id', direction: 'desc', limit: 50,
  has_more: false, next_cursor: null } });
const estimateSelection = validateSelection(defaultSelection(estimateSettings), estimateSettings);

test('list rows accept a null or valid active estimate and reject missing, ended or malformed ones', () => {
  const ok = estimatePage([item('3'), item('2', { estimate: null }),
    item('1', { status: { code: 7, name: 'succeeded' }, ended_at: wireTime, duration_seconds: 0, estimate: null })]);
  assert.equal(readExecutionPage(ok, estimateSelection, estimateSettings, estimateDisplay), ok);
  const missing = item('1'); delete missing.estimate;
  const cases = [missing, item('1', { status: { code: 7, name: 'succeeded' }, ended_at: wireTime, duration_seconds: 0 }),
    item('1', { started_at: null, elapsed_seconds: null }),
    ...[{ method: 'mean' }, { sample_count: 0 }, { sample_count: 6 }, { duration_seconds: 0 },
      { ended_at: '2026-10-17T15:59:59.9999999Z' }].map(changes => item('1', { estimate: estimate(changes) }))];
  for (const row of cases) {
    assert.throws(() => readExecutionPage(estimatePage([row]), estimateSelection, estimateSettings, estimateDisplay),
      error => error instanceof ApiError && error.kind === 'invalid_response', JSON.stringify(row.estimate));
  }
});

test('before the first page of a relative preset arrives, the effective window is the one the read sent', async () => {
  const pending = deferred(), serverTime = '2026-11-30T12:00:00.0000000Z', sent = [];
  let elapsed = 0;
  const window = { from: '2026-11-23T12:00:00.0000000Z', to: serverTime };
  const owner = createOverview({ api: { get: async (resource, { params }) => {
    if (resource !== 'executions') return summary({}, window);
    sent.push({ from: params.from, to: params.to });
    return pending.promise;
  } }, metadata: settings, publish: () => {}, locale: 'en-GB', autoRefresh: false, serverTime, monotonicNow: () => elapsed });
  assert.equal(owner.effectiveWindow(), null, 'nothing applied yet');
  const applied = owner.apply(selection({ created: '7d' }));
  // A custom range opened now starts from the preset's bounds, ending at the server's current time.
  assert.deepEqual(owner.effectiveWindow(), { from: '2026-11-23T12:00:00.0000000Z', to: serverTime });
  assert.deepEqual(sent, [owner.effectiveWindow()], 'the same bounds the read sent');
  elapsed = 13 * 3600000;
  assert.deepEqual(owner.effectiveWindow(), sent[0], 'a slow read past midnight still prefills the bounds it sent');
  pending.resolve(page([row({ created_at: '2026-11-29T12:00:00.0000000Z', started_at: '2026-11-29T12:00:01.0000000Z' })],
    { ...window, as_of: serverTime, generated_at: serverTime }));
  await applied;
  elapsed = 3600000;
  assert.deepEqual(owner.effectiveWindow(), window, 'the loaded page decides once it arrives, not the advancing clock');
  // First page reads the preset's newer window over the rows on view: that window, not the rows' one, is prefilled.
  elapsed = 26 * 3600000;
  const again = owner.latest();
  assert.notDeepEqual(sent.at(-1), window);
  assert.deepEqual(owner.effectiveWindow(), sent.at(-1), 'the window First page reads');
  await again;
  owner.dispose();
  const published = [];
  const failing = createOverview({ api: { get: async (resource, { params }) => {
    if (resource !== 'executions') return summary({}, window);
    sent.push({ from: params.from, to: params.to });
    throw new ApiError('http', { status: 503, code: 'database_unavailable' });
  } }, metadata: settings, publish: state => published.push(state), locale: 'en-GB', autoRefresh: false, serverTime,
    monotonicNow: () => elapsed });
  await failing.apply(selection({ created: '7d' }));
  assert.equal(published.at(-1).error.status, 503); assert.equal(published.at(-1).phase, 'list-error');
  elapsed += 3600000;
  assert.deepEqual(failing.effectiveWindow(), sent.at(-1), 'after a failed read, the bounds that read sent');
  failing.dispose();
  // A server default window fixed by AS_OF_DATE: unknown until its page arrives, then the page's own bounds.
  const fixed = { from: '2026-01-01T00:00:00.0000000Z', to: '2026-01-02T00:00:00.0000000Z' }, first = deferred();
  const plain = createOverview({ api: { get: async resource => resource === 'executions' ? first.promise : summary({}, fixed) },
    metadata: settings, publish: () => {}, locale: 'en-GB', autoRefresh: false, serverTime, monotonicNow: () => 0 });
  const defaulted = plain.apply(selection());
  assert.equal(plain.effectiveWindow(), null, 'the server default window stays unknown until its page arrives');
  first.resolve(page([row({ created_at: '2026-01-01T12:00:00.0000000Z', started_at: '2026-01-01T12:00:01.0000000Z' })],
    { ...fixed, as_of: fixed.to, generated_at: serverTime }));
  await defaulted;
  assert.deepEqual(plain.effectiveWindow(), fixed, 'then the window the page reports');
  plain.dispose();
});

test('a deeper page and its expired-cursor fallback prefill the bounds each read sent', async t => {
  const serverTime = '2026-11-30T12:00:00.0000000Z', sent = [], reads = [];
  let elapsed = 0;
  const window = { from: '2026-11-23T12:00:00.0000000Z', to: serverTime };
  const owner = createOverview({ api: { get: (resource, { params }) => {
    if (resource !== 'executions') return Promise.resolve(summary({}, window));
    sent.push({ from: params.from, to: params.to, cursor: params.cursor ?? null });
    const read = deferred(); reads.push(read); return read.promise;
  } }, metadata: settings, publish: () => {}, locale: 'en-GB', autoRefresh: false, serverTime, monotonicNow: () => elapsed });
  t.after(() => owner.dispose());
  const rows = [row({ created_at: '2026-11-29T12:00:00.0000000Z', started_at: '2026-11-29T12:00:01.0000000Z' })];
  const applied = owner.apply(selection({ created: '7d' }));
  reads[0].resolve(page(rows, { ...window, as_of: serverTime, generated_at: serverTime, has_more: true, next_cursor: 'c1' }));
  await applied;
  elapsed = 13 * 3600000;
  const deeper = owner.next();
  assert.equal(sent.at(-1).cursor, 'c1');
  assert.deepEqual(owner.effectiveWindow(), window, 'a deeper page past midnight keeps the cohort bounds it sends');
  assert.deepEqual(owner.effectiveWindow(), { from: sent.at(-1).from, to: sent.at(-1).to });
  reads[1].reject(new ApiError('http', { status: 400, code: 'cursor_expired' }));
  // A bounded wait: a missing fallback fails here instead of hanging the suite.
  for (let turn = 0; turn < 10 && reads.length < 3; turn += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 3, 'the expired cursor starts one fallback read');
  assert.equal(sent.at(-1).cursor, null, 'the fallback reads page one again');
  assert.notDeepEqual(sent.at(-1).to, window.to, 'from the advanced clock');
  assert.deepEqual(owner.effectiveWindow(), { from: sent.at(-1).from, to: sent.at(-1).to }, 'the fallback read uses its own bounds');
  reads[2].resolve(page(rows, { from: sent.at(-1).from, to: sent.at(-1).to, as_of: sent.at(-1).to, generated_at: sent.at(-1).to }));
  await deeper;
  assert.deepEqual(owner.effectiveWindow(), { from: sent.at(-1).from, to: sent.at(-1).to });
});

test('the execution reader checks each order it can: values, missing values last and ties by ID in the direction', () => {
  const at = second => `2026-10-17T12:00:${String(second).padStart(2, '0')}.0000000Z`;
  const read = (rows, sort, direction) => readExecutionPage(page(rows, { sort, direction }),
    { ...selection(), sort, direction }, settings, display);
  // Times one 100-ns tick apart: a millisecond comparison would tie them and expect the IDs in order instead.
  const tick = n => `2026-10-17T12:00:01.000000${n}Z`;
  const r = (id, changes) => row({ execution_id: String(id), ...changes });
  const notStarted = { started_at: null, elapsed_seconds: null };
  const env = (folder, name) => ({ environment: { folder_name: folder, name } });
  // Each case: [sort, rows in a valid ascending order]; a descending page reverses present values and keeps missing
  // ones last, their IDs reversed too.
  const cases = [
    ['execution_id', [r(1), r(2), r(3)]],
    ['created_at', [r(2, { created_at: at(1) }), r(1, { created_at: at(2) }), r(3, { created_at: at(2) })]],
    ['created_at', [r(3, { created_at: tick(1) }), r(1, { created_at: tick(2) }), r(2, { created_at: tick(2) })]],
    ['started_at', [r(3, { started_at: tick(1) }), r(1, { started_at: tick(2) }), r(2, { started_at: tick(2) }),
      r(4, notStarted), r(6, notStarted)]],
    ['ended_at', [r(4, { ended_at: tick(3), elapsed_seconds: 0.0000002 }), r(2, { ended_at: tick(4), elapsed_seconds: 0.0000003 }),
      r(1, {})]],
    ['ended_at', [r(3, { ended_at: at(9), elapsed_seconds: 8 }), r(1, {}), r(2, {})]],
    ['status', [r(2, { status: { code: 1, name: 'created' }, started_at: null, elapsed_seconds: null }), r(1), r(3)]],
    ['logging_level', [r(3, { logging_level: { code: 0, name: 'none' } }), r(1, { logging_level: { code: 1, name: 'basic' } }),
      r(2, { logging_level: null }), r(4, { logging_level: null })]],
    ['warning_count', [r(3), r(4), r(1, { warning_count: 2 })]],
    ['error_count', [r(2, { error_count: 0 }), r(1), r(3)]],
  ];
  for (const [sort, rows] of cases) for (const direction of ['asc', 'desc']) {
    const present = rows.filter(item => overviewValue(item, sort) !== null), missing = rows.filter(item => !present.includes(item));
    const ordered = direction === 'asc' ? rows : [...present.reverse(), ...missing.reverse()];
    assert.doesNotThrow(() => read(ordered, sort, direction), `${sort} ${direction}`);
    for (let i = 0; i + 1 < ordered.length; i++) {
      const swapped = [...ordered]; [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      assert.throws(() => read(swapped, sort, direction), ApiError, `${sort} ${direction} swap ${i}`);
    }
  }
  // Names follow the catalog collation: differing names may come in any sequence, identical ones (trailing spaces
  // aside) go by ID, and a missing environment comes last.
  read([r(1, { project_name: 'b' }), r(2, { project_name: 'A' })], 'project_name', 'asc');
  assert.throws(() => read([r(2, { package_name: 'p' }), r(1, { package_name: 'p ' })], 'package_name', 'asc'), ApiError);
  // An environment orders by folder, then name, each missing last; a missing folder's rows still order by name.
  const environments = [r(4, env('a', 'a')), r(3, env('a', 'z')), r(5, env('a', null)), r(2, env('b', 'b')),
    r(6, env(null, 'x')), r(1, env(null, null)), r(7, env(null, null))];
  read(environments, 'environment', 'asc');
  read([2, 3, 4, 5, 6, 7, 1].map(id => environments.find(item => item.execution_id === String(id))), 'environment', 'desc');
  for (const rows of [[r(1, env(null, 'x')), r(2, env('a', 'a'))], [r(1, env('a', null)), r(2, env('a', 'b'))],
    [r(1, env(null, null)), r(2, env(null, 'x'))], [r(2, env('F ', 'e')), r(1, env('F', 'e'))],
    [r(2, env(null, null)), r(1, env(null, null))]]) {
    assert.throws(() => read(rows, 'environment', 'asc'), ApiError, JSON.stringify(rows.map(item => item.environment)));
  }
  // A folder repeated across a collation-equal one still keeps its missing names last, in either direction.
  for (const direction of ['asc', 'desc']) {
    assert.throws(() => read([r(1, env('F', null)), r(2, env('f', null)), r(3, env('F ', 'e'))], 'environment', direction), ApiError);
    // So does a collation-equal folder between two identical ones.
    for (const rows of [[r(1, env('F', null)), r(2, env('f', 'e')), r(3, env('F ', null))],
      [r(1, env('F', 'a')), r(2, env('f', null)), r(3, env('F ', 'z'))]]) {
      // Descending, the same keys carry descending IDs.
      const page = direction === 'asc' ? rows : rows.map((item, i) => ({ ...item, execution_id: String(3 - i) }));
      assert.throws(() => read(page, 'environment', direction), ApiError);
    }
    // Collation-equal pairs tie, so the two missing names follow the direction's ID order.
    read(direction === 'asc' ? [r(1, env('F', 'e')), r(2, env('f', null)), r(3, env('F', null))]
      : [r(1, env('F', 'e')), r(3, env('f', null)), r(2, env('F', null))], 'environment', direction);
  }
  read([r(2, env('F', 'e')), r(1, env('F', 'f'))], 'environment', 'asc');
  read([r(2, env(null, 'e')), r(1, env(null, 'f'))], 'environment', 'asc');
  // Rows between two identical folders share their folder, so overlapping spans form one group whose names tie by ID:
  // [folder, name, id] pages, each refused, then the same keys with their IDs in order accepted.
  const envPage = rows => rows.map(([folder, name, id]) => r(id, env(folder, name)));
  for (const [direction, refused, accepted] of [
    ['asc', [['F', 'e', 1], ['f', null, 3], ['F ', null, 2]], [['F', 'e', 1], ['f', null, 2], ['F ', null, 3]]],
    ['desc', [['F', 'e', 3], ['f', null, 1], ['F ', null, 2]], [['F', 'e', 1], ['f', null, 3], ['F ', null, 2]]],
    ['asc', [['F', 'n', 2], ['f', 'x', 3], ['F ', 'n', 1]], [['F', 'n', 1], ['F ', 'n', 2], ['f', 'x', 3]]],
    ['asc', [['A', 'n', 3], ['B', 'x', 4], ['A', 'y', 5], ['B', 'n', 1]], [['A', 'n', 1], ['B', 'x', 4], ['A', 'y', 5], ['B', 'n', 6]]],
    ['desc', [['B', 'n', 1], ['A', 'y', 5], ['B', 'x', 4], ['A', 'n', 3]], [['B', 'n', 6], ['A', 'y', 5], ['B', 'x', 4], ['A', 'n', 3]]],
  ]) {
    assert.throws(() => read(envPage(refused), 'environment', direction), ApiError, JSON.stringify(refused));
    assert.doesNotThrow(() => read(envPage(accepted), 'environment', direction), JSON.stringify(accepted));
  }
  // Duration pages are not checked: their times are read again after the rows are ranked.
  read([r(1, { ended_at: at(9), duration_seconds: 7.8765433, elapsed_seconds: 7.8765433 }), r(2, { ended_at: at(30),
    duration_seconds: 28.8765433, elapsed_seconds: 28.8765433 })], 'duration_seconds', 'desc');
});

function overviewValue(item, sort) {
  if (sort === 'started_at' || sort === 'ended_at') return item[sort];
  if (sort === 'logging_level') return item.logging_level;
  return 0;
}
