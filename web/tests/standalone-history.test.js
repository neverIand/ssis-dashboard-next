import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createHistoryLoader } from '../src/history-loader.js';
import { historyExecutionHref, historySearch, parseHistorySelection, readHistoryReturn } from '../src/history-navigation.js';
import { historyMetadata, historyPage, historyRow, suggestionNodes } from './history-fixture.js';
import { activeListeners, deferred, envelope, jsonResponse, wireTime } from './fixtures.js';
import { mountHistory } from '../src/render-history.js';
import { defaultSelection } from '../src/selection.js';
import { mountHistoryScreen } from '../src/history-screen.js';
import { detailDOM } from './detail-fixture.js';
import { Node } from './overview-dom.js';

const metadata = historyMetadata();
const defaults = () => parseHistorySelection('', metadata);
const navigation = { metadata, appBase: '/ops/monitor/app/', origin: 'https://example.test' };
const settle = () => new Promise(resolve => setImmediate(resolve));
const page = (params, changes = {}, rows = [historyRow('5')]) => historyPage(rows, { ...params, ...changes });
function setup(t, get) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const states = [], calls = [];
  const owner = createHistoryLoader({ metadata, selection: defaults(), monotonicNow: () => Date.now(), publish: state => states.push(state),
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(options, calls.length); } } });
  t.after(owner.dispose);
  return { owner, calls, states, get state() { return states.at(-1); } };
}

test('history URL round trips exact literal names and explicit LIKE scope without an execution proxy', () => {
  for (const match of ['exact', 'like']) {
    const selection = { ...defaults(), match, folder: 'all', project: 'A_%[B] + /', package: '😀.dtsx' };
    assert.deepEqual(parseHistorySelection(historySearch(selection, metadata), metadata), selection);
    const href = historyExecutionHref('9007199254740993', selection, navigation);
    const url = new URL(href, navigation.origin);
    assert.equal(url.pathname, '/ops/monitor/app/executions/9007199254740993');
    const returned = readHistoryReturn(url.search, navigation);
    assert.deepEqual(returned.selection, selection);
    assert.equal(new URL(returned.href, navigation.origin).pathname, '/ops/monitor/app/history');
    assert.equal(url.searchParams.has('overview'), false);
    assert.equal(new URLSearchParams(url.searchParams.get('history')).has('cursor'), false);
  }
});

const names = { match: 'exact', folder: 'Folder', project: 'Project', package: 'Main.dtsx' };
test('a History opened from the packages keeps the way back to that list through every address, and leaves it out of its reads', async t => {
  const list = '?view=packages&folder=Folder&created=7d', from = value => `?${new URLSearchParams({ ...names, overview: value })}`;
  const selection = parseHistorySelection(from(list), metadata);
  assert.equal(selection.overview, list);
  assert.deepEqual(parseHistorySelection(historySearch(selection, metadata), metadata), selection);
  const through = new URL(historyExecutionHref('5', selection, navigation), navigation.origin);
  assert.equal(readHistoryReturn(through.search, navigation).selection.overview, list);
  // What is no address of the packages is left out, and the History still opens.
  for (const value of ['https://evil.invalid', '//evil.invalid', '?view=evil', '?folder=', '?', '?folder=Folder']) {
    assert.equal('overview' in parseHistorySelection(from(value), metadata), false, value);
  }
  assert.throws(() => parseHistorySelection(`${from(list)}&overview=%3F`, metadata), TypeError);
  const dom = screenDOM(t, from(list)), screen = mountHistoryScreen(dom.root), back = dom.extra.get('[data-history-overview]');
  t.after(screen.dispose);
  await settle();
  assert.deepEqual([back.parentElement.hidden, back.getAttribute('href')], [false, `/ops/app/${list}`]);
  assert.equal(dom.history().length, 1);
  assert.ok(!dom.history()[0].includes('overview'));
  const plain = screenDOM(t, `?${new URLSearchParams(names)}`), other = mountHistoryScreen(plain.root);
  t.after(other.dispose);
  await settle();
  assert.equal(plain.extra.get('[data-history-overview]').parentElement.hidden, true);
});

