import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshStatus, streamStatus } from '../src/display.js';
import { dotStatus, inlineStatus } from '../src/ui.js';
import { openChangeStream } from '../src/live-updates.js';
import { mountDetail } from '../src/render-detail.js';
import { mountDetailScreen } from '../src/detail-screen.js';
import { mountOverview } from '../src/render-overview.js';
import { defaultSelection } from '../src/selection.js';
import { deferred, envelope, jsonResponse, metadata } from './fixtures.js';
import { expectStyle, loadStylesheet } from './css-rules.js';
import { streamEnvironment } from './stream-environment.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { ApiError } from '../src/api.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { overviewDOM } from './overview-dom.js';
import { overviewPage, timelineMetadata, timelinePage, timelineSummary } from './timeline-fixture.js';

// P5.3e e2: each page opens one change stream when /meta reports it, and its status line shows the stream's state.
const flush = () => new Promise(resolve => setImmediate(resolve));
const config = { api_base: '/ops/api/v1/' };
const enabled = settings => {
  settings.capabilities.change_stream = true;
  return settings;
};

// A change stream as createChangeStream would return it; its callbacks are the ones openChangeStream passed.
function fakeFactory() {
  const made = [];
  const create = options => {
    const stream = {
      options, phase: 'live', current: 'c.1/0/1', covered: false, disposed: false,
      snapshot() {
        return this.disposed ? { phase: 'off', reason: 'disposed', covered: false }
          : { phase: this.phase, reason: null, stopped: false, covered: this.covered };
      },
      token() { return this.phase === 'live' ? this.current : null; },
      confirm(value) {
        if (value === null || value !== this.token()) return false;
        this.covered = true;
        options.publish(this.snapshot());
        return true;
      },
      deliver(frame) { options.deliver({ ...frame, token: this.token() }); },
      dispose() { this.disposed = true; },
    };
    made.push(stream);
    return stream;
  };
  return { made, create };
}

test('the refresh state names the stream state, with its reason in the detail', () => {
  const at = (mode, stream, failures = 0) => refreshStatus({ mode, failures, stream });
  assert.deepEqual(at('scheduled', { phase: 'live', covered: true }),
    { word: 'Live', tone: 'live', detail: 'Live' });
  assert.deepEqual(at('scheduled', { phase: 'live', covered: false }),
    { word: 'Connecting', tone: 'waiting', detail: 'Live updates connecting' });
  assert.deepEqual(at('updating', { phase: 'reconnecting', covered: true }),
    { word: 'Reconnecting', tone: 'waiting', detail: 'Live updates connecting' });
  assert.deepEqual(at('scheduled', { phase: 'polling', reason: 'stale', stopped: false }), { word: 'Polling', tone: 'waiting',
    detail: 'Live updates are not ready; refreshing on a timer, trying live updates again later' });
  assert.deepEqual(at('scheduled', { phase: 'polling', reason: 'forbidden', stopped: true }),
    { word: 'Polling', tone: 'waiting', detail: 'Live updates are not permitted; refreshing on a timer' });
  assert.deepEqual(at('scheduled', { phase: 'polling', reason: 'unsupported', stopped: true }),
    { word: 'Polling', tone: 'waiting', detail: 'Live updates are unavailable in this browser or connection; '
      + 'refreshing on a timer' });
  assert.deepEqual(at('scheduled', { phase: 'polling', reason: 'timeout', stopped: false }, 1),
    { word: 'Retrying', tone: 'waiting', detail: 'Refresh failed; retry scheduled' }, 'a failed refresh comes first');
  for (const mode of ['paused', 'hidden', 'blocked']) {
    assert.deepEqual(at(mode, { phase: 'live', covered: true }), refreshStatus({ mode, failures: 0 }),
      `${mode}: no stream state`);
  }
  for (const stream of [null, undefined, { phase: 'off', reason: 'disabled' }, { phase: 'hidden' }]) {
    assert.equal(streamStatus(stream), null);
    assert.deepEqual([at('scheduled', stream).word, at('scheduled', stream).tone], ['Polling', 'polling'],
      'without a stream to show, Polling in green');
  }
});

