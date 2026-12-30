import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createDisplay } from '../src/display.js';
import { childQuery, childSorts, readChildPage } from '../src/children.js';
import { mountDetail } from '../src/render-detail.js';
import { deferred, metadata, wireTime } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executablePage } from './executable-fixture.js';
import { child, childPage } from './child-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const query = { sort: 'started_at', direction: 'asc', limit: 50 };
const display = createDisplay({ timeZone: 'Europe/London' });
const resourcePage = resource => resource.endsWith('/children') ? childPage() : executablePage();
function setup(t, get, options = {}) {
  const states = [], calls = [];
  const owner = createDetailLoader({ executionId: '17', metadata: metadata(), autoRefresh: false, monotonicNow: () => Date.now(), ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } },
    publish: state => states.push(state) });
  t.after(() => owner.dispose());
  return { owner, calls, get state() { return states.at(-1); } };
}

test('child DTO preserves exact identities, pairing, seven-digit timing and unidentified coverage', () => {
  const page = childPage([child('9007199254740993', { source_name: '😀'.repeat(2000), source_type: -32768 }),
    child('9223372036854775807', { package_name: null, source_name: '', execution_path: '\\Parent\\' + '😀'.repeat(16376) })],
  { availability: 'unknown', has_unidentified_starts: true });
  assert.equal(readChildPage(page, '17', query, metadata(), display), page);
  const complete = childPage([child('1', { ended_at: wireTime, duration_seconds: 0, state: 'complete' })]);
  assert.equal(readChildPage(complete, '17', query, metadata(), display), complete);
  for (const mutate of [p => { p.data[0].observation_id = null; }, p => { p.data[0].execution_id = '18'; },
    p => { p.data[0].observation_id = p.data[1].observation_id; }, p => { p.meta.upper_id = '1'; },
    p => { p.data[0].package_name = ''; }, p => { p.data[0].source_name = '😀'.repeat(2001); },
    p => { p.data[0].execution_path = '\\Root'; }, p => { p.data[0].package_path = '\\Package '; },
    p => { p.data[0].source_type = 32768; }, p => { p.data[0].started_at = null; },
    p => { p.data[0].ended_at = wireTime; }, p => { p.data[0].duration_seconds = 0; },
    p => { p.data[0].state = 'succeeded'; }, p => { p.meta.has_unidentified_starts = null; },
    p => { p.meta.availability = 'available'; }, p => { p.meta.has_more = true; p.meta.next_cursor = ''; }]) {
    const bad = structuredClone(page); mutate(bad);
    assert.throws(() => readChildPage(bad, '17', query, metadata(), display), error => error.kind === 'invalid_response');
  }
  for (const changes of [{ ended_at: null }, { duration_seconds: null }, { ended_at: '2026-01-01T00:00:00.0000000Z' }]) {
    const bad = structuredClone(complete); Object.assign(bad.data[0], changes);
    assert.throws(() => readChildPage(bad, '17', query, metadata(), display));
  }
  for (const changes of [{ sort: 'statistics_id' }, { limit: 201 }, { direction: 'sideways' }]) {
    assert.throws(() => childQuery({ ...query, ...changes }, metadata()));
  }
});

test('two lazy sections retain independent page paths, orders and request budgets', async t => {
  const run = setup(t, async (resource, { params }) => resource.endsWith('/children')
    ? childPage([child(params.cursor ? '2' : '1')], { ...params, has_more: !params.cursor,
      next_cursor: params.cursor ? null : 'child-next' })
    : resource.endsWith('/executables') ? executablePage() : detailResponse('17'));
  await run.owner.load(); assert.equal(run.calls.length, 1);
  await run.owner.section('executables').select(); await run.owner.section('children').select(); await run.owner.section('children').next();
  assert.equal(run.state.children.pageNumber, 2); assert.equal(run.state.executables.pageNumber, 1);
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(-3).map(call => call.resource), ['executions/17', 'executions/17/executables', 'executions/17/children']);
  assert.equal(run.calls.at(-1).params.cursor, 'child-next');
  await run.owner.section('children').order({ sort: 'package_name', direction: 'desc', limit: 1 });
  assert.equal(run.state.children.pageNumber, 1); assert.equal(run.calls.at(-1).params.cursor, undefined);
  assert.equal(run.state.executables.page.data.length, 1);
  await run.owner.section('children').select(); await run.owner.refresh();
  assert.deepEqual(run.calls.slice(-2).map(call => call.resource), ['executions/17', 'executions/17/executables']);
});

