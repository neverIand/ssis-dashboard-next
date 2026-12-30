import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createDisplay } from '../src/display.js';
import { executableQuery, executableSorts, readExecutablePage } from '../src/executables.js';
import { deferred, metadata, wireTime } from './fixtures.js';
import { detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const display = createDisplay({ timeZone: 'Europe/London' });
const query = { sort: 'started_at', direction: 'asc', limit: 50 };
function setup(t, get, options = {}) {
  const states = [], calls = [];
  const owner = createDetailLoader({ metadata: metadata(), executionId: '17', autoRefresh: false, monotonicNow: () => Date.now(),
    ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } },
    publish: state => states.push(state) });
  t.after(() => owner.dispose());
  return { owner, calls, get state() { return states.at(-1); } };
}

test('executable DTO preserves invocation identities, exact text/times, NULL, zero and result vocabulary', () => {
  const page = executablePage([executable('9007199254740993', { name: null, package_path: null }),
    executable('9223372036854775807', { result: { code: -32768, name: 'unknown' },
      ended_at: wireTime, duration_seconds: 0, execution_path: '😀'.repeat(16384) })]);
  assert.equal(readExecutablePage(page, '17', query, metadata(), display), page);
  assert.equal(page.data[0].executable_id, page.data[1].executable_id);
  assert.equal(page.data[1].started_at, wireTime);
  for (const mutate of [p => { p.data[0].execution_id = '18'; }, p => { p.data[0].statistics_id = null; },
    p => { p.data[0].executable_id = '0'; }, p => { p.data[0].statistics_id = p.data[1].statistics_id; },
    p => { p.data[0].name = 'x'.repeat(4001); }, p => { p.data[0].execution_path = '😀'.repeat(16385); },
    p => { p.data[0].duration_seconds = 0; }, p => { p.data[0].result = { code: 0, name: 'succeeded' }; },
    p => { p.meta.sort = 'execution_id'; }, p => { p.meta.from = wireTime; },
    p => { p.meta.has_more = true; p.meta.next_cursor = ''; }, p => { p.meta.upper_id = '1'; }]) {
    const bad = structuredClone(page); mutate(bad);
    assert.throws(() => readExecutablePage(bad, '17', query, metadata(), display), error => error.kind === 'invalid_response');
  }
  for (const value of [{ ...query, sort: 'Name' }, { ...query, sort: 'execution_path' }, { ...query, limit: 201 }, { ...query, limit: 1.5 }]) {
    assert.throws(() => executableQuery(value, metadata()));
  }
});

test('section loads only when opened; paging and refresh retain query/path while order starts page one', async t => {
  const run = setup(t, async (resource, { params }) => resource.endsWith('/executables')
    ? executablePage([executable(params.cursor ? '2' : '1')], { ...params, has_more: !params.cursor,
      next_cursor: params.cursor ? null : 'entry-A' }) : detailResponse('17'));
  await run.owner.load();
  assert.equal(run.calls.length, 1);
  await run.owner.section('executables').select();
  assert.equal(run.calls.length, 2);
  await run.owner.section('executables').next();
  assert.equal(run.state.executables.pageNumber, 2);
  assert.equal(run.calls.at(-1).params.cursor, 'entry-A');
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(-2).map(call => call.resource), ['executions/17', 'executions/17/executables']);
  assert.equal(run.calls.at(-1).params.cursor, 'entry-A');
  await run.owner.section('executables').order({ sort: 'statistics_id', direction: 'desc', limit: 1 });
  assert.equal(run.calls.at(-1).params.cursor, undefined);
  assert.equal(run.state.executables.pageNumber, 1);
  assert.equal(run.state.executables.query.limit, 1);
  await run.owner.section('executables').select();
  await run.owner.refresh();
  assert.equal(run.calls.at(-1).resource, 'executions/17');
  assert.equal(run.state.executables.page, null);
});

test('one scheduler waits for base plus section and coalesces manual/paging/visibility actions', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const pending = deferred(); let sections = 0;
  const run = setup(t, async resource => !resource.endsWith('/executables') ? runningDetailResponse('17')
    : ++sections === 2 ? pending.promise : executablePage(),
  { autoRefresh: true, pollIntervalMs: 1000, maxPollIntervalMs: 10000 });
  await run.owner.load(); await run.owner.section('executables').select();
  t.mock.timers.tick(1000); await flush();
  assert.equal(run.state.busy, true);
  const count = run.calls.length;
  await run.owner.refresh(); await run.owner.section('executables').next();
  run.owner.setVisible(false); run.owner.setVisible(true);
  t.mock.timers.tick(1000); await flush();
  assert.equal(run.calls.length, count);
  pending.resolve(executablePage()); await flush();
  t.mock.timers.tick(0); await flush();
  assert.equal(run.calls.length, count, 'The active cycle covers return without an extra cycle');
  assert.equal(run.state.busy, false);
  assert.equal(run.state.poll.nextAt, 7000);
  t.mock.timers.tick(4999); await flush(); assert.equal(run.calls.length, count);
  t.mock.timers.tick(1); await flush(); assert.equal(run.calls.length, count + 2);
  assert.equal(run.state.poll.nextAt, 8000);
});

