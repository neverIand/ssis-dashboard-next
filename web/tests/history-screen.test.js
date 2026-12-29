import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';

import { mountHistoryScreen } from '../src/history-screen.js';
import { detailDOM } from './detail-fixture.js';
import { deferred, envelope, jsonResponse, trackStorageWrites } from './fixtures.js';
import { historyMetadata, historyPage, historyRow, requestedMeta, requestedRow, suggestionNodes } from './history-fixture.js';
import { Node } from './overview-dom.js';
import { streamEnvironment } from './stream-environment.js';

const metadata = historyMetadata();
const settle = async () => { for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const scoped = '?match=exact&folder=Folder&project=Project&package=Main.dtsx';

test('standalone History reveals new pages and Rows while Refresh, sorting and initial load keep position', async t => {
  const dom = screen(t, scoped, { respond: params => jsonResponse(historyPage([historyRow('5')], {
    direction: params.direction, limit: Number(params.limit), has_more: true, next_cursor: 'page-two',
  })) });
  await settle();
  const toolbar = dom.get('history-toolbar'), head = dom.get('history-table').querySelector('thead'), scrolls = [];
  let headerTop = -120;
  dom.window.scrollY = 700;
  toolbar.style.position = 'sticky';
  toolbar.getBoundingClientRect = () => {
    const top = toolbar.style.position === 'static' ? 460 - dom.window.scrollY : 0;
    return { top, bottom: top + 40, height: 40, width: 800 };
  };
  head.getBoundingClientRect = () => ({ top: headerTop, bottom: headerTop + 30 });
  dom.window.scrollTo = request => { scrolls.push(request); dom.window.scrollY = request.top; };
  const next = dom.get('history-next');
  next.focus(); dom.click('history-next'); await settle();
  assert.deepEqual(scrolls, [{ left: 0, top: 460, behavior: 'instant' }]);
  assert.equal(dom.document.activeElement, next);
  headerTop = 40;
  dom.click('history-previous'); await settle();
  assert.equal(scrolls.length, 1, 'visible header needs no scrolling');
  headerTop = 10;
  dom.click('history-latest'); await settle();
  const limit = dom.get('history-limit');
  limit.focus(); limit.value = '25'; limit.dispatchEvent(new Event('change')); await settle();
  assert.equal(scrolls.length, 3);
  assert.equal(dom.history().at(-1).limit, '25');
  assert.equal(dom.document.activeElement, limit);
  dom.click('history-refresh'); await settle();
  dom.click('history-header-execution_id'); await settle();
  assert.equal(scrolls.length, 3);
  dom.mounted.dispose();
  const fresh = screen(t, scoped);
  fresh.window.scrollY = 280;
  fresh.get('history-table').querySelector('thead').getBoundingClientRect = () => ({ top: -100, bottom: -70 });
  fresh.window.scrollTo = () => assert.fail('initial History load must keep the window position');
  await settle();
  assert.equal(fresh.history().length, 1);
  assert.equal(fresh.window.scrollY, 280);
});

test('Load history or a restored URL while Next loads, even for the same scope, does not take the move\'s scroll', async t => {
  for (const restart of ['submit', 'popstate']) {
    let hold = null;
    const dom = screen(t, scoped, { respond: params => {
      const page = jsonResponse(historyPage([historyRow(params.cursor ? '4' : '5')], { direction: params.direction,
        limit: Number(params.limit), has_more: !params.cursor, next_cursor: params.cursor ? null : 'page-two' }));
      return hold && params.cursor ? hold.promise.then(() => page) : page;
    } });
    await settle();
    const head = dom.get('history-table').querySelector('thead'), scrolls = [];
    dom.window.scrollY = 700;
    head.getBoundingClientRect = () => ({ top: -120, bottom: -90 });
    dom.window.scrollTo = request => { scrolls.push(request); dom.window.scrollY = request.top; };
    hold = deferred();
    dom.click('history-next'); await settle();
    if (restart === 'submit') dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
    else { dom.window.location.search = `${scoped}&limit=50`; dom.window.dispatchEvent(new Event('popstate')); }
    hold.resolve(); await settle();
    assert.deepEqual(scrolls, [], `${restart}: page one of the same scope keeps the window where it is`);
    dom.mounted.dispose();
  }
  // A scope the form refuses reads nothing, so the move still loading keeps its scroll.
  let hold = null;
  const dom = screen(t, scoped, { respond: params => {
    const page = jsonResponse(historyPage([historyRow(params.cursor ? '4' : '5')], { direction: params.direction,
      limit: Number(params.limit), has_more: !params.cursor, next_cursor: params.cursor ? null : 'page-two' }));
    return hold && params.cursor ? hold.promise.then(() => page) : page;
  } });
  await settle();
  const scrolls = [];
  dom.window.scrollY = 700;
  dom.get('history-table').querySelector('thead').getBoundingClientRect = () => ({ top: -120, bottom: -90 });
  dom.window.scrollTo = request => { scrolls.push(request); dom.window.scrollY = request.top; };
  hold = deferred();
  dom.click('history-next'); await settle();
  dom.inputs.folder.value = 'F'.repeat(129);
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(dom.get('history-scope-notice').textContent, /^Enter valid history names/);
  hold.resolve(); await settle();
  assert.equal(scrolls.length, 1, 'page two is revealed');
});

test('standalone History keeps its refresh state during a pending refresh, with the time in the title', async t => {
  const pending = deferred();
  let delayed = false;
  const dom = screen(t, scoped, { respond: params => delayed ? pending.promise
    : jsonResponse(historyPage([historyRow('5')], { direction: params.direction, limit: Number(params.limit) })) });
  await settle();
  delayed = true; dom.click('history-refresh'); await settle();
  assert.equal(dom.get('history-poll-status').textContent, 'Polling');
  assert.equal(dom.get('history-poll-status').title, 'Observed 2026-10-17 17:00:00 · Auto refresh on');
  pending.resolve(jsonResponse(historyPage([historyRow('5')]))); await settle();
  assert.equal(dom.get('history-poll-status').textContent, 'Polling');
  assert.equal(dom.get('history-poll-status').title, 'Observed 2026-10-17 17:00:00 · Auto refresh on');
});

// The standalone History page on the detail double: wiring evidence only, no browser, focus or layout claims.
test('standalone History keeps its refresh state while the first page of a scope loads, so the label does not blink', async t => {
  const pending = deferred();
  const dom = screen(t, scoped, { respond: () => pending.promise });
  await settle();
  const status = dom.get('history-poll-status');
  assert.deepEqual([status.textContent, status.dataset.tone, status.title],
    ['Polling', 'polling', 'Loading history · Auto refresh on']);
  pending.resolve(jsonResponse(historyPage([historyRow('5')]))); await settle();
  assert.deepEqual([status.textContent, status.dataset.tone, status.title],
    ['Polling', 'polling', 'Observed 2026-10-17 17:00:00 · Auto refresh on']);
});

function screen(t, search, { respond = null, hidden = false, state = null, meta = metadata, before = () => {} } = {}) {
  const dom = detailDOM(), extra = new Map(), calls = [], held = [];
  suggestionNodes(Node, dom.document, extra);
  const node = (key, tag = 'div') => { const value = new Node(dom.document, tag); extra.set(`[data-${key}]`, value); return value; };
  const form = node('history-scope-form', 'form'), inputs = {};
  for (const key of ['match', 'folder', 'project', 'package']) inputs[key] = new Node(dom.document, key === 'match' ? 'select' : 'input');
  form.elements = { namedItem: key => inputs[key] };
  for (const key of ['history-scope', 'history-scope-notice', 'history-poll-status', 'history-results', 'history-mode-note']) node(key);
  for (const key of ['history-refresh', 'history-poll-toggle', 'history-load']) node(key, 'button');
  // As served: the scope fields and both buttons are disabled until settings load.
  for (const key of ['history-scope', 'history-refresh', 'history-poll-toggle']) extra.get(`[data-${key}]`).disabled = true;
  const query = dom.root.querySelector;
  dom.root.querySelector = selector => extra.get(selector) ?? query(selector);
  Object.assign(dom.window.location, { pathname: '/ops/app/history', search });
  dom.window.history.state = state;
  if (hidden) dom.document.visibilityState = 'hidden';
  // Every listener the screen itself adds to these targets must be removed again on disposal.
  for (const [name, target] of Object.entries({ form, refresh: extra.get('[data-history-refresh]'), toggle: extra.get('[data-history-poll-toggle]'),
    match: inputs.match, window: dom.window, document: dom.document })) {
    const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
    const capture = rest => Boolean(typeof rest[0] === 'object' ? rest[0]?.capture : rest[0]);
    target.addEventListener = (type, handler, ...rest) => { held.push({ name, type, handler, capture: capture(rest) }); add(type, handler, ...rest); };
    target.removeEventListener = (type, handler, ...rest) => {
      const index = held.findIndex(item => item.name === name && item.type === type && item.handler === handler && item.capture === capture(rest));
      if (index >= 0) held.splice(index, 1); remove(type, handler, ...rest);
    };
  }
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/meta')) return jsonResponse(envelope(meta));
    if (url.pathname.endsWith('/server')) return jsonResponse(envelope({ server_name: 'Server' }));
    const params = Object.fromEntries(url.searchParams);
    return respond?.(params, calls.filter(call => call.includes('/history')).length)
      ?? jsonResponse(historyPage([requestedRow('5', params)], requestedMeta(params)));
  });
  before({ ...dom, form });
  const mounted = mountHistoryScreen(dom.root);
  t.after(mounted.dispose);
  const get = key => extra.get(`[data-${key}]`) ?? dom.get(key);
  const history = () => calls.filter(call => call.includes('/history')).map(call => Object.fromEntries(new URL(call, 'https://example.test').searchParams));
  return { ...dom, mounted, inputs, form, calls, get, history, listeners: () => held.map(item => `${item.name}:${item.type}`), click: key => get(key).dispatchEvent(new Event('click')) };
}