test('opening a second section while busy queues it in the same serial cycle', async t => {
  const pending = deferred();
  const run = setup(t, resource => resource.endsWith('/executables') ? pending.promise
    : Promise.resolve(resource.endsWith('/children') ? childPage() : detailResponse('17')));
  await run.owner.load(); const opening = run.owner.section('executables').select();
  await run.owner.section('children').select(); assert.equal(run.calls.length, 2);
  pending.resolve(executablePage()); await opening;
  assert.equal(run.calls.length, 3); assert.equal(run.state.children.phase, 'ready');
});

test('closing an in-flight section preserves queued work and rejects its late execution denial', async t => {
  const pending = deferred(); let sections = 0;
  const current = setup(t, resource => resource === 'executions/17' ? Promise.resolve(detailResponse('17'))
    : resource.endsWith('/executables') && ++sections === 2 ? pending.promise : Promise.resolve(resourcePage(resource)));
  await current.owner.load(); await current.owner.section('executables').select(); await current.owner.section('children').select();
  const refresh = current.owner.refresh(); await flush();
  const signal = current.calls.at(-1).signal;
  await current.owner.section('executables').select();
  assert.equal(signal.aborted, true); assert.equal(current.state.children.phase, 'ready');
  const page = current.state.children.page;
  pending.reject(new ApiError('http', { status: 404 })); await refresh;
  assert.equal(current.state.children.page, page); assert.notEqual(current.state.response, null);
});

test('section denial does not prevent other reads; closing it restores polling; child 404 clears both tables', async t => {
  let failure = null;
  const run = setup(t, async resource => resource === 'executions/17' ? runningDetailResponse('17')
    : resource.endsWith('/children') && failure ? Promise.reject(failure) : resourcePage(resource), { autoRefresh: true });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('children').select();
  failure = new ApiError('http', { status: 403 }); await run.owner.refresh();
  assert.equal(run.state.children.page, null); assert.notEqual(run.state.executables.page, null);
  assert.equal(run.state.poll.mode, 'blocked');
  await run.owner.section('children').select(); assert.equal(run.state.poll.mode, 'scheduled');
  failure = null; await run.owner.section('children').select();
  failure = new ApiError('http', { status: 404 }); await run.owner.refresh();
  assert.equal(run.state.response, null); assert.equal(run.state.children.page, null); assert.equal(run.state.executables.page, null);
});

test('transient child error retains its page; expired child reset failure cannot relabel it or reset executables', async t => {
  let failure = null, childCalls = 0;
  const run = setup(t, async (resource, { params }) => {
    if (resource === 'executions/17') return detailResponse('17');
    if (resource.endsWith('/executables')) return executablePage();
    childCalls++;
    if (failure) throw failure;
    return childPage([child(params.cursor ? '2' : '1')], { ...params, has_more: !params.cursor, next_cursor: params.cursor ? null : 'next' });
  });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('children').select(); await run.owner.section('children').next();
  const old = run.state.children.page, executable = run.state.executables.page;
  failure = new ApiError('http', { status: 503 }); await run.owner.section('children').retry();
  assert.equal(run.state.children.page, old); assert.equal(run.state.children.stale, true);
  const count = childCalls;
  failure = new ApiError('http', { status: 400, code: 'cursor_expired' }); await run.owner.section('children').retry();
  assert.equal(childCalls, count + 2); assert.equal(run.state.children.page, null);
  assert.equal(run.state.children.pageNumber, 1); assert.match(run.state.children.notice, /Reset to page one/);
  assert.equal(run.state.executables.page, executable);
});

