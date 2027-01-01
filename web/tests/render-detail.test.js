import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mountBootstrap } from '../src/bootstrap.js';
import { mountDetail } from '../src/render-detail.js';
import { deferred, envelope, jsonResponse, requestId, trackStorageWrites } from './fixtures.js';
import { ApiError } from '../src/api.js';
import { metadata } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { timelineMetadata } from './timeline-fixture.js';
import { historyMetadata, historyPage } from './history-fixture.js';
import { eventMetadata, eventPage } from './event-fixture.js';
import { parameterPage } from './parameter-fixture.js';
import { overridePage } from './override-fixture.js';
import { tabScreen as screen, detail } from './detail-screen-fixture.js';
import { geometry } from './table-geometry.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const observations = (id = detailResponse().data.execution_id) => executablePage([executable('1', { execution_id: id })]);

test('a running detail keeps its refresh state during refresh, with its observation and error details in the title', async t => {
  const dom = detailDOM(), pending = deferred();
  let delayed = false;
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/app/', api: {
    async get(resource) {
      if (resource.endsWith('/executables')) return observations('17');
      return delayed ? pending.promise : runningDetailResponse('17');
    },
  } });
  t.after(screen.dispose); await settle();
  const status = dom.get('detail-poll-status');
  assert.equal(dom.get('detail-refresh').getAttribute('data-refreshing'), 'false');
  assert.equal(status.textContent, 'Polling');
  assert.equal(status.title, 'Observed 2026-10-17 17:00:00 · Auto refresh on');
  delayed = true;
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  assert.equal(dom.get('detail-refresh').getAttribute('data-refreshing'), 'true');
  assert.equal(status.textContent, 'Polling');
  assert.equal(status.title, 'Observed 2026-10-17 17:00:00 · Previous data shown. · Auto refresh on');
  pending.reject(new ApiError('http', { status: 503, requestId })); await settle();
  assert.equal(dom.get('detail-refresh').getAttribute('data-refreshing'), 'false');
  assert.equal(status.textContent, 'Retrying');
  assert.match(status.title, /Previous data shown/);
  assert.ok(status.title.includes(requestId));
});

test('after a refresh is denied, the next Refresh of the same execution still turns the icon', async t => {
  const dom = detailDOM();
  let mode = 'ok', pending = null;
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/app/', api: {
    async get(resource) {
      if (resource.endsWith('/executables')) return observations('17');
      if (mode === 'deny') throw new ApiError('http', { status: 403, requestId });
      if (pending) return pending.promise;
      return runningDetailResponse('17');
    },
  } });
  t.after(screen.dispose); await settle();
  const refresh = dom.get('detail-refresh');
  mode = 'deny'; refresh.dispatchEvent(new Event('click')); await settle();
  assert.equal(refresh.getAttribute('data-refreshing'), 'false');
  mode = 'ok'; pending = deferred(); refresh.dispatchEvent(new Event('click')); await settle();
  assert.equal(refresh.getAttribute('data-refreshing'), 'true');
  pending.resolve(runningDetailResponse('17')); pending = null; await settle();
  assert.equal(refresh.getAttribute('data-refreshing'), 'false');
});

test('detail bootstrap needs no overview controls and requests metadata, detail and its default tab', async t => {
  const dom = detailDOM(), settings = deferred(), calls = [];
  const response = detailResponse();
  response.data.package_name = '<img src=x onerror=alert(1)> 影狼\n+ /';
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.pathname + url.search);
    return url.pathname.endsWith('/meta') ? settings.promise : jsonResponse(url.pathname.endsWith('/executables') ? observations() : response);
  });
  const dispose = mountBootstrap(dom.root, { ready: (metadata, api, config) =>
    mountDetail(dom.root, { metadata, api, executionId: config.execution_id, appBase: config.app_base }).dispose });
  t.after(dispose);
  assert.deepEqual(calls, ['/ops/api/v1/meta']);
  settings.resolve(jsonResponse(envelope()));
  await settle();
  assert.deepEqual(calls, ['/ops/api/v1/meta', '/ops/api/v1/server', '/ops/api/v1/executions/9223372036854775807',
    '/ops/api/v1/executions/9223372036854775807/executables?sort=started_at&direction=asc&limit=50']);
  assert.equal(dom.get('execution-detail').hidden, false);
  assert.equal(dom.field('package').textContent, response.data.package_name);
  assert.equal(dom.field('created').attributes.get('datetime'), response.data.created_at);
  assert.equal(dom.field('status').dataset.status, '7');
  assert.equal(dom.field('errors').textContent, '0');
  assert.equal(dom.get('active-elapsed').hidden, true);
  assert.equal(dom.field('created').textContent, '2026-10-17 17:00:00');
  assert.equal(dom.field('created').getAttribute('title'), response.data.created_at);
  assert.equal(dom.get('detail-poll-status').textContent, 'Ended');
  assert.equal(dom.get('detail-poll-status').title, 'Observed 2026-10-17 17:00:00 · Execution ended');
  dispose();
  assert.equal(dom.get('execution-detail').hidden, true);
  assert.equal(dom.field('package').textContent, 'Execution 9223372036854775807');
  assert.equal(dom.field('status').hidden, true);
});