const paged = params => jsonResponse(historyPage([historyRow('5')], { direction: params.direction, limit: Number(params.limit),
  has_more: !params.cursor, next_cursor: params.cursor ? null : 'cursor-two' }));

test('settings enable the scope form; a loaded scope shows its title, identity, status and refresh state', async t => {
  const dom = screen(t, scoped);
  for (const key of ['history-scope', 'history-refresh', 'history-poll-toggle']) assert.equal(dom.get(key).disabled, true, key);
  assert.equal(dom.history().length, 0);
  await settle();
  for (const key of ['history-scope', 'history-refresh', 'history-poll-toggle']) assert.equal(dom.get(key).disabled, false, key);
  assert.equal(dom.history().length, 1);
  assert.equal(dom.document.title, 'History · Main.dtsx · SSIS Dashboard');
  // Standalone rows name their folder, project and package.
  assert.match(dom.historyBody.textContent, /Folder .* \/ Project \/ Main\.dtsx/);
  assert.equal(dom.get('history-poll-status').textContent, 'Polling');
  assert.equal(dom.get('history-poll-status').title, 'Observed 2026-10-17 17:00:00 · Auto refresh on');
  assert.equal(dom.get('history-poll-toggle').getAttribute('aria-label'), 'Pause auto refresh');
  assert.equal(dom.get('history-refresh').getAttribute('aria-disabled'), 'false');
});