test('polling waits for both pages and coalesces manual and visible-return activation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const pending = deferred(); let childCalls = 0;
  const run = setup(t, resource => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17'))
    : resource.endsWith('/children') && ++childCalls === 2 ? pending.promise : Promise.resolve(resourcePage(resource)),
  { autoRefresh: true, pollIntervalMs: 1000 });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('children').select();
  t.mock.timers.tick(1000); await flush(); const count = run.calls.length;
  run.owner.refresh(); run.owner.section('children').next(); run.owner.setVisible(false); run.owner.setVisible(true);
  t.mock.timers.tick(1000); await flush(); assert.equal(run.calls.length, count);
  pending.resolve(childPage()); await flush(); t.mock.timers.tick(0); await flush();
  assert.equal(run.calls.length, count); assert.equal(run.state.busy, false);
  assert.equal(run.state.poll.nextAt, 7000);
  t.mock.timers.tick(4999); await flush(); assert.equal(run.calls.length, count);
  t.mock.timers.tick(1); await flush(); assert.equal(run.calls.length, count + 3);
});

test('child generations reject A to B to A late responses and disposal aborts the current page', async t => {
  const pending = deferred(); let calls = 0;
  const run = setup(t, resource => !resource.endsWith('/children') ? Promise.resolve(detailResponse(resource.split('/')[1]))
    : ++calls === 1 ? pending.promise : Promise.resolve(childPage([child('1', { execution_id: resource.split('/')[1] })])));
  await run.owner.load(); const old = run.owner.section('children').select();
  await run.owner.select('18'); await run.owner.select('17');
  const current = run.state.children.page;
  pending.reject(new ApiError('http', { status: 404 })); await old;
  assert.equal(run.state.children.page, current); assert.equal(run.state.executionId, '17');
});

test('disposal aborts a package-call read under way and drops its late answer', async t => {
  const pending = deferred();
  const run = setup(t, resource => resource.endsWith('/children') ? pending.promise : Promise.resolve(detailResponse('17')));
  await run.owner.load(); const read = run.owner.section('children').select();
  const { signal } = run.calls.at(-1), { state } = run;
  assert.equal(signal.aborted, false);
  run.owner.dispose(); assert.equal(signal.aborted, true);
  pending.resolve(childPage([child('1')])); await read;
  assert.equal(run.state, state);
});

test('keyed child rendering updates incomplete pairs without result links, retaining paths and moved focus', async t => {
  const dom = detailDOM(), pending = deferred(); let calls = 0;
  const screen = mountDetail(dom.root, { executionId: '17', appBase: '/app/', metadata: metadata(),
    api: { get: async resource => resource.endsWith('/children') ? ++calls === 1
      ? childPage([child(), child('2')], { availability: 'unknown', has_unidentified_starts: true }) : pending.promise : detailResponse('17') } });
  t.after(() => screen.dispose()); await flush();
  dom.get('children-toggle').dispatchEvent(new Event('click')); await flush();
  const row = dom.childBody.firstChild, paths = row.children[0].children[1], summary = paths.firstChild;
  assert.equal(dom.childBody.children.length, 2); assert.match(row.textContent, /End unconfirmed/);
  assert.equal(row.children.length, 5);
  assert.equal(row.children[0].firstChild.textContent, 'Child.dtsx'); assert.equal(summary.textContent, 'Details of Child.dtsx, event 1');
  assert.equal(row.children[0].children[2].textContent, 'Parent › Run[1] ');
  assert.equal(paths.children[1].children.at(-1).textContent, '\\Parent\\Run[1] ');
  assert.match(paths.textContent, /<b>Child 影狼<\/b>\r\nLine/);
  assert.equal(row.children[0].children[2].children.length, 0);
  assert.match(dom.get('children-status').textContent, /Some calls have no event ID and are not listed/);
  assert.match(dom.get('children-status').textContent, /^Page 1 · 2 calls · Some calls have no event ID and are not listed · Some may not be recorded$/);
  assert.equal(dom.get('children-status').dataset.whole, '', 'the note wraps');
  // Started and Ended are separate one-line cells.
  assert.equal(row.children[1].children.length, 1);
  assert.equal(row.children[2].textContent, '—');
  paths.open = true; summary.focus(); dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  dom.get('legacy-detail-link').focus(); dom.get('children-scroll').scrollLeft = 180;
  pending.resolve(childPage([child('1', { ended_at: wireTime, duration_seconds: 0, state: 'complete' }), child('3')])); await flush();
  assert.equal(dom.childBody.firstChild, row); assert.equal(paths.open, true);
  assert.equal(dom.document.activeElement, dom.get('legacy-detail-link')); assert.equal(dom.get('children-scroll').scrollLeft, 180);
  assert.equal(row.children[4].textContent, '', 'a matched start and end is the normal state'); assert.doesNotMatch(row.textContent, /Success|Succeeded|Executable ID/);
  assert.equal(row.children[4].firstChild.dataset.result, undefined);
  assert.equal(row.children[3].textContent, display.duration(0));
  assert.equal(row.children[2].firstChild.getAttribute('datetime'), wireTime);
});