test('the status line is a dot in its tone and one word, with the details in its title', () => {
  const node = { dataset: {}, textContent: '', title: '' };
  dotStatus(node, { word: 'Live', tone: 'live' }, ['Live updates on', '', 'Observed 2026-10-17 17:00:00']);
  assert.deepEqual([node.dataset.tone, node.textContent, node.title],
    ['live', 'Live', 'Live updates on · Observed 2026-10-17 17:00:00']);
  inlineStatus(node, 'Loading executions…');
  assert.deepEqual([node.dataset.tone, node.textContent, node.title], [undefined, 'Loading executions…', '']);
});

test('with the flag off no stream opens; with it on, frames and state reach the owner until disposal', () => {
  const factory = fakeFactory(), window = {};
  assert.equal(openChangeStream({ config, metadata: metadata(), window, create: factory.create }), null);
  assert.equal(factory.made.length, 0);
  const live = openChangeStream({ config, metadata: enabled(metadata()), window, create: factory.create });
  const [stream] = factory.made;
  assert.equal(live.stream, stream);
  assert.equal(stream.options.apiBase, '/ops/api/v1/');
  assert.equal(stream.options.enabled, true);
  assert.equal(stream.options.environment, window);
  const calls = [];
  stream.options.publish({});
  stream.options.deliver({ type: 'resync' });
  live.attach({ request: frame => calls.push(['request', frame.type]), streamChanged: () => calls.push(['changed']) });
  stream.options.publish({});
  stream.options.deliver({ type: 'resync' });
  assert.deepEqual(calls, [['changed'], ['request', 'resync']]);
  live.dispose();
  assert.equal(stream.disposed, true);
  stream.options.deliver({ type: 'changes', ids: null });
  stream.options.publish({});
  assert.equal(calls.length, 2, 'nothing reaches the owner after disposal');
});

test('overview: a frame refreshes the page, and its status line says Live once a read confirmed the stream', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const settings = enabled(timelineMetadata()), dom = overviewDOM(), factory = fakeFactory();
  let lists = 0;
  const live = openChangeStream({ config, metadata: settings, window: dom.window, create: factory.create });
  const view = mountOverview(dom.root, { metadata: settings, appBase: '/ops/app/', monotonicNow: () => Date.now(),
    stream: live.stream, api: { get: async resource => resource === 'executions' ? (lists += 1, overviewPage())
      : timelineSummary() } });
  live.attach(view);
  t.after(() => { live.dispose(); view.dispose(); });
  await view.apply(defaultSelection(settings));
  assert.equal(dom.get('poll-status').textContent, 'Live');
  assert.equal(dom.get('poll-status').dataset.tone, 'live');
  assert.match(dom.get('poll-status').title, /^Observed .* · Live$/);
  factory.made[0].deliver({ type: 'changes', ids: null });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(lists, 2);
  factory.made[0].phase = 'reconnecting';
  factory.made[0].options.publish({});
  assert.equal(dom.get('poll-status').textContent, 'Reconnecting');
  assert.equal(dom.get('poll-status').dataset.tone, 'waiting');
});

test('detail: a frame for its execution refreshes it while running, and its status line shows the stream', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const settings = enabled(metadata()), dom = detailDOM(), factory = fakeFactory();
  let reads = 0;
  const live = openChangeStream({ config, metadata: settings, window: dom.window, create: factory.create });
  const view = mountDetail(dom.root, { metadata: settings, executionId: '17', appBase: '/ops/app/',
    monotonicNow: () => Date.now(), stream: live.stream,
    api: { get: async resource => resource === 'executions/17' ? (reads += 1, runningDetailResponse('17'))
      : executablePage() } });
  live.attach(view);
  t.after(() => { live.dispose(); view.dispose(); });
  await flush();
  await flush();
  const status = () => dom.get('detail-poll-status');
  assert.equal(status().textContent, 'Live');
  const before = reads;
  factory.made[0].deliver({ type: 'changes', ids: ['18'] });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(reads, before, 'another execution');
  factory.made[0].deliver({ type: 'changes', ids: ['17'] });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(reads, before + 1);
});

