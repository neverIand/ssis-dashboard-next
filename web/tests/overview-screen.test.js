import assert from 'node:assert/strict';
import test from 'node:test';

import { mountOverviewScreen } from '../src/overview-screen.js';
import { filtersDOM } from './filters-dom.js';
import { deferred, envelope, jsonResponse as fixtureResponse, trackStorageWrites, wireTime } from './fixtures.js';
import { Node, overviewDOM } from './overview-dom.js';
import { packagePage, packageRecent, packageRow, recentOf } from './packages-fixture.js';
import { overviewPage, timelineFrom, timelineMetadata, timelinePage, timelineSummary, timelineTo } from './timeline-fixture.js';
import { streamEnvironment } from './stream-environment.js';

const settle = async () => { for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const metadata = timelineMetadata();

// One page from the two existing doubles: the list double supplies the root and document, the filter double
// supplies the form, order controls and sort headers. Wiring evidence only; no browser or layout claims.
function screenDOM(search = '') {
  const list = overviewDOM(), filters = filtersDOM(metadata, search);
  const { root, document } = list, window = filters.window, find = root.querySelector;
  const { innerHeight, getComputedStyle, scrollTo } = list.window;
  Object.assign(window, { scrollX: 0, scrollY: 0, innerHeight, getComputedStyle, scrollTo });
  Object.assign(document, { defaultView: window, location: window.location,
    getElementById: id => id === 'app-config'
      ? { textContent: JSON.stringify({ api_base: '/dashboard/api/v1/', app_base: '/dashboard/app/' }) } : null });
  const extra = new Map(['retry', 'request-id', 'display-timezone', 'server-name']
    .map(key => [`[data-${key}]`, new Node(document, key === 'retry' ? 'button' : 'p')]));
  extra.set('#overview-filters fieldset', filters.get('fieldset'));
  extra.set('[data-reset-filters]', filters.get('[data-reset-filters]'));
  // The page nests each checkbox in a label; the filter double lists the checkboxes themselves.
  extra.set('[data-status-choices]', { replaceChildren: (...labels) => {
    filters.get('#status').children = labels.map(label => {
      assert.deepEqual([label.tag, ...label.children.map(node => node.tag)], ['label', 'input', '#text']);
      return Object.assign(label.children[0], { label: label.textContent });
    });
  } });
  const order = ['limit'].map(key => filters.root.querySelector(`[data-order="${key}"]`));
  root.querySelector = selector => extra.get(selector) ?? find(selector) ?? filters.root.querySelector(selector);
  const both = root.querySelectorAll;
  root.querySelectorAll = selector => selector === '[data-order]' ? order
    : ['[data-view]', '[data-overview-view]'].includes(selector) ? both(selector) : filters.root.querySelectorAll(selector);
  return { root, window, list, filters, order, header: key => filters.root.querySelector(`[data-sort="${key}"]`),
    statuses: () => filters.get('#status').children };
}

// `position`: the X-Change-Cursor of the list, counts and timeline (live updates), or a function of the resource;
// `hold`: a promise the first list waits for.
function serve(t, { paged = false, meta = metadata, position = null, hold = null, holdRecent = null } = {}) {
  const calls = [];
  let resource;
  const jsonResponse = payload => {
    const value = typeof position === 'function' ? position(resource) : position;
    return fixtureResponse(payload, { headers: value ? { 'X-Change-Cursor': value } : {} });
  };
  t.mock.method(globalThis, 'fetch', async url => {
    resource = url.pathname.replace('/dashboard/api/v1/', '');
    const params = Object.fromEntries(url.searchParams);
    calls.push({ resource, params });
    if (resource === 'meta') return jsonResponse(envelope(meta));
    if (resource === 'server') return jsonResponse(envelope({ server_name: 'Server' }));
    if (resource === 'folders') return jsonResponse({ ...envelope([{ folder_id: '1', name: 'Folder', description: null }]),
      meta: { ...envelope().meta, from: null, to: null, limit: Number(params.limit), sort: 'name', direction: 'asc',
        has_more: false, next_cursor: null } });
    const bounds = { from: params.from ?? timelineFrom, to: params.to ?? timelineTo };
    if (resource === 'executions') {
      if (hold && calls.filter(call => call.resource === 'executions').length === 1) {
        await hold;
        resource = 'executions';
      }
      const hasMore = paged && !params.cursor;
      return jsonResponse(overviewPage({ ...bounds, sort: params.sort ?? 'execution_id',
        direction: params.direction ?? 'desc', limit: Number(params.limit ?? 50),
        has_more: hasMore, next_cursor: hasMore ? `next-${params.sort}` : null }));
    }
    if (resource === 'metrics/summary') return jsonResponse(timelineSummary(bounds));
    if (resource === 'metrics/packages') return jsonResponse(packagePage([packageRow('5')], { ...bounds, sort: params.sort, direction: params.direction,
      limit: Number(params.limit), page: Number(params.page) }, { by_status: meta.execution_statuses.map(item => ({ ...item, count: Number(item.code === 7) })) }));
    if (resource === 'metrics/packages/recent' && holdRecent) { await holdRecent.promise; resource = 'metrics/packages/recent'; }
    if (resource === 'metrics/packages/recent') return jsonResponse(packageRecent([recentOf(packageRow('5'))], 3, bounds));
    return jsonResponse(timelinePage(undefined, bounds));
  });
  return { calls, lists: () => calls.filter(call => call.resource === 'executions'), packages: () => calls.filter(call => call.resource === 'metrics/packages') };
}
// The view's own button, in the toolbar that is on the page.
const switchTo = (dom, view) => {
  const button = dom.list.switches.find(node => node.dataset.overviewView === view && node.closest('[data-view]').dataset.view !== view);
  button.focus(); button.dispatchEvent(new Event('click'));
};
const shownViews = dom => [...new Set(dom.list.sections.filter(section => !section.hidden).map(section => section.dataset.view))];

async function mounted(t, search, state = null, options) {
  const dom = screenDOM(search), api = serve(t, options);
  dom.window.history.state = state;
  const screen = mountOverviewScreen(dom.root);
  t.after(screen.dispose);
  return { dom, api, screen };
}

test('controls stay disabled until settings load; then the list is read once', async t => {
  const { dom, api } = await mounted(t);
  const early = [dom.filters.get('fieldset'), dom.filters.get('[data-reset-filters]'), dom.list.get('overview-refresh'),
    dom.list.get('poll-toggle'), ...dom.order];
  assert.deepEqual(early.map(node => node.disabled), early.map(() => true));
  assert.equal(api.lists().length, 0);
  await settle();
  assert.equal(dom.root.dataset.startup, 'ready');
  assert.equal(dom.filters.get('fieldset').disabled, false);
  assert.deepEqual(api.calls.map(call => call.resource), ['meta', 'server', 'executions', 'metrics/summary']);
  assert.equal(dom.list.body.children.length, 1);
});

test('status choices come from the settings, common statuses first, with only All statuses ticked', async t => {
  const { dom } = await mounted(t);
  await settle();
  assert.deepEqual(dom.statuses().map(node => [node.value, node.checked, node.label, node.type, node.name]), [
    ['', true, 'All statuses', 'checkbox', 'status'], ['2', false, 'Running', 'checkbox', 'status'],
    ['7', false, 'Succeeded', 'checkbox', 'status'], ['4', false, 'Failed', 'checkbox', 'status'],
    ['1', false, 'Created', 'checkbox', 'status']]);
});

test('an address the filters reject leaves the list empty and the untouched choices as built', async t => {
  const { dom, api } = await mounted(t, '?sort=unknown');
  await settle();
  assert.equal(dom.filters.get('fieldset').disabled, true);
  assert.equal(dom.filters.get('[data-recover-filters]').hidden, false);
  assert.equal(api.lists().length, 0);
  // The filters never drew a selection here, so the ticked box is the one the screen built.
  assert.deepEqual(dom.statuses().filter(node => node.checked).map(node => node.value), ['']);
});

test('Overview records pause and resume on the current entry and carries the pause into a selection change', async t => {
  const entry = { other: { marker: 'overview' } };
  const { dom } = await mounted(t, '?limit=25#main-content', entry);
  const { history, location } = dom.window;
  const writes = trackStorageWrites(dom.window);
  const toggle = () => dom.list.get('poll-toggle').dispatchEvent(new Event('click'));
  await settle();
  const beforePause = location.href;
  toggle();
  assert.deepEqual(history.state, { ...entry, autoRefreshPaused: true });
  assert.equal(history.replacements.at(-1), beforePause);
  assert.equal(location.href, beforePause);
  assert.deepEqual(history.pushes, []);
  dom.header('created_at').click();
  await settle();
  assert.equal(dom.list.get('poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
  assert.deepEqual(history.pushes, ['/dashboard/app/?sort=created_at&limit=25#main-content']);
  assert.deepEqual(history.state, { autoRefreshPaused: true });
  const beforeResume = location.href;
  toggle();
  assert.deepEqual(history.state, { autoRefreshPaused: false });
  assert.equal(history.replacements.at(-1), beforeResume);
  assert.equal(location.href, beforeResume);
  assert.deepEqual(writes, []);
});

test('fresh Overview reads only a boolean entry pause and filter URL replacements preserve it', async t => {
  for (const state of [null, { autoRefreshPaused: 'true' }, { autoRefreshPaused: 1 },
    { autoRefreshPaused: false }, { autoRefreshPaused: true, other: 'overview' }]) {
    const { dom, screen } = await mounted(t, '?limit=050#main-content', state);
    await settle();
    const label = state?.autoRefreshPaused === true ? 'Resume auto refresh' : 'Pause auto refresh';
    assert.equal(dom.list.get('poll-toggle').getAttribute('aria-label'), label);
    assert.equal(dom.window.location.search, '');
    assert.equal(dom.window.location.hash, '#main-content');
    assert.deepEqual(dom.window.history.state, state);
    assert.deepEqual(dom.window.history.replacements, ['/dashboard/app/#main-content']);
    screen.dispose();
  }
  const state = { autoRefreshPaused: true, other: 'overview' };
  const { dom } = await mounted(t, '?sort=unknown', state);
  await settle();
  dom.filters.click('[data-recover-filters]');
  await settle();
  assert.equal(dom.window.location.search, '');
  assert.deepEqual(dom.window.history.state, state);
  assert.deepEqual(dom.window.history.pushes, []);
  assert.equal(dom.list.get('poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
});

test('a filter-side change reaches the list, and a list-side change goes back through the filters', async t => {
  const { dom, api } = await mounted(t);
  await settle();
  // Filters to list: a sort header belongs to the filters; the list owner makes the request.
  dom.header('created_at').click(); await settle();
  assert.equal(dom.window.location.search, '?sort=created_at');
  assert.deepEqual(api.lists().at(-1).params, { sort: 'created_at', direction: 'desc', limit: '50' });
  // List to filters: a status card belongs to the list; the filters validate it, write the URL and apply it.
  const reads = api.lists().length;
  dom.list.root.querySelector('[data-status-card="failed"]').dispatchEvent(new Event('click', { cancelable: true }));
  await settle();
  assert.equal(dom.window.location.search, '?status=4&sort=created_at');
  assert.equal(api.lists().length, reads + 1);
  assert.deepEqual(api.lists().at(-1).params, { status: '4', sort: 'created_at', direction: 'desc', limit: '50' });
  assert.deepEqual(dom.statuses().filter(node => node.checked).map(node => node.value), ['4']);
});

test('the Created filter opens on the window the list is showing', async t => {
  const { dom } = await mounted(t);
  await settle();
  dom.filters.open('created');
  assert.deepEqual(['#from', '#to'].map(key => dom.filters.get(key).value), [timelineFrom, timelineTo]);
});

test('Overview Back and Forward reuse page paths within the document and a fresh document starts at page one', async t => {
  const { dom, screen, api } = await mounted(t, '', null, { paged: true });
  const next = () => dom.list.get('executions-next').dispatchEvent(new Event('click'));
  await settle();
  next(); await settle();
  assert.equal(api.lists().at(-1).params.cursor, 'next-execution_id');
  dom.header('created_at').click(); await settle();
  assert.equal(api.lists().at(-1).params.cursor, undefined);
  next(); await settle();
  assert.equal(api.lists().at(-1).params.cursor, 'next-created_at');
  dom.list.get('poll-toggle').dispatchEvent(new Event('click'));
  for (const [search, sort] of [['', 'execution_id'], ['?sort=created_at', 'created_at']]) {
    const reads = api.lists().length;
    dom.filters.restore(search);
    await settle();
    assert.deepEqual(api.lists().slice(reads).map(call => [call.params.sort, call.params.cursor]), [[sort, `next-${sort}`]]);
    assert.match(dom.list.get('executions-status').textContent, /^Page 2/);
    assert.deepEqual(dom.window.history.state, { autoRefreshPaused: true });
  }
  screen.dispose();
  const fresh = await mounted(t, dom.window.location.search, dom.window.history.state, { paged: true });
  await settle();
  assert.deepEqual(fresh.api.lists().map(call => [call.params.sort, call.params.cursor]), [['created_at', undefined]]);
  assert.match(fresh.dom.list.get('executions-status').textContent, /^Page 1/);
  assert.equal(fresh.dom.list.get('poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
});

test('both sides get the API client, the application path and the server clock', async t => {
  // The server clock runs on with elapsed time; hold the elapsed time still so the instants are exact.
  t.mock.method(performance, 'now', () => 0);
  const { dom, api } = await mounted(t, '?created=24h');
  await settle();
  // Server clock to the list: a relative range is resolved from the settings response time, not the browser's.
  assert.deepEqual([api.lists()[0].params.from, api.lists()[0].params.to], ['2026-10-16T16:00:00.1234567Z', wireTime]);
  // Application path to the list (row links) and to the filters (the address they write).
  assert.match(dom.list.body.children[0].children[0].children[0].href, /^\/dashboard\/app\/executions\/1\?/);
  dom.header('created_at').click(); await settle();
  assert.equal(dom.window.location.pathname + dom.window.location.search, '/dashboard/app/?sort=created_at&created=24h');
  // API client to the filters: opening a catalog filter reads through the same client.
  dom.filters.open('folder'); await settle();
  assert.equal(api.calls.at(-1).resource, 'folders');
  assert.equal(dom.filters.get('[data-catalog-choices="folder"]').children.length, 1);
});

test('disposing the screen stops both sides', async t => {
  const { dom, api, screen } = await mounted(t);
  await settle();
  screen.dispose();
  const reads = api.calls.length;
  assert.deepEqual(dom.order.map(node => node.disabled), [true]);
  dom.header('created_at').click();
  dom.list.root.querySelector('[data-status-card="failed"]').dispatchEvent(new Event('click', { cancelable: true }));
  dom.list.get('overview-refresh').dispatchEvent(new Event('click'));
  await settle();
  assert.equal(api.calls.length, reads);
  assert.equal(dom.window.location.search, '');
});

// The opening resync during the first list (office receipt, 6 December): one list and one summary when that read
// already reflects the resync's position, two when the catalog changed after the read's SQL began.
// A relative preset fixes its window's end in the page before the server takes its position, so its read serves no
// frame by position.
for (const [search, position, lists] of [['', '0123456789abcdef:1', 1], ['', '0123456789abcdef:0', 2],
  ['?created=24h', '0123456789abcdef:1', 2]]) {
  test(`an opening resync during the first list${search && ` of ${search}`} at ${position.split(':')[1]} makes ${lists} list read(s)`, async t => {
    const dom = screenDOM(search), live = streamEnvironment(dom.window, dom.list.document), gate = deferred();
    const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
      position, hold: gate.promise });
    const screen = mountOverviewScreen(dom.root);
    t.after(screen.dispose);
    const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
    await wait();
    assert.equal(api.lists().length, 1, 'the first list is under way');
    live.resync();                         // its position is 0123456789abcdef:1
    gate.resolve();
    await wait();
    await wait();
    assert.equal(api.lists().length, lists);
    assert.equal(api.calls.filter(call => call.resource === 'metrics/summary').length, lists);
    assert.equal(dom.list.get('poll-status').textContent, 'Live');
    live.changes(2);                       // a later change still refreshes
    await wait();
    assert.equal(api.lists().length, lists + 1);
  });
}

// Every response of a full read counts: one without a position, or from another detector run, leaves the read none.
for (const [name, position, open] of [
  ['counts without a position', resource => resource === 'metrics/summary' ? null : '0123456789abcdef:1', false],
  ['counts from another run', resource => resource === 'metrics/summary' ? 'fedcba9876543210:9' : '0123456789abcdef:1', false],
  ['a timeline without a position', resource => resource === 'metrics/timeline' ? null : '0123456789abcdef:1', true],
]) {
  test(`a resync after a full read with ${name} brings exactly one read`, async t => {
    const dom = screenDOM(), live = streamEnvironment(dom.window, dom.list.document);
    const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } }, position });
    const screen = mountOverviewScreen(dom.root);
    t.after(screen.dispose);
    const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
    await wait();
    if (open) {
      dom.list.get('timeline-toggle').dispatchEvent(new Event('click'));
      await wait();
      dom.list.get('overview-refresh').dispatchEvent(new Event('click'));   // a full read with the timeline open
      await wait();
      assert.equal(api.calls.filter(call => call.resource === 'metrics/timeline').length, 2);
    }
    const lists = api.lists().length;
    live.resync();
    await wait();
    assert.equal(api.lists().length, lists + 1);
    await wait();
    assert.equal(api.lists().length, lists + 1);
  });
}

// Page one again after Previous keeps the bounds page two was read with; an open-ended window's end is then old, an
// explicit end is not.
for (const [name, search, extra] of [['the default window', '', 1], ['a start without an end', `?from=${timelineFrom}`, 1],
  ['an explicit end', `?from=${timelineFrom}&to=${timelineTo}`, 0]]) test(`with ${name}, page one after Previous reads again for a reflected frame ${extra} time(s); a later page never`, async t => {
  const dom = screenDOM(search), live = streamEnvironment(dom.window, dom.list.document);
  const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
    position: '0123456789abcdef:1', paged: true });
  const screen = mountOverviewScreen(dom.root);
  t.after(screen.dispose);
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
  await wait();
  live.resync();
  await wait();
  assert.equal(api.lists().length, 1, 'the first page reflects the resync');
  dom.list.get('executions-next').dispatchEvent(new Event('click'));
  await wait();
  assert.equal(api.lists().length, 2);
  live.changes(1);
  await wait();
  assert.equal(api.lists().length, 2, 'a continuation page keeps its fence');
  dom.list.get('executions-previous').dispatchEvent(new Event('click'));
  await wait();
  assert.equal(api.lists().length, 3);
  assert.ok(api.lists().at(-1).params.to, 'with the retained end');
  live.changes(1);
  await wait();
  assert.equal(api.lists().length, 3 + extra);
});