test('loading a scope from the form names it in the title; an invalid scope is reported and reads nothing', async t => {
  const dom = screen(t, '');
  await settle();
  assert.equal(dom.document.title, 'History · SSIS Dashboard');
  // Exact names with a wildcard character are allowed but explained.
  dom.inputs.package.value = 'Main*';
  dom.form.dispatchEvent(new Event('input'));
  assert.equal(dom.get('history-scope-notice').textContent, 'Exact names treat * and % as literal characters.');
  dom.inputs.package.value = '';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.match(dom.get('history-scope-notice').textContent, /^Enter valid history names/);
  assert.equal(dom.history().length, 0);
  for (const key of ['folder', 'project', 'package']) dom.inputs[key].value = { folder: 'Folder', project: 'Project', package: 'Main.dtsx' }[key];
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.equal(dom.history().length, 1);
  assert.equal(dom.document.title, 'History · Main.dtsx · SSIS Dashboard');
  // An exact name typed without the extension gets .dtsx; a LIKE pattern is left as typed.
  dom.inputs.package.value = 'Other';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.equal(dom.document.title, 'History · Other.dtsx · SSIS Dashboard');
  assert.equal(dom.inputs.package.value, 'Other.dtsx');
  dom.inputs.match.value = 'like'; dom.inputs.package.value = 'Oth%';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.equal(dom.document.title, 'History · Oth% · SSIS Dashboard');
});

test('History adds .dtsx when a loaded LIKE name is switched to Exact unchanged', async t => {
  const dom = screen(t, '?' + new URLSearchParams({ match: 'like', folder: 'Folder', project: 'Project', package: 'Load' }));
  await settle();
  dom.inputs.match.value = 'exact';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  const params = new URLSearchParams(dom.window.location.search);
  assert.equal(params.get('package'), 'Load.dtsx'); assert.equal(params.get('match'), 'exact');
  const request = new URLSearchParams(dom.calls.filter(call => call.includes('/history')).at(-1).split('?')[1]);
  assert.equal(request.get('package'), 'Load.dtsx'); assert.equal(request.get('match'), 'exact');
});

test('History keeps an exact package name from a link when only the folder changes', async t => {
  const dom = screen(t, '?' + new URLSearchParams({ match: 'exact', folder: 'Folder', project: 'Project', package: 'Legacy' }));
  await settle();
  assert.equal(dom.inputs.package.value, 'Legacy');
  dom.inputs.folder.value = 'Other folder';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.equal(dom.document.title, 'History · Legacy · SSIS Dashboard');
  assert.equal(new URLSearchParams(dom.window.location.search).get('package'), 'Legacy');
});

test('Refresh, Next, Previous, Latest and Retry each do their own read', async t => {
  let fail = false;
  // Three pages: the first has no cursor, then cursor-two and cursor-three.
  const next = { undefined: 'cursor-two', 'cursor-two': 'cursor-three', 'cursor-three': null };
  const dom = screen(t, scoped, { respond: params => fail
    ? jsonResponse({ type: 'about:blank', title: 'Service Unavailable', status: 503, code: 'database_unavailable' }, { status: 503 })
    : jsonResponse(historyPage([historyRow('5')], { direction: params.direction, limit: Number(params.limit),
      has_more: next[params.cursor] !== null, next_cursor: next[params.cursor] })) });
  const cursors = () => dom.history().map(params => params.cursor ?? 'first');
  await settle();
  dom.click('history-next'); await settle();
  dom.click('history-next'); await settle();
  assert.deepEqual(cursors(), ['first', 'cursor-two', 'cursor-three']);
  // On the third page: Refresh rereads it, Previous goes to the second, Latest to the first.
  dom.click('history-refresh'); await settle();
  assert.equal(cursors().at(-1), 'cursor-three');
  dom.click('history-previous'); await settle();
  assert.equal(cursors().at(-1), 'cursor-two');
  dom.click('history-next'); await settle();
  assert.equal(cursors().at(-1), 'cursor-three');
  dom.click('history-latest'); await settle();
  assert.deepEqual(cursors().slice(3), ['cursor-three', 'cursor-two', 'cursor-three', 'first']);
  // After Latest the chain starts again: Next leads to the second page, not the third.
  dom.click('history-next'); await settle();
  assert.equal(cursors().at(-1), 'cursor-two');
  fail = true;
  dom.click('history-refresh'); await settle();
  assert.equal(cursors().at(-1), 'cursor-two');
  const failed = cursors().length;
  fail = false;
  dom.click('history-retry'); await settle();
  assert.deepEqual(cursors().slice(failed), ['cursor-two']);
});