test('settings failure leaves detail unfetched; keyboard retry loads it after successful settings', async t => {
  const dom = detailDOM(), calls = [];
  let failed = false;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname);
    if (!failed) {
      failed = true;
      return jsonResponse({ detail: '<script>private</script>' }, { status: 503 });
    }
    return jsonResponse(url.pathname.endsWith('/meta') ? envelope() : url.pathname.endsWith('/executables') ? observations() : detailResponse());
  });
  const dispose = mountBootstrap(dom.root, { ready: (metadata, api, config) =>
    mountDetail(dom.root, { metadata, api, executionId: config.execution_id, appBase: config.app_base }).dispose });
  t.after(dispose);
  await settle();
  assert.deepEqual(calls, ['/ops/api/v1/meta']);
  assert.equal(dom.get('retry').hidden, false);
  assert.equal(dom.get('app-status').textContent, 'The service is unavailable. Try again.');
  dom.get('retry').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(calls.length, 5);
  assert.equal(dom.get('execution-detail').hidden, false);
  dispose();
});

test('safe detail failure and retry expose only validated correlation; an unknown status without an end is not running', async t => {
  const dom = detailDOM();
  let attempts = 0;
  const response = detailResponse();
  Object.assign(response.data, { ended_at: null, duration_seconds: null, elapsed_seconds: 12.3,
    status: { code: -1, name: 'unknown' } });
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/meta')) return jsonResponse(envelope());
    if (url.pathname.endsWith('/server')) return jsonResponse(envelope({ server_name: 'Synthetic server' }));
    if (url.pathname.endsWith('/executables')) return jsonResponse(observations());
    if (++attempts === 1) return jsonResponse({ detail: '<script>private error</script>' }, { status: 404 });
    return jsonResponse(response);
  });
  const dispose = mountBootstrap(dom.root, { ready: (metadata, api, config) =>
    mountDetail(dom.root, { metadata, api, executionId: config.execution_id, appBase: config.app_base }).dispose });
  t.after(dispose);
  await settle();
  assert.equal(dom.get('execution-detail').hidden, true);
  assert.match(dom.get('detail-status').textContent, /Execution unavailable.*Not found, or you have no access to it/);
  const unavailable = dom.get('detail-unavailable');
  assert.deepEqual([unavailable.hidden, unavailable.textContent], [false, `Not found, or you have no access to it. Request ID: ${requestId}`]);
  assert.equal(dom.get('detail-status').children[0].textContent, ' · Not found, or you have no access to it.', 'only announced there');
  assert.ok(dom.get('detail-status').title.includes(`Request ID: ${requestId}`));
  assert.equal(dom.get('detail-refresh').hidden, false);
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(attempts, 2);
  assert.equal(dom.get('execution-detail').hidden, false);
  // Running for and Typical run belong to a run in progress; an unknown status is not taken for one.
  assert.equal(dom.get('active-elapsed').hidden, true);
  assert.equal(dom.field('duration').textContent, '—');
  assert.equal(dom.field('ended').textContent, '—');
  assert.equal(dom.get('execution-detail').dataset.running, undefined);
  assert.equal(dom.field('status').dataset.status, 'unknown');
  assert.ok(!dom.get('detail-status').title.includes(requestId));
  dispose();
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  assert.equal(attempts, 2);
});

test('refresh keeps field identity and current focus/scroll when the user moves during a slow request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = detailDOM(), pending = deferred();
  let attempts = 0;
  const changed = detailResponse();
  changed.data.event_counts.errors = changed.data.error_count = 1;
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: changed.data.execution_id, appBase: '/ops/app/',
    api: { get: resource => resource.endsWith('/executables') ? Promise.resolve(observations())
      : ++attempts === 2 ? pending.promise : Promise.resolve(detailResponse()) } });
  t.after(screen.dispose);
  await settle();
  const field = dom.field('errors');
  dom.get('detail-refresh').focus();
  dom.window.scrollTo(0, 300);
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  assert.equal(dom.document.activeElement, dom.get('detail-refresh'));
  assert.equal(dom.get('detail-refresh').attributes.get('aria-disabled'), 'true');
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  dom.get('overview-link').focus();
  dom.window.scrollTo(0, 700);
  pending.resolve(changed);
  await settle();
  assert.equal(attempts, 2);
  assert.equal(dom.field('errors'), field);
  assert.equal(field.textContent, '1');
  assert.equal(dom.document.activeElement, dom.get('overview-link'));
  assert.equal(dom.window.scrollY, 700);
});