test('history URLs reject duplicate/unknown inputs, malformed encoding, wide text and arbitrary return URLs', () => {
  for (const search of ['?match=other', '?folder=x&folder=y', '?cursor=secret', '?from=x', '?limit=0x32',
    '?limit=201', '?status=1,1', '?package=%FF', '?folder=%', '?folder=' + '界'.repeat(513)]) {
    assert.throws(() => parseHistorySelection(search, metadata), undefined, search);
  }
  for (const search of ['?history=https://evil.invalid', '?history=?cursor=secret', '?history=?folder=x&overview=?',
    '?history=?', '?history=?%26', '?history=' + encodeURIComponent('?status=4&limit=5'),
    '?history=' + encodeURIComponent('?folder=%0A*'), '?history=' + encodeURIComponent('?package=%0D*')]) {
    assert.equal(readHistoryReturn(search, navigation), null, search);
  }
  const legacy = readHistoryReturn('?history=' + encodeURIComponent('?folder=Sales'), navigation);
  assert.deepEqual([legacy.selection.match, legacy.selection.folder, legacy.selection.project, legacy.selection.package],
    ['like', 'Sales', '*', '*']);
});

test('independent history pages refresh the current cursor; first-page reset and expired cursors stay bounded', async t => {
  let expire = false;
  const run = setup(t, async ({ params }) => {
    if (expire && params.cursor) { expire = false; throw new ApiError('http', { status: 400, code: 'cursor_expired' }); }
    return page(params, { upper_id: '6', as_of: wireTime, has_more: !params.cursor, next_cursor: params.cursor ? null : 'next' },
      [historyRow(params.cursor ? '4' : '5')]);
  });
  await run.owner.load();
  await run.owner.next();
  assert.equal(run.state.pageNumber, 2);
  await run.owner.refresh();
  assert.equal(run.calls.at(-1).params.cursor, 'next');
  expire = true;
  await run.owner.refresh();
  assert.equal(run.state.pageNumber, 1);
  assert.match(run.state.notice, /expired/);
  assert.equal(run.calls.at(-1).params.cursor, undefined);
  assert.equal(run.state.page.data[0].execution_id, '5');
});

test('history short hide/returns keep the original due time and overdue return starts one cycle', async t => {
  const run = setup(t, async ({ params }) => page(params));
  await run.owner.load();
  run.owner.setVisible(false);
  t.mock.timers.tick(10000);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, 30000);
  t.mock.timers.tick(0); await settle();
  assert.equal(run.calls.length, 1);
  run.owner.setVisible(false);
  t.mock.timers.tick(5000);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, 30000);
  t.mock.timers.tick(14999); await settle();
  assert.equal(run.calls.length, 1);
  t.mock.timers.tick(1); await settle();
  assert.equal(run.calls.length, 2);
  run.owner.setVisible(false);
  t.mock.timers.tick(60000); await settle();
  assert.equal(run.calls.length, 2);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, 90000);
  t.mock.timers.tick(0); await settle();
  assert.equal(run.calls.length, 3);
  assert.equal(run.state.poll.nextAt, 120000);
});

test('history work active on return finishes without an extra cycle', async t => {
  const pending = deferred();
  const run = setup(t, ({ params }, count) => count === 2 ? pending.promise : Promise.resolve(page(params)));
  await run.owner.load();
  t.mock.timers.tick(1000);
  const work = run.owner.refresh();
  run.owner.setVisible(false);
  t.mock.timers.tick(1000);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, null);
  pending.resolve(page(defaults()));
  await work;
  t.mock.timers.tick(0); await settle();
  assert.equal(run.calls.length, 2);
  assert.equal(run.state.poll.nextAt, 32000);
  t.mock.timers.tick(29999); await settle();
  assert.equal(run.calls.length, 2);
  t.mock.timers.tick(1); await settle();
  assert.equal(run.calls.length, 3);
});

test('scope replacement clears old rows and rejects late denials; mixed-package LIKE rows remain valid', async t => {
  const old = deferred();
  const run = setup(t, ({ params }, count) => count === 1 ? old.promise : Promise.resolve(page(params, {}, [
    historyRow('9', { folder_name: 'Other', package_name: 'Other.dtsx' }), historyRow('8'),
  ])));
  const first = run.owner.load();
  await run.owner.select({ ...defaults(), package: '*Other*' });
  assert.equal(run.calls[0].signal.aborted, true);
  const current = run.state.page;
  old.reject(new ApiError('http', { status: 403 }));
  await first;
  assert.equal(run.state.page, current);
  assert.equal(run.state.page.data.length, 2);
  assert.equal(run.state.phase, 'ready');
  assert.equal(run.state.poll.mode, 'scheduled');
});

test('transient failure labels retained data; denial clears it and stops automatic retries', async t => {
  let failure = null;
  const run = setup(t, async ({ params }) => { if (failure) throw failure; return page(params); });
  await run.owner.load();
  failure = new ApiError('http', { status: 503 });
  await run.owner.refresh();
  assert.equal(run.state.stale, true);
  assert.equal(run.state.page.data.length, 1);
  failure = new ApiError('http', { status: 403 });
  await run.owner.retry();
  assert.equal(run.state.page, null);
  assert.equal(run.state.poll.mode, 'blocked');
  const calls = run.calls.length;
  run.owner.setVisible(false);
  run.owner.setVisible(true);
  assert.equal(run.state.poll.nextAt, null);
  t.mock.timers.tick(600000); await settle();
  assert.equal(run.calls.length, calls);
});

