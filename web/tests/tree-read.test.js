import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { deferred, metadata } from './fixtures.js';
import { runningDetailResponse, detailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';

const settle = async () => { for (let turn = 0; turn < 30; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const row = id => executable(String(id), { execution_path: `\\Package\\Loop[${id}]\\Task` });
// A server that pages `rows` IDs from 1 by statistics ID; a cursor is the last ID it returned.
function catalog(count) {
  const server = { rows: Array.from({ length: count }, (_, index) => index + 1) };
  server.page = ({ limit, cursor }) => {
    const rest = server.rows.filter(id => cursor === undefined || id > Number(cursor)), data = rest.slice(0, limit).map(row);
    const more = rest.length > limit;
    return executablePage(data, { sort: 'statistics_id', limit, upper_id: count ? String(count) : null, has_more: more,
      next_cursor: more ? data.at(-1).statistics_id : null });
  };
  return server;
}
async function open(t, server, { base = runningDetailResponse, stream = null, answer = params => server.page(params) } = {}) {
  const calls = [], states = [];
  const loader = createDetailLoader({ metadata: metadata(), executionId: '17', autoRefresh: false, initialTab: { tab: 'tree' }, stream,
    publish: state => states.push(state), api: { async get(resource, { params, signal }) {
      const id = resource.split('/')[1];
      if (!resource.endsWith('/executables')) return base(id);
      calls.push({ params, signal });
      const page = await answer(params, calls.length, id);
      return { ...page, data: page.data.map(item => ({ ...item, execution_id: id })) };
    } } });
  t.after(() => loader.dispose());
  void loader.load(); await settle();
  return { loader, calls, states, tree: () => states.at(-1).tree, ids: () => states.at(-1).tree.page?.data.map(item => Number(item.statistics_id)),
    async refresh() { calls.length = 0; states.length = 0; await loader.refresh(); await settle(); } };
}

for (const [rows, requests, shown] of [[0, 1, 0], [199, 1, 199], [200, 1, 200], [201, 2, 201], [1999, 10, 1999], [2000, 10, 2000], [2001, 10, 2000]]) {
  test(`${rows} rows: ${requests} requests, ${shown} shown, ${rows > shown ? 'more stated' : 'complete'}`, async t => {
    const run = await open(t, catalog(rows));
    assert.equal(run.calls.length, requests);
    assert.deepEqual(run.ids(), Array.from({ length: shown }, (_, index) => index + 1));
    assert.equal(run.tree().page.meta.has_more, rows > shown);
    assert.equal(run.tree().hasNext, false);
  });
}

test('a refresh reads from the first page again, so a lower ID that came later appears and a removed row goes', async t => {
  const server = catalog(300), run = await open(t, server);
  server.rows = server.rows.filter(id => ![5, 250].includes(id));
  await run.refresh();
  assert.equal(run.calls[0].params.cursor, undefined);
  assert.equal(run.ids().length, 298);
  server.rows = [5, ...server.rows].toSorted((a, b) => a - b); await run.refresh();
  assert.ok(run.ids().includes(5)); assert.ok(!run.ids().includes(250));
});

test('the previous tree stays whole until the next is complete; a failure on a later page keeps it', async t => {
  const server = catalog(300); let hold = null;
  const run = await open(t, server, { answer: (params, call) => hold && call === 2 ? hold.promise : server.page(params) });
  const before = run.tree().page;
  hold = deferred(); run.calls.length = run.states.length = 0;
  const reading = run.loader.refresh(); await settle();
  assert.equal(run.calls.length, 2); assert.equal(run.tree().page, before);
  assert.ok(run.states.every(state => state.tree.page === before));
  hold.reject(new ApiError('network')); await reading; await settle();
  assert.equal(run.tree().page, before);
  assert.deepEqual([run.tree().error.kind, run.tree().stale], ['network', true]);
  hold = null; await run.loader.section('tree').retry(); await settle();
  assert.equal(run.tree().error, null); assert.notEqual(run.tree().page, before);
});

test('an expired page link starts the read again once; a second one is an error', async t => {
  const server = catalog(300); let expired = 0;
  const expire = times => (params, call) => {
    if (params.cursor !== undefined && expired < times) { expired += 1; throw new ApiError('http', { status: 400, code: 'cursor_expired' }); }
    return server.page(params);
  };
  const run = await open(t, server, { answer: expire(1) });
  assert.deepEqual(run.calls.map(call => call.params.cursor), [undefined, '200', undefined, '200']);
  assert.equal(run.ids().length, 300);
  expired = 0;
  const again = await open(t, server, { answer: expire(2) });
  assert.equal(again.calls.length, 4);
  assert.deepEqual([again.tree().page, again.tree().error.code], [null, 'cursor_expired']);
});

for (const [name, change] of [
  ['another fence', page => { page.meta.upper_id = '999'; }],
  ['another observation time', page => { page.meta.as_of = '2026-10-17T16:00:01.0000000Z'; }],
  ['a repeated row', page => { page.data[0] = row(200); }],
  ['a lower row', page => { page.data[0] = row(7); }],
]) {
  test(`a later page with ${name} is refused and nothing of the read is shown`, async t => {
    const server = catalog(300);
    const run = await open(t, server, { answer: params => {
      const page = server.page(params);
      if (params.cursor !== undefined) change(page);
      return page;
    } });
    assert.deepEqual([run.tree().page, run.tree().error.kind], [null, 'invalid_response']);
  });
}

for (const [name, change] of [['is short', page => { page.data.length = 1; }], ['repeats a link', page => { page.meta.next_cursor = '200'; }]]) {
  test(`a page before the last that ${name} is refused, so the requests stay bounded`, async t => {
    const server = catalog(900);
    const run = await open(t, server, { answer: params => {
      const page = server.page(params);
      if (params.cursor !== undefined) change(page);
      return page;
    } });
    assert.deepEqual([run.calls.length, run.tree().page, run.tree().error.kind], [2, null, 'invalid_response']);
  });
}

test('another execution chosen just after the last page passed never shows the rows of the first', async t => {
  // Every turn between the last response and its publication, one after another.
  for (let turns = 0; turns < 12; turns += 1) {
    const server = catalog(300), last = deferred();
    const run = await open(t, server, { answer: (params, call, id) => {
      if (id === '18') throw new ApiError('network');
      return call === 2 ? last.promise : server.page(params);
    } });
    last.resolve(server.page({ limit: 200, cursor: '200' }));
    for (let turn = 0; turn < turns; turn += 1) await null;
    void run.loader.select('18'); await settle();
    for (const state of run.states) for (const item of state.tree.page?.data ?? []) assert.equal(item.execution_id, state.executionId, `turn ${turns}`);
    assert.equal(run.tree().page, null);
  }
});

test('each request has its own deadline, and a full read confirms the stream only once every page is in', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const server = catalog(300), confirmed = []; let hold = null;
  const stream = { token: () => 'c.1/0/1', confirm: token => confirmed.push(token), snapshot: () => ({ phase: 'live', covered: false }) };
  const run = await open(t, server, { stream, answer: (params, call) => hold && call === 2 ? hold.promise : server.page(params) });
  assert.equal(confirmed.length, 1);
  hold = deferred(); run.calls.length = 0; void run.loader.refresh(); await settle();
  assert.deepEqual([run.calls.length, confirmed.length], [2, 1]);
  t.mock.timers.tick(29999); await settle(); assert.equal(run.tree().phase, 'loading');
  t.mock.timers.tick(1); assert.equal(run.calls[1].signal.aborted, true);
  hold.reject(new ApiError('network')); await settle();   // as the transport does once aborted
  assert.deepEqual([run.tree().error.kind, run.ids().length, confirmed.length], ['timeout', 300, 1]);
  hold = null; await run.loader.refresh(); await settle(); assert.equal(confirmed.length, 2);
});

test('two pages of 29 seconds each are both read: the deadline is for a request, not for the whole read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const server = catalog(300), run = await open(t, server, { answer: params => new Promise(resolve => {
    setTimeout(() => resolve(server.page(params)), 29000);
  }) });
  t.mock.timers.tick(29000); await settle(); assert.equal(run.calls.length, 2);
  t.mock.timers.tick(29000); await settle();
  assert.deepEqual([run.ids().length, run.tree().error], [300, null]);
});

