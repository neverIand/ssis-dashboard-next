import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { deferred, metadata } from './fixtures.js';
import { detailResponse, runningDetailResponse, detailDOM } from './detail-fixture.js';
import { executablePage } from './executable-fixture.js';
import { mountDetail } from '../src/render-detail.js';
import { childPage } from './child-fixture.js';
import { eventMetadata, eventPage, eventRow } from './event-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
function setup(t, get, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const states = [], calls = [];
  const owner = createDetailLoader({ executionId: '17', metadata: metadata(), monotonicNow: () => Date.now(),
    pollIntervalMs: 1000, maxPollIntervalMs: 10000, ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } },
    publish: state => states.push(state) });
  t.after(() => owner.dispose());
  return { owner, states, calls, get state() { return states.at(-1); } };
}

test('detail polling and manual activation share one completion-based operation', async t => {
  const second = deferred();
  let count = 0;
  const run = setup(t, () => ++count === 2 ? second.promise : runningDetailResponse('17'));
  await run.owner.load();
  assert.equal(run.state.poll.nextAt, 1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(run.state.busy, true);
  assert.equal(run.state.stale, true);
  await run.owner.refresh();
  await run.owner.load();
  t.mock.timers.tick(4000);
  assert.equal(run.calls.length, 2);
  second.resolve(runningDetailResponse('17'));
  await flush();
  assert.equal(run.state.phase, 'ready');
  assert.equal(run.state.poll.nextAt, 15000); // The slow cycle cost is capped at 10 seconds.
});

test('detail short hide/returns keep the original due time and overdue return starts one cycle', async t => {
  const run = setup(t, () => runningDetailResponse('17'));
  await run.owner.load();
  run.owner.setVisible(false);
  t.mock.timers.tick(500);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, 1000);
  t.mock.timers.tick(0); await flush();
  assert.equal(run.calls.length, 1);
  run.owner.setVisible(false);
  t.mock.timers.tick(499);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, 1000);
  t.mock.timers.tick(1); await flush();
  assert.equal(run.calls.length, 2);
  run.owner.setVisible(false);
  t.mock.timers.tick(2000); await flush();
  assert.equal(run.calls.length, 2);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, 3000);
  t.mock.timers.tick(0); await flush();
  assert.equal(run.calls.length, 3);
  assert.equal(run.state.poll.nextAt, 4000);
});

test('only transient same-ID failures retain their observed data and back off', async t => {
  let failure = null;
  const run = setup(t, async () => { if (failure) throw failure; return runningDetailResponse('17'); });
  await run.owner.load();
  const first = run.state.response;
  failure = new ApiError('http', { status: 503 });
  await run.owner.refresh();
  assert.equal(run.state.response, first);
  assert.equal(run.state.stale, true);
  assert.equal(run.state.poll.delayMs, 1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(run.state.poll.delayMs, 2000);
  failure = null;
  await run.owner.refresh();
  assert.equal(run.state.stale, false);
  assert.equal(run.state.poll.failures, 0);
});

test('denial, absence and malformed responses clear protected data and stop automatic retry', async t => {
  const run = setup(t, async () => runningDetailResponse('17'));
  await run.owner.load();
  run.owner.dispose();
  for (const status of [401, 403, 404, 'invalid']) {
    const states = [];
    let attempts = 0;
    const owner = createDetailLoader({ executionId: '17', metadata: metadata(), monotonicNow: () => Date.now(), pollIntervalMs: 1000,
      api: { async get() {
        if (++attempts === 1) return runningDetailResponse('17');
        if (status === 'invalid') return runningDetailResponse('18');
        throw new ApiError('http', { status });
      } }, publish: state => states.push(state) });
    await owner.load();
    await owner.refresh();
    assert.equal(states.at(-1).response, null);
    assert.equal(states.at(-1).stale, false);
    assert.equal(states.at(-1).poll.mode, 'blocked');
    t.mock.timers.tick(60000);
    await flush();
    assert.equal(attempts, 2);
    owner.dispose();
  }
});

test('late A success or denial cannot overwrite B, including A to B to A navigation', async t => {
  for (const lateFailure of [false, true]) {
    const late = deferred();
    let attempt = 0;
    const run = setupRace(t, (resource) => ++attempt === 1 ? late.promise : runningDetailResponse(resource.split('/').at(-1)));
    const old = run.owner.load();
    const oldSignal = run.calls[0].signal;
    await run.owner.select('18');
    assert.equal(oldSignal.aborted, true);
    assert.equal(run.state.executionId, '18');
    assert.equal(run.state.response.data.execution_id, '18');
    await run.owner.select('17');
    const latest = run.state.response;
    if (lateFailure) late.reject(new ApiError('http', { status: 403 }));
    else late.resolve(runningDetailResponse('17'));
    await old;
    assert.equal(run.state.response, latest);
    assert.equal(run.state.poll.mode, 'scheduled');
    run.owner.dispose();
  }
});

function setupRace(t, get) {
  const states = [], calls = [];
  const owner = createDetailLoader({ executionId: '17', metadata: metadata(), monotonicNow: () => Date.now(),
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } },
    publish: state => states.push(state) });
  t.after(() => owner.dispose());
  return { owner, calls, get state() { return states.at(-1); } };
}