test('an expired continuation followed by failed replacement retries page one without a stale cursor/index', async t => {
  let attempt = 0;
  const run = setup(t, async ({ params }) => {
    attempt += 1;
    if (attempt === 3) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
    if (attempt === 4) throw new ApiError('http', { status: 503 });
    return page(params, { has_more: !params.cursor, next_cursor: params.cursor ? null : 'next' });
  });
  await run.owner.load(); await run.owner.next(); await run.owner.refresh();
  assert.equal(run.state.pageNumber, 1);
  assert.equal(run.state.page, null);
  await run.owner.retry();
  assert.equal(run.state.pageNumber, 1);
  assert.equal(run.calls.at(-1).params.cursor, undefined);
  assert.equal(run.state.phase, 'ready');
});

test('standalone exact-name results respect the server catalog collation and display canonical returned names', async t => {
  const run = setup(t, async ({ params }) => page(params));
  await run.owner.select({ ...defaults(), match: 'exact', folder: 'folder 影狼', project: 'PROJECT', package: 'main.dtsx' });
  assert.equal(run.state.phase, 'ready');
  assert.equal(run.state.page.data[0].folder_name, 'Folder 影狼');
});

test('malformed scope navigation and disposal clear observations and abort work without scheduling more reads', async t => {
  const late = deferred();
  const run = setup(t, () => late.promise);
  const request = run.owner.load();
  run.owner.clear();
  assert.equal(run.calls[0].signal.aborted, true);
  assert.equal(run.state.page, null);
  assert.equal(run.state.poll.mode, 'idle');
  await run.owner.load();
  late.resolve(page(defaults())); await request;
  assert.equal(run.state.page, null);
  const calls = run.calls.length;
  run.owner.dispose();
  t.mock.timers.tick(600000); await settle();
  assert.equal(run.calls.length, calls);
});

test('standalone rows show their package identity and provide a validated page-one History return', () => {
  const dom = detailDOM();
  const view = mountHistory(dom.root, { metadata, actions: { toggle() {}, order() {}, retry() {},
    previous() {}, next() {}, latest() {} }, executionId: null,
    navigation: { ...navigation, historySelection: defaults() }, showIdentity: true });
  view.render({ open: true, phase: 'ready', page: page(defaults()), query: defaults(), pageNumber: 1,
    hasPrevious: false, hasNext: false, error: null, stale: false, notice: '' }, false, true);
  const cells = dom.historyBody.firstChild.children;
  assert.equal(cells.length, 7);
  assert.equal(cells[0].children[1].textContent, 'Folder 影狼 / Project / Main.dtsx');
  assert.equal(cells[6].firstChild.className, 'status-badge');
  assert.equal(cells[6].textContent, 'Succeeded');
  const link = cells[0].firstChild;
  assert.ok(readHistoryReturn(new URL(link.href, navigation.origin).search, navigation));
  view.dispose();
  assert.equal(dom.historyBody.children.length, 0);
});

test('the History tab of a detail page keeps its columns through a refresh and measures again for another package', t => {
  const dom = detailDOM();
  const view = mountHistory(dom.root, { metadata, actions: { toggle() {}, order() {}, retry() {},
    previous() {}, next() {}, latest() {} }, executionId: '17',
    navigation: { appBase: navigation.appBase, origin: navigation.origin, metadata, selection: defaultSelection(metadata) } });
  t.after(() => view.dispose());
  const natural = [10, 20, 30, 40, 50, 60, 70];
  const cells = natural.map((_, index) => ({ localName: 'th', style: { removeProperty(name) {
    delete this[{ width: 'width', 'box-sizing': 'boxSizing' }[name]]; } },
  getBoundingClientRect: () => ({ width: natural[index] }) }));
  dom.get('history-table').tHead = { rows: [{ cells }] };
  const held = () => cells.map(cell => cell.style.width ?? '');
  const execution = { execution_id: '17', folder_name: 'Folder', project_name: 'Project', package_name: 'Main.dtsx',
    elapsed_seconds: 1 };
  const show = changes => view.render({ open: true, phase: 'ready', page: page(defaults()), query: defaults(), pageNumber: 1,
    hasPrevious: false, hasNext: false, error: null, stale: false, notice: '' }, false, true, { ...execution, ...changes });
  show({});
  assert.deepEqual(held(), natural.map(width => `${width}px`));
  natural.fill(99);
  show({ elapsed_seconds: 31 });
  assert.deepEqual(held(), ['10px', '20px', '30px', '40px', '50px', '60px', '70px'], 'a refresh keeps the columns');
  show({ package_name: 'Other.dtsx' });
  assert.deepEqual(held(), natural.map(width => `${width}px`), 'another package measures again');
});