test('a tab that returns to view reads nothing for the resync of its new stream when its last read reflects it', async t => {
  const dom = screenDOM(), live = streamEnvironment(dom.window, dom.list.document);
  const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
    position: '0123456789abcdef:1' });
  const screen = mountOverviewScreen(dom.root);
  t.after(screen.dispose);
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
  const visibility = async state => {
    dom.list.document.visibilityState = state;
    dom.list.document.dispatchEvent(new Event('visibilitychange'));
    await wait();
  };
  await wait();
  live.resync();
  await wait();
  assert.equal(api.lists().length, 1);
  await visibility('hidden');
  assert.equal(live.open().length, 0, 'a hidden tab withdraws');
  await visibility('visible');
  assert.equal(live.open().length, 1, 'a new stream, without a cursor');
  live.resync();
  await wait();
  assert.equal(api.lists().length, 1, 'no read');
  assert.equal(dom.list.get('poll-status').textContent, 'Live');
  live.changes(2);
  await wait();
  assert.equal(api.lists().length, 2);
});

test('with live updates on, the page opens one stream, refreshes on its frames and closes it on disposal', async t => {
  const dom = screenDOM(), live = streamEnvironment(dom.window, dom.list.document);
  const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } } });
  const screen = mountOverviewScreen(dom.root);
  t.after(screen.dispose);
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
  await wait();
  assert.equal(live.open().length, 1, 'one stream for the page');
  assert.equal(live.sources[0].url, 'https://example.test/dashboard/api/v1/changes');
  const lists = () => api.lists().length, loaded = lists();
  live.resync();
  await wait();
  assert.equal(lists(), loaded + 1, 'the opening resync refreshes the page');
  assert.equal(dom.list.get('poll-status').textContent, 'Live');
  live.changes();
  await wait();
  assert.equal(lists(), loaded + 2);
  screen.dispose();
  assert.equal(live.open().length, 0);
  await settle();
  assert.equal(live.held.size, 0, 'its locks are released');
  assert.deepEqual(live.errors, []);
});