test('visible call paths distinguish loops and tasks without merging repeated calls or claiming a total', async t => {
  const dom = detailDOM(), calls = [];
  const rows = [child('1', { execution_path: '\\Root\\Loop[1]\\Run\\Child' }),
    child('2', { execution_path: '\\Root\\Loop[2]\\Run\\Child' }),
    child('3', { execution_path: '\\Root\\ParallelB\\Child' }),
    child('4', { execution_path: '\\Root\\ParallelB\\Child', package_name: null, source_name: '', source_type: 0 })];
  const screen = mountDetail(dom.root, { executionId: '17', appBase: '/app/', metadata: metadata(),
    api: { get: async resource => { calls.push(resource); return resource.endsWith('/children')
      ? childPage(rows, { has_more: true, next_cursor: 'next' }) : detailResponse('17'); } } });
  t.after(() => screen.dispose()); await flush();
  assert.equal(calls.length, 2);
  dom.get('children-toggle').dispatchEvent(new Event('click')); await flush();
  assert.deepEqual(calls, ['executions/17', 'executions/17/executables', 'executions/17/children']);
  assert.equal(dom.childBody.children.length, 4);
  assert.deepEqual(dom.childBody.children.map(row => row.children[0].children[2].textContent), [
    'Root › Loop[1] › Run › Child', 'Root › Loop[2] › Run › Child',
    'Root › ParallelB › Child', 'Root › ParallelB › Child']);
  const missing = dom.childBody.children[3].children[0];
  assert.equal(missing.firstChild.textContent, '—');
  const details = missing.children[1].children[1];
  assert.equal(details.children[1].textContent, '4');
  assert.equal(details.children[3].textContent, '(empty)');
  assert.equal(details.children[5].textContent, '0');
  assert.equal(dom.get('children-status').textContent, 'Page 1 · 4 calls');
  assert.equal(dom.get('children-status').dataset.whole, undefined);
  assert.equal(dom.get('children-next').getAttribute('aria-disabled'), 'false');
});

test('disposing a detail view clears child rows and coverage', async t => {
  const dom = detailDOM();
  dom.window.location.hash = '#children';
  const get = async resource => resource.endsWith('/children')
    ? childPage(undefined, { availability: 'unknown', has_unidentified_starts: true }) : detailResponse('17');
  const screen = mountDetail(dom.root, { executionId: '17', appBase: '/app/', metadata: metadata(), api: { get } });
  t.after(screen.dispose);
  await flush();
  assert.match(dom.get('children-status').textContent, /Some calls have no event ID and are not listed/);
  assert.equal(dom.childBody.children.length, 1);
  screen.dispose();
  assert.equal(dom.childBody.children.length, 0);
  assert.equal(dom.get('children-status').textContent, '');
});