test('closing a pending section aborts it, removes data and rejects late denial after reopen', async t => {
  const late = deferred(); let attempts = 0;
  const run = setup(t, resource => resource.endsWith('/executables')
    ? ++attempts === 1 ? late.promise : executablePage() : Promise.resolve(detailResponse('17')));
  await run.owner.load(); const old = run.owner.section('executables').select();
  const signal = run.calls.at(-1).signal;
  await run.owner.section('executables').select();
  assert.equal(signal.aborted, true);
  assert.equal(run.state.executables.open, false);
  await run.owner.section('executables').select();
  const page = run.state.executables.page;
  late.reject(new ApiError('http', { status: 404 })); await old;
  assert.equal(run.state.executables.page, page);
  assert.equal(run.state.phase, 'ready');
});

test('an expired deep refresh resets once and never relabels its old page after fallback failure', async t => {
  let expired = false, fallbackFails = false;
  const run = setup(t, async (resource, { params }) => {
    if (!resource.endsWith('/executables')) return detailResponse('17');
    if (expired && params.cursor) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
    if (fallbackFails && !params.cursor) throw new ApiError('http', { status: 503 });
    return executablePage([executable(params.cursor ? '2' : '1')], { has_more: !params.cursor, next_cursor: params.cursor ? null : 'entry-A' });
  });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('executables').next();
  expired = fallbackFails = true;
  const before = run.calls.length;
  await run.owner.refresh();
  assert.equal(run.calls.length, before + 3);
  assert.equal(run.state.executables.pageNumber, 1);
  assert.equal(run.state.executables.page, null);
  assert.match(run.state.executables.notice, /Reset to page one/);
  fallbackFails = false; await run.owner.section('executables').retry();
  assert.equal(run.state.executables.page.data[0].statistics_id, '1');
});

test('section denial/malformed data clears that section; execution-scoped 404 clears the whole view', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  for (const failure of [new ApiError('http', { status: 403 }), new ApiError('invalid_response'),
    new ApiError('http', { status: 404 })]) {
    let failed = false;
    const run = setup(t, async resource => {
      if (!resource.endsWith('/executables')) return runningDetailResponse('17');
      if (failed) throw failure;
      return executablePage();
    }, { autoRefresh: true });
    await run.owner.load(); await run.owner.section('executables').select();
    failed = true; await run.owner.refresh();
    assert.equal(run.state.executables.page, null);
    assert.equal(run.state.response === null, failure.status === 404);
    assert.equal(run.state.poll.mode, 'blocked');
    const count = run.calls.length; t.mock.timers.tick(60000); await flush();
    assert.equal(run.calls.length, count);
    run.owner.dispose();
  }
});

test('a section deadline retains same-page data and disposal aborts its next request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let sections = 0, signal;
  const run = setup(t, (resource, options) => {
    if (!resource.endsWith('/executables')) return Promise.resolve(detailResponse('17'));
    if (++sections === 1) return Promise.resolve(executablePage());
    signal = options.signal;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  }, { timeoutMs: 1000 });
  await run.owner.load(); await run.owner.section('executables').select();
  const work = run.owner.refresh(); await flush();
  t.mock.timers.tick(1000); await work;
  assert.equal(run.state.executables.error.kind, 'timeout');
  assert.equal(run.state.executables.stale, true);
  const next = run.owner.section('executables').retry(); run.owner.dispose(); await next;
  assert.equal(signal.aborted, true);
});

test('base refresh failures gate sections and retain only transient same-execution observations', async t => {
  let failure = null;
  const run = setup(t, async resource => {
    if (resource.endsWith('/executables')) return executablePage();
    if (failure) throw failure;
    return detailResponse('17');
  });
  await run.owner.load(); await run.owner.section('executables').select();
  failure = new ApiError('http', { status: 503 });
  const count = run.calls.length; await run.owner.refresh();
  assert.equal(run.calls.length, count + 1);
  assert.equal(run.state.executables.stale, true);
  assert.equal(run.state.stale, true);
  failure = new ApiError('http', { status: 403 }); await run.owner.refresh();
  assert.equal(run.state.response, null);
  assert.equal(run.state.executables.page, null);
});