test('switching IDs clears an old transient observation before new request completion', async t => {
  const pending = deferred();
  let attempts = 0;
  const run = setup(t, async () => ++attempts === 1 ? runningDetailResponse('17') : pending.promise);
  await run.owner.load();
  const request = run.owner.select('18');
  assert.equal(run.state.response, null);
  assert.equal(run.state.executionId, '18');
  pending.reject(new ApiError('http', { status: 503 }));
  await request;
  assert.equal(run.state.response, null);
  assert.equal(run.state.stale, false);
});

test('pause, resume and visibility recovery coalesce with a pending detail refresh', async t => {
  const pending = deferred();
  let attempts = 0;
  const run = setup(t, () => ++attempts === 2 ? pending.promise : runningDetailResponse('17'));
  await run.owner.load();
  run.owner.togglePolling();
  run.owner.setVisible(false);
  run.owner.setVisible(true);
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(attempts, 1);
  const work = run.owner.refresh();
  run.owner.togglePolling();
  run.owner.setVisible(false);
  run.owner.setVisible(true);
  run.owner.setVisible(true);
  assert.equal(attempts, 2);
  pending.resolve(runningDetailResponse('17'));
  await work;
  t.mock.timers.tick(0);
  await flush();
  assert.equal(attempts, 2);
  assert.equal(run.state.poll.nextAt, 11000);
  t.mock.timers.tick(999); await flush();
  assert.equal(attempts, 2);
  t.mock.timers.tick(1); await flush();
  assert.equal(attempts, 3);
  assert.equal(run.state.poll.nextAt, 12000);
});