test('a child deadline retains only its prior page and releases the shared owner for retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let delayed = false;
  const run = setup(t, (resource, { signal }) => resource === 'executions/17' ? Promise.resolve(detailResponse('17'))
    : delayed && resource.endsWith('/children') ? new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new ApiError('network'))))
      : Promise.resolve(resourcePage(resource)), { timeoutMs: 20 });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('children').select();
  const old = run.state.children.page;
  delayed = true; const refreshing = run.owner.refresh(); await flush();
  t.mock.timers.tick(20); await refreshing;
  assert.equal(run.state.children.page, old); assert.equal(run.state.children.error.kind, 'timeout');
  assert.equal(run.state.busy, false); assert.notEqual(run.state.executables.page, null);
  delayed = false; await run.owner.section('children').retry(); assert.equal(run.state.children.error, null);
});

test('failure in one section does not skip the next, but a base denial gates and clears both', async t => {
  let failed = false, baseFailed = false;
  const run = setup(t, async resource => {
    if (resource === 'executions/17') {
      if (baseFailed) throw new ApiError('http', { status: 403 });
      return detailResponse('17');
    }
    if (resource.endsWith('/executables') && failed) throw new ApiError('http', { status: 403 });
    return resourcePage(resource);
  });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('children').select();
  failed = true; await run.owner.refresh();
  assert.equal(run.state.executables.page, null); assert.equal(run.state.children.phase, 'ready');
  const count = run.calls.length; baseFailed = true; await run.owner.refresh();
  assert.equal(run.calls.length, count + 1); assert.equal(run.state.response, null);
  assert.equal(run.state.children.page, null); assert.equal(run.state.executables.page, null);
});

test('an empty child page still reports unidentified coverage and offers a focused error fallback', async t => {
  const dom = detailDOM(); let failure = false;
  const screen = mountDetail(dom.root, { executionId: '17', appBase: '/app/', metadata: metadata(),
    api: { get: async resource => {
      if (!resource.endsWith('/children')) return detailResponse('17');
      if (failure) throw new ApiError('invalid_response');
      return childPage([], { availability: 'unknown', has_unidentified_starts: true });
    } } });
  t.after(() => screen.dispose()); await flush(); dom.get('children-toggle').dispatchEvent(new Event('click')); await flush();
  assert.equal(dom.childBody.textContent, 'Package calls were recorded, but none has an event ID, so none can be listed.');
  assert.match(dom.get('children-status').textContent, /Some calls have no event ID and are not listed/);
  failure = true; dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.equal(dom.get('execution-detail').hidden, false); assert.doesNotMatch(dom.childBody.textContent, /Child.dtsx/);
});

// S4: every package-call order.

test('every package-call order is a valid query in both directions and has its header', () => {
  assert.deepEqual(childSorts.map(item => item.key), ['started_at', 'package_name', 'ended_at', 'duration_seconds', 'state']);
  assert.ok(childSorts.every(item => item.header));
  for (const { key } of childSorts) for (const direction of ['asc', 'desc']) {
    assert.deepEqual(childQuery({ sort: key, direction, limit: 7 }, metadata()), { sort: key, direction, limit: 7 });
  }
  for (const sort of ['Package_name', 'result', 'name', 'source_name', 'observation_id']) assert.throws(() => childQuery({ ...query, sort }, metadata()));
});

const second = value => `2026-10-16T12:00:${String(value).padStart(2, '0')}.0000000Z`;
// A call that started at `start` and, given an end, was paired with it; the duration follows the two times.
const call = (id, start, end = null, changes = {}) => child(String(id), {
  started_at: second(start), ended_at: end === null ? null : second(end), duration_seconds: end === null ? null : end - start,
  state: end === null ? 'incomplete' : 'complete', ...changes });
const readOrder = (rows, sort, direction) => readChildPage(childPage(rows, { sort, direction }), '17',
  { sort, direction, limit: 50 }, metadata(), display);