test('while a read is in flight the page is marked busy and Refresh says so', async t => {
  const gate = deferred();
  const dom = screen(t, scoped, { respond: async params => {
    await gate.promise;
    return jsonResponse(historyPage([historyRow('5')], { direction: params.direction, limit: Number(params.limit) }));
  } });
  await settle();
  assert.equal(dom.history().length, 1);
  assert.equal(dom.get('history-refresh').getAttribute('aria-disabled'), 'true');
  assert.equal(dom.get('history-table').getAttribute('aria-busy'), 'true');
  // The first read of a scope is a load, not a refresh: the Refresh icon does not turn.
  assert.notEqual(dom.get('history-refresh').getAttribute('data-refreshing'), 'true');
  gate.resolve();
  await settle();
  assert.equal(dom.get('history-refresh').getAttribute('aria-disabled'), 'false');
  assert.equal(dom.get('history-table').getAttribute('aria-busy'), 'false');
});

test('the pause button and tab visibility reach the History loader', async t => {
  const dom = screen(t, scoped);
  await settle();
  assert.equal(dom.get('history-poll-toggle').getAttribute('aria-label'), 'Pause auto refresh');
  dom.document.visibilityState = 'hidden'; dom.document.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(dom.get('history-poll-status').textContent, 'Paused');
  assert.match(dom.get('history-poll-status').title, /\(tab hidden\)$/);
  dom.document.visibilityState = 'visible'; dom.document.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(dom.get('history-poll-status').textContent, 'Polling');
  assert.equal(dom.get('history-poll-status').title, 'Observed 2026-10-17 17:00:00 · Auto refresh on');
  dom.click('history-poll-toggle'); await settle();
  assert.equal(dom.get('history-poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
  assert.equal(dom.get('history-poll-status').textContent, 'Paused');
  assert.match(dom.get('history-poll-status').title, /Auto refresh paused$/);
  assert.deepEqual(dom.window.history.state, { autoRefreshPaused: true });
});

test('standalone History records pause and resume on the current entry and copies it into new scope entries', async t => {
  const entry = { other: 'history' };
  const dom = screen(t, scoped, { state: entry });
  const { history, location } = dom.window;
  const writes = trackStorageWrites(dom.window);
  await settle();
  const beforePause = location.href;
  dom.click('history-poll-toggle');
  assert.deepEqual(history.state, { ...entry, autoRefreshPaused: true });
  assert.equal(history.replacements.at(-1), beforePause);
  assert.equal(location.href, beforePause);
  assert.deepEqual(history.pushes, []);
  const reads = dom.history().length;
  dom.click('history-refresh'); await settle();
  assert.equal(dom.history().length, reads + 1);
  assert.deepEqual(history.state, { ...entry, autoRefreshPaused: true });
  dom.inputs.package.value = 'Other.dtsx';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.equal(location.searchParams.get('package'), 'Other.dtsx');
  assert.deepEqual(history.pushes, [location.pathname + location.search]);
  assert.deepEqual(history.state, { autoRefreshPaused: true });
  assert.equal(dom.get('history-poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
  const beforeResume = location.href;
  dom.click('history-poll-toggle');
  assert.deepEqual(history.state, { autoRefreshPaused: false });
  assert.equal(history.replacements.at(-1), beforeResume);
  assert.equal(location.href, beforeResume);
  assert.deepEqual(writes, []);
});

test('fresh standalone History reads only a boolean pause from its entry', async t => {
  for (const state of [null, { autoRefreshPaused: 'true' }, { autoRefreshPaused: 1 },
    { autoRefreshPaused: false }, { autoRefreshPaused: true }]) {
    const dom = screen(t, scoped, { state });
    await settle();
    const paused = state?.autoRefreshPaused === true;
    assert.equal(dom.history().length, 1);
    assert.equal(dom.get('history-poll-toggle').getAttribute('aria-label'), paused ? 'Resume auto refresh' : 'Pause auto refresh');
    assert.deepEqual(dom.window.history.state, state);
    assert.deepEqual(dom.window.history.replacements, []);
    assert.equal(dom.get('history-status-options').matches(':popover-open'), false, 'Custom starts closed');
    dom.mounted.dispose();
  }
});

test('a page opened in a hidden tab starts with refresh held', async t => {
  const dom = screen(t, scoped, { hidden: true });
  await settle();
  assert.equal(dom.get('history-poll-status').textContent, 'Paused');
  assert.match(dom.get('history-poll-status').title, /\(tab hidden\)$/);
});

test('disposal removes every listener the screen added and stops the view and the loader', async t => {
  const dom = screen(t, scoped, { respond: paged });
  await settle();
  for (const name of ['form:submit', 'form:input', 'match:change', 'refresh:click', 'toggle:click', 'window:popstate', 'document:visibilitychange']) {
    assert.ok(dom.listeners().includes(name), name);
  }
  dom.mounted.dispose();
  assert.deepEqual(dom.listeners(), []);
  const reads = dom.calls.length, search = dom.window.location.search;
  dom.inputs.package.value = 'Other.dtsx';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  for (const key of ['history-refresh', 'history-next', 'history-latest', 'history-poll-toggle']) dom.click(key);
  dom.document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(dom.calls.length, reads);
  assert.equal(dom.window.location.search, search);
});

test('a continuation page from a different cohort is refused instead of being shown', async t => {
  for (const other of [{ upper_id: '4' }, { as_of: '2026-10-17T16:00:01.1234567Z' }]) {
    const dom = screen(t, scoped, { respond: params => jsonResponse(historyPage([historyRow(params.cursor ? '4' : '5')], {
      direction: params.direction, limit: Number(params.limit), has_more: !params.cursor, next_cursor: params.cursor ? null : 'cursor-two',
      ...(params.cursor ? other : {}) })) });
    await settle();
    dom.click('history-next'); await settle();
    assert.equal(dom.history().at(-1).cursor, 'cursor-two');
    assert.equal(dom.get('history-status').textContent, '⚠\uFE0E Request failed.', Object.keys(other)[0]);
    assert.match(dom.historyBody.textContent, /^The server returned an unexpected response\. Request ID: /);
    // The other cohort's row is not rendered, and Retry is offered.
    assert.doesNotMatch(dom.historyBody.textContent, /Succeeded/);
    assert.equal(dom.get('history-retry').hidden, false);
  }
});

const rowsMetadata = historyMetadata();
const settleOnce = () => new Promise(resolve => setImmediate(resolve));
function rowsScreen(t, search, rows = params => [requestedRow('5', params)], storage = null) {
  const dom = detailDOM(), extra = new Map(), calls = [];
  suggestionNodes(Node, dom.document, extra);
  const node = (key, tag = 'div') => { const value = new Node(dom.document, tag); extra.set(`[data-${key}]`, value); return value; };
  const form = node('history-scope-form', 'form'), inputs = {};
  for (const key of ['match', 'folder', 'project', 'package']) inputs[key] = new Node(dom.document, key === 'match' ? 'select' : 'input');
  form.elements = { namedItem: key => inputs[key] };
  for (const key of ['history-scope', 'history-scope-notice', 'history-poll-status', 'history-results', 'history-mode-note']) node(key);
  for (const key of ['history-refresh', 'history-poll-toggle', 'history-load']) node(key, 'button');
  extra.get('[data-history-results]').setAttribute('data-idle', '');
  const query = dom.root.querySelector;
  dom.root.querySelector = selector => extra.get(selector) ?? query(selector);
  Object.assign(dom.window.location, { pathname: '/ops/app/history', search, assign: href => dom.opened.push(href) });
  dom.window.history.pushState = (state, title, href) => dom.window.history.replaceState(state, title, href);
  if (storage) dom.window.localStorage = storage;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/meta')) return jsonResponse(envelope(rowsMetadata));
    if (url.pathname.endsWith('/server')) return jsonResponse(envelope({ server_name: 'Server' }));
    const params = Object.fromEntries(url.searchParams);
    return jsonResponse(historyPage(rows(params), requestedMeta(params)));
  });
  dom.opened = [];
  const mounted = mountHistoryScreen(dom.root);
  t.after(mounted.dispose);
  const get = key => extra.get(`[data-${key}]`) ?? dom.get(key);
  return { ...dom, inputs, form, calls, get, history: () => calls.filter(call => call.includes('/history')) };
}
const memory = (value = null) => {
  const data = new Map(value === null ? [] : [['sd-history-chart', value]]);
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, item) => data.set(key, item) };
};