test('the dot takes its tone: green when live or polling, amber while waiting, red when stopped, grey otherwise', async () => {
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, '.refresh-status[data-tone]::before', 'border-radius', '50%');
  await expectStyle(assert, sheet, '.refresh-status[data-tone]::before', 'background', 'var(--sd-tone)');
  await expectStyle(assert, sheet, '.refresh-status[data-tone]', '--sd-tone', 'var(--sd-status-other)');
  await expectStyle(assert, sheet, '.refresh-status[data-tone]', '--sd-tone-soft', 'var(--sd-status-other-soft)');
  for (const [tone, color] of [['live', 'success'], ['polling', 'success'], ['waiting', 'warning'], ['stopped', 'error']]) {
    await expectStyle(assert, sheet, `.refresh-status[data-tone="${tone}"]`, '--sd-tone', `var(--sd-${color})`);
    await expectStyle(assert, sheet, `.refresh-status[data-tone="${tone}"]`, '--sd-tone-soft', `var(--sd-${color}-soft)`);
  }
});

test('beside the Refresh button the state is a label of the button height, tinted by its tone', async () => {
  const sheet = await loadStylesheet();
  const label = '.page-heading > .section-actions > .refresh-status[data-tone]';
  for (const [property, value] of [['height', 'var(--sd-control-height)'], ['justify-self', 'end'], ['max-width', '100%'],
    ['line-height', 'calc(var(--sd-control-height) - 2px)'], ['background', 'var(--sd-tone-soft)'], ['color', 'var(--sd-tone)'],
    ['border', '1px solid var(--sd-border)'], ['border-radius', 'var(--sd-radius-small)']]) {
    await expectStyle(assert, sheet, label, property, value);
  }
  await expectStyle(assert, sheet, '.icon-button', 'height', 'var(--sd-control-height)');
  // An ended execution has no Pause button: the label keeps the first column, Refresh the second.
  await expectStyle(assert, sheet, '.page-heading > .section-actions:has(> [data-detail-poll-toggle][hidden])',
    'grid-template-columns', 'minmax(0, 1fr) var(--sd-control-height)');
});

test('the refresh state and its buttons share the title row at every width, below full-width breadcrumbs', async () => {
  const sheet = await loadStylesheet();
  const actions = '.page-heading > .section-actions';
  for (const width of [375, 800, 1000, 1400]) {
    // The title keeps its longest word, so a long state (an error before any data) cannot overlap it, while a phone
    // still fits the longest ordinary state word (Reconnecting) beside Refresh and Pause (measured in Chrome at 320 px).
    await expectStyle(assert, sheet, '.page-heading', 'grid-template-columns', 'minmax(min-content, 1fr) auto', { width });
    const phone = width <= 501, label = '.page-heading > .section-actions > .refresh-status[data-tone]';
    await expectStyle(assert, sheet, '.page-heading', 'row-gap', '0', { width });
    await expectStyle(assert, sheet, '.page-heading', 'column-gap', phone ? '0.8rem' : '1.6rem', { width });
    if (phone) await expectStyle(assert, sheet, '.page-heading h1', 'font-size', '1.4286rem', { width });
    else assert.equal(await sheet.get('.page-heading h1', 'font-size', { width }), undefined, 'the shared h1 size');
    await expectStyle(assert, sheet, label, 'padding-inline', phone ? '0.5rem' : '0.6667rem', { width });
    await expectStyle(assert, sheet, '.detail-title', 'min-inline-size', '6rem', { width });
    await expectStyle(assert, sheet, '.page-heading > :is(.scope-heading, .detail-heading)', 'display', 'contents',
      { width });
    await expectStyle(assert, sheet, '.page-heading > * > :is(.scope-path, .detail-breadcrumb)', 'grid-column', '1 / -1',
      { width });
    await expectStyle(assert, sheet, '.page-heading:has(> :is(.scope-heading, .detail-heading)) > .section-actions',
      'grid-area', '2 / 2', { width });
    // Wide screens reserve the state's width so a longer state does not reflow the title; narrower ones fit it.
    await expectStyle(assert, sheet, actions, 'width', width > 1066 ? '27rem' : 'auto', { width });
  }
  // Below 19rem of heading (a 320 px phone has 19.33rem at the default text size; larger text has fewer), the state
  // and its buttons take the full row below the title, with or without breadcrumbs.
  const placed = '.page-heading:has(> :is(.scope-heading, .detail-heading)) > .section-actions';
  for (const selectors of [[actions], [actions, placed]]) {
    await expectStyle(assert, sheet, selectors, 'grid-area', 'auto / 1 / auto / -1', { width: 320, container: 284.9 });
    await expectStyle(assert, sheet, selectors, 'width', 'auto', { width: 1400, container: 284.9 });
    await expectStyle(assert, sheet, selectors, 'margin-top', '0.4rem', { width: 320, container: 284.9 });
    assert.equal(await sheet.get(selectors, 'margin-top', { width: 320, container: 285 }), undefined);
  }
  await expectStyle(assert, sheet, [actions, placed], 'grid-area', '2 / 2', { width: 320, container: 285 });
  await expectStyle(assert, sheet, '.page-heading', 'container-type', 'inline-size');
});

