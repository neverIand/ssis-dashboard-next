import assert from 'node:assert/strict';
import test from 'node:test';
import { mountSectionTable } from '../src/section-table.js';
import { historyWidthView } from '../src/render-history.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { eventMetadata, eventPage, eventRow } from './event-fixture.js';
import { wireTime } from './fixtures.js';
import { ApiError } from '../src/api.js';
import { mountDetail } from '../src/render-detail.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { timelineMetadata } from './timeline-fixture.js';

function mount(t, options = {}, hooks = {}) {
  const dom = detailDOM(), calls = [];
  const actions = Object.fromEntries(['toggle', 'retry', 'previous', 'next', 'latest', 'order']
    .map(key => [key, value => calls.push([key, value])]));
  let owner;
  const view = mountSectionTable(dom.root, { metadata: eventMetadata(), actions }, {
    resource: 'events', columns: 3, identity: 'id', ...options,
  }, base => (owner = base, {
    loading: 'Loading rows…', notLoaded: 'No rows loaded.', previousPage: 'Previous row page shown.',
    emptyMessage: (_page, number) => number > 1 ? 'No rows remain.' : 'No rows.',
    pageInfo: (page, state) => `Page ${state.pageNumber} · ${page.data.length} rows`,
    paintRow(item, row) {
      if (!row) {
        const node = owner.element('tr'), cell = owner.element('td');
        const details = owner.element('details'), summary = owner.element('summary', 'Message');
        const label = owner.element('p');
        details.append(summary, label);
        cell.append(details);
        node.append(cell);
        row = { node, details, summary, label };
        owner.rows.set(item.id, row);
      }
      owner.text(row.label, item.text ?? item.id);
      row.details.hidden = item.hidden === true;
      return row;
    },
    ...hooks,
  }));
  t.after(() => view.dispose());
  return { ...dom, owner, view, calls, rows: owner.rows, scroll: dom.get('events-scroll') };
}

const page = data => ({ data, meta: { generated_at: wireTime } });
const state = (data = [], changes = {}) => ({ open: true, query: { limit: 50 }, phase: 'ready',
  page: page(data), pageNumber: 1, hasPrevious: false, hasNext: false, error: null, stale: false, notice: '', ...changes });

// Header cells whose natural widths a test sets, as each page's rows would.
function headerCells(table, widths) {
  const cells = widths.map(width => ({ localName: 'th', width, style: { removeProperty(name) {
    delete this[{ width: 'width', 'box-sizing': 'boxSizing' }[name]]; } },
  getBoundingClientRect() { return { width: this.width }; } }));
  table.tHead = { rows: [{ cells }] };
  return { cells, natural: next => cells.forEach((cell, index) => { cell.width = next[index]; }),
    held: () => cells.map(cell => cell.style.width ?? '') };
}

test('an order without a Sort select must give every sort a header', t => {
  const sorts = [{ key: 'id', label: 'ID', header: true }, { key: 'time', label: 'Time' }];
  assert.throws(() => mount(t, { sorts, sortSelect: false }), /needs a Sort select/);
  assert.throws(() => mount(t, { sorts: [{ key: 'time', label: 'Time' }], sortSelect: false }), /needs a Sort select/);
});

test('shared table keeps the column widths of the first page through its later pages until the query changes', t => {
  const plain = mount(t), plainHeaders = headerCells(plain.get('events-table'), [80, 400, 120]);
  plain.view.render(state([{ id: '1' }]), false, true);
  assert.deepEqual(plainHeaders.held(), ['', '', ''], 'a fixed-layout table holds nothing unless asked to');
  const run = mount(t, { holdWidths: true }), headers = headerCells(run.get('events-table'), [80, 400, 120]);
  const query = { limit: 50 };
  run.view.render(state([], { query, page: null, phase: 'loading' }), true, true);
  assert.deepEqual(headers.held(), ['', '', ''], 'nothing held while the first page loads');
  run.view.render(state([{ id: '1' }], { query }), false, true);
  assert.deepEqual(headers.held(), ['80px', '400px', '120px']);
  headers.natural([90, 300, 210]);
  run.view.render(state([{ id: '2' }], { query: { limit: 50 }, pageNumber: 2 }), false, true);
  assert.deepEqual(headers.held(), ['80px', '400px', '120px'], 'an equal query is the same view');
  run.view.render(state([{ id: '3' }], { query: { limit: 25 } }), false, true);
  assert.deepEqual(headers.held(), ['90px', '300px', '210px'], 'another page size measures again');
  run.view.render(state([{ id: '3' }], { query: { limit: 25 } }), false, true, '2026-10-17T00:00:00Z');
  assert.deepEqual(headers.held(), ['90px', '300px', '210px']);
  headers.natural([10, 20, 30]);
  run.view.render(state([{ id: '4' }], { query: { limit: 25 } }), false, true, '2026-10-18T00:00:00Z');
  assert.deepEqual(headers.held(), ['10px', '20px', '30px'], 'another execution is another view');
});