test('detail deadline retains only same-ID data, then disposal aborts pending work and polling', async t => {
  let attempts = 0, signal;
  const run = setup(t, (resource, options) => {
    signal = options.signal;
    if (++attempts === 1) return runningDetailResponse('17');
    return new Promise((resolve, reject) => signal.addEventListener('abort',
      () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  }, { timeoutMs: 10000 });
  await run.owner.load();
  const request = run.owner.refresh();
  t.mock.timers.tick(10000);
  await request;
  assert.equal(signal.aborted, true);
  assert.equal(run.state.error.kind, 'timeout');
  assert.equal(run.state.stale, true);
  const work = run.owner.refresh();
  const stateCount = run.states.length;
  run.owner.dispose();
  assert.equal(signal.aborted, true);
  await work;
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(attempts, 3);
  assert.equal(run.states.length, stateCount);
});

test('an ended initial load completes its active tab and never schedules automatic work', async t => {
  const run = setup(t, resource => resource.endsWith('/executables') ? executablePage() : detailResponse('17'),
    { initialTab: {} });
  await run.owner.load();
  assert.equal(run.state.phase, 'ready');
  assert.equal(run.state.executables.phase, 'ready');
  assert.equal(run.state.terminal, true);
  assert.equal(run.state.poll.nextAt, null);
  run.owner.setVisible(false);
  run.owner.setVisible(true);
  run.owner.togglePolling();
  assert.equal(run.state.poll.paused, false);
  t.mock.timers.tick(600000);
  await flush();
  assert.deepEqual(run.calls.map(call => call.resource), ['executions/17', 'executions/17/executables']);
});

test('a running to ended automatic cycle finishes its tab, then stops even after a visible return during the tab read', async t => {
  const pending = deferred();
  let baseReads = 0, sectionReads = 0;
  const run = setup(t, resource => resource.endsWith('/executables')
    ? ++sectionReads === 2 ? pending.promise : executablePage()
    : ++baseReads === 1 ? runningDetailResponse('17') : detailResponse('17'), { initialTab: {} });
  await run.owner.load();
  assert.equal(run.state.poll.nextAt, 1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(run.state.terminal, true);
  assert.equal(run.state.busy, true);
  assert.equal(run.calls.length, 4);
  run.owner.setVisible(false);
  run.owner.setVisible(true);
  pending.resolve(executablePage());
  await flush();
  assert.equal(run.state.busy, false);
  assert.equal(run.state.executables.phase, 'ready');
  assert.equal(run.state.poll.nextAt, null);
  t.mock.timers.tick(600000);
  await flush();
  assert.equal(run.calls.length, 4);
});

test('terminal base failures retain polling eligibility even when protected data is cleared', async t => {
  let failure = null;
  const run = setup(t, () => { if (failure) throw failure; return detailResponse('17'); });
  await run.owner.load();
  for (const error of [new ApiError('network'), new ApiError('timeout'), new ApiError('http', { status: 503 }),
    new ApiError('http', { status: 403 }), new ApiError('invalid_response')]) {
    failure = error;
    await run.owner.refresh();
    assert.equal(run.state.terminal, true);
    assert.equal(run.state.poll.nextAt, null);
    run.owner.setVisible(false);
    run.owner.setVisible(true);
    const before = run.calls.length;
    t.mock.timers.tick(600000);
    await flush();
    assert.equal(run.calls.length, before);
  }
  assert.equal(run.state.response, null);
});

test('a terminal cycle with a transient active-tab failure does not schedule backoff', async t => {
  const run = setup(t, resource => {
    if (resource.endsWith('/executables')) throw new ApiError('http', { status: 503 });
    return detailResponse('17');
  }, { initialTab: {} });
  await run.owner.load();
  assert.equal(run.state.executables.phase, 'error');
  assert.equal(run.state.terminal, true);
  assert.equal(run.state.poll.nextAt, null);
  t.mock.timers.tick(600000);
  await flush();
  assert.equal(run.calls.length, 2);
});

test('manual Refresh still makes two reads while terminal, and a successful running read re-enables polling', async t => {
  let ended = true;
  const run = setup(t, resource => resource.endsWith('/executables') ? executablePage()
    : ended ? detailResponse('17') : runningDetailResponse('17'), { initialTab: {} });
  await run.owner.load();
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(2).map(call => call.resource), ['executions/17', 'executions/17/executables']);
  assert.equal(run.state.poll.nextAt, null);
  ended = false;
  await run.owner.refresh();
  assert.equal(run.state.terminal, false);
  assert.equal(run.state.poll.nextAt, 1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(run.calls.length, 8);
});

test('a late ended response cannot stop the newly selected running execution', async t => {
  const pending = deferred();
  const run = setup(t, resource => resource === 'executions/17' ? pending.promise : runningDetailResponse('18'));
  const old = run.owner.load();
  await run.owner.select('18');
  pending.resolve(detailResponse('17'));
  await old;
  assert.equal(run.state.executionId, '18');
  assert.equal(run.state.terminal, false);
  assert.equal(run.state.poll.nextAt, 1000);
});

test('selecting a running execution after an ended execution restores normal scheduling', async t => {
  const run = setup(t, resource => resource === 'executions/17' ? detailResponse('17') : runningDetailResponse('18'));
  await run.owner.load();
  assert.equal(run.state.terminal, true);
  await run.owner.select('18');
  assert.equal(run.state.terminal, false);
  assert.equal(run.state.poll.nextAt, 1000);
});

const click = node => node.dispatchEvent(new Event('click'));
function mount(dom, settings, get) {
  return mountDetail(dom.root, { metadata: settings, executionId: '17', appBase: '/app/', api: { get } });
}
const reply = resource => resource.endsWith('/executables') ? executablePage()
  : resource.endsWith('/children') ? childPage() : detailResponse('17');

test('after a failed base refresh a newly opened section offers Retry, which reloads the base first', async t => {
  const dom = detailDOM(), calls = []; let fail = false;
  dom.window.location.hash = '#executables';
  const view = mount(dom, metadata(), async resource => {
    calls.push(resource);
    if (fail) throw new ApiError('network');
    return reply(resource);
  });
  t.after(view.dispose); await flush();
  fail = true; click(dom.get('detail-refresh')); await flush();
  click(dom.get('children-toggle')); await flush();
  assert.equal(dom.get('children-status').textContent, '⚠\uFE0E Request failed.');
  assert.equal(dom.childBody.textContent, 'Unable to connect. Try again.');
  assert.equal(dom.get('children-retry').hidden, false);
  fail = false; calls.length = 0;
  click(dom.get('children-retry')); await flush();
  assert.deepEqual(calls, ['executions/17', 'executions/17/children']);
  assert.equal(dom.get('children-retry').hidden, true);
  assert.equal(dom.childBody.children.length, 1);
});

test('retrying a failed base read drops the old failure of a section without rows until the next one', async t => {
  const dom = detailDOM(), next = deferred(), first = 'a'.repeat(32), second = 'b'.repeat(32);
  let requestId = null;
  dom.window.location.hash = '#executables';
  const view = mount(dom, metadata(), async resource => {
    if (requestId === second) return next.promise;
    if (requestId) throw new ApiError('http', { status: 503, requestId });
    return reply(resource);
  });
  t.after(view.dispose); await flush();
  requestId = first; click(dom.get('detail-refresh')); await flush();
  click(dom.get('children-toggle')); await flush();
  const status = dom.get('children-status');
  assert.equal(status.textContent, '⚠\uFE0E Request failed.');
  assert.match(dom.childBody.textContent, /Request ID: a{32}$/);
  requestId = second; click(dom.get('children-retry')); await flush();
  assert.equal(status.textContent, 'Retrying…');
  assert.doesNotMatch(status.title + dom.childBody.textContent, /a{32}/);
  assert.equal(dom.get('children-retry').hidden, false);
  next.reject(new ApiError('http', { status: 503, requestId: second })); await flush();
  assert.equal(status.textContent, '⚠\uFE0E Request failed.');
  assert.match(dom.childBody.textContent, /Request ID: b{32}$/);
  assert.match(status.title, /Request ID: b{32}$/);
});

test('retrying a failed base read drops the old failure of a section that kept its rows as well', async t => {
  const dom = detailDOM(), next = deferred();
  let phase = 'up';
  dom.window.location.hash = '#executables';
  const view = mount(dom, metadata(), async resource => {
    if (phase === 'retry') return next.promise;
    if (phase === 'down') throw new ApiError('http', { status: 503, requestId: 'a'.repeat(32) });
    return reply(resource);
  });
  t.after(view.dispose); await flush();
  const status = dom.get('executables-status'), rows = dom.body.textContent;
  phase = 'down'; click(dom.get('detail-refresh')); await flush();
  assert.match(status.textContent, /^⚠\uFE0E Request failed\. Previous executable page shown\./);
  phase = 'retry'; click(dom.get('executables-retry')); await flush();
  assert.match(status.textContent, /^Retrying… Previous executable page shown\./);
  assert.doesNotMatch(status.title, /a{32}/);
  assert.equal(dom.body.textContent, rows);
  next.reject(new ApiError('http', { status: 503, requestId: 'b'.repeat(32) })); await flush();
  assert.match(status.textContent, /^⚠\uFE0E Request failed\./); assert.match(status.title, /b{32}/);
});

test('a section page move that fails temporarily keeps its target for Retry and refresh; Latest and lasting failures drop it', async t => {
  let fail = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, (resource, { params }) => {
    if (resource === 'executions/17') return detailResponse('17');
    if (fail) { const error = fail; fail = null; return Promise.reject(error); }
    const index = at[params.cursor];
    return eventPage([eventRow(String(index))], { ...params, has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null });
  }, { metadata: eventMetadata(), initialTab: { tab: 'events', kind: 'all' }, autoRefresh: false });
  const events = run.owner.section('events');
  const outage = () => new ApiError('http', { status: 503, code: 'database_unavailable' });
  const lastCursor = () => run.calls.at(-1).params.cursor;
  const shown = () => [run.state.events.phase, run.state.events.pageNumber, run.state.events.page?.data[0].event_id];
  await run.owner.load();
  await events.next();
  assert.deepEqual(shown(), ['ready', 2, '2']);

  fail = outage();
  await events.next();
  assert.equal(lastCursor(), 'c3');
  assert.deepEqual(shown(), ['error', 2, undefined]);
  await events.retry();
  assert.equal(lastCursor(), 'c3');
  assert.deepEqual(shown(), ['ready', 3, '3']);

  fail = outage();
  await events.previous();
  assert.equal(lastCursor(), 'c2');
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(-2).map(call => [call.resource, call.params?.cursor]),
    [['executions/17', undefined], ['executions/17/events', 'c2']]);
  assert.deepEqual(shown(), ['ready', 2, '2']);

  fail = outage();
  await events.next();
  await events.latest();
  assert.equal(lastCursor(), undefined);
  assert.deepEqual(shown(), ['ready', 1, '1']);

  await events.next();
  fail = new ApiError('http', { status: 400, code: 'invalid_parameter' });
  await events.next();
  assert.equal(lastCursor(), 'c3');
  await events.retry();
  assert.equal(lastCursor(), 'c2');
  assert.deepEqual(shown(), ['ready', 2, '2']);
});

test('a section page move shows the current rows and page number until its page arrives; a failed move drops them', async t => {
  let held = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, (resource, { params }) => {
    if (resource === 'executions/17') return detailResponse('17');
    const index = at[params.cursor];
    const result = eventPage([eventRow(String(index))], { ...params, has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null });
    if (!held) return result;
    const wait = held; held = null;
    return wait.promise.then(() => result);
  }, { metadata: eventMetadata(), initialTab: { tab: 'events', kind: 'all' }, autoRefresh: false });
  const events = run.owner.section('events');
  await run.owner.load();
  const moving = async (action, from, to) => {
    held = deferred();
    const release = held, shown = run.state.events.page, done = action();
    await flush();
    const loading = run.state.events;
    assert.deepEqual([loading.phase, loading.page, loading.pageNumber, loading.stale], ['loading', shown, from, false]);
    release.resolve();
    await done;
    assert.deepEqual([run.state.events.phase, run.state.events.pageNumber], ['ready', to]);
  };
  await moving(() => events.next(), 1, 2);
  await moving(() => events.next(), 2, 3);
  await moving(() => events.previous(), 3, 2);
  held = deferred();
  const failing = held, moved = events.next();
  await flush();
  assert.equal(run.state.events.page?.data[0].event_id, '2');
  failing.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await moved;
  assert.deepEqual([run.state.events.phase, run.state.events.page], ['error', null]);
});