test('with live updates on, a mount that fails leaves no stream or lock behind', async t => {
  const dom = screenDOM(), live = streamEnvironment(dom.window, dom.list.document);
  serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } } });
  const query = dom.root.querySelector;
  dom.root.querySelector = selector => selector === '[data-list-retry]' ? null : query(selector);
  const screen = mountOverviewScreen(dom.root);
  t.after(screen.dispose);
  await settle();
  assert.equal(dom.root.dataset.startup, 'error');
  assert.equal(live.sources.length + live.held.size, 0);
});

test('the switch shows one view at a time and only that one reads; the address, Back and the focus follow', async t => {
  const { dom, api } = await mounted(t, '?folder=Folder&sort=created_at');
  await settle();
  assert.deepEqual([shownViews(dom), api.packages().length], [['executions'], 0]);
  switchTo(dom, 'packages'); await settle();
  assert.equal(dom.window.location.search, '?view=packages&folder=Folder');
  assert.deepEqual([shownViews(dom), api.lists().length, api.packages().length], [['packages'], 1, 1]);
  const focused = dom.list.document.activeElement;
  assert.deepEqual([focused.dataset.overviewView, focused.closest('[data-view]').dataset.view], ['packages', 'packages']);
  assert.equal(dom.list.packagesBody.children.length, 1);
  dom.list.get('overview-refresh').dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([api.lists().length, api.packages().length], [1, 2], 'Refresh is the one of the view on the page');
  dom.filters.restore('?folder=Folder&sort=created_at'); await settle();
  assert.deepEqual([shownViews(dom), api.lists().length, api.packages().length], [['executions'], 2, 2]);
});