test('a held table that overflows under a loading or error row lets the stylesheet size it', t => {
  const run = mount(t, { holdWidths: true }), table = run.get('events-table');
  const headers = headerCells(table, [80, 100, 120]);
  table.getBoundingClientRect = () => ({ width: headers.cells.reduce((sum, cell) =>
    sum + Math.max(parseFloat(cell.style.width) || 0, cell.width), 0) });
  table.parentElement.clientWidth = 300;
  run.view.render(state([{ id: '1' }]), false, true);
  assert.deepEqual(headers.held(), ['80px', '100px', '120px']);
  headers.natural([200, 100, 50]);
  run.view.render(state([], { page: null, phase: 'error', error: new ApiError('network') }), false, true);
  assert.deepEqual(headers.held(), ['', '', ''], 'released under the error row');
});

test('the History tab keys its widths by execution and package scope, not by values a refresh changes', t => {
  const run = mount(t, { holdWidths: historyWidthView }), headers = headerCells(run.get('events-table'), [10, 20, 30]);
  const execution = { execution_id: '7', folder_name: 'F', project_name: 'P', package_name: 'A.dtsx', elapsed_seconds: 1 };
  run.view.render(state([{ id: '5' }], { query: { limit: 25 } }), false, true, execution);
  assert.deepEqual(headers.held(), ['10px', '20px', '30px']);
  headers.natural([11, 22, 33]);
  run.view.render(state([{ id: '5' }], { query: { limit: 25 } }), false, true, { ...execution, elapsed_seconds: 9 });
  assert.deepEqual(headers.held(), ['10px', '20px', '30px'], 'a refresh of the same execution keeps the widths');
  run.view.render(state([{ id: '6' }], { query: { limit: 25 } }), false, true, { ...execution, elapsed_seconds: 12 });
  assert.deepEqual(headers.held(), ['10px', '20px', '30px'], 'and so does its next page');
  // A refresh that finds the execution under another package reads that package's history.
  run.view.render(state([{ id: '6' }], { query: { limit: 25 } }), false, true, { ...execution, package_name: 'B.dtsx' });
  assert.deepEqual(headers.held(), ['11px', '22px', '33px'], 'another package scope measures again');
  headers.natural([1, 2, 3]);
  run.view.render(state([{ id: '6' }], { query: { limit: 25 } }), false, true, { ...execution, execution_id: '8', package_name: 'B.dtsx' });
  assert.deepEqual(headers.held(), ['1px', '2px', '3px'], 'another execution measures again');
});

test('shared table reorders keyed nodes, removes missing rows and preserves moved-row focus and scroll', t => {
  const run = mount(t);
  run.view.render(state([{ id: '1' }, { id: '2' }]), false, true);
  const first = run.rows.get('1'), second = run.rows.get('2');
  first.details.open = true;
  first.summary.focus();
  run.scroll.scrollLeft = 73;
  run.scroll.scrollTop = 29;
  run.document.onMutation = () => { run.scroll.scrollLeft = run.scroll.scrollTop = 0; };
  run.view.render(state([{ id: '2' }, { id: '1', text: '<literal>' }, { id: '3' }]), false, true);
  assert.deepEqual(run.eventBody.children, [second.node, first.node, run.rows.get('3').node]);
  assert.equal(first.details.open, true);
  assert.equal(first.label.textContent, '<literal>');
  assert.equal(run.document.activeElement, first.summary);
  assert.deepEqual([run.scroll.scrollLeft, run.scroll.scrollTop], [73, 29]);
  run.view.render(state([{ id: '2' }]), false, true);
  assert.equal(run.rows.has('1'), false);
  assert.equal(first.node.isConnected, false);
  assert.equal(run.document.activeElement, run.scroll);
});