test('a page-one reset during an outage drops rows of the old path, so Next waits for a page with a following cursor', async t => {
  let outage = false, base = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, (resource, { params } = {}) => {
    if (resource === 'executions/17') {
      if (base) return base.promise;
      return outage ? Promise.reject(new ApiError('http', { status: 503, code: 'database_unavailable' })) : detailResponse('17');
    }
    const index = at[params.cursor];
    return eventPage([eventRow(String(index))], { ...params, has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null });
  }, { metadata: eventMetadata(), initialTab: { tab: 'events', kind: 'all' }, autoRefresh: false });
  const events = run.owner.section('events');
  const shown = () => [run.state.events.pageNumber, run.state.events.page?.data[0].event_id ?? null, run.state.events.hasNext];
  await run.owner.load();
  await events.next();
  outage = true;
  await run.owner.refresh();
  assert.deepEqual(shown(), [2, '2', true]);
  await events.latest();
  assert.deepEqual(shown(), [1, null, false]);
  const before = run.calls.length;
  await events.next();
  assert.equal(run.calls.length, before);
  outage = false;
  await run.owner.refresh();
  assert.equal(run.calls.at(-1).params.cursor, undefined);
  assert.deepEqual([run.state.events.phase, ...shown()], ['ready', 1, '1', true]);

  // A new search queued behind the base read of a page move starts at page one.
  await events.next();
  outage = true;
  await run.owner.refresh();
  outage = false;
  base = deferred();
  const move = events.next();
  events.applyEvents({ q: 'Probe' });
  base.resolve(detailResponse('17'));
  base = null;
  await move;
  await flush();
  const read = run.calls.filter(call => call.resource === 'executions/17/events').at(-1);
  assert.deepEqual([read.params.cursor, read.params.q], [undefined, 'Probe']);
  assert.deepEqual([run.state.events.phase, ...shown()], ['ready', 1, '1', true]);
});