test('an address of the packages opens on them; one that is refused reads nothing in either view', async t => {
  const open = async search => {
    const dom = screenDOM(search), api = serve(t);
    for (const section of dom.list.sections) section.hidden = section.dataset.view !== 'packages';   // as served
    const screen = mountOverviewScreen(dom.root);
    t.after(screen.dispose);
    await settle();
    return { dom, api };
  };
  const packages = await open('?view=packages');
  assert.deepEqual([shownViews(packages.dom), packages.api.lists().length, packages.api.packages().length], [['packages'], 0, 1]);
  const refused = await open('?view=packages&sort=execution_id');
  assert.deepEqual([shownViews(refused.dom), refused.api.lists().length, refused.api.packages().length], [['packages'], 0, 0]);
  assert.equal(refused.dom.list.packagesBody.textContent, 'No data loaded.');
});

test('a pause holds for both views', async t => {
  const { dom } = await mounted(t);
  await settle();
  const toggle = dom.list.get('poll-toggle');
  toggle.dispatchEvent(new Event('click'));
  switchTo(dom, 'packages'); await settle();
  assert.deepEqual([dom.list.get('poll-status').textContent, toggle.getAttribute('aria-label')], ['Paused', 'Resume auto refresh']);
  assert.equal(dom.window.history.state.autoRefreshPaused, true);
  toggle.dispatchEvent(new Event('click'));
  switchTo(dom, 'executions'); await settle();
  assert.deepEqual([dom.list.get('poll-status').textContent, toggle.getAttribute('aria-label')], ['Polling', 'Pause auto refresh']);
});