test('transient refresh is labeled with its old observation time; denial clears data and stops the timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = detailDOM();
  let failure = null, attempts = 0;
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: detailResponse().data.execution_id,
    appBase: '/ops/app/', api: { async get(resource) { if (resource.endsWith('/executables')) return observations();
      attempts++; if (failure) throw failure; return detailResponse(); } } });
  t.after(screen.dispose);
  await settle();
  failure = new ApiError('http', { status: 503, requestId });
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(dom.get('execution-detail').hidden, false);
  assert.equal(dom.get('detail-status').textContent, 'Refresh failed');
  assert.equal(dom.get('detail-status').dataset.tone, 'stopped');
  assert.match(dom.get('detail-status').title, /Previous data shown/);
  assert.match(dom.get('detail-status').title, / · Previous data shown\. · Execution ended$/);
  assert.match(dom.get('detail-poll-status').title, /^Observed 2026-10-17 17:00:00 ·/);
  assert.ok(dom.get('detail-poll-status').title.includes(requestId));
  failure = new ApiError('http', { status: 403, requestId });
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(dom.get('execution-detail').hidden, true);
  assert.equal(dom.field('package').textContent, 'Execution 9223372036854775807');
  assert.equal(dom.field('status').textContent, ''); assert.equal(dom.field('status').hidden, true);
  assert.equal(dom.field('status').dataset.status, undefined);
  assert.doesNotMatch(dom.root.textContent, /Main\.dtsx|succeeded/);
  assert.ok(!dom.get('detail-poll-status').title.includes('Observed'));
  assert.match(dom.get('detail-poll-status').textContent, /Execution unavailable/);
  assert.match(dom.get('detail-poll-status').title, / · Execution ended$/, 'the refresh rule stays in the title');
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(attempts, 3);
});

test('a fresh paused detail reads once and disposal detaches refresh and visibility controls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = detailDOM();
  dom.window.history.state = { autoRefreshPaused: true };
  let calls = 0;
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: detailResponse().data.execution_id,
    appBase: '/ops/app/',
    api: { async get(resource) { calls++; return resource.endsWith('/executables') ? observations() : runningDetailResponse(); } } });
  t.after(screen.dispose);
  await settle();
  assert.equal(calls, 2);
  assert.equal(dom.get('detail-poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(calls, 2);
  screen.dispose();
  const replacements = dom.window.history.replacements.length;
  dom.document.dispatchEvent(new Event('visibilitychange'));
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  dom.get('detail-poll-toggle').dispatchEvent(new Event('click'));
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(calls, 2);
  assert.equal(dom.window.history.replacements.length, replacements);
});

test('running detail records pause and resume on its entry and a tab replacement keeps it', async t => {
  const dom = detailDOM(), { history, location } = dom.window;
  const entry = { other: 'detail' };
  history.state = entry;
  location.search = '?overview=%3Flimit%3D25';
  const writes = trackStorageWrites(dom.window), calls = [];
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
    api: { async get(resource) {
      calls.push(resource);
      if (resource.endsWith('/executables')) return observations('17');
      if (resource.endsWith('/children')) return childPage([]);
      return runningDetailResponse('17');
    } } });
  t.after(screen.dispose);
  await settle();
  const toggle = () => dom.get('detail-poll-toggle').dispatchEvent(new Event('click'));
  const beforePause = location.href;
  toggle();
  assert.deepEqual(history.state, { ...entry, autoRefreshPaused: true });
  assert.equal(history.replacements.at(-1), beforePause);
  assert.equal(location.href, beforePause);
  dom.get('children-toggle').dispatchEvent(new Event('click')); await settle();
  assert.equal(location.hash, '#children');
  assert.deepEqual(history.state, { ...entry, autoRefreshPaused: true });
  const beforeRefresh = calls.length;
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.deepEqual(calls.slice(beforeRefresh), ['executions/17', 'executions/17/children']);
  assert.equal(dom.get('detail-poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
  const beforeResume = location.href;
  toggle();
  assert.deepEqual(history.state, { ...entry, autoRefreshPaused: false });
  assert.equal(history.replacements.at(-1), beforeResume);
  assert.equal(location.href, beforeResume);
  assert.deepEqual(history.pushes, []);
  assert.deepEqual(writes, []);
});

test('fresh running detail reads only a boolean pause from its entry', async t => {
  for (const state of [null, { autoRefreshPaused: 'true' }, { autoRefreshPaused: 1 },
    { autoRefreshPaused: false }, { autoRefreshPaused: true }]) {
    const dom = detailDOM();
    dom.window.history.state = state;
    const screen = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
      api: { get: async resource => resource.endsWith('/executables') ? observations('17') : runningDetailResponse('17') } });
    t.after(screen.dispose);
    await settle();
    const paused = state?.autoRefreshPaused === true;
    assert.equal(dom.get('detail-poll-toggle').getAttribute('aria-label'), paused ? 'Resume auto refresh' : 'Pause auto refresh');
    assert.deepEqual(dom.window.history.state, state);
    screen.dispose();
  }
});

