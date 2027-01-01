import assert from 'node:assert/strict';
import test from 'node:test';
import { expectStyle, loadStylesheet } from './css-rules.js';
import { mountOverview } from '../src/render-overview.js';
import { defaultSelection, validateSelection } from '../src/selection.js';
import { overviewDOM } from './overview-dom.js';
import { overviewPage, timelineMetadata, timelinePage, timelineSummary } from './timeline-fixture.js';
import { mountTableViewport, onView } from '../src/table-viewport.js';
import { wireTime } from './fixtures.js';
import { geometry } from './table-geometry.js';

const metadata = timelineMetadata();
const selection = () => validateSelection(defaultSelection(metadata), metadata);
function screen(t, { list = () => overviewPage(), summary = () => timelineSummary(), timeline = () => timelinePage() } = {}) {
  const dom = overviewDOM(), selected = [], calls = [];
  const view = mountOverview(dom.root, { metadata, appBase: '/ops/app/', onSelect: changes => selected.push(changes),
    api: { async get(resource, options) {
      calls.push(resource);
      return resource === 'executions' ? list(options) : resource === 'metrics/summary' ? summary(options) : timeline(options);
    } } });
  t.after(view.dispose);
  return { ...dom, view, selected, calls };
}

test('header stickiness and clipping depend on a measured fit, never on width alone', async t => {
  const dom = screen(t);
  dom.scroll.clientWidth = 900; dom.scroll.style.setProperty = (key, value) => { dom.scroll.style[key] = value; };
  await dom.view.apply(selection());
  assert.equal(dom.scroll.dataset.fits, '', 'an 800 px table fits a 900 px region');
  dom.scroll.clientWidth = 700;
  await dom.view.refresh();
  assert.equal(dom.scroll.dataset.fits, undefined, 'a wider table keeps its horizontal scroll');
  assert.equal(dom.scroll.style['--sd-hidden-width'], '100px', 'a message without rows leaves that much free');
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, '[data-sticky-table][data-fits]', 'overflow-x', 'clip', { width: 1400 });
  // The message is as wide as the part on view and stays there while the table scrolls sideways.
  const message = '[data-sticky-table] td.empty-state > div';
  await expectStyle(assert, sheet, message, 'max-width', 'calc(100% - var(--sd-hidden-width, 0px))');
  await expectStyle(assert, sheet, message, 'position', 'sticky');
  await expectStyle(assert, sheet, message, 'inset-inline-start', '0.6rem');
  await expectStyle(assert, sheet, '[data-sticky-table] td.empty-state', 'white-space', 'normal');
  for (const width of [420, 600, 1400]) {
    assert.equal(await sheet.get('[data-sticky-table]', 'overflow-x', { width }), undefined, 'no width-only clip');
  }
  // Every horizontal clip in the sheet (overflow-x, or the first value of the overflow shorthand), at any width or
  // condition, depends on a measured fit: its selector requires [data-fits] outside any :not().
  const clips = [...sheet.setting('overflow-x', value => value.startsWith('clip')),
    ...sheet.setting('overflow', value => value.startsWith('clip'))];
  assert.ok(clips.length);
  const positive = selector => { let text = selector, before; do { before = text; text = text.replace(/:not\([^()]*\)/g, ''); } while (text !== before); return text; };
  // Each :is() branch on its own must still require the fit.
  for (const { selector, branches } of clips) {
    for (const branch of branches) assert.match(positive(branch), /\[data-fits\]/, `${selector} → ${branch}`);
  }
  // The scroll region scrolls sideways at every width and never on the vertical axis, so a sticky header row
  // keeps the page as its scroll container; a fitted table clips sideways instead.
  for (const width of [420, 900, 1400]) {
    await expectStyle(assert, sheet, '.table-scroll', 'overflow-x', 'auto', { width });
    for (const selector of ['.table-scroll', '[data-sticky-table]', '[data-sticky-table][data-fits]']) {
      assert.equal(await sheet.get(selector, 'overflow-y', { width }), undefined, `${selector} ${width} px`);
    }
  }
  // A fitted table's header row sticks below the toolbar on wider screens.
  await expectStyle(assert, sheet, '[data-sticky-table][data-fits] thead th', 'position', 'sticky', { width: 1400 });
});

// A 370 px region over an 800 px table whose last column is pinned at the region's right edge. The link starts at
// 600 px in the table; both rectangles follow the scroll offset as in a browser.
function pinnedTable({ sticky = true, link = {}, cell = {} } = {}) {
  const window = Object.assign(new EventTarget(), { getComputedStyle: node => ({ position: node.position ?? 'static' }) });
  const document = { defaultView: window, activeElement: null }, style = {};
  const scroll = { clientWidth: 370, scrollLeft: 0, dataset: {}, style: { setProperty(key, value) { style[key] = value; },
    removeProperty(key) { delete style[key]; } } };
  const last = { width: 91, position: sticky ? 'sticky' : 'static',
    getBoundingClientRect() { return { left: 370 - this.width, right: 370, width: this.width }; } };
  const control = { left: 600, width: 8, closest: () => ({ nextElementSibling: {}, ...cell }), ...link,
    getBoundingClientRect() { return { left: this.left - scroll.scrollLeft, right: this.left + this.width - scroll.scrollLeft }; } };
  const table = { ownerDocument: document, tHead: { rows: [{ cells: [{}, last] }] }, contains: node => node === control, querySelector: () => null,
    getBoundingClientRect: () => ({ width: 800 }) };
  document.activeElement = control;
  const viewport = mountTableViewport(table, scroll, null);
  return { window, document, scroll, style, last, viewport, update: () => viewport.update(null, { busy: false }) };
}