test('an empty connection state leaves the header row, so the theme choice lines up with Pause', async () => {
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet,
    ':root:not([data-browser-unsupported]) .connection-state:not(:has(> :not([hidden], noscript)))', 'display', 'none');
});

// The detail screen from an enabled /meta: one stream, a frame for a running execution, and disposal. `positions`:
// the X-Change-Cursor of the execution read and of its section reads.
function detailScreen(t, { failMount = false, positions = {} } = {}) {
  const dom = detailDOM(), live = streamEnvironment(dom.window, dom.document), calls = [];
  const id = JSON.parse(dom.document.getElementById('app-config').textContent).execution_id;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname);
    if (url.pathname.endsWith('/meta')) return jsonResponse(envelope(enabled(metadata())));
    if (url.pathname.endsWith('/server')) return jsonResponse(envelope({ server_name: 'Server' }));
    const at = value => ({ headers: value ? { 'X-Change-Cursor': value } : {} });
    if (url.pathname.endsWith(`/executions/${id}`)) return jsonResponse(runningDetailResponse(id), at(positions.detail));
    return jsonResponse(executablePage([]), at(positions.section));   // the default tab, empty for this execution
  });
  if (failMount) {
    const query = dom.root.querySelector;
    dom.root.querySelector = selector => selector === '[data-detail-refresh]' ? null : query(selector);
  }
  const screen = mountDetailScreen(dom.root);
  t.after(screen.dispose);
  const reads = () => calls.filter(path => path.endsWith(`/executions/${id}`)).length;
  return { dom, live, screen, reads };
}
const waitTimers = async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
    for (let tick = 0; tick < 4; tick += 1) await flush();
  }
};

test('detail screen: with live updates on, a running execution refreshes on a frame, and disposal closes the stream',
  async t => {
    const { dom, live, screen, reads } = detailScreen(t);
    await waitTimers();
    assert.equal(live.open().length, 1);
    const loaded = reads();
    live.resync();
    await waitTimers();
    assert.equal(reads(), loaded + 1);
    assert.equal(dom.get('detail-poll-status').textContent, 'Live');
    live.changes();
    await waitTimers();
    assert.equal(reads(), loaded + 2);
    screen.dispose();
    assert.equal(live.open().length, 0);
    await flush();
    assert.equal(live.held.size, 0);
    assert.deepEqual(live.errors, []);
  });

for (const [section, extra] of [['0123456789abcdef:1', 0], [null, 1], ['fedcba9876543210:1', 1]]) {
  test(`detail screen: a resync after a full read whose section is at ${section} brings ${extra} read(s)`, async t => {
    const { live, reads } = detailScreen(t, { positions: { detail: '0123456789abcdef:1', section } });
    await waitTimers();
    const loaded = reads();
    live.resync();
    await waitTimers();
    assert.equal(reads(), loaded + extra);
  });
}

test('detail screen: a mount that fails leaves no stream or lock behind', async t => {
  const { dom, live } = detailScreen(t, { failMount: true });
  await waitTimers();
  assert.equal(dom.root.dataset.startup, 'error', 'the page reports that it could not start');
  assert.equal(live.sources.length + live.held.size, 0, 'the stream opened for the mount is closed');
});

test('a status word is written only when it changes, so the status region is not announced again', () => {
  let writes = 0, text = '';
  const node = { dataset: {}, title: '', get textContent() { return text; }, set textContent(value) { writes += 1; text = value; } };
  for (let index = 0; index < 4; index += 1) dotStatus(node, { word: 'Live', tone: 'live' }, ['Observed …']);
  assert.equal(writes, 1);
  dotStatus(node, { word: 'Polling', tone: 'idle' }, []);
  assert.equal(writes, 2);
});