test('a held Custom draft is dropped when a detail read moves the History tab to another package', t => {
  const dom = detailDOM(), orders = [];
  const view = mountHistory(dom.root, { metadata, actions: { toggle() {}, order: changes => orders.push(changes), retry() {},
    previous() {}, next() {}, latest() {} }, executionId: '17',
    navigation: { appBase: navigation.appBase, origin: navigation.origin, metadata, selection: defaultSelection(metadata) } });
  t.after(() => view.dispose());
  const query = defaults(), execution = { execution_id: '17', folder_name: 'Folder', project_name: 'Project',
    package_name: 'Main.dtsx' };
  const show = (packageName, shownQuery = query) => view.render({ open: true, phase: 'ready', page: page(shownQuery),
    query: shownQuery, pageNumber: 1,
    hasPrevious: false, hasNext: false, error: null, stale: false, notice: '' }, false, true,
    { ...execution, package_name: packageName });
  show('Main.dtsx');
  const boxes = () => dom.get('history-choices').children.map(label => label.firstChild);
  const applied = boxes().filter(input => input.checked).map(input => input.value);
  const header = dom.get('history-header-execution_id'), press = (type, target, key) => {
    const event = new Event(type); Object.defineProperty(event, 'target', { value: target });
    if (key) Object.defineProperty(event, 'key', { value: key });
    dom.document.dispatchEvent(event);
  };
  dom.get('history-custom').dispatchEvent(new Event('click'));
  for (const input of boxes()) input.checked = input.value === '4';
  press('pointerdown', header); dom.get('history-status-options').hidePopover();
  assert.deepEqual(orders, [], 'the draft is held for the header');
  show('Other.dtsx');
  press('keydown', dom.document.body ?? header, 'Tab');
  assert.deepEqual(orders, [], "the old package's draft is not sent to the new one");
  assert.deepEqual(boxes().filter(input => input.checked).map(input => input.value), applied);
  // A refresh that lands between the press and the dismissal drops the draft as well.
  dom.get('history-custom').dispatchEvent(new Event('click'));
  for (const input of boxes()) input.checked = input.value === '4';
  press('pointerdown', header);
  show('Main.dtsx');
  dom.get('history-status-options').hidePopover();
  press('keydown', header, 'Tab'); header.dispatchEvent(new Event('click'));
  assert.equal(orders.some(changes => changes.status !== undefined), false, 'no request carries the old draft');
  assert.deepEqual(boxes().filter(input => input.checked).map(input => input.value), applied);
  // So does another query in the same package, and a press that is then cancelled sends nothing on the next key.
  for (const [packageName, nextQuery, end] of [['Main.dtsx', { ...query }, 'pointercancel'], ['Other.dtsx', query, 'pointercancel'],
    ['Main.dtsx', { ...query }, null]]) {
    dom.get('history-custom').dispatchEvent(new Event('click'));
    for (const input of boxes()) input.checked = input.value === '4';
    press('pointerdown', header);
    show(packageName, nextQuery);
    if (end) press(end, header);
    else dom.get('history-status-options').hidePopover();
    press('keydown', header, 'Tab'); press('focusin', dom.get('history-limit'));
    if (dom.get('history-status-options').matches(':popover-open')) dom.get('history-status-options').hidePopover();
    assert.equal(orders.some(changes => changes.status !== undefined), false, `${packageName} ${end}: no old draft`);
  }
  // A change of scope ends the press at once: the next focus move closes Custom without any other event.
  dom.get('history-custom').dispatchEvent(new Event('click'));
  press('pointerdown', header);
  show('Other.dtsx');
  press('focusin', dom.get('history-limit'));
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
  // A held draft is dropped when the panel hides, and survives a refresh of the same query and scope.
  const hold = () => {
    dom.get('history-custom').dispatchEvent(new Event('click'));
    for (const input of boxes()) input.checked = input.value === '4';
    press('pointerdown', header); dom.get('history-status-options').hidePopover();
  };
  const render = (open, shownQuery = query) => view.render({ open, phase: 'ready', page: page(shownQuery), query: shownQuery,
    pageNumber: 1, hasPrevious: false, hasNext: false, error: null, stale: false, notice: '' }, false, true,
  { ...execution, package_name: 'Other.dtsx' });
  orders.length = 0;
  hold(); render(false); render(true); header.dispatchEvent(new Event('click'));
  assert.equal(orders.at(-1).status, undefined, 'a hidden panel drops the draft');
  orders.length = 0;
  hold(); render(true); header.dispatchEvent(new Event('click'));
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, '4', 'a refresh of the same view keeps the draft for its header');
  assert.equal(orders[0].sort, 'execution_id');
});