test('with live updates on, a frame goes to the view on the page', async t => {
  const dom = screenDOM(), live = streamEnvironment(dom.window, dom.list.document);
  const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } } });
  const screen = mountOverviewScreen(dom.root);
  t.after(screen.dispose);
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
  await wait(); live.resync(); await wait();
  switchTo(dom, 'packages'); await wait();
  const before = [api.lists().length, api.packages().length];
  live.changes(2); await wait();
  assert.deepEqual([api.lists().length, api.packages().length], [before[0], before[1] + 1]);
  assert.equal(live.open().length, 1, 'still one stream');
  assert.equal(dom.list.get('poll-status').textContent, 'Live');
});

for (const [search, reads] of [['?view=packages', 1], ['?view=packages&created=24h', 2]]) {
  test(`an opening resync during the first read of ${search} makes ${reads} read(s) of the packages`, async t => {
    const dom = screenDOM(search), live = streamEnvironment(dom.window, dom.list.document), holdRecent = deferred();
    const api = serve(t, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } }, position: '0123456789abcdef:1',
      holdRecent });
    const screen = mountOverviewScreen(dom.root);
    t.after(screen.dispose);
    const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
    await wait(); live.resync(); await wait();
    assert.deepEqual([api.packages().length, dom.list.packagesBody.children.length], [1, 1], 'the rows are there, the latest runs are not');
    assert.notEqual(dom.list.get('poll-status').textContent, 'Live', 'nothing is confirmed before the last part');
    holdRecent.resolve(); await wait(); await wait();
    assert.equal(api.packages().length, reads);
    assert.equal(dom.list.get('poll-status').textContent, 'Live');
  });
}

test('a view that is switched to starts at the top of its table, one that Back returns to stays where the browser put it', async t => {
  const { dom } = await mounted(t), scrolls = [];
  await settle();
  for (const key of ['execution-table', 'packages-table']) {
    dom.list.get(key).querySelector('thead').getBoundingClientRect = () => ({ top: -120, bottom: -90 });
  }
  dom.window.scrollTo = () => scrolls.push(shownViews(dom)[0]);
  switchTo(dom, 'packages'); await settle();
  assert.deepEqual(scrolls, ['packages']);
  dom.filters.restore(''); await settle();
  assert.deepEqual(scrolls, ['packages']);
});

test('the timed refresh is that of the view on the page alone', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { dom, api } = await mounted(t);
  await settle();
  switchTo(dom, 'packages'); await settle();
  const lists = api.lists().length, packages = api.packages().length;
  t.mock.timers.tick(31000); await settle();
  assert.deepEqual([api.lists().length, api.packages().length], [lists, packages + 1]);
});