test('shared table detects focused content hidden inside a retained row', t => {
  const run = mount(t);
  run.view.render(state([{ id: '1' }]), false, true);
  run.rows.get('1').summary.focus();
  run.view.render(state([{ id: '1', hidden: true }]), false, true);
  assert.equal(run.document.activeElement, run.scroll);
});

test('shared table keeps focus on a moved row and falls back to the region when it goes', t => {
  const run = mount(t, { focusMode: 'moved' });
  run.view.render(state([{ id: '1' }, { id: '2' }]), false, true);
  const summary = run.rows.get('2').summary;
  summary.focus();
  run.view.render(state([{ id: '2' }, { id: '1' }]), false, true);
  assert.equal(run.document.activeElement, summary);
  summary.focus();
  run.view.render(state([{ id: '1' }]), false, true);
  assert.equal(run.document.activeElement, run.scroll);
});

test('shared status names a failure briefly over shown rows, in full without them, and keeps request IDs', t => {
  const run = mount(t), status = run.get('events-status');
  run.view.render(state([{ id: '1' }], { stale: true,
    error: { message: 'Unavailable.', requestId: 'req-1' } }), false, true);
  assert.equal(status.textContent, '⚠ Request failed. Previous row page shown. Page 1 · 1 rows');
  assert.equal(status.title, 'Observed 2026-10-17 17:00:00 · Unavailable. Request ID: req-1');
  assert.equal(status.dataset.error, undefined, 'the brief text keeps one line');
  run.view.render(state([], { page: null, phase: 'error', error: { message: 'Unavailable.', requestId: 'req-2' } }),
    false, true);
  assert.equal(status.textContent, 'Unavailable. Request ID: req-2');
  assert.equal(status.dataset.error, '', 'the full error wraps, so its request ID stays selectable');
  run.view.render(state([], { error: { message: 'Unavailable.', requestId: 'req-3' } }), false, true);
  assert.equal(status.textContent.startsWith('Unavailable. Request ID: req-3'), true, 'a page with no rows: in full');
  assert.equal(status.dataset.error, '');
  run.view.render(state([{ id: '1' }], { error: { message: 'Unavailable.', requestId: 'req-4' } }), false, true);
  assert.equal(status.textContent, '⚠ Request failed. Page 1 · 1 rows', 'rows shown, not stale: brief');
  assert.equal(status.dataset.error, undefined);
  run.view.render(state([], { page: null, phase: 'loading' }), true, true);
  assert.equal(status.textContent, 'Loading rows…');
  assert.equal(status.title, '');
  assert.equal(run.eventBody.firstChild.firstChild.colSpan, 3);
  assert.equal(run.eventBody.textContent, 'Loading rows…');
  run.view.render(state([], { pageNumber: 2 }), false, true);
  assert.equal(run.eventBody.textContent, 'No rows remain.');
  assert.equal(run.rows.size, 0);
  run.view.render(state([], { open: false }), false, true);
  assert.equal(status.textContent, '');
  assert.equal(status.title, '');
});

test('shared recovery focuses the table region when its section toggle is hidden', t => {
  const run = mount(t), retry = run.get('events-retry');
  run.get('events-toggle').hidden = true;
  run.view.render(state([], { phase: 'error', error: { message: 'Retry.' } }), false, true);
  retry.focus();
  run.view.render(state([], { phase: 'loading' }), true, true);
  assert.equal(run.document.activeElement, retry);
  run.view.render(state([{ id: '1' }]), false, true);
  assert.equal(retry.hidden, true);
  assert.equal(run.document.activeElement, run.scroll);
});