test('overview: without a selection the status says so, with no refresh detail in its title', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const settings = enabled(timelineMetadata()), dom = overviewDOM(), factory = fakeFactory();
  const live = openChangeStream({ config, metadata: settings, window: dom.window, create: factory.create });
  const view = mountOverview(dom.root, { metadata: settings, appBase: '/ops/app/', monotonicNow: () => Date.now(),
    stream: live.stream, api: { get: async resource => resource === 'executions' ? overviewPage() : timelineSummary() } });
  live.attach(view);
  t.after(() => { live.dispose(); view.dispose(); });
  await view.apply(null);
  assert.equal(dom.get('poll-status').textContent, 'No selection');
  assert.equal(dom.get('poll-status').title, '');
  assert.equal(dom.get('poll-status').dataset.tone, undefined);
});

test('overview: a timeline that fails in a full refresh is named, with its error, in the status title', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const settings = enabled(timelineMetadata()), dom = overviewDOM(), factory = fakeFactory();
  const live = openChangeStream({ config, metadata: settings, window: dom.window, create: factory.create });
  const view = mountOverview(dom.root, { metadata: settings, appBase: '/ops/app/', monotonicNow: () => Date.now(),
    stream: live.stream, api: { get: async resource => {
      if (resource === 'metrics/timeline') throw new ApiError('http', { status: 503, requestId: 'a'.repeat(32) });
      return resource === 'executions' ? overviewPage() : timelineSummary();
    } } });
  live.attach(view);
  t.after(() => { live.dispose(); view.dispose(); });
  await view.apply(defaultSelection(settings));
  dom.get('timeline-toggle').dispatchEvent(new Event('click'));
  for (let turn = 0; turn < 4; turn += 1) await flush();
  assert.equal(dom.get('poll-status').textContent, 'Retrying');
  assert.match(dom.get('poll-status').title, /Timeline unavailable · .*Request ID: a{32}/);
});

test('detail: a section that fails is named in the title; on an ended execution the refresh says Failed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  for (const ended of [false, true]) {
    const dom = detailDOM();
    const response = ended ? detailResponse('17') : runningDetailResponse('17');
    const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
      monotonicNow: () => Date.now(), api: { get: async resource => {
        if (resource.endsWith('/executables')) throw new ApiError('http', { status: 503 });
        return response;
      } } });
    for (let turn = 0; turn < 4; turn += 1) await flush();
    const status = dom.get('detail-poll-status');
    assert.equal(status.textContent, ended ? 'Failed' : 'Retrying');
    assert.match(status.title, /Executables unavailable · /);
    view.dispose();
  }
});

test('detail: on an ended execution a section that fails on its own keeps Ended; a full read with it says Failed',
  async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const dom = detailDOM();
    let childrenFail = true;
    const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
      monotonicNow: () => Date.now(), api: { get: async resource => {
        if (resource.endsWith('/children')) {
          if (childrenFail) throw new ApiError('http', { status: 503 });
          return childPage();
        }
        return resource.endsWith('/executables') ? executablePage() : detailResponse('17');
      } } });
    t.after(view.dispose);
    const settle = async () => { for (let turn = 0; turn < 4; turn += 1) await flush(); };
    const status = dom.get('detail-poll-status');
    await settle();
    assert.equal(status.textContent, 'Ended');
    dom.get('children-toggle').dispatchEvent(new Event('click'));   // a section action, not a full read
    await settle();
    assert.equal(status.textContent, 'Ended');
    assert.match(status.title, /Package calls unavailable · /);
    dom.get('detail-refresh').dispatchEvent(new Event('click'));    // a full read with the section open
    await settle();
    assert.equal(status.textContent, 'Failed');
    assert.match(status.title, /Package calls unavailable · .* · Refresh failed · Execution ended$/);
    childrenFail = false;
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle();
    assert.equal(status.textContent, 'Ended');
  });

test('detail: a failed execution read is named once, not again for the sections it left unread', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = detailDOM(), requestId = 'b'.repeat(32);
  let fail = false;
  const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
    monotonicNow: () => Date.now(), api: { get: async resource => {
      if (resource.endsWith('/executables')) return executablePage();
      if (fail) throw new ApiError('http', { status: 503, requestId });
      return runningDetailResponse('17');
    } } });
  t.after(view.dispose);
  for (let turn = 0; turn < 4; turn += 1) await flush();
  fail = true;
  dom.get('detail-refresh').dispatchEvent(new Event('click'));
  for (let turn = 0; turn < 4; turn += 1) await flush();
  const status = dom.get('detail-poll-status');
  assert.equal(status.textContent, 'Retrying');
  assert.doesNotMatch(status.title, /Executables unavailable/);
  assert.equal(status.title.split(requestId).length - 1, 1, 'the request ID appears once');
});