test('a History chart registration that fails leaves no listener of the History view behind', t => {
  const count = activeListeners(t), dom = detailDOM(), before = count();
  const plot = dom.get('history-chart-plot'), add = plot.addEventListener.bind(plot);
  plot.addEventListener = (type, ...rest) => { if (type === 'focusin') throw new Error('late'); return add(type, ...rest); };
  const mount = root => mountHistory(root, { metadata, actions: { toggle() {}, order() {}, retry() {},
    previous() {}, next() {}, latest() {} }, executionId: '17',
    navigation: { appBase: navigation.appBase, origin: navigation.origin, metadata, selection: defaultSelection(metadata) } });
  assert.throws(() => mount(dom.root), /late/);
  assert.equal(count(), before);
  // The chart's last registration, after its interaction mounted.
  const other = detailDOM(), toggle = other.get('history-chart-toggle');
  toggle.addEventListener = () => { throw new Error('late'); };
  assert.throws(() => mount(other.root), /late/);
  assert.equal(count(), before);
});

function screenDOM(t, search) {
  const dom = detailDOM(), extra = new Map(), calls = [];
  const suggestions = suggestionNodes(Node, dom.document, extra);
  const node = (key, tag = 'div') => { const value = new Node(dom.document, tag); extra.set(`[data-${key}]`, value); return value; };
  const form = node('history-scope-form', 'form'), inputs = {};
  for (const key of ['match', 'folder', 'project', 'package']) inputs[key] = new Node(dom.document, 'input');
  form.elements = { namedItem: key => inputs[key] };
  for (const key of ['history-scope', 'history-scope-notice', 'history-poll-status', 'history-results', 'history-mode-note']) node(key);
  for (const key of ['history-refresh', 'history-poll-toggle', 'history-load']) node(key, 'button');
  const query = dom.root.querySelector;
  dom.root.querySelector = selector => extra.get(selector) ?? query(selector);
  Object.assign(dom.window.location, { pathname: '/ops/app/history', search });
  dom.window.history.pushState = (state, title, href) => dom.window.history.replaceState(state, title, href);
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/meta')) return jsonResponse(envelope(metadata));
    if (url.pathname.endsWith('/server')) return jsonResponse(envelope({ server_name: 'Server' }));
    if (url.pathname.endsWith('/folders')) {
      return jsonResponse({ ...envelope([{ folder_id: '1', name: 'Finance', description: null }]),
        meta: { ...envelope().meta, from: null, to: null, limit: Number(url.searchParams.get('limit')), sort: 'name',
          direction: 'asc', has_more: false, next_cursor: null } });
    }
    return jsonResponse(page(Object.fromEntries(url.searchParams)));
  });
  return { ...dom, inputs, form, calls, notice: extra.get('[data-history-scope-notice]'), extra, suggestions,
    history: () => calls.filter(call => call.startsWith('/ops/api/v1/history')) };
}

test('an unscoped History entry offers an empty Exact form and waits for Load history', async t => {
  const dom = screenDOM(t, '');
  const screen = mountHistoryScreen(dom.root);
  t.after(screen.dispose);
  await settle();
  assert.deepEqual(dom.calls, ['/ops/api/v1/meta', '/ops/api/v1/server']);
  assert.deepEqual(Object.fromEntries(Object.entries(dom.inputs).map(([key, input]) => [key, input.value])),
    { match: 'exact', folder: '', project: '', package: '' });
  assert.equal(dom.notice.textContent, '');
  assert.equal(dom.historyBody.textContent, 'Enter names or patterns and choose Load history, or open History from an execution.');
  Object.assign(dom.inputs.match, { value: 'like' });
  for (const key of ['folder', 'project']) dom.inputs[key].value = '*';
  dom.inputs.package.value = 'Main*';
  dom.form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.equal(dom.history().length, 1);
  assert.equal(new URL(dom.history()[0], navigation.origin).searchParams.get('package'), 'Main*');
  assert.equal(dom.window.location.pathname, '/ops/app/history');
  assert.match(dom.window.location.search, /package=Main/);
  Object.assign(dom.window.location, { search: '' });
  dom.window.dispatchEvent(new Event('popstate'));
  await settle();
  assert.equal(dom.history().length, 1);
  assert.equal(dom.inputs.match.value, 'exact');
  assert.equal(dom.inputs.package.value, '');
  assert.equal(dom.historyBody.textContent, 'Enter names or patterns and choose Load history, or open History from an execution.');
});