test('an unscoped page hides results controls and refresh until a scope is loaded', async t => {
  const dom = rowsScreen(t, '');
  await settleOnce();
  assert.equal(dom.history().length, 0);
  assert.equal(dom.get('history-results').getAttribute('data-idle'), '');
  for (const key of ['history-poll-status', 'history-refresh', 'history-poll-toggle']) assert.equal(dom.get(key).hidden, true, key);
  assert.match(dom.get('history-mode-note').textContent, /^Exact names/);
  for (const key of ['folder', 'project', 'package']) dom.inputs[key].value = { folder: 'Folder', project: 'Project', package: 'Main.dtsx' }[key];
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settleOnce();
  assert.equal(dom.history().length, 1);
  assert.equal(new URL(dom.history()[0], 'https://example.test').searchParams.get('match'), 'exact');
  assert.equal(dom.get('history-results').getAttribute('data-idle'), null);
  for (const key of ['history-poll-status', 'history-refresh', 'history-poll-toggle']) assert.equal(dom.get(key).hidden, false, key);
  const header = dom.get('history-header-execution_id');
  assert.equal(header.disabled, false);
  assert.equal(header.parentElement.getAttribute('aria-sort'), 'descending');
});

test('URLs without match= still mean LIKE, so existing bookmarks keep their scope', async t => {
  const dom = rowsScreen(t, '?package=Main.dtsx');
  await settleOnce();
  assert.equal(dom.inputs.match.value, 'like');
  assert.equal(new URL(dom.history()[0], 'https://example.test').searchParams.get('match'), 'like');
});

test('a status preset applies to the loaded scope, keeps the unapplied draft and says so', async t => {
  const dom = rowsScreen(t, scoped);
  await settleOnce();
  dom.inputs.package.value = 'Draft.dtsx';
  dom.form.dispatchEvent(new Event('input'));
  assert.match(dom.get('history-scope-notice').textContent, /^Changes not applied\.$/);
  assert.equal(dom.get('history-load').className, 'button-primary');
  const failed = dom.get('history-presets').children.find(button => button.dataset.historyPreset === 'failed');
  failed.dispatchEvent(new Event('click'));
  await settleOnce();
  const sent = new URL(dom.history().at(-1), 'https://example.test').searchParams;
  assert.equal(sent.get('package'), 'Main.dtsx');
  assert.equal(sent.get('status'), '4,6', 'Failed includes ended unexpectedly');
  assert.match(dom.get('history-status').textContent, /^Page 1 · 1 execution/, 'the Failed page loads');
  assert.equal(dom.inputs.package.value, 'Draft.dtsx', 'the draft survives');
  assert.match(dom.get('history-scope-notice').textContent, /^Changes not applied\.$/);
});