test('overview: a refresh that fails on the timeline or the summary names that part, also when access is denied',
  async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    for (const [part, status, text] of [['metrics/timeline', 503, 'Retrying'], ['metrics/timeline', 403, '⚠ Timeline unavailable'],
      ['metrics/summary', 403, '⚠ Summary unavailable']]) {
      const settings = timelineMetadata(), dom = overviewDOM();
      let failing = false;
      const view = mountOverview(dom.root, { metadata: settings, appBase: '/ops/app/', monotonicNow: () => Date.now(),
        api: { get: async resource => {
          if (failing && resource === part) throw new ApiError('http', { status });
          return resource === 'executions' ? overviewPage() : resource === 'metrics/summary' ? timelineSummary() : timelinePage();
        } } });
      await view.apply(defaultSelection(settings));
      dom.get('timeline-toggle').dispatchEvent(new Event('click'));
      for (let turn = 0; turn < 4; turn += 1) await flush();
      assert.equal(dom.get('poll-status').textContent, 'Polling', 'the timeline read');
      failing = true;
      await view.refresh();
      for (let turn = 0; turn < 4; turn += 1) await flush();
      assert.equal(dom.get('poll-status').textContent, text, `${part} ${status}`);
      assert.match(dom.get('poll-status').title, new RegExp(`${part === 'metrics/timeline' ? 'Timeline' : 'Summary'} unavailable`));
      view.dispose();
    }
  });

test('detail: after a full read failed on one tab, a failure on a tab chosen later keeps an ended execution Ended',
  async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const dom = detailDOM();
    let executablesFail = false;
    const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
      monotonicNow: () => Date.now(), api: { get: async resource => {
        if (resource.endsWith('/children')) throw new ApiError('http', { status: 503 });
        if (resource.endsWith('/executables')) {
          if (executablesFail) throw new ApiError('http', { status: 503 });
          return executablePage();
        }
        return detailResponse('17');
      } } });
    t.after(view.dispose);
    const settle = async () => { for (let turn = 0; turn < 4; turn += 1) await flush(); };
    const status = dom.get('detail-poll-status');
    await settle();
    executablesFail = true;
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle();
    assert.equal(status.textContent, 'Failed', 'the full read failed on Executables');
    dom.get('children-toggle').dispatchEvent(new Event('click'));   // another tab; only its read runs, and fails
    await settle();
    assert.equal(status.textContent, 'Ended');
    assert.match(status.title, /Package calls unavailable · /);
    assert.doesNotMatch(status.title, /Executables unavailable|Refresh failed/);
  });

test('detail: while a retry of a failed execution read runs, no section is blamed for its old error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const dom = detailDOM(), requestId = 'c'.repeat(32);
  let mode = 'ok', retry = null;
  const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/ops/app/',
    monotonicNow: () => Date.now(), api: { get: async resource => {
      if (resource.endsWith('/executables')) {
        if (mode === 'section') throw new ApiError('http', { status: 503 });
        return executablePage();
      }
      if (mode === 'base') throw new ApiError('http', { status: 503, requestId });
      if (mode === 'held') return (retry = deferred()).promise;
      return runningDetailResponse('17');
    } } });
  t.after(view.dispose);
  const settle = async () => { for (let turn = 0; turn < 4; turn += 1) await flush(); };
  const status = dom.get('detail-poll-status');
  await settle();
  for (const next of ['section', 'base', 'held']) {        // a section failure, then the execution read fails
    mode = next;
    dom.get('detail-refresh').dispatchEvent(new Event('click'));
    await settle();
  }
  assert.equal(status.textContent, 'Retrying');
  assert.doesNotMatch(status.title, /Executables unavailable/);
  assert.equal(status.title.includes(requestId), false, 'the cleared execution error is not shown through a section');
  retry.resolve(runningDetailResponse('17'));
  await settle();
});