test('a scoped or invalid History URL loads or reports it on entry and on Back/Forward', async t => {
  const dom = screenDOM(t, '?match=exact&folder=Folder&project=Project&package=Main.dtsx');
  const screen = mountHistoryScreen(dom.root);
  t.after(screen.dispose);
  await settle();
  assert.equal(dom.history().length, 1);
  assert.equal(dom.inputs.match.value, 'exact');
  // A fragment-only history entry (same query) is not navigation: no second read.
  dom.window.dispatchEvent(new Event('popstate'));
  await settle();
  assert.equal(dom.history().length, 1);
  assert.equal(dom.inputs.match.value, 'exact');
  Object.assign(dom.window.location, { search: '?match=other' });
  dom.window.dispatchEvent(new Event('popstate'));
  await settle();
  assert.equal(dom.history().length, 1);
  assert.match(dom.notice.textContent, /Invalid history link/);
  assert.equal(dom.historyBody.textContent, 'Enter names or patterns and choose Load history, or open History from an execution.');
});

const scopeOf = call => Object.fromEntries(['match', 'folder', 'project', 'package']
  .map(key => [key, new URL(call, navigation.origin).searchParams.get(key)]));
const formValues = dom => Object.fromEntries(Object.entries(dom.inputs).map(([key, input]) => [key, input.value]));
const submit = async dom => { dom.form.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };

test('empty, scope-less or malformed History links never become an all-package search', async t => {
  const idle = 'Enter names or patterns and choose Load history, or open History from an execution.';
  for (const [search, notice] of [['?&', ''], ['?', ''], ['?status=4&limit=5', ''], ['?package=%FF', /Invalid history link/],
    ['?folder=%', /Invalid history link/], ['?folder=', /Invalid history link/], ['?match=other&folder=x', /Invalid history link/],
    ['?folder=%0A*', /Invalid history link/], ['?package=Main%0D*', /Invalid history link/]]) {
    await t.test(search, async t => {
      const dom = screenDOM(t, search);
      const screen = mountHistoryScreen(dom.root);
      t.after(screen.dispose);
      await settle();
      assert.equal(dom.history().length, 0);
      assert.deepEqual(formValues(dom), { match: 'exact', folder: '', project: '', package: '' });
      if (notice) assert.match(dom.notice.textContent, notice); else assert.equal(dom.notice.textContent, '');
      assert.equal(dom.historyBody.textContent, idle);
      assert.equal(dom.extra.get('[data-history-refresh]').hidden, true);
      // Load history without corrections reads nothing and keeps the URL.
      const entered = dom.window.location.search;
      await submit(dom);
      assert.equal(dom.history().length, 0);
      assert.equal(dom.window.location.search, entered);
      assert.match(dom.notice.textContent, /Enter valid history names/);
      dom.inputs.folder.value = 'Folder'; dom.inputs.project.value = 'Project'; dom.inputs.package.value = 'Main.dtsx';
      await submit(dom);
      assert.equal(dom.history().length, 1);
      assert.deepEqual(scopeOf(dom.history()[0]), { match: 'exact', folder: 'Folder', project: 'Project', package: 'Main.dtsx' });
      assert.equal(dom.notice.textContent, '');
      assert.match(dom.window.location.search, /match=exact&folder=Folder&project=Project&package=Main.dtsx/);
      // Refresh keeps the corrected scope.
      dom.extra.get('[data-history-refresh]').dispatchEvent(new Event('click'));
      await settle();
      assert.equal(dom.history().length, 2);
      assert.deepEqual(scopeOf(dom.history()[1]), scopeOf(dom.history()[0]));
    });
  }
});

test('named legacy links keep LIKE for unnamed fields and explicit wildcard links still search', async t => {
  for (const [search, scope] of [
    ['?folder=Sales', { match: 'like', folder: 'Sales', project: '*', package: '*' }],
    ['?match=like&folder=*&project=*&package=*', { match: 'like', folder: '*', project: '*', package: '*' }]]) {
    await t.test(search, async t => {
      const dom = screenDOM(t, search);
      const screen = mountHistoryScreen(dom.root);
      t.after(screen.dispose);
      await settle();
      assert.equal(dom.history().length, 1);
      assert.deepEqual(scopeOf(dom.history()[0]), scope);
      assert.deepEqual(formValues(dom), scope);
      assert.equal(dom.notice.textContent, '');
      dom.extra.get('[data-history-refresh]').dispatchEvent(new Event('click'));
      await settle();
      assert.equal(dom.history().length, 2);
      assert.deepEqual(scopeOf(dom.history()[1]), scope);
    });
  }
});