test('closing a denied section restores the base-only polling schedule', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let denied = false;
  const run = setup(t, async resource => {
    if (!resource.endsWith('/executables')) return runningDetailResponse('17');
    if (denied) throw new ApiError('http', { status: 403 });
    return executablePage();
  }, { autoRefresh: true, pollIntervalMs: 1000 });
  await run.owner.load(); await run.owner.section('executables').select();
  denied = true; await run.owner.refresh();
  assert.equal(run.state.poll.mode, 'blocked');
  await run.owner.section('executables').select();
  assert.equal(run.state.poll.mode, 'scheduled');
  const before = run.calls.length;
  t.mock.timers.tick(1000); await flush();
  assert.equal(run.calls.length, before + 1);
  assert.equal(run.calls.at(-1).resource, 'executions/17');
});

test('switching execution IDs rejects a previous section response, including an A to B to A path', async t => {
  const late = deferred(); let sections = 0;
  const run = setup(t, (resource) => {
    const id = resource.split('/')[1];
    return Promise.resolve(resource.endsWith('/executables') ? ++sections === 1 ? late.promise
      : executablePage([executable('1', { execution_id: id })]) : detailResponse(id));
  });
  await run.owner.load(); const old = run.owner.section('executables').select();
  await run.owner.select('18'); await run.owner.select('17');
  const page = run.state.executables.page;
  late.resolve(executablePage([executable('9')])); await old;
  assert.equal(run.state.executables.page, page);
  assert.equal(page.data[0].execution_id, '17');
});

test('an end before its start is accepted with a NULL duration', () => {
  const page = executablePage([executable('1', { ended_at: '2026-01-01T00:00:00.0000000Z', duration_seconds: null })]);
  assert.equal(readExecutablePage(page, '17', query, metadata(), display), page);
  assert.ok(page.data[0].ended_at < page.data[0].started_at);
});

test('every executable order is a valid query in both directions and has its header', () => {
  assert.deepEqual(executableSorts.map(item => item.key),
    ['started_at', 'statistics_id', 'name', 'ended_at', 'duration_seconds', 'result']);
  assert.ok(executableSorts.every(item => item.header));
  for (const { key } of executableSorts) for (const direction of ['asc', 'desc']) {
    assert.deepEqual(executableQuery({ sort: key, direction, limit: 7 }, metadata()), { sort: key, direction, limit: 7, result: null, q: null });
  }
});

test('the filters take a known result or none and text that the API accepts, and every row must have the result', () => {
  for (const [changes, expected] of [[{ result: 'success', q: ' % ' }, ['success', ' % ']], [{ result: 'none', q: '' }, ['none', null]], [{ q: '😀'.repeat(512) }, [null, '😀'.repeat(512)]]]) {
    const { result, q } = executableQuery({ ...query, ...changes }, metadata());
    assert.deepEqual([result, q], expected);
  }
  for (const changes of [{ result: 'failure' }, { result: 'unknown' }, { result: '' }, { result: 0 }, { q: 'x'.repeat(513) }, { q: 'x\0' }, { q: '\ud800' }, { q: 1 }]) {
    assert.throws(() => executableQuery({ ...query, ...changes }, metadata()), JSON.stringify(changes).slice(0, 20));
  }
  const success = executable('1', { result: { code: 0, name: 'success' } }), open = executable('2');
  const read = (result, ...rows) => readExecutablePage(executablePage(rows), '17', { ...query, result, q: null }, metadata(), display);
  assert.ok(read('success', success) && read('none', open) && read(null, success, open));
  for (const rows of [['success', open], ['none', success]]) assert.throws(() => read(...rows), error => error.kind === 'invalid_response');
});