test('a control of the loaded scope does not write to a field that is being edited', async t => {
  const dom = rowsScreen(t, scoped);
  await settleOnce();
  const field = dom.inputs.package; field.value = 'New.dtsx';
  let writes = 0, value = field.value;
  Object.defineProperty(field, 'value', { get: () => value, set: next => { writes += 1; value = next; } });
  dom.get('history-presets').children.find(button => button.dataset.historyPreset === 'failed').dispatchEvent(new Event('click'));
  await settleOnce();
  assert.equal(new URL(dom.history().at(-1), 'https://example.test').searchParams.get('status'), '4,6');
  assert.deepEqual([value, writes], ['New.dtsx', 0], 'a write would move the caret to the end');
});

test('an exact link without all three names reads nothing and shows an empty Exact form', async t => {
  for (const search of ['?match=exact&folder=Sales&project=Orders', '?match=exact&package=Main.dtsx']) {
    const dom = rowsScreen(t, search);
    await settleOnce();
    assert.equal(dom.history().length, 0, search);
    assert.deepEqual(['match', 'folder', 'project', 'package'].map(key => dom.inputs[key].value), ['exact', '', '', '']);
  }
  const star = rowsScreen(t, '?match=exact&folder=Sales&project=Orders&package=*');
  await settleOnce();
  assert.equal(star.history().length, 1, 'a * that is written out is a name');
});

test('switching to Exact clears pure wildcards and explains literal * and %', async t => {
  const dom = rowsScreen(t, '?match=like&folder=*&project=Pro%25&package=*');
  await settleOnce();
  dom.inputs.match.value = 'exact';
  dom.inputs.match.dispatchEvent(new Event('change'));
  assert.equal(dom.inputs.folder.value, '');
  assert.equal(dom.inputs.package.value, '');
  assert.equal(dom.inputs.project.value, 'Pro%', 'a name containing % is kept');
  assert.match(dom.get('history-mode-note').textContent, /^Exact names/);
  assert.match(dom.get('history-scope-notice').textContent, /^Changes not applied\.$/);
  assert.equal(dom.history().length, 1, 'switching mode sends nothing');
});

test('the page states how many packages it mixes, and the chart plots each execution on it', async t => {
  const dom = rowsScreen(t, '?match=like&folder=*&project=*&package=Main%25', () => [historyRow('6'),
    historyRow('5', { folder_name: 'Other folder' })]);
  await settleOnce();
  assert.match(dom.get('history-status').textContent, /2 executions · 2 packages$/);
  assert.equal(dom.get('history-chart-panel').hidden, false, 'the chart is open by default on standalone History');
  assert.equal(dom.get('history-chart-plot').children.length, 2);
  assert.equal(dom.get('history-chart-mixed').hidden, false);
  assert.match(dom.get('history-chart-mixed').textContent, /^2 packages on this page/);
  const single = rowsScreen(t, scoped);
  await settleOnce();
  assert.equal(single.get('history-chart-mixed').hidden, true);
  assert.doesNotMatch(single.get('history-status').textContent, /packages/);
});

test('the chart choice is remembered, and Enter or double click opens the execution', async t => {
  const store = memory('closed');
  const closed = rowsScreen(t, scoped, undefined, store);
  await settleOnce();
  assert.equal(closed.get('history-chart-panel').hidden, true, 'a stored choice wins');
  closed.get('history-chart-toggle').dispatchEvent(new Event('click'));
  assert.equal(store.data.get('sd-history-chart'), 'open');
  const dom = rowsScreen(t, scoped);
  await settleOnce();
  const plot = dom.get('history-chart-plot'), bar = plot.children[0];
  const fire = (type, key) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'target', { value: bar });
    if (key) Object.defineProperty(event, 'key', { value: key });
    plot.dispatchEvent(event);
  };
  fire('keydown', 'ArrowLeft');
  assert.deepEqual(dom.opened, [], 'arrow keys only select');
  fire('dblclick');
  fire('keydown', 'Enter');
  const href = dom.historyBody.children[0].children[0].children[0].getAttribute('href');
  assert.deepEqual(dom.opened, [href, href]);
  assert.match(href, /\/executions\/5\?history=/);
});

test('while idle, header sort, Custom and an invalid URL cannot start the broad read', async t => {
  const dom = rowsScreen(t, '');
  await settleOnce();
  // Nothing is loaded, so nothing is sorted and the order controls are off.
  const header = dom.get('history-header-execution_id');
  // Custom is hidden with the filters; a click that still reaches it opens nothing.
  dom.get('history-custom').dispatchEvent(new Event('click')); await settleOnce();
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
  assert.equal(header.disabled, true);
  assert.equal(header.parentElement.getAttribute('aria-sort'), null);
  assert.equal(dom.get('history-limit').disabled, true);
  dom.get('history-header-execution_id').dispatchEvent(new Event('click'));
  await settleOnce();
  for (const input of dom.get('history-choices').children.map(label => label.firstChild)) input.checked = input.value === '4';
  dom.get('history-filters').dispatchEvent(new Event('submit', { cancelable: true }));
  await settleOnce();
  assert.equal(dom.history().length, 0);
  const invalid = rowsScreen(t, '?match=other');
  await settleOnce();
  invalid.get('history-header-execution_id').dispatchEvent(new Event('click'));
  await settleOnce();
  assert.equal(invalid.history().length, 0);
  assert.match(invalid.get('history-scope-notice').textContent, /^Invalid history link/);
});