test('a cursor that repeats cannot loop', async t => {
  const server = catalog(300);
  const run = await open(t, server, { answer: params => server.page({ limit: params.limit }) });
  assert.equal(run.calls.length, 2);
  assert.equal(run.tree().error.kind, 'invalid_response');
});

test('a tab switch, another execution and disposal abort the read and drop its late pages', async t => {
  for (const leave of [run => run.loader.selectTab({ tab: 'children' }), run => run.loader.select('18'), run => run.loader.dispose()]) {
    const server = catalog(300), late = deferred(); let held = true;
    const run = await open(t, server, { answer: (params, call) => call === 2 && held ? late.promise : server.page(params) });
    const { signal } = run.calls[1];
    held = false; void leave(run); assert.equal(signal.aborted, true);
    const count = run.calls.length;
    late.resolve(server.page({ limit: 200, cursor: '200' })); await settle();
    assert.ok(run.calls.slice(count).every(call => call.params.cursor === undefined || call.params.cursor === '200'));
    assert.equal(run.states.some(state => state.executionId === '17' && state.tree.page), false);
  }
});

test('the execution gone on a later page clears everything', async t => {
  const server = catalog(300); let gone = false;
  const run = await open(t, server, { answer: params => {
    if (gone && params.cursor !== undefined) throw new ApiError('http', { status: 404 });
    return server.page(params);
  } });
  gone = true; await run.refresh();
  assert.deepEqual([run.states.at(-1).response, run.tree().page], [null, null]);
});