test('a pinned last column sets the scroll padding from its width and never stays over the focused control', () => {
  const view = pinnedTable();
  view.scroll.scrollLeft = 400;
  view.update();
  assert.equal(view.style['--sd-pinned-width'], '99px', 'the width and room for the outline');
  assert.equal(view.scroll.scrollLeft, 400, 'a control in the clear keeps the position');
  // The next refresh widens the column over the control at 200-208 px.
  view.last.width = 171;
  view.update();
  assert.equal(view.style['--sd-pinned-width'], '179px');
  assert.equal(view.scroll.scrollLeft, 417, 'it scrolls by what is covered');
  view.update();
  assert.equal(view.scroll.scrollLeft, 417);
  // Scrolled out of the region by the user, the control is not brought back.
  view.scroll.scrollLeft = 200;
  view.update();
  assert.equal(view.scroll.scrollLeft, 200);
  // Without the focus in the table nothing moves; a resize measures again.
  view.scroll.scrollLeft = 390;
  view.document.activeElement = null;
  view.last.width = 145;
  view.window.dispatchEvent(new Event('resize'));
  assert.equal(view.style['--sd-pinned-width'], '153px');
  assert.equal(view.scroll.scrollLeft, 390);
  view.viewport.dispose();
  assert.equal(view.style['--sd-pinned-width'], undefined);
});

test('a control is on view below what sticks above the rows, inside the window and the part of the table scrolled to', () => {
  const box = (top, left = 100) => ({ top, bottom: top + 18, left, width: 80 }), node = rect => ({ getBoundingClientRect: () => rect });
  const shown = (at, { toolbar = { bottom: -400 }, header = { bottom: -360 } } = {}) => onView(
    { ...node(at), ownerDocument: { defaultView: { innerHeight: 900 } } },
    { ...node({ left: 20, width: 700 }), querySelectorAll: selector => selector === 'thead th' ? [node({ bottom: 0 }), node(header)] : [], parentElement: { querySelector: () => node(toolbar) } });
  for (const [at, expected] of [[box(400), true], [box(-17), true], [box(-18), false], [box(899), true], [box(900), false],
    [box(400, 720), false], [box(400, -61), false], [box(400, -59), true]]) assert.equal(shown(at), expected, JSON.stringify(at));
  const stuck = { toolbar: { bottom: 48 }, header: { bottom: 80 } };
  assert.deepEqual([shown(box(25), stuck), shown(box(62), stuck), shown(box(63), stuck)], [false, false, true]);
  // A table that scrolls sideways keeps its header with the rows; only the toolbar sticks.
  assert.deepEqual([shown(box(30), { ...stuck, header: { bottom: -300 } }), shown(box(31), { ...stuck, header: { bottom: -300 } })], [false, true]);
  assert.equal(onView({ ...node(box(5)), ownerDocument: { defaultView: { innerHeight: 900 } } }, node({ left: 20, width: 700 })), true, 'no toolbar');
});

test('a table that fits, an unpinned column and a control in the pinned column need no room', () => {
  const plain = pinnedTable({ sticky: false });
  plain.scroll.scrollLeft = 330;
  plain.update();
  assert.equal(plain.style['--sd-pinned-width'], undefined);
  assert.equal(plain.scroll.scrollLeft, 330);
  const fitting = pinnedTable();
  fitting.update();
  assert.ok(fitting.style['--sd-pinned-width']);
  fitting.scroll.clientWidth = 900;
  fitting.update();
  assert.equal(fitting.style['--sd-pinned-width'], undefined, 'removed once the table fits');
  const own = pinnedTable({ cell: { nextElementSibling: null } });
  own.scroll.scrollLeft = 330;
  own.update();
  assert.equal(own.scroll.scrollLeft, 330);
});

const page = () => ({ data: [], meta: { generated_at: wireTime } });

test('viewport: a header below the viewport is revealed, and non-sticky headers visible at zero stay put', async () => {
  const dom = overviewDOM(), table = dom.root.querySelector('[data-execution-table]');
  const toolbar = dom.root.querySelector('[data-executions-toolbar]');
  const measured = geometry(dom.window, table, dom.scroll, toolbar);
  const viewport = mountTableViewport(table, dom.scroll, toolbar);
  toolbar.style.position = 'static';
  Object.assign(measured.header, { top: 0, bottom: 30 });
  viewport.update(page(), { busy: false });
  viewport.pageChange(); viewport.update(page(), { busy: false });
  await Promise.resolve();
  assert.equal(measured.calls.length, 0);
  Object.assign(measured.header, { top: 880, bottom: 910 });
  viewport.pageChange(); viewport.update(page(), { busy: false });
  await Promise.resolve();
  assert.deepEqual(measured.calls, [{ left: 13, top: 460, behavior: 'instant' }]);
  assert.equal(toolbar.style.position, 'static');
  viewport.dispose();
});

test('a deferred reveal is cancelled by a subsequent load, restore, selection or disposal', async () => {
  for (const cancel of ['load', 'restore', 'selection', 'dispose']) {
    const dom = overviewDOM(), table = dom.root.querySelector('[data-execution-table]');
    const toolbar = dom.root.querySelector('[data-executions-toolbar]');
    const measured = geometry(dom.window, table, dom.scroll, toolbar);
    const viewport = mountTableViewport(table, dom.scroll, toolbar);
    viewport.update(page(), { busy: false });
    viewport.pageChange(); viewport.update(page(), { busy: false });
    if (cancel === 'load') viewport.update(null, { busy: true });
    if (cancel === 'restore') viewport.update(page(), { busy: false, reveal: false });
    if (cancel === 'selection') viewport.cancelPageChange();
    if (cancel === 'dispose') viewport.dispose();
    await Promise.resolve();
    assert.equal(measured.calls.length, 0, cancel);
    viewport.dispose();
  }
});