test('detail return filters are validated after metadata and never sent to its API read', async () => {
  const dom = detailDOM(), calls = [];
  dom.window.location.search = '?overview=%3Ffolder%3DFold%252B%2B%252F%26limit%3D5';
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: detailResponse().data.execution_id,
    appBase: '/ops/app/', api: { async get(resource, options) { calls.push({ resource, options });
      return resource.endsWith('/executables') ? observations() : detailResponse(); } } });
  await settle();
  assert.equal(dom.get('overview-link').href, '/ops/app/?folder=Fold%2B+%2F&limit=5');
  assert.equal(dom.get('overview-return-notice').hidden, true);
  assert.deepEqual(Object.keys(calls[0].options), ['signal']);
  screen.dispose();
  assert.equal(dom.get('detail-refresh').disabled, true);
  assert.equal(dom.get('detail-poll-status').textContent, '');
});

test('initial detail loading respects focus and scroll moved before the base read completes', async t => {
  const dom = detailDOM(), pending = deferred();
  const id = detailResponse().data.execution_id;
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: id, appBase: '/ops/app/',
    api: { get: resource => resource.endsWith('/executables') ? Promise.resolve(observations()) : pending.promise } });
  t.after(screen.dispose);
  dom.get('overview-link').focus();
  dom.window.scrollTo(0, 250);
  pending.resolve(detailResponse());
  await settle();
  assert.equal(dom.document.activeElement, dom.get('overview-link'));
  assert.equal(dom.window.scrollY, 250);
});

test('ended detail disables Pause with an explanation, ignores visible return and preserves manual two-read Refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = detailDOM(), calls = [];
  const screen = mountDetail(dom.root, { metadata: metadata(), executionId: detailResponse().data.execution_id,
    appBase: '/ops/app/', api: { async get(resource) {
      calls.push(resource); return resource.endsWith('/executables') ? observations() : detailResponse();
    } } });
  t.after(screen.dispose);
  await settle();
  const toggle = dom.get('detail-poll-toggle');
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.getAttribute('aria-label'), 'Automatic refresh is off for an ended execution');
  assert.equal(toggle.title, toggle.getAttribute('aria-label'));
  assert.equal(dom.get('detail-refresh').disabled, false);
  assert.equal(dom.get('detail-poll-status').textContent, 'Ended');
  toggle.dispatchEvent(new Event('click'));
  assert.equal(dom.window.history.state, null);
  for (const state of ['hidden', 'visible']) {
    dom.document.visibilityState = state;
    dom.document.dispatchEvent(new Event('visibilitychange'));
  }
  t.mock.timers.tick(70000);
  await settle();
  assert.equal(calls.length, 2);
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  await settle();
  assert.deepEqual(calls.slice(2), calls.slice(0, 2));
});

test('ending an execution returns focused Pause to Refresh and leaves other focus alone', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  for (const target of ['detail-poll-toggle', 'overview-link']) {
    const dom = detailDOM();
    let ended = false;
    const screen = mountDetail(dom.root, { metadata: metadata(), executionId: detailResponse().data.execution_id,
      appBase: '/ops/app/', api: { async get(resource) {
        return resource.endsWith('/executables') ? observations() : ended ? detailResponse() : runningDetailResponse();
      } } });
    t.after(screen.dispose);
    await settle();
    dom.get(target).focus(); ended = true;
    t.mock.timers.tick(30000); await settle();
    assert.equal(dom.get('detail-poll-toggle').disabled, true);
    assert.equal(dom.document.activeElement, dom.get(target === 'detail-poll-toggle' ? 'detail-refresh' : target));
    screen.dispose();
  }
});

test('a later running read restores the toggle and respects the retained user pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  for (const paused of [false, true]) {
    const dom = detailDOM();
    let ended = false, reads = 0;
    const screen = mountDetail(dom.root, { metadata: metadata(), executionId: detailResponse().data.execution_id,
      appBase: '/ops/app/', api: { async get(resource) {
        reads++; return resource.endsWith('/executables') ? observations() : ended ? detailResponse() : runningDetailResponse();
      } } });
    t.after(screen.dispose);
    await settle();
    const toggle = dom.get('detail-poll-toggle');
    if (paused) toggle.dispatchEvent(new Event('click'));
    ended = true;
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle();
    assert.equal(toggle.disabled, true);
    assert.equal(dom.window.history.state?.autoRefreshPaused === true, paused);
    ended = false;
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle();
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.getAttribute('aria-label'), paused ? 'Resume auto refresh' : 'Pause auto refresh');
    assert.equal(toggle.title, toggle.getAttribute('aria-label'));
    assert.equal(dom.get('detail-poll-status').textContent, paused ? 'Paused' : 'Polling');
    t.mock.timers.tick(30000);
    await settle();
    assert.equal(reads, paused ? 6 : 8);
    screen.dispose();
  }
});