test('a folder suggestion fills the field as an unapplied draft; LIKE mode closes the list', async t => {
  const dom = screenDOM(t, '');
  const screen = mountHistoryScreen(dom.root);
  t.after(screen.dispose);
  await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { panel, list } = dom.suggestions.folder;
  dom.inputs.folder.focus();
  dom.inputs.folder.value = 'fin';
  dom.inputs.folder.dispatchEvent(new Event('input'));
  t.mock.timers.tick(250); await settle();
  assert.equal(dom.calls.filter(call => call.startsWith('/ops/api/v1/folders')).length, 1);
  assert.deepEqual(list.children.map(option => option.textContent), ['Finance']);
  list.children[0].dispatchEvent(new Event('click'));
  assert.equal(dom.inputs.folder.value, 'Finance');
  assert.equal(panel.hidden, true);
  assert.equal(dom.history().length, 0, 'Choosing a name does not load history');
  dom.inputs.folder.dispatchEvent(new Event('pointerup')); await settle();
  assert.equal(panel.hidden, false);
  dom.inputs.match.value = 'like';
  dom.inputs.match.dispatchEvent(new Event('change'));
  assert.equal(panel.hidden, true);
});

test('a clear (×) button shows while a scope field has text; it empties the field as a draft and keeps the focus there', async t => {
  const dom = screenDOM(t, '?match=exact&folder=Folder&project=Project&package=Main.dtsx');
  const screen = mountHistoryScreen(dom.root);
  t.after(screen.dispose);
  await settle();
  const { clear } = dom.suggestions.folder;
  assert.deepEqual(['folder', 'project', 'package'].map(key => dom.suggestions[key].clear.hidden), [false, false, false],
    'a loaded scope shows all three');
  const reads = dom.history().length;
  clear.dispatchEvent(new Event('click'));
  assert.equal(dom.inputs.folder.value, '');
  assert.equal(dom.document.activeElement, dom.inputs.folder);
  assert.equal(clear.hidden, true);
  assert.equal(dom.notice.textContent, 'Changes not applied.');
  assert.equal(dom.history().length, reads, 'clearing does not load history');
  dom.inputs.folder.value = 'F';
  dom.inputs.folder.dispatchEvent(new Event('input', { bubbles: true }));
  dom.form.dispatchEvent(new Event('input'));
  assert.equal(clear.hidden, false, 'typing shows it again');
});

test('Next, Previous and First page show the current rows and their page number until the new page arrives', async t => {
  let pending = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, ({ params }) => {
    const index = at[params.cursor], result = page(params, { has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null },
      [historyRow(String(40 - 10 * index))]);
    if (!pending) return Promise.resolve(result);
    const held = pending; pending = null;
    return held.promise.then(() => result);
  });
  await run.owner.load();
  const moving = async (action, from, to) => {
    pending = deferred();
    const release = pending, shown = run.state.page, done = action();
    assert.deepEqual([run.state.phase, run.state.page, run.state.pageNumber, run.state.stale], ['loading', shown, from, false]);
    release.resolve();
    await done;
    assert.equal(run.state.pageNumber, to);
  };
  await moving(() => run.owner.next(), 1, 2);
  await moving(() => run.owner.next(), 2, 3);
  await moving(() => run.owner.previous(), 3, 2);
  await moving(() => run.owner.next(), 2, 3);
  await moving(() => run.owner.latest(), 3, 1);
  // A new selection starts without rows.
  pending = deferred();
  const release = pending, selecting = run.owner.select(defaults());
  assert.equal(run.state.page, null);
  release.resolve();
  await selecting;
  // A failed move drops the rows it kept, as before.
  pending = deferred();
  const failing = pending, moved = run.owner.next();
  assert.equal(run.state.page?.data[0].execution_id, '30');
  failing.reject(new ApiError('http', { status: 503, code: 'database_unavailable' }));
  await moved;
  assert.deepEqual([run.state.phase, run.state.page], ['error', null]);
});