test('after a failed refresh, Latest or a new order shows no old rows as page one while the execution read waits', async t => {
  let outage = false, base = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, (resource, { params } = {}) => {
    if (resource === 'executions/17') {
      if (base) return base.promise;
      return outage ? Promise.reject(new ApiError('http', { status: 503, code: 'database_unavailable' })) : detailResponse('17');
    }
    const index = at[params.cursor];
    return eventPage([eventRow(String(index))], { ...params, has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null });
  }, { metadata: eventMetadata(), initialTab: { tab: 'events', kind: 'all' }, autoRefresh: false });
  const events = run.owner.section('events');
  const shown = () => [run.state.events.phase, run.state.events.pageNumber, run.state.events.page?.data[0].event_id ?? null,
    run.state.events.stale];
  await run.owner.load();
  for (const [name, reset] of [['latest', () => events.latest()],
    ['order', () => events.order({ direction: run.state.events.query.direction === 'asc' ? 'desc' : 'asc' })]]) {
    await events.next();
    outage = true;
    await run.owner.refresh();
    assert.deepEqual(shown(), ['error', 2, '2', true], name);
    outage = false;
    base = deferred();
    const read = reset();
    assert.equal(run.calls.at(-1).resource, 'executions/17', name);
    assert.deepEqual(shown(), ['loading', 1, null, false], name);
    base.resolve(detailResponse('17'));
    base = null;
    await read;
    assert.equal(run.calls.at(-1).params.cursor, undefined, name);
    assert.deepEqual(shown(), ['ready', 1, '1', false], name);
  }
});