test('reloading an ended detail refetches the base and fragment tab once and leaves polling off', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const reads = [];
  const mount = dom => mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
    api: { async get(resource) {
      reads.push(resource);
      return resource.endsWith('/children') ? childPage() : detailResponse('17');
    } } });
  const first = detailDOM();
  first.window.location.hash = '#children';
  const initial = mount(first);
  t.after(initial.dispose);
  await settle();
  assert.deepEqual(reads, ['executions/17', 'executions/17/children']);
  initial.dispose();
  const fresh = detailDOM();
  fresh.window.location.hash = first.window.location.hash;
  fresh.window.history.state = first.window.history.state;
  const reloaded = mount(fresh);
  t.after(reloaded.dispose);
  await settle();
  assert.deepEqual(reads.slice(2), ['executions/17', 'executions/17/children']);
  assert.equal(fresh.get('detail-poll-toggle').disabled, true);
  t.mock.timers.tick(70000);
  await settle();
  assert.equal(reads.length, 4);
});

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('summary fields follow the run timeline; header groups connection context and ends with Theme', () => {
  const detail = source('../../dashboard/templates/app/execution.html');
  const order = ['"created"', '"started"', '"ended"', '"duration"', '>Running for<', '"logging"', '"environment"', '"lsn"']
    .map(marker => detail.indexOf(marker));
  assert.ok(order.every((position, index) => position > 0 && (index === 0 || position > order[index - 1])), String(order));
  assert.ok(!detail.includes('Active elapsed (observed)'));
  const base = source('../../dashboard/templates/app/base.html');
  const nav = ['>History<', '{% block navigation %}', 'class="header-meta"', 'data-server-name', 'data-display-timezone', 'data-theme-choice']
    .map(marker => base.indexOf(marker));
  assert.ok(nav.every((position, index) => position > 0 && (index === 0 || position > nav[index - 1])), String(nav));
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('the tab title names package, run and status, and a favicon is linked', async t => {
  const dom = detail(t, detailResponse('17'));
  await flush(); await flush();
  assert.equal(dom.document.title, 'Main.dtsx #17 · Succeeded · SSIS Dashboard');
  assert.match(source('../../dashboard/templates/app/base.html'), /<link rel="icon" type="image\/svg\+xml" href="{{ assets\.icon }}">/);
  assert.match(source('../vite.config.js'), /fileName: 'favicon\.svg'/);
  assert.match(source('../src/favicon.svg'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  // A dark browser theme gets the slate tile of the README's dark icon; the drawing is otherwise the same file.
  const icon = source('../src/favicon.svg'), dark = source('../../docs/images/icon-dark.svg').trim();
  assert.match(icon, /<style>@media \(prefers-color-scheme: dark\) \{ \.tile \{ fill: #2a3342 \} \}<\/style>/);
  // The tile the rule recolours is the light background rect, and nothing else carries the class.
  assert.equal(icon.match(/class="tile"/g)?.length, 1);
  assert.match(icon, /<\/defs><rect class="tile" width="64" height="64" rx="12" fill="#f4efe2"\/>/);
  assert.equal(icon.trim().replace(/<style>.*?<\/style>/, '').replace('<rect class="tile" ', '<rect ').replace('fill="#f4efe2"', 'fill="#2a3342"'), dark);
});

test('an ended execution hides Pause and shows Ended; a running one keeps Pause', async t => {
  const ended = detail(t, detailResponse('17'));
  await flush(); await flush();
  assert.equal(ended.get('detail-poll-toggle').hidden, true);
  assert.equal(ended.get('detail-poll-status').textContent, 'Ended');
  const running = detail(t, runningDetailResponse('17'));
  await flush(); await flush();
  assert.equal(running.get('detail-poll-toggle').hidden, false);
});

test('denial and disposal reset the tab title to the bare execution ID', async t => {
  let denied = false;
  const dom = detailDOM();
  const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/app/', api: {
    async get(resource) {
      if (denied) throw new ApiError('http', { status: 403 });
      return resource.endsWith('/executables') ? executablePage() : resource.endsWith('/children') ? childPage() : detailResponse('17');
    } } });
  await flush(); await flush();
  assert.match(dom.document.title, /^Main\.dtsx #17/);
  denied = true;
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush(); await flush();
  assert.equal(dom.document.title, 'Execution 17 · SSIS Dashboard');
  denied = false;
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush(); await flush();
  assert.match(dom.document.title, /^Main\.dtsx #17/);
  view.dispose();
  assert.equal(dom.document.title, 'Execution 17 · SSIS Dashboard');
});

const id = '9223372036854775807';
const nb = text => text.replaceAll(' ', ' ');
// wireTime is 2026-10-17T16:00:00Z; a 25-minute mean ends 16:25.
const estimate = (changes = {}) => ({ method: 'mean_last_5_successful', sample_count: 5, duration_seconds: 1500,
  ended_at: '2026-10-17T16:25:00.0000000Z', ...changes });
const running = (value = estimate()) => {
  const response = runningDetailResponse(id);
  response.data.estimate = value;
  return response;
};

test('the summary shows Typical run only while active with an estimate, and hides it after the run ends', async t => {
  const dom = detailDOM(), responses = [running(), running(null), detailResponse(id)];
  let current = responses[0];
  t.mock.method(globalThis, 'fetch', async url => jsonResponse(url.pathname.endsWith('/meta') ? envelope()
    : url.pathname.endsWith('/executables') ? executablePage([]) : current));
  const dispose = mountBootstrap(dom.root, { ready: (metadata, api, config) =>
    mountDetail(dom.root, { metadata, api, executionId: id, appBase: config.app_base, autoRefresh: false }).dispose });
  t.after(dispose);
  await settle();
  assert.equal(dom.get('active-elapsed').hidden, false);
  assert.equal(dom.get('active-estimate').hidden, false);
  assert.equal(dom.get('execution-detail').dataset.running, '', 'Ended and Duration give way to the running time');
  assert.equal(dom.field('elapsed').dataset.level, undefined, 'within the typical duration');
  assert.equal(dom.field('estimate').textContent, nb('25 min 00 s') + ' · ' + nb('ends 17:25:00') + ' · ' + nb('avg of 5'));
  assert.equal(dom.field('estimate').title, 'Mean of 5 earlier successful runs · expected end 2026-10-17T16:25:00.0000000Z');
  assert.doesNotMatch(dom.field('estimate').textContent, /%/);
  const late = running(estimate({ duration_seconds: 1 }));
  late.data.elapsed_seconds = 2;
  current = late;
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  await settle(); await settle();
  assert.equal(dom.field('elapsed').dataset.level, 'warning', 'past the typical duration');
  // Only the status changes: every sign of a running execution goes, and comes back with a status in progress.
  for (const [code, name, shown] of [[4, 'failed', false], [8, 'stopping', true], [6, 'halted', false], [7, 'succeeded', false],
    [2, 'running', true], [99, 'unknown', false]]) {
    current = structuredClone(late);
    current.data.status = { code, name };
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle(); await settle();
    assert.equal(dom.get('active-elapsed').hidden, !shown, name);
    assert.equal(dom.get('active-estimate').hidden, !shown, name);
    assert.equal(dom.get('execution-detail').dataset.running, shown ? '' : undefined, name);
    assert.equal(dom.field('elapsed').dataset.level, shown ? 'warning' : undefined, name);
  }
  for (const [response, elapsedHidden] of [[responses[1], false], [responses[2], true]]) {
    current = response;
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle(); await settle();
    assert.equal(dom.get('active-elapsed').hidden, elapsedHidden);
    assert.equal(dom.get('active-estimate').hidden, true);
    assert.equal(dom.get('execution-detail').dataset.running, elapsedHidden ? undefined : '');
    assert.equal(dom.field('elapsed').dataset.level, undefined);
    assert.equal(dom.field('estimate').title, '');
  }
});

test('the page goes back to where a tab was left once the tab is long enough, unless the user moves it or a link leads there', async t => {
  const dom = detailDOM(), { window } = dom;
  let gate = null, most = 1000;
  // A page that is too short for its position is taken to its end by the browser.
  const shorten = value => { most = value; window.scrollY = Math.min(window.scrollY, most); }, moves = [];
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); moves.push(window.scrollY); };
  const view = mountDetail(dom.root, { metadata: eventMetadata(), executionId: '17', appBase: '/ops/app/', api: { async get(resource) {
    await gate?.promise;
    return resource.endsWith('/events') ? eventPage([]) : resource.endsWith('/children') ? childPage([]) : resource.endsWith('/executables') ? observations('17') : detailResponse('17');
  } } });
  t.after(view.dispose); await settleThreeTurns();
  const open = async key => { click(dom.get(`${key}-toggle`)); await settleThreeTurns(); };
  await open('children');
  for (const moved of [false, true]) {
    window.scrollY = 130; await open('executables'); shorten(0); gate = Promise.withResolvers();
    await open('children'); assert.equal(window.scrollY, 0, 'still too short');
    shorten(1000); if (moved) window.scrollY = 40;
    gate.resolve(); gate = null; await settleThreeTurns(); assert.equal(window.scrollY, moved ? 40 : 130);
    // Once only: a later refresh leaves the page where it is.
    window.scrollY = 10; dom.get('detail-refresh').dispatchEvent(new Event('click')); await settleThreeTurns(); assert.equal(window.scrollY, 10);
  }
  // Left again before it was long enough, a tab keeps the place it was left at first.
  window.scrollY = 130; await open('executables'); shorten(0); gate = Promise.withResolvers(); await open('children'); await open('executables');
  gate.resolve(); gate = null; shorten(1000); await open('children'); assert.equal(window.scrollY, 130);
  // A scroll that ends where it began is the user's as well; the one that the browser reports for its own move is not.
  for (const [ways, expected] of [[[0], 130], [[40, 0], 0]]) {
    window.scrollY = 130; await open('executables'); shorten(0); gate = Promise.withResolvers(); await open('children'); shorten(1000);
    for (const y of ways) { window.scrollY = y; window.dispatchEvent(new Event('scroll')); }
    gate.resolve(); gate = null; await settleThreeTurns(); assert.equal(window.scrollY, expected);
  }
  // A tab that stays too short gives up with its read: nothing jumps when it grows later.
  window.scrollY = 130; await open('executables'); shorten(0); await open('children'); shorten(1000);
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await settleThreeTurns(); assert.equal(window.scrollY, 0);
  // And so it is left where it is then, whatever it was before.
  await open('executables'); await open('children'); assert.equal(window.scrollY, 0);
  // A link to a category of events shows the tab from its start.
  await open('events'); window.scrollY = 500; await open('children'); window.scrollY = 20; dom.get('events-toggle').scrollIntoView = () => { window.scrollY = 300; };
  click(dom.field('errors')); await settleThreeTurns(); assert.equal(window.scrollY, 300);
  // So it does where the page gets too short for its position as the tab opens: that is no scroll of the user.
  window.scrollY = 500; await open('children'); window.scrollY = 130;
  const panel = dom.root.querySelector('[data-detail-tab-panel="events"]'); let { hidden } = panel;
  Object.defineProperty(panel, 'hidden', { get: () => hidden, set(value) { if (hidden && !value) shorten(56); hidden = value; } });
  dom.get('events-toggle').scrollIntoView = () => { window.scrollY = Math.min(300, most); };
  gate = Promise.withResolvers(); click(dom.field('errors')); assert.equal(window.scrollY, 56); most = 1000;
  gate.resolve(); gate = null; await settleThreeTurns(); assert.equal(window.scrollY, 56, 'not where the tab was left');
});

test('a tab that gets the focus from a key keeps the page where it is, whatever the kind of events', async t => {
  const dom = detailDOM(), { window } = dom, seen = [];
  let gate = null, most = 1000;
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  const view = mountDetail(dom.root, { metadata: eventMetadata(), executionId: '17', appBase: '/ops/app/', api: { async get(resource) {
    await gate?.promise;
    return resource.endsWith('/events') ? eventPage([]) : resource.endsWith('/executables') ? observations('17') : detailResponse('17');
  } } });
  t.after(view.dispose); await settleThreeTurns();
  const tab = key => dom.get(`${key}-toggle`), open = async key => { click(tab(key)); await settleThreeTurns(); };
  tab('events').scrollIntoView = ({ block }) => seen.push(block);
  for (const kind of ['all', 'errors']) {
    click(dom.field(kind)); await settleThreeTurns(); window.scrollY = 500; await open('executables'); window.scrollY = 0; seen.length = 0;
    const key = async (from, name) => {
      tab(from).dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: name })); await settleThreeTurns();
    };
    await key('executables', 'ArrowLeft');
    assert.ok(dom.document.activeElement === tab('events')); assert.deepEqual([window.scrollY, seen], [0, ['nearest']], kind);
    await key('events', 'Home'); assert.deepEqual(seen, ['nearest', 'nearest'], 'also the tab that is open already');
    window.scrollY = 20; await open('executables'); window.scrollY = 0; await open('events'); assert.equal(window.scrollY, 20, 'a click goes back');
    // The same key while the tab is still loading, where nothing has to scroll.
    window.scrollY = 500; await open('executables'); window.scrollY = 0; most = 0; gate = Promise.withResolvers(); await open('events');
    if (kind === 'all') await key('events', 'Home');
    most = 1000; gate.resolve(); gate = null; await settleThreeTurns(); assert.equal(window.scrollY, kind === 'all' ? 0 : 500);
  }
});

const settleThreeTurns = async () => { for (let turn = 0; turn < 3; turn++) await new Promise(resolve => setImmediate(resolve)); };
const click = node => { node.focus(); node.dispatchEvent(new Event('click')); };

test('detail paging reveals after the containing view preserves its window position, with no focus change', async t => {
  const dom = detailDOM(), table = dom.get('executables-table');
  const measured = geometry(dom.window, table, dom.get('executables-scroll'), dom.get('executables-toolbar'));
  const view = mountDetail(dom.root, { metadata: timelineMetadata(), executionId: '17', appBase: '/ops/app/',
    api: { async get(resource, { params }) {
      return resource.endsWith('/executables')
        ? executablePage(undefined, { ...params, has_more: true, next_cursor: 'page-two' }) : detailResponse('17');
    } } });
  t.after(view.dispose);
  await settleThreeTurns();
  assert.equal(measured.calls.length, 0);
  const next = dom.get('executables-next');
  click(next); await settleThreeTurns();
  assert.equal(dom.window.scrollY, 460, 'outer position preservation must not undo the page reveal');
  assert.deepEqual(measured.calls, [{ left: 13, top: 460, behavior: 'instant' }]);
  assert.equal(dom.document.activeElement, next);
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await settleThreeTurns();
  assert.equal(measured.calls.length, 1, 'full detail refresh still preserves position');
});

const clickNode = node => node.dispatchEvent(new Event('click'));

test('detail status titles carry the observation time and the refresh state', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = screen(t, { response: () => runningDetailResponse('17') }); await flush();
  for (const [index, mode] of ['on', 'paused', 'on'].entries()) {
    const status = dom.get('detail-poll-status');
    assert.equal(status.textContent, mode === 'paused' ? 'Paused' : 'Polling');
    assert.equal(status.title, 'Observed 2026-10-17 17:00:00 · ' + (mode === 'paused' ? 'Auto refresh paused' : 'Auto refresh on'));
    if (index < 2) { clickNode(dom.get('detail-poll-toggle')); t.mock.timers.tick(0); await flush(); }
  }
  assert.equal(dom.calls.length, 4);
});