test('shared controls keep Retry during busy recovery and return its focus when the error clears', t => {
  const run = mount(t), retry = run.get('events-retry');
  run.view.render(state([], { phase: 'error', error: { message: 'Retry.' } }), false, true);
  assert.equal(retry.hidden, false);
  retry.focus();
  run.view.render(state([], { phase: 'loading' }), true, true);
  assert.equal(retry.hidden, false);
  for (const key of ['retry', 'previous', 'next', 'latest']) {
    assert.equal(run.get(`events-${key}`).disabled, false);
    assert.equal(run.get(`events-${key}`).getAttribute('aria-disabled'), 'true');
  }
  assert.equal(run.get('events-table').getAttribute('aria-busy'), 'true');
  run.view.render(state([], { hasNext: true }), false, true);
  assert.equal(retry.hidden, true);
  assert.equal(run.document.activeElement, run.get('events-toggle'));
  assert.equal(run.get('events-previous').getAttribute('aria-disabled'), 'true');
  assert.equal(run.get('events-next').getAttribute('aria-disabled'), 'false');
});

test('the shared table respects focus and scrolling moved while loading', t => {
  const run = mount(t);
  run.view.render(state([], { page: null, phase: 'loading' }), true, true);
  const next = run.get('events-next');
  next.focus();
  run.scroll.scrollLeft = 12;
  run.scroll.scrollTop = 9;
  run.view.render(state([{ id: '1' }]), false, true);
  assert.equal(run.rows.get('1').summary.isConnected, true);
  assert.equal(run.document.activeElement, next);
  assert.deepEqual([run.scroll.scrollLeft, run.scroll.scrollTop], [12, 9]);
});

test('a disabled shared table hides its supplied rows and shows its capability hint', t => {
  const run = mount(t, { enabled: false, capability: true });
  run.view.render(state([{ id: '1' }]), false, true);
  assert.equal(run.get('events-panel').hidden, true);
  assert.equal(run.get('events-unavailable').hidden, false);
  assert.equal(run.rows.size, 0);
  assert.equal(run.scroll.scrollLeft, 0);
  assert.equal(run.get('events-limit').disabled, true);
});

test('shared disposal releases the viewport and order controls before the adapter closes its popovers', t => {
  const seen = [];
  let limit, scroll, next;
  const record = step => seen.push([step, limit.disabled, scroll.dataset.stickyTable, next.disabled]);
  const run = mount(t, {}, { beforeDispose: () => record('beforeDispose') });
  ({ scroll } = run);
  limit = run.get('events-limit'); next = run.get('events-next');
  run.view.render(state([{ id: '1' }]), false, true);
  assert.deepEqual([limit.disabled, scroll.dataset.stickyTable, next.disabled], [false, '', false]);
  run.owner.own(() => record('own'));
  run.view.dispose();
  // Order controls disabled and viewport markers gone before the adapter's hook; the shared controls follow later.
  assert.deepEqual(seen, [['beforeDispose', true, undefined, false], ['own', true, undefined, false]]);
  assert.equal(next.disabled, true);
});

test('shared disposal removes toolbar and adapter listeners, clears state and releases loading space', t => {
  const run = mount(t);
  let inputs = 0;
  run.owner.listen(run.document, 'input', () => inputs++);
  run.get('events-next').dispatchEvent(new Event('click'));
  run.document.dispatchEvent(new Event('input'));
  assert.equal(run.calls.length, 1);
  assert.equal(inputs, 1);
  run.view.render(state([{ id: '1' }]), false, true);
  run.scroll.layoutHeight = 120;
  run.view.render(state([], { phase: 'loading', page: null }), true, true);
  assert.equal(run.scroll.style.minHeight, '120px');
  run.view.dispose();
  run.get('events-next').dispatchEvent(new Event('click'));
  run.document.dispatchEvent(new Event('input'));
  assert.equal(run.calls.length, 1);
  assert.equal(inputs, 1);
  assert.equal(run.eventBody.children.length, 0);
  assert.equal(run.get('events-status').textContent, '');
  assert.equal(run.get('events-panel').hidden, true);
  assert.equal(run.get('events-retry').hidden, true);
  assert.equal(run.scroll.style.minHeight, '');
  assert.equal(run.owner.state, null);
  for (const control of Object.values(run.owner.controls)) assert.equal(control.disabled, true);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
const failed = (errors = 2) => {
  const response = detailResponse('17');
  response.data.status = { code: 4, name: 'failed' };
  response.data.error_count = errors;
  response.data.event_counts = { ...response.data.event_counts, all: 3 + errors, errors };
  return response;
};
const errorRow = (id, changes = {}) => eventRow(id, { event_name: 'OnError', message_type: 120,
  source_name: 'Data Flow Task', subcomponent_name: 'OLE DB Destination',
  message: `Error ${id}: ${'x'.repeat(300)} TAIL-${id}`, ...changes });
function mounted(t, { metadata = eventMetadata(), hash = '', legacy = '/ops/execution/17', detail = failed(),
  events = params => eventPage([errorRow('1'), errorRow('2')], params), prepare = () => {} } = {}) {
  const dom = detailDOM(), calls = [];
  dom.window.location.hash = hash;
  if (legacy !== null) dom.get('legacy-detail-link').setAttribute('href', legacy);
  prepare(dom);
  const screen = mountDetail(dom.root, { metadata, executionId: '17', appBase: '/ops/app/', api: {
    async get(resource, { params = {} } = {}) {
      calls.push({ resource, params });
      return resource.endsWith('/events') ? events(params) : resource.endsWith('/executables') ? executablePage()
        : resource.endsWith('/children') ? childPage() : detail;
    } } });
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; screen.dispose(); } };
  t.after(dispose);
  return { ...dom, calls, dispose };
}