test('a page move keeps the rows shown through an outage, yields to a new search, and is not replayed once cancelled', async t => {
  let outage = false, hold = null, baseHold = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, (resource, { params } = {}) => {
    if (resource === 'executions/17') {
      if (baseHold) return baseHold.promise;
      return outage ? Promise.reject(new ApiError('http', { status: 503, code: 'database_unavailable' })) : detailResponse('17');
    }
    if (resource === 'executions/17/children') return childPage();
    if (hold) return hold.promise;
    const index = at[params.cursor];
    return eventPage([eventRow(String(index))], { ...params, has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null });
  }, { metadata: eventMetadata(), initialTab: { tab: 'events', kind: 'all' }, autoRefresh: false });
  const events = run.owner.section('events');
  const eventReads = () => run.calls.filter(call => call.resource === 'executions/17/events');
  const shown = () => [run.state.events.phase, run.state.events.pageNumber, run.state.events.page?.data[0].event_id ?? null];
  await run.owner.load();
  await events.next();

  // Previous during an outage keeps page two's rows; after recovery a refresh reads page one.
  outage = true;
  await run.owner.refresh();
  await events.previous();
  assert.deepEqual(shown(), ['error', 2, '2']);
  outage = false;
  await run.owner.refresh();
  assert.equal(eventReads().at(-1).params.cursor, undefined);
  assert.deepEqual(shown(), ['ready', 1, '1']);

  // An unchanged search applied while a retried move to page one is reading resets to page one.
  await events.next();
  hold = deferred();
  const failing = events.previous();
  hold.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await failing;
  const held = hold = deferred();
  const retry = run.owner.refresh();
  await flush();
  hold = null;
  events.applyEvents({ q: null });
  held.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await retry;
  await flush();
  assert.deepEqual(shown(), ['ready', 1, '1']);

  // A Next cancelled by a tab switch is not replayed on return.
  await events.next();
  const aborted = hold = deferred();
  const cancelled = events.next();
  run.owner.selectTab({ tab: 'children' });
  hold = null;
  aborted.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await cancelled;
  await flush();
  run.owner.selectTab({ tab: 'events' });
  await flush();
  assert.equal(eventReads().at(-1).params.cursor, 'c2');
  assert.deepEqual(shown(), ['ready', 2, '2']);

  // Nor is one whose execution read was still pending at the switch and then failed.
  outage = true;
  await run.owner.refresh();
  outage = false;
  const pending = baseHold = deferred();
  const move = events.next();
  run.owner.selectTab({ tab: 'children' });
  baseHold = null;
  pending.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await move;
  await flush();
  await run.owner.refresh();
  run.owner.selectTab({ tab: 'events' });
  await flush();
  assert.equal(eventReads().at(-1).params.cursor, 'c2');
  assert.deepEqual(shown(), ['ready', 2, '2']);

  // A later move replaces the one kept from a failed Next, even when that later move is cancelled.
  hold = deferred();
  const failedNext = events.next();
  hold.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await failedNext;
  const superseding = hold = deferred();
  const back = events.previous();
  run.owner.selectTab({ tab: 'children' });
  hold = null;
  superseding.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await back;
  await flush();
  run.owner.selectTab({ tab: 'events' });
  await flush();
  assert.equal(eventReads().at(-1).params.cursor, 'c2');
  assert.deepEqual(shown(), ['ready', 2, '2']);

  // A Retry of a failed Next cancelled by a switch is not replayed, nor is the kept move itself.
  hold = deferred();
  const failed = events.next();
  hold.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await failed;
  const retrying = hold = deferred();
  const retried = events.retry();
  assert.equal(eventReads().at(-1).params.cursor, 'c3');
  run.owner.selectTab({ tab: 'children' });
  hold = null;
  retrying.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await retried;
  await flush();
  run.owner.selectTab({ tab: 'events' });
  await flush();
  assert.equal(eventReads().at(-1).params.cursor, 'c2');
  assert.deepEqual(shown(), ['ready', 2, '2']);
});