const bodyKeys = { executables: 'body', children: 'childBody', events: 'eventBody',
  parameters: 'parameterBody', overrides: 'overrideBody', history: 'historyBody' };
function settings() {
  const value = eventMetadata();
  value.execution_statuses = historyMetadata().execution_statuses;
  value.capabilities.values = value.capabilities.override_values = true;
  return value;
}
function reply(resource, { params }) {
  if (resource.endsWith('/executables')) return executablePage(undefined, params);
  if (resource.endsWith('/children')) return childPage(undefined, params);
  if (resource.endsWith('/events')) return eventPage(undefined, params);
  if (params?.section === 'parameters') return parameterPage(undefined, params);
  if (params?.section === 'overrides') return overridePage(undefined, params);
  if (resource === 'history') return historyPage(undefined, params);
  return detailResponse('17');
}

for (const section of Object.keys(bodyKeys)) {
  test(`${section}: a delayed scope reload reserves the former area, removes old payloads and retains controls`, async t => {
    const dom = detailDOM(), calls = [], pending = deferred();
    let delay = false;
    dom.window.location.hash = `#${section}`;
    const view = mountDetail(dom.root, { metadata: settings(), executionId: '17', appBase: '/app/',
      api: { async get(resource, options) {
        calls.push({ resource, ...options });
        return delay ? pending.promise : reply(resource, options);
      } } });
    t.after(view.dispose);
    await flush();
    const body = dom[bodyKeys[section]], region = dom.get(`${section}-scroll`), oldRow = body.firstChild;
    const status = dom.get(`${section}-status`), notice = dom.get(`${section}-notice`);
    const children = [...dom.get(`${section}-panel`).children];
    const limit = dom.get(`${section}-limit`);
    region.layoutHeight = 763.2; // Injected geometry tests the reservation, not browser layout.
    if (section === 'history') {
      clickNode(dom.get('history-chart-toggle'));
      dom.get('history-chart-panel').layoutHeight = 511;
    }
    limit.focus(); limit.value = '25'; delay = true;
    const before = calls.length;
    limit.dispatchEvent(new Event('change'));
    assert.equal(calls.length, before + 1);
    assert.equal(region.style.minHeight, '764px');
    assert.equal(region.getAttribute('data-loading'), '');
    assert.equal(oldRow.isConnected, false, 'An old-selection row cannot look current or remain as hidden payload');
    assert.match(body.textContent, /Loading/);
    assert.equal(dom.document.activeElement, limit);
    assert.equal(dom.get(`${section}-status`), status);
    assert.equal(dom.get(`${section}-notice`), notice);
    assert.deepEqual(dom.get(`${section}-panel`).children, children);
    if (section === 'history') {
      assert.equal(dom.get('history-chart-panel').hidden, false);
      assert.equal(dom.get('history-chart-panel').style.minHeight, '511px');
      assert.equal(dom.get('history-chart-plot').children.length, 0);
      assert.equal(dom.get('history-chart-selected').textContent, '');
      assert.match(dom.get('history-status').textContent, /Loading/);
    }
    const request = calls.at(-1);
    pending.resolve(reply(request.resource, request)); await flush();
    assert.equal(region.style.minHeight, '');
    assert.equal(region.getAttribute('data-loading'), null);
    assert.equal(dom.document.activeElement, limit);
    assert.equal(calls.length, before + 1);
    assert.doesNotMatch(status.textContent, /Previous/);
    if (section === 'history') assert.equal(dom.get('history-chart-panel').style.minHeight, '');
    view.dispose();
    assert.equal(region.style.minHeight, '');
  });
}