test('the reader checks each order: values, missing values last, and ties by ID in the direction', () => {
  const time = second => `2026-10-16T12:00:${String(second).padStart(2, '0')}.0000000Z`;
  // The duration follows the two times, as the server reports it.
  const at = (id, changes) => {
    const row = executable(String(id), { started_at: time(0), ...changes });
    const seconds = row.started_at && row.ended_at ? (Date.parse(row.ended_at) - Date.parse(row.started_at)) / 1000 : null;
    return { ...row, duration_seconds: seconds === null || seconds < 0 ? null : seconds };
  };
  // The test metadata names only code 0.
  const code = value => ({ code: value, name: value === 0 ? 'success' : 'unknown' });
  // Each case: [sort, rows in ascending order (a valid page), one swap that breaks it].
  const cases = [
    ['started_at', [at(2, { started_at: time(1) }), at(1, { started_at: time(2) }), at(3, { started_at: time(2) }), at(4, { started_at: null })]],
    ['ended_at', [at(1, { ended_at: time(3) }), at(5, { ended_at: time(3) }), at(2, { ended_at: time(9) }), at(3), at(4)]],
    ['duration_seconds', [at(3, { ended_at: time(0) }), at(4, { ended_at: time(0) }), at(1, { ended_at: time(9) }),
      at(2), at(5), at(6, { started_at: time(5), ended_at: time(4) })]],
    ['result', [at(4, { result: code(0) }), at(9, { result: code(0) }), at(1, { result: code(3) }), at(2), at(3)]],
    ['statistics_id', [at(1), at(2), at(10)]],
  ];
  for (const [sort, rows] of cases) for (const direction of ['asc', 'desc']) {
    // A descending page reverses the values but keeps missing values last; tied IDs reverse too.
    const present = rows.filter(row => (sort === 'result' ? row.result : row[sort]) !== null && sort !== 'statistics_id');
    const missing = rows.filter(row => !present.includes(row));
    const ordered = direction === 'asc' ? rows : sort === 'statistics_id' ? [...rows].reverse()
      : [...present.reverse(), ...missing.reverse()];
    const valid = executablePage(ordered, { sort, direction });
    assert.equal(readExecutablePage(valid, '17', { sort, direction, limit: 50 }, metadata(), display), valid, `${sort} ${direction}`);
    for (let i = 0; i + 1 < ordered.length; i++) {
      const swapped = [...ordered]; [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      assert.throws(() => readExecutablePage(executablePage(swapped, { sort, direction }), '17', { sort, direction, limit: 50 },
        metadata(), display), error => error.kind === 'invalid_response', `${sort} ${direction} swap ${i}`);
    }
  }
});

test('names follow the catalog collation: only identical names, missing names last and their IDs are checked', () => {
  const read = (rows, direction) => readExecutablePage(executablePage(rows, { sort: 'name', direction }), '17',
    { sort: 'name', direction, limit: 50 }, metadata(), display);
  // Case and accents order differently under the catalog collation; the browser accepts either.
  read([executable('3', { name: 'b' }), executable('1', { name: 'A' }), executable('2', { name: 'Ä' }), executable('4', { name: null })], 'asc');
  read([executable('1', { name: 'A' }), executable('3', { name: 'b' }), executable('5', { name: 'A' }), executable('4', { name: null })], 'asc');
  read([executable('5', { name: 'A' }), executable('1', { name: 'A' }), executable('6', { name: null }), executable('2', { name: null })], 'desc');
  // A repeated name ties with everything between its occurrences, so that span follows the ID order.
  read([executable('1', { name: 'A' }), executable('2', { name: 'a' }), executable('3', { name: 'A' })], 'asc');
  for (const [rows, direction] of [
    [[executable('1', { name: 'A' }), executable('9', { name: 'a' }), executable('2', { name: 'A' })], 'asc'],
    [[executable('9', { name: 'A' }), executable('1', { name: 'a' }), executable('8', { name: 'A' })], 'desc'],
    [[executable('5', { name: 'A' }), executable('1', { name: 'A' })], 'asc'],
    [[executable('1', { name: 'A' }), executable('5', { name: 'A' })], 'desc'],
    [[executable('1', { name: null }), executable('2', { name: 'A' })], 'asc'],
    [[executable('2', { name: null }), executable('1', { name: null })], 'asc'],
    // SQL Server compares names without trailing spaces: 'A' and 'A ' tie.
    [[executable('2', { name: 'A' }), executable('1', { name: 'A ' })], 'asc'],
    [[executable('1', { name: 'A ' }), executable('2', { name: 'A' })], 'desc']]) {
    assert.throws(() => read(rows, direction), error => error.kind === 'invalid_response');
  }
});

test('long durations order by exact ticks even where JSON seconds round them together', () => {
  // Ticks since 1970 as a wire timestamp.
  const wire = ticks => `${new Date(Number(ticks / 10000n)).toISOString().slice(0, 19)}.${String(ticks % 10000000n).padStart(7, '0')}Z`;
  const start = 9466848000000000n, long = 5368709120000003n;
  const row = (id, ticks) => executable(id, { started_at: wire(start), ended_at: wire(start + ticks), duration_seconds: Number(`${ticks}e-7`) });
  const read = (rows, direction = 'asc') => readExecutablePage(executablePage(rows, { sort: 'duration_seconds', direction }), '17',
    { sort: 'duration_seconds', direction, limit: 50 }, metadata(), display);
  assert.equal(Number(long) / 1e7, Number(long + 1n) / 1e7);
  read([row('2', long), row('1', long + 1n)]);
  read([row('1', long + 1n), row('2', long)], 'desc');
  for (const [rows, direction] of [[[row('1', long + 1n), row('2', long)], 'asc'], [[row('2', long), row('1', long + 1n)], 'desc']]) {
    assert.throws(() => read(rows, direction), error => error.kind === 'invalid_response');
  }
  // Seconds that disagree with the two times, or a duration without both, fail the page.
  for (const changes of [{ duration_seconds: 1 }, { ended_at: null }, { started_at: wire(start + long + 2n) }]) {
    assert.throws(() => read([{ ...row('1', long), ...changes }]), error => error.kind === 'invalid_response');
  }
  assert.throws(() => read([row('1', 5n), { ...row('2', 5n), duration_seconds: 0.0000006 }]), error => error.kind === 'invalid_response');
  // Beyond 2^53 ticks the seconds must still be the correctly rounded value (as Python's ticks / 10^7), not
  // Number(ticks) / 1e7 rounded twice: 9007199254740993 ticks are 900719925.4740993 seconds.
  const beyond = 9007199254740993n, exact = { ...row('1', beyond), duration_seconds: 900719925.4740993 };
  read([exact]);
  // 900719925.4740992 is Number(beyond) / 1e7; 900719925.4740998 was accepted by a tolerance.
  for (const seconds of [900719925.4740998, 900719925.4740992]) {
    assert.throws(() => read([{ ...exact, duration_seconds: seconds }]), error => error.kind === 'invalid_response');
  }
});

test('a new order from page two starts page one, continues in that order, and an expired name cursor resets once keeping it', async t => {
  let expire = false;
  const run = setup(t, async (resource, { params }) => {
    if (!resource.endsWith('/executables')) return detailResponse('17');
    const { sort, direction, cursor, limit } = params;
    if (expire && cursor) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
    // Names that do not follow the IDs, sorted in the requested direction: name asc 3, 1, 2 and desc 2, 1, 3; every
    // start ties, so the start order follows the IDs.
    const names = { 1: 'B', 2: 'C', 3: 'A' }, key = id => sort === 'name' ? names[id] : Number(id);
    const ids = ['1', '2', '3'].sort((a, b) => (key(a) < key(b) ? -1 : 1) * (direction === 'desc' ? -1 : 1));
    const start = cursor ? Number(cursor.split(':').at(-1)) : 0, end = start + limit;
    return executablePage(ids.slice(start, end).map(id => executable(id, { name: names[id] })),
      { sort, direction, limit, has_more: end < ids.length, next_cursor: end < ids.length ? `${sort}:${direction}:${end}` : null });
  });
  const section = () => run.owner.section('executables');
  await run.owner.load(); await section().select();
  assert.deepEqual(run.state.executables.page.data.map(row => row.statistics_id), ['1', '2', '3']);
  assert.equal(run.state.executables.hasNext, false);
  await section().order({ limit: 1 }); await section().next();
  assert.equal(run.state.executables.pageNumber, 2); assert.equal(run.state.executables.page.data[0].statistics_id, '2');
  await section().order({ sort: 'name', direction: 'desc' });
  assert.deepEqual(run.calls.at(-1).params, { sort: 'name', direction: 'desc', limit: 1, result: null, q: null });
  assert.equal(run.state.executables.pageNumber, 1); assert.equal(run.state.executables.page.data[0].statistics_id, '2');
  await section().next();
  assert.deepEqual(run.calls.at(-1).params, { sort: 'name', direction: 'desc', limit: 1, result: null, q: null, cursor: 'name:desc:1' });
  assert.equal(run.state.executables.pageNumber, 2); assert.equal(run.state.executables.page.data[0].statistics_id, '1');
  expire = true; const start = run.calls.length; await run.owner.refresh();
  const reads = run.calls.slice(start).filter(call => call.resource.endsWith('/executables')).map(call => call.params);
  assert.deepEqual(reads, [{ sort: 'name', direction: 'desc', limit: 1, result: null, q: null, cursor: 'name:desc:1' }, { sort: 'name', direction: 'desc', limit: 1, result: null, q: null }]);
  assert.equal(run.state.executables.pageNumber, 1); assert.equal(run.state.executables.page.data[0].statistics_id, '2');
  assert.match(run.state.executables.notice, /expired or is no longer valid\. Reset to page one\./);
  assert.deepEqual(run.state.executables.query, { sort: 'name', direction: 'desc', limit: 1, result: null, q: null });
});