test('a page move that fails temporarily keeps its target for Retry and refresh; Latest, a new selection and lasting failures drop it', async t => {
  let fail = null;
  const at = { undefined: 1, c2: 2, c3: 3 };
  const run = setup(t, ({ params }) => {
    if (fail) { const error = fail; fail = null; return Promise.reject(error); }
    const index = at[params.cursor];
    return Promise.resolve(page(params, { has_more: index < 3, next_cursor: index < 3 ? `c${index + 1}` : null },
      [historyRow(String(40 - 10 * index))]));
  });
  const outage = () => new ApiError('http', { status: 503, code: 'database_unavailable' });
  const lastCursor = () => run.calls.at(-1).params.cursor;
  const shown = () => [run.state.phase, run.state.pageNumber, run.state.page?.data[0].execution_id];
  await run.owner.load();
  await run.owner.next();
  assert.deepEqual(shown(), ['ready', 2, '20']);

  fail = outage();
  await run.owner.next();
  assert.equal(lastCursor(), 'c3');
  assert.deepEqual(shown(), ['error', 2, undefined]);
  await run.owner.retry();
  assert.equal(lastCursor(), 'c3');
  assert.deepEqual(shown(), ['ready', 3, '10']);

  fail = outage();
  await run.owner.previous();
  await run.owner.refresh();
  assert.equal(lastCursor(), 'c2');
  assert.deepEqual(shown(), ['ready', 2, '20']);

  fail = outage();
  await run.owner.next();
  await run.owner.latest();
  assert.equal(lastCursor(), undefined);
  assert.deepEqual(shown(), ['ready', 1, '30']);

  await run.owner.next();
  fail = outage();
  await run.owner.next();
  await run.owner.select(defaults());
  assert.equal(lastCursor(), undefined);
  assert.deepEqual(shown(), ['ready', 1, '30']);

  await run.owner.next();
  fail = new ApiError('http', { status: 400, code: 'invalid_parameter' });
  await run.owner.next();
  await run.owner.retry();
  assert.equal(lastCursor(), undefined);
  assert.deepEqual(shown(), ['ready', 1, '30']);
});

test('a preset press keeps an open draft only for itself: refused during a read it reopens with it, else the boxes return', t => {
  const dom = detailDOM(), orders = [];
  const view = mountHistory(dom.root, { metadata, actions: { toggle() {}, order: changes => orders.push(changes), retry() {},
    previous() {}, next() {}, latest() {} }, executionId: '17',
    navigation: { appBase: navigation.appBase, origin: navigation.origin, metadata, selection: defaultSelection(metadata) } });
  t.after(() => view.dispose());
  const query = defaults(), execution = { execution_id: '17', folder_name: 'Folder', project_name: 'Project', package_name: 'Main.dtsx' };
  const show = ({ busy = false, packageName = 'Main.dtsx' } = {}) => view.render({ open: true, phase: 'ready', page: page(query), query,
    pageNumber: 1, hasPrevious: false, hasNext: false, error: null, stale: false, notice: '' }, busy, true,
    { ...execution, package_name: packageName });
  const popover = dom.get('history-status-options'), custom = dom.get('history-custom');
  const boxes = () => dom.get('history-choices').children.map(label => label.firstChild);
  const checked = () => boxes().filter(input => input.checked).map(input => input.value);
  const preset = key => dom.get('history-presets').children.find(button => button.dataset.historyPreset === key);
  const press = (type, target) => {
    const event = new Event(type); Object.defineProperty(event, 'target', { value: target }); dom.document.dispatchEvent(event);
  };
  const draft = () => { custom.dispatchEvent(new Event('click')); for (const input of boxes()) input.checked = input.value === '4'; };
  const click = button => { button.dispatchEvent(new Event('click')); press('click', button); };
  show();
  const applied = checked();
  assert.notDeepEqual(applied, ['4']);
  // The read starts after the press dismissed the popover and before its click: the click reopens it with the draft.
  draft(); press('pointerdown', preset('running')); popover.hidePopover();
  show({ busy: true }); click(preset('running'));
  assert.equal(popover.matches(':popover-open'), true); assert.deepEqual(checked(), ['4']);
  // A press that ends without any click leaves nothing behind: the next refused preset does not reopen its draft.
  press('pointerdown', preset('running')); popover.hidePopover();
  press('pointerdown', preset('failed'));
  assert.deepEqual(checked(), applied, 'a new press gives the boxes back first');
  click(preset('failed'));
  assert.equal(popover.matches(':popover-open'), false); assert.deepEqual(checked(), applied);
  // Another package shown between the press and its dismissal drops the draft.
  show();
  draft(); press('pointerdown', preset('running'));
  show({ busy: true, packageName: 'Other.dtsx' }); popover.hidePopover(); click(preset('running'));
  assert.equal(popover.matches(':popover-open'), false); assert.deepEqual(checked(), applied);
  assert.deepEqual(orders, [], 'nothing is sent');
});