test('a failed section read with nothing shown states the error and request ID in the table', async t => {
  const dom = mounted(t, { hash: '#events', events: () => { throw new ApiError('http', { status: 500, requestId: '0123456789abcdef0123456789abcdef' }); } });
  await flush(); await flush();
  assert.match(dom.eventBody.textContent, /Request ID: 0123456789abcdef0123456789abcdef/);
  assert.equal('error' in dom.get('events-status').dataset, true);
  assert.match(dom.get('events-status').textContent, /Request ID: 0123456789abcdef0123456789abcdef/);
});

const click = node => { node.focus(); node.dispatchEvent(new Event('click')); };
// Deliberate geometry, not a browser/layout claim. A sticky toolbar's natural document top is 460 px.
function geometry(window, table, scroll, toolbar) {
  const header = { top: -150, bottom: -120 }, calls = [];
  window.scrollY = 700;
  window.scrollX = 13;
  scroll.clientWidth = 900;
  scroll.style.setProperty = (key, value) => { scroll.style[key] = value; };
  scroll.style.removeProperty = key => { delete scroll.style[key]; };
  toolbar.style.position = 'sticky';
  toolbar.getBoundingClientRect = () => {
    const natural = 460 - window.scrollY;
    const top = toolbar.style.position === 'static' ? natural : Math.max(0, natural);
    return { top, bottom: top + 40, height: 40, width: 800 };
  };
  table.querySelector('thead').getBoundingClientRect = () => ({ ...header, height: header.bottom - header.top });
  window.scrollTo = (x, y) => {
    const request = typeof x === 'object' ? x : { left: x, top: y };
    calls.push(request);
    window.scrollX = request.left;
    window.scrollY = request.top;
  };
  return { header, calls };
}
const emptyPage = () => ({ data: [], meta: { generated_at: wireTime } });
const readyState = changes => ({ open: true, query: { limit: 50 }, phase: 'ready',
  page: emptyPage(), pageNumber: 1, hasPrevious: true, hasNext: true, error: null, stale: false, notice: '', ...changes });