test('custom statuses can be reset only while a scope is loaded', async t => {
  const dom = rowsScreen(t, `${scoped}&status=4,7`); await settleOnce();
  const reset = dom.get('history-reset');
  assert.equal(reset.hidden, false);
  Object.assign(dom.window.location, { search: '' });
  dom.get('history-custom').dispatchEvent(new Event('click'));
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.deepEqual([reset.hidden, dom.get('history-status-options').matches(':popover-open')], [true, false]);
  // A press that reaches the buttons too late changes nothing, so Forward finds the boxes as they were applied.
  const checked = () => dom.get('history-choices').children.filter(label => label.firstChild.checked).map(label => label.firstChild.value);
  reset.dispatchEvent(new Event('click')); assert.deepEqual(checked(), ['4', '7']);
  dom.get('history-custom').dispatchEvent(new Event('click'));
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
});

test('Back to the idle page drops a draft held for a header press', async t => {
  const dom = rowsScreen(t, `${scoped}&status=4,7`); await settleOnce();
  const custom = dom.get('history-custom'), popover = dom.get('history-status-options');
  const send = (type, target, values = {}) => dom.document.dispatchEvent(
    Object.defineProperty(Object.assign(new Event(type, { cancelable: true }), values), 'target', { value: target }));
  custom.dispatchEvent(new Event('click'));
  dom.get('history-choices').children.find(label => label.firstChild.value === '7').firstChild.checked = false;
  send('pointerdown', dom.get('history-header-status')); popover.hidePopover();
  Object.assign(dom.window.location, { search: '' });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  let focused = 0; custom.focus = () => { focused += 1; };
  const count = dom.history().length;
  send('keydown', dom.document.body, { key: 'Escape' }); await settleOnce();
  assert.deepEqual([focused, dom.history().length], [0, count]);
});

test('Back to another package closes Custom without its draft; a refresh keeps both', async t => {
  const dom = rowsScreen(t, scoped); await settleOnce();
  const popover = dom.get('history-status-options');
  const checked = () => dom.get('history-choices').children.map(label => label.firstChild).filter(input => input.checked).map(input => input.value);
  const applied = checked();
  dom.get('history-custom').dispatchEvent(new Event('click'));
  for (const { firstChild: input } of dom.get('history-choices').children) input.checked = input.value === '4';
  dom.get('history-refresh').dispatchEvent(new Event('click')); await settleOnce();
  assert.deepEqual([popover.matches(':popover-open'), checked()], [true, ['4']]);
  Object.assign(dom.window.location, { search: scoped.replace(/package=[^&]+/, 'package=Other.dtsx') });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.deepEqual([popover.matches(':popover-open'), checked()], [false, applied]);
  assert.deepEqual(dom.calls.filter(url => /package=Other/.test(url)).map(url => new URLSearchParams(url.split('?')[1]).get('status')),
    [applied.join(',')]);
});

test('Back to the idle page restores Custom boxes to the applied statuses, so Forward shows them', async t => {
  const dom = rowsScreen(t, scoped);
  await settleOnce();
  const boxes = () => dom.get('history-choices').children.map(label => label.firstChild);
  const checked = () => boxes().filter(input => input.checked).map(input => input.value);
  const applied = checked();
  dom.get('history-custom').dispatchEvent(new Event('click'));
  for (const input of boxes()) input.checked = input.value === '4';
  Object.assign(dom.window.location, { search: '' });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.deepEqual(checked(), applied);
  Object.assign(dom.window.location, { search: scoped });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.deepEqual(checked(), applied);
});

test('the History tab title follows direct URLs, Back/Forward and the idle page', async t => {
  const dom = rowsScreen(t, scoped);
  await settleOnce();
  assert.equal(dom.document.title, 'History · Main.dtsx · SSIS Dashboard');
  Object.assign(dom.window.location, { search: '' });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.equal(dom.document.title, 'History · SSIS Dashboard');
  Object.assign(dom.window.location, { search: '?match=exact&folder=F&project=P&package=Other.dtsx' });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.equal(dom.document.title, 'History · Other.dtsx · SSIS Dashboard');
  Object.assign(dom.window.location, { search: '?match=other' });
  dom.window.dispatchEvent(new Event('popstate')); await settleOnce();
  assert.equal(dom.document.title, 'History · SSIS Dashboard');
});

test('with live updates on, standalone History opens one stream, refreshes on its frames and closes it', async t => {
  let live;
  const dom = screen(t, scoped, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
    before: page => { live = streamEnvironment(page.window, page.document); } });
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
  await wait();
  assert.equal(live.open().length, 1);
  const reads = dom.history().length;
  live.resync();
  await wait();
  assert.equal(dom.history().length, reads + 1);
  assert.equal(dom.get('history-poll-status').textContent, 'Live');
  live.changes();
  await wait();
  assert.equal(dom.history().length, reads + 2);
  dom.mounted.dispose();
  assert.equal(live.open().length, 0);
  await settle();
  assert.equal(live.held.size, 0);
  assert.deepEqual(live.errors, []);
});