test('the tree and the Executables tab share a resource, not a read: switching aborts one and starts the other', async t => {
  const server = catalog(300), late = deferred(); let held = true;
  const run = await open(t, server, { answer: (params, call) => params.sort !== 'statistics_id' ? executablePage([row(1)])
    : call === 2 && held ? late.promise : server.page(params) });
  held = false; await run.loader.selectTab({ tab: 'executables' });
  assert.equal(run.calls[1].signal.aborted, true);
  assert.deepEqual([run.calls.at(-1).params.sort, run.calls.at(-1).params.limit], ['started_at', 50]);
  late.resolve(server.page({ limit: 200, cursor: '200' })); await settle();
  assert.equal(run.tree().page, null); assert.equal(run.states.at(-1).executables.page.data.length, 1);
  await run.loader.selectTab({ tab: 'tree' });
  assert.equal(run.ids().length, 300); assert.equal(run.states.at(-1).executables.page, null);
});

test('a last read that fails after the end keeps the tree and is read again on Retry', async t => {
  const server = catalog(3); let ended = false, fail = false;
  const run = await open(t, server, { base: id => ended ? detailResponse(id) : runningDetailResponse(id),
    answer: params => { if (fail) throw new ApiError('timeout'); return server.page(params); } });
  ended = fail = true; await run.refresh();
  assert.deepEqual([run.states.at(-1).terminal, run.ids().length, run.tree().error.kind], [true, 3, 'timeout']);
  fail = false; server.rows = [1, 2]; await run.loader.section('tree').retry(); await settle();
  assert.deepEqual([run.ids(), run.tree().error], [[1, 2], null]);
});

test('the cycle that first reports the end reads the tree again; then only a request does', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const server = catalog(300), calls = []; let ended = false;
  const loader = createDetailLoader({ metadata: metadata(), executionId: '17', initialTab: { tab: 'tree' }, publish() {},
    monotonicNow: () => Date.now(), api: { async get(resource, { params }) {
      calls.push(resource);
      return resource.endsWith('/executables') ? server.page(params) : ended ? detailResponse('17') : runningDetailResponse('17');
    } } });
  t.after(() => loader.dispose());
  await loader.load(); assert.equal(calls.length, 3);
  ended = true; t.mock.timers.tick(30000); await settle();
  assert.deepEqual(calls.slice(3), ['executions/17', 'executions/17/executables', 'executions/17/executables']);
  t.mock.timers.tick(3600000); await settle(); assert.equal(calls.length, 6);
  await loader.refresh(); assert.equal(calls.length, 9);
});