for (const resource of ['executables', 'children', 'events', 'parameters', 'overrides', 'history']) {
  test(`${resource}: sticky fit, explicit paging and Rows reveal only an obscured header after loading`, async t => {
    const dom = detailDOM(), table = dom.get(`${resource}-table`), scroll = dom.get(`${resource}-scroll`);
    const toolbar = dom.get(`${resource}-toolbar`), measured = geometry(dom.window, table, scroll, toolbar);
    const actions = Object.fromEntries(['toggle', 'retry', 'previous', 'next', 'latest', 'order'].map(key => [key, () => {}]));
    const view = mountSectionTable(dom.root, { metadata: timelineMetadata(), actions }, { resource, columns: 1, identity: 'id' },
      () => ({ loading: 'Loading…', notLoaded: 'Not loaded.', previousPage: 'Previous page shown.',
        emptyMessage: () => 'Empty.', pageInfo: () => 'Page loaded.' }));
    t.after(view.dispose);
    view.render(readyState(), false, true);
    assert.equal(measured.calls.length, 0, 'initial load leaves the window alone');
    assert.equal(toolbar.dataset.stickyToolbar, '');
    assert.equal(scroll.dataset.stickyTable, '');
    assert.equal(scroll.dataset.fits, '');
    assert.equal(scroll.style['--sd-list-toolbar-height'], '40px');
    scroll.clientWidth = 799.4;
    dom.window.dispatchEvent(new Event('resize'));
    assert.equal(scroll.dataset.fits, undefined, 'sideways scrolling remains available');
    scroll.clientWidth = 799.5;
    dom.window.dispatchEvent(new Event('resize'));
    assert.equal(scroll.dataset.fits, '', 'half-pixel fit tolerance matches Overview');

    const next = dom.get(`${resource}-next`);
    click(next);
    view.render(readyState({ page: null, phase: 'loading' }), true, true);
    assert.equal(measured.calls.length, 0, 'loading does not scroll');
    view.render(readyState({ pageNumber: 2 }), false, true);
    await Promise.resolve();
    assert.deepEqual(measured.calls, [{ left: 13, top: 460, behavior: 'instant' }]);
    assert.equal(dom.document.activeElement, next, 'pager focus stays put');
    assert.equal(toolbar.style.position, 'sticky');

    Object.assign(measured.header, { top: 40, bottom: 70 });
    click(dom.get(`${resource}-previous`));
    view.render(readyState(), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 1, 'a fully visible header does not scroll');
    Object.assign(measured.header, { top: 25, bottom: 55 });
    click(dom.get(`${resource}-latest`));
    view.render(readyState(), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 2, 'a header partly behind the sticky toolbar is revealed');

    const limit = dom.get(`${resource}-limit`);
    limit.focus(); limit.value = '25'; limit.dispatchEvent(new Event('change'));
    view.render(readyState({ query: { limit: 25 } }), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3);
    assert.equal(dom.document.activeElement, limit);
    view.render(readyState({ query: { limit: 25 } }), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3, 'automatic/manual refresh has no paging intent');
    limit.dispatchEvent(new Event('change'));
    view.render(readyState({ query: { limit: 25 } }), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3, 'the unchanged Rows value is not a page change');

    // Another query that arrives while a move loads (a filter, a scope, Back) drops that move's reveal.
    click(dom.get(`${resource}-next`));
    view.render(readyState({ query: { limit: 25 }, page: null, phase: 'loading' }), true, true);
    view.render(readyState({ query: { limit: 25, scope: 'other' } }), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3, "a new query does not take the page move's reveal");
    limit.value = '50'; limit.dispatchEvent(new Event('change'));
    view.render(readyState({ query: { limit: 50, scope: 'other' }, page: null, phase: 'loading' }), true, true);
    view.render(readyState({ query: { limit: 50 } }), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3, 'only the new page size itself counts as the move');
    // A section hidden while its move loads, busy or not, reveals nothing when it is shown again.
    click(dom.get(`${resource}-next`));
    view.render(readyState({ query: { limit: 50 }, open: false, page: null, phase: 'loading' }), true, true);
    view.render(readyState({ query: { limit: 50 }, pageNumber: 2 }), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3, 'a hidden move is cancelled');

    click(next);
    view.render(readyState({ phase: 'error', error: { message: 'Failed.' } }), false, true);
    view.render(readyState(), false, true);
    await Promise.resolve();
    assert.equal(measured.calls.length, 3, 'an error consumes paging intent; a later refresh cannot reveal it');
    view.dispose();
    assert.equal(scroll.dataset.stickyTable, undefined);
    assert.equal(toolbar.dataset.stickyToolbar, undefined);
    dom.window.dispatchEvent(new Event('resize'));
    assert.equal(scroll.dataset.fits, undefined, 'resize ownership ends on disposal');
  });
}