test('History serves a resync that its read already reflects, and reads again for a later change', async t => {
  let live;
  const dom = screen(t, scoped, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
    before: page => { live = streamEnvironment(page.window, page.document); },
    respond: params => jsonResponse(historyPage([historyRow('5')], { direction: params.direction, limit: Number(params.limit) }),
      { headers: { 'X-Change-Cursor': '0123456789abcdef:1' } }) });
  const wait = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await settle(); };
  await wait();
  const reads = dom.history().length;
  live.resync();
  await wait();
  assert.equal(dom.history().length, reads);
  assert.equal(dom.get('history-poll-status').textContent, 'Live');
  live.changes(2);
  await wait();
  assert.equal(dom.history().length, reads + 1);
});

test('a failed History refresh keeps its page and puts the error in the status title', async t => {
  const dom = screen(t, scoped, { respond: (params, reads) => reads > 1
    ? jsonResponse({ type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' }, { status: 503 })
    : jsonResponse(historyPage([historyRow('5')], { direction: params.direction, limit: Number(params.limit) })) });
  await settle();
  dom.click('history-refresh');
  await settle();
  assert.equal(dom.get('history-poll-status').textContent, 'Retrying');
  assert.match(dom.get('history-poll-status').title, /^Observed 2026-10-17 17:00:00 · .*unavailable.* · Refresh failed; retry scheduled$/i);
});

test('with live updates on, a History mount that fails leaves no stream or lock behind', async t => {
  let live;
  const dom = screen(t, scoped, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
    before: page => {
      live = streamEnvironment(page.window, page.document);
      page.form.addEventListener = () => { throw new Error('mount fails'); };   // after the stream opened
    } });
  await settle();
  assert.equal(dom.root.dataset.startup, 'error');
  assert.equal(live.sources.length + live.held.size, 0);
});

test('a History mount that fails after its listeners leaves none of them behind', async t => {
  let live;
  const dom = screen(t, scoped, { meta: { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } },
    before: page => {
      live = streamEnvironment(page.window, page.document);
      const add = page.window.addEventListener.bind(page.window);
      page.window.addEventListener = (type, ...rest) => {
        if (type === 'popstate') throw new Error('mount fails');      // after the form, buttons and match listeners
        return add(type, ...rest);
      };
    } });
  await settle();
  assert.equal(dom.root.dataset.startup, 'error');
  assert.deepEqual(dom.listeners(), [], 'the failure path cleans up as unmounting does');
  assert.equal(live.sources.length + live.held.size, 0);
});

test('a page refused a change channel or tab ID polls History; a mount that fails leaves nothing behind on retry', async t => {
  // Full-review R-04. Listeners on the scope fields come from the clear buttons and suggestions mounted first.
  const streaming = { ...metadata, capabilities: { ...metadata.capabilities, change_stream: true } };
  const fields = dom => ['folder', 'project', 'package'].reduce((sum, key) =>
    sum + ['input', 'keydown', 'focus', 'blur'].reduce((count, type) => count + getEventListeners(dom.inputs[key], type).length, 0), 0);
  for (const refuse of [
    window => { window.BroadcastChannel = class { constructor() { throw new DOMException('Unavailable', 'SecurityError'); } }; },
    window => { window.crypto = { randomUUID() { throw new Error('Unavailable'); } }; }]) {
    const refused = screen(t, scoped, { meta: streaming, before: page => {
      streamEnvironment(page.window, page.document);
      refuse(page.window);
    } });
    await settle();
    assert.equal(refused.root.dataset.startup, 'ready');
    assert.equal(refused.history().length, 1, 'History reads once, polling');
    assert.ok(fields(refused) > 0);
    refused.mounted.dispose();
    assert.deepEqual([refused.listeners(), fields(refused)], [[], 0]);
  }

  // The folder's suggestions mount before the project's panel is found missing.
  const broken = screen(t, scoped, { meta: streaming, before: page => {
    streamEnvironment(page.window, page.document);
    const query = page.root.querySelector;
    page.root.querySelector = selector => selector === '[data-history-suggestions="project"]' ? null : query(selector);
  } });
  await settle();
  assert.equal(broken.root.dataset.startup, 'error');
  assert.deepEqual([broken.history().length, broken.listeners(), fields(broken)], [0, [], 0]);
  broken.click('retry');
  await settle();
  assert.equal(broken.root.dataset.startup, 'error');
  assert.deepEqual([broken.history().length, broken.listeners(), fields(broken)], [0, [], 0], 'a retry adds none');
  broken.mounted.dispose();
  assert.deepEqual([broken.listeners(), fields(broken)], [[], 0]);
});

for (const [status, rule] of [[503, /Refresh failed; retry scheduled$/], [403, /Auto refresh stopped; use Refresh$/]]) {
  test(`a first History read that fails with ${status} keeps its refresh rule in the status`, async t => {
    const dom = screen(t, scoped, { respond: () => jsonResponse({ type: 'about:blank', title: 'Failed', status,
      code: status === 403 ? 'forbidden' : 'unavailable' }, { status }) });
    await settle();
    assert.equal(dom.get('history-poll-status').textContent, '⚠\uFE0E History unavailable');
    assert.match(dom.get('history-poll-status').title, rule);
  });
}