test('the package-call reader checks each order: values, missing values last, and ties by ID in the direction', () => {
  // Each case: [sort, rows in ascending order (a valid page), whether a missing key sorts last].
  const cases = [
    ['started_at', [call(2, 1), call(1, 2), call(3, 2)]],
    ['ended_at', [call(1, 0, 3), call(5, 1, 3), call(2, 0, 9), call(3, 0), call(4, 0)]],
    ['duration_seconds', [call(3, 4, 4), call(4, 4, 4), call(1, 0, 9), call(2, 0), call(5, 0)]],
    ['state', [call(4, 0, 1), call(9, 0, 1), call(1, 0), call(2, 0)]],
  ];
  for (const [sort, rows] of cases) for (const direction of ['asc', 'desc']) {
    // A descending page reverses the values but keeps missing values last; tied IDs reverse too. State has no
    // missing value: incomplete is its larger value.
    const present = rows.filter(row => ['state', 'started_at'].includes(sort) || row[sort] !== null);
    const missing = rows.filter(row => !present.includes(row));
    const ordered = direction === 'asc' ? rows : [...present.reverse(), ...missing.reverse()];
    const valid = childPage(ordered, { sort, direction });
    assert.equal(readChildPage(valid, '17', { sort, direction, limit: 50 }, metadata(), display), valid, `${sort} ${direction}`);
    for (let i = 0; i + 1 < ordered.length; i++) {
      const swapped = [...ordered]; [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      assert.throws(() => readOrder(swapped, sort, direction), error => error.kind === 'invalid_response', `${sort} ${direction} swap ${i}`);
    }
  }
});

test('package names follow the catalog collation: only identical names, missing names last and their IDs are checked', () => {
  const named = (id, name) => call(id, 0, null, { package_name: name });
  // Case and accents order differently under the catalog collation; the browser accepts either.
  readOrder([named(3, 'b'), named(1, 'A'), named(2, 'Ä'), named(4, null)], 'package_name', 'asc');
  readOrder([named(5, 'A'), named(1, 'A'), named(6, null), named(2, null)], 'package_name', 'desc');
  // A repeated name ties with everything between its occurrences, so that span follows the ID order.
  readOrder([named(1, 'A'), named(2, 'a'), named(3, 'A')], 'package_name', 'asc');
  for (const [rows, direction] of [
    [[named(1, 'A'), named(9, 'a'), named(2, 'A')], 'asc'], [[named(9, 'A'), named(1, 'a'), named(8, 'A')], 'desc'],
    [[named(5, 'A'), named(1, 'A')], 'asc'], [[named(1, null), named(2, 'A')], 'asc'], [[named(2, null), named(1, null)], 'asc'],
    // SQL Server compares names without trailing spaces: 'A' and 'A ' tie, so their IDs follow the direction.
    [[named(2, 'A'), named(1, 'A ')], 'asc'], [[named(1, 'A  '), named(2, 'A')], 'desc'],
    [[named(1, 'A '), named(9, 'b'), named(2, 'A')], 'asc']]) {
    assert.throws(() => readOrder(rows, 'package_name', direction), error => error.kind === 'invalid_response');
  }
  readOrder([named(1, 'A '), named(2, 'A')], 'package_name', 'asc');
  readOrder([named(2, 'A'), named(1, 'A ')], 'package_name', 'desc');
  // Only trailing spaces: a leading space is a different name.
  readOrder([named(2, ' A'), named(1, 'A')], 'package_name', 'asc');
});

test('package-call durations order by exact ticks and the seconds must be their value', () => {
  const wire = ticks => `${new Date(Number(ticks / 10000n)).toISOString().slice(0, 19)}.${String(ticks % 10000000n).padStart(7, '0')}Z`;
  const start = 9466848000000000n, long = 5368709120000003n;
  const row = (id, ticks) => child(id, { started_at: wire(start), ended_at: wire(start + ticks), duration_seconds: Number(`${ticks}e-7`),
    state: 'complete' });
  assert.equal(Number(long) / 1e7, Number(long + 1n) / 1e7);
  readOrder([row('2', long), row('1', long + 1n)], 'duration_seconds', 'asc');
  readOrder([row('1', long + 1n), row('2', long)], 'duration_seconds', 'desc');
  assert.throws(() => readOrder([row('1', long + 1n), row('2', long)], 'duration_seconds', 'asc'), error => error.kind === 'invalid_response');
  for (const sort of ['duration_seconds', 'started_at']) {
    assert.throws(() => readOrder([{ ...row('1', 5n), duration_seconds: 0.0000006 }], sort, 'asc'), error => error.kind === 'invalid_response');
  }
  const beyond = 9007199254740993n;
  readOrder([{ ...row('1', beyond), duration_seconds: 900719925.4740993 }], 'duration_seconds', 'asc');
  assert.throws(() => readOrder([{ ...row('1', beyond), duration_seconds: 900719925.4740992 }], 'duration_seconds', 'asc'),
    error => error.kind === 'invalid_response');
});

test('a new package-call order from page two starts page one, continues, and an expired name cursor resets once keeping it', async t => {
  let expire = false;
  const run = setup(t, async (resource, { params }) => {
    if (!resource.endsWith('/children')) return resource.endsWith('/executables') ? executablePage() : detailResponse('17');
    const { sort, direction, cursor, limit } = params;
    if (expire && cursor) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
    // Names that do not follow the IDs, sorted in the requested direction: name asc 3, 1, 2 and desc 2, 1, 3; every
    // start ties, so the start order follows the IDs.
    const names = { 1: 'B', 2: 'C', 3: 'A' }, key = id => sort === 'package_name' ? names[id] : Number(id);
    const ids = ['1', '2', '3'].sort((a, b) => (key(a) < key(b) ? -1 : 1) * (direction === 'desc' ? -1 : 1));
    const start = cursor ? Number(cursor.split(':').at(-1)) : 0, end = start + limit;
    return childPage(ids.slice(start, end).map(id => child(id, { package_name: names[id] })),
      { sort, direction, limit, has_more: end < ids.length, next_cursor: end < ids.length ? `${sort}:${direction}:${end}` : null });
  });
  const section = () => run.owner.section('children');
  await run.owner.load(); await section().select();
  assert.deepEqual(run.state.children.page.data.map(row => row.observation_id), ['1', '2', '3']);
  await section().order({ limit: 1 }); await section().next();
  assert.equal(run.state.children.pageNumber, 2); assert.equal(run.state.children.page.data[0].observation_id, '2');
  await section().order({ sort: 'package_name', direction: 'desc' });
  assert.deepEqual(run.calls.at(-1).params, { sort: 'package_name', direction: 'desc', limit: 1 });
  assert.equal(run.state.children.pageNumber, 1); assert.equal(run.state.children.page.data[0].observation_id, '2');
  await section().next();
  assert.deepEqual(run.calls.at(-1).params, { sort: 'package_name', direction: 'desc', limit: 1, cursor: 'package_name:desc:1' });
  assert.equal(run.state.children.pageNumber, 2); assert.equal(run.state.children.page.data[0].observation_id, '1');
  expire = true; const start = run.calls.length; await run.owner.refresh();
  const reads = run.calls.slice(start).filter(call => call.resource.endsWith('/children')).map(call => call.params);
  assert.deepEqual(reads, [{ sort: 'package_name', direction: 'desc', limit: 1, cursor: 'package_name:desc:1' },
    { sort: 'package_name', direction: 'desc', limit: 1 }]);
  assert.equal(run.state.children.pageNumber, 1); assert.equal(run.state.children.page.data[0].observation_id, '2');
  assert.match(run.state.children.notice, /expired or is no longer valid\. Reset to page one\./);
  assert.deepEqual(run.state.children.query, { sort: 'package_name', direction: 'desc', limit: 1 });
});