test('rejected busy paging keeps the current scroll position and focus', async t => {
  const dom = detailDOM(), table = dom.get('history-table'), scroll = dom.get('history-scroll');
  const measured = geometry(dom.window, table, scroll, dom.get('history-toolbar'));
  const actions = Object.fromEntries(['toggle', 'retry', 'previous', 'next', 'latest', 'order'].map(key => [key, () => {}]));
  const view = mountSectionTable(dom.root, { metadata: timelineMetadata(), actions },
    { resource: 'history', columns: 1, identity: 'id' }, () => ({ emptyMessage: () => 'Empty.', pageInfo: () => 'Page loaded.' }));
  t.after(view.dispose);
  view.render(readyState({ page: null, phase: 'loading' }), true, true);
  const next = dom.get('history-next');
  scroll.scrollLeft = 28;
  scroll.scrollTop = 16;
  next.focus();
  click(next);
  view.render(readyState(), false, true);
  await Promise.resolve();
  assert.equal(measured.calls.length, 0);
  assert.equal(scroll.scrollLeft, 28);
  assert.equal(scroll.scrollTop, 16);
  assert.equal(dom.document.activeElement, next);
});

test('order controls go off only for an unscoped table, not for a loaded one left idle by a failed read', t => {
  const dom = detailDOM();
  const actions = Object.fromEntries(['toggle', 'retry', 'previous', 'next', 'latest', 'order'].map(key => [key, () => {}]));
  const view = mountSectionTable(dom.root, { metadata: timelineMetadata(), actions }, { resource: 'history', columns: 7,
    identity: 'execution_id', sorts: [{ key: 'execution_id', label: 'Execution', header: true }] },
    () => ({ loading: 'Loading…', notLoaded: 'Not loaded.', previousPage: 'Previous page shown.',
      emptyMessage: () => 'Empty.', pageInfo: () => 'Page loaded.' }));
  t.after(view.dispose);
  const header = dom.get('history-header-execution_id'), limit = dom.get('history-limit');
  const query = { limit: 50, sort: 'execution_id', direction: 'desc' };
  view.render(readyState({ query, page: null, phase: 'idle', error: { code: 'timeout' } }), false, true);
  assert.deepEqual([header.disabled, limit.disabled, header.parentElement.getAttribute('aria-sort')], [false, false, 'descending']);
  view.render(readyState({ query, page: null, phase: 'idle', unscoped: true }), false, true);
  assert.deepEqual([header.disabled, limit.disabled, header.parentElement.getAttribute('aria-sort')], [true, true, null]);
  header.dispatchEvent(new Event('click'));
  assert.equal(header.parentElement.getAttribute('aria-sort'), null, 'a refused press does not mark the column again');
});

test('a page move drops its reveal when the view moves to another scope under an equal query', async t => {
  const dom = detailDOM(), table = dom.get('history-table'), scroll = dom.get('history-scroll');
  const measured = geometry(dom.window, table, scroll, dom.get('history-toolbar'));
  const actions = Object.fromEntries(['toggle', 'retry', 'previous', 'next', 'latest', 'order'].map(key => [key, () => {}]));
  const view = mountSectionTable(dom.root, { metadata: timelineMetadata(), actions }, { resource: 'history', columns: 1,
    identity: 'id', holdWidths: execution => execution && [execution.package_name] },
    () => ({ loading: 'Loading…', notLoaded: 'Not loaded.', previousPage: 'Previous page shown.',
      emptyMessage: () => 'Empty.', pageInfo: () => 'Page loaded.' }));
  t.after(view.dispose);
  view.render(readyState(), false, true, { package_name: 'A.dtsx' });
  click(dom.get('history-next'));
  view.render(readyState({ page: null, phase: 'loading' }), true, true, { package_name: 'A.dtsx' });
  view.render(readyState(), false, true, { package_name: 'B.dtsx' });
  await Promise.resolve();
  assert.equal(measured.calls.length, 0, "the other package's page one is not the move's page");
  click(dom.get('history-next'));
  view.render(readyState({ page: null, phase: 'loading' }), true, true, { package_name: 'B.dtsx' });
  view.render(readyState({ pageNumber: 2 }), false, true, { package_name: 'B.dtsx' });
  await Promise.resolve();
  assert.equal(measured.calls.length, 1, 'a move within the scope is still revealed');
});
