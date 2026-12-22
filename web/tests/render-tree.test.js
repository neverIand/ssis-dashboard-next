import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { mountDetail } from '../src/render-detail.js';
import { mountTreeTab } from '../src/tree-tab.js';
import * as view from '../src/render-tree.js';
import { activeListeners, deferred, metadata, wireTime } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';
import { child, childPage } from './child-fixture.js';

// The import of the view and the reads after it take several turns of the loop.
const settle = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const success = { code: 0, name: 'success' }, failure = { code: 1, name: 'failure' };
const row = (id, path, changes = {}) => executable(id, { name: path?.split('\\').at(-1) ?? 'Task', execution_path: path,
  ended_at: wireTime, duration_seconds: 0, result: success, ...changes });
const loop = [row('1', '\\Package\\Prepare'), row('2', '\\Package\\Loop[1]\\Load'), row('3', '\\Package\\Loop[2]\\Load', { result: failure }),
  row('4', '\\Package\\Loop[3]\\Load')];
const settings = () => ({ ...metadata(), executable_results: [success, failure] });
const treePage = (rows, meta = {}) => executablePage(rows, { sort: 'statistics_id', limit: 200, ...meta });

// The rows on view in document order: box by box, each before the boxes it calls.
const treeRows = ({ treeDiagram }) => {
  const rows = [], add = node => { for (const child of node.children) if (child.dataset.treeRow === '') rows.push(child); else add(child); };
  add(treeDiagram);
  return rows;
};

async function mount(t, get = async () => treePage(loop), { base = () => detailResponse('17'), hash = '#tree', starts = [], coverage = {} } = {}) {
  const dom = detailDOM(), calls = [], observers = [];
  let served = null;
  dom.window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(node) { observers.push([node, this.callback]); }
    disconnect() {}
  };
  dom.window.location.hash = hash;
  const screen = mountDetail(dom.root, { metadata: settings(), executionId: '17', appBase: '/ops/app/',
    api: { async get(resource, options) {
      calls.push({ resource, ...options });
      return resource.endsWith('/executables') && options.params.sort === 'statistics_id' ? served ?? get(options.params)
        : resource.endsWith('/executables') ? executablePage([])
          : resource.endsWith('/children') ? childPage(typeof starts === 'function' ? await starts() : starts, { ...options.params, ...coverage })
            : base();
    } } });
  t.after(() => screen.dispose());
  await settle();
  const rows = () => treeRows(dom), name = node => node.children[1].textContent;
  return { dom, screen, calls, rows, name, resize() { for (const [node, draw] of observers) if (node === dom.get('tree-scroll')) draw(); }, serve(list) { served = treePage(list); }, names: () => rows().map(name),
    find: label => rows().find(node => name(node) === label),
    detail: label => rows().find(node => name(node) === label).children[4].textContent,
    figures: label => rows().find(node => name(node) === label).children.slice(2, 4).map(node => node.hidden ? null : node.textContent),
    refresh: async () => { dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle(); },
    key(value, extra = {}) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), extra);
      Object.defineProperty(event, 'key', { value });
      dom.document.activeElement.dispatchEvent(event);
      return event.defaultPrevented;
    } };
}

test('the tab reads one page by statistics ID and shows recorded rows, loops collapsed with their counts', async t => {
  const run = await mount(t);
  assert.deepEqual(run.calls.map(call => call.resource), ['executions/17', 'executions/17/executables']);
  const read = run.calls[1]; assert.equal(read.params.cursor, undefined);
  assert.deepEqual([read.params.sort, read.params.direction, read.params.limit], ['statistics_id', 'asc', 200]);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
  assert.equal(run.detail('Loop'), '3 observed iterations · 1 with recorded failures · No observation loaded');
  assert.deepEqual(run.figures('Prepare'), ['0 ms', 'Success']);
  assert.equal(run.dom.get('tree-status').textContent, '4 observations');
});

test('an ancestor without its own row says so and shows no time, result or running state, in a running execution too', async t => {
  const run = await mount(t, undefined, { base: () => runningDetailResponse('17') });
  for (const label of ['Package', 'Loop']) {
    assert.deepEqual(run.figures(label), [null, null], label);
    assert.match(run.detail(label), /No observation loaded$/);
  }
  run.dom.get('tree-failed').dispatchEvent(new Event('click'));
  assert.deepEqual(run.figures('Iteration 2'), [null, null]);
  assert.equal(run.detail('Iteration 2'), 'Failure recorded');
});

test('partial data is stated above the tree, apart from the status line, and beside each loop count', async t => {
  const dom = detailDOM(), tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: async () => view });
  t.after(tab.dispose);
  const state = { open: true, phase: 'ready', page: treePage(loop, { has_more: true }), error: null, notice: '' };
  tab.render(state, false, detailResponse('17').data); await settle();
  assert.equal(dom.get('tree-partial').hidden, false);
  assert.equal(dom.get('tree-partial').textContent, 'Partial data: 4 observations loaded in statistics-ID order; more were found during this read.');
  assert.match(dom.treeDiagram.textContent, /3 observed iterations · 1 with recorded failures · partial data/);
  tab.render({ ...state, page: treePage(loop) }, false, detailResponse('17').data);
  assert.deepEqual([dom.get('tree-partial').hidden, dom.get('tree-partial').textContent], [true, '']);
});

test('a recorded row without a result never says Running, even while the execution runs', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package', { package_path: '\\Package', ended_at: null, duration_seconds: null,
    result: null })]),
    { base: () => runningDetailResponse('17') });
  assert.deepEqual(run.figures('Main.dtsx'), ['—', '—No result recorded']);
});

test('Failed iterations only opens the way to each failure and keeps the other steps; both views keep their own choices', async t => {
  const run = await mount(t), button = run.dom.get('tree-failed');
  assert.equal(button.hidden, false);
  run.find('Loop').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2', 'Iteration 3']);
  button.dispatchEvent(new Event('click'));
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 2', 'Load']);
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2', 'Iteration 3']);
});

test('without a failed iteration the filter says none was recorded; without a loop it is absent', async t => {
  let rows = [loop[1]];
  const run = await mount(t, async () => treePage(rows));
  run.dom.get('tree-failed').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Loop']);
  assert.equal(run.detail('Loop'), '1 observed iteration · 0 with recorded failures · No observation loaded');
  assert.equal(run.find('Loop').getAttribute('aria-expanded'), null);
  rows = [loop[0]]; await run.refresh();
  assert.equal(run.dom.get('tree-failed').hidden, true);
});

test('keys move between rows, open and close them, and keep one focus stop', async t => {
  const run = await mount(t), focused = () => run.name(run.dom.document.activeElement);
  const stops = () => run.rows().filter(node => node.getAttribute('tabindex') === '0');
  assert.deepEqual(stops().map(run.name), ['Package']);
  run.rows()[0].focus(); run.rows()[0].dispatchEvent(new Event('focus'));
  assert.equal(run.key('ArrowDown'), true); assert.equal(focused(), 'Prepare');
  run.key('ArrowRight'); assert.equal(focused(), 'Prepare', 'a leaf has nothing to open');
  run.key('End'); assert.equal(focused(), 'Loop');
  run.key('ArrowRight'); assert.equal(run.rows().length, 6); assert.equal(focused(), 'Loop');
  run.key('ArrowRight'); assert.equal(focused(), 'Iteration 1');
  run.key('ArrowLeft'); assert.equal(focused(), 'Loop');
  run.key('Enter'); assert.equal(run.rows().length, 3);
  run.key(' '); assert.equal(run.rows().length, 6);
  run.key('PageDown'); assert.equal(focused(), 'Iteration 3');
  run.key('ArrowDown'); assert.equal(focused(), 'Iteration 3');
  run.key('PageUp'); assert.equal(focused(), 'Package');
  run.key('End', { ctrlKey: true }); assert.equal(focused(), 'Iteration 3');
  run.key('Home'); assert.equal(focused(), 'Package');
  assert.deepEqual(stops(), [run.dom.document.activeElement]);
  assert.equal(run.key('ArrowDown', { altKey: true }), false);
  assert.equal(run.key('Tab'), false);
});

test('Page keys move ten rows; focusing any row makes it the entry point', async t => {
  const run = await mount(t, async () => treePage(Array.from({ length: 25 }, (_, n) => row(String(n + 1), `\\Package\\T${n + 1}`))));
  run.rows()[0].focus(); run.rows()[0].dispatchEvent(new Event('focus'));
  const press = key => { run.key(key); run.dom.document.activeElement.dispatchEvent(new Event('focus')); return run.name(run.dom.document.activeElement); };
  assert.equal(press('PageDown'), 'T10'); assert.equal(press('PageDown'), 'T20'); assert.equal(press('PageDown'), 'T25');
  assert.equal(press('PageUp'), 'T15');
  run.find('T3').focus(); run.find('T3').dispatchEvent(new Event('focus'));
  assert.deepEqual(run.rows().filter(node => node.getAttribute('tabindex') === '0').map(run.name), ['T3']);
});

test('focus is not lost when the tab, Retry or the filter button goes', async t => {
  let rows = loop, fail = false;
  const run = await mount(t, async () => { if (fail) throw new ApiError('http', { status: 503 }); return treePage(rows); });
  const { dom } = run, active = () => dom.document.activeElement;
  dom.get('tree-failed').focus(); rows = [loop[0]]; await run.refresh();
  assert.equal(active(), dom.get('tree-toggle'), 'the filter button');
  fail = true; await run.refresh(); dom.get('tree-retry').focus(); fail = false;
  dom.get('tree-retry').dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([dom.get('tree-retry').hidden, active()], [true, dom.get('tree-toggle')], 'Retry');
  run.rows()[0].focus(); dom.window.location.hash = '#children'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  assert.equal(active(), dom.get('children-toggle'), 'the tab');
  dom.window.location.hash = '#tree'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  dom.get('tree-panel').parentElement.focus(); dom.window.location.hash = '#children'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  assert.equal(active(), dom.get('children-toggle'), 'the tab panel itself');
});

test('the entry point survives a closed tab: the row, else its nearest ancestor still there', async t => {
  let rows = loop;
  const run = await mount(t, async () => treePage(rows)), go = async tab => {
    run.dom.window.location.hash = `#${tab}`; run.dom.window.dispatchEvent(new Event('hashchange')); await settle();
  };
  run.find('Loop').dispatchEvent(new Event('click')); run.find('Iteration 3').focus();
  run.find('Iteration 3').dispatchEvent(new Event('focus'));
  await go('children'); rows = loop.slice(0, 3); await go('tree');
  assert.deepEqual(run.rows().filter(node => node.getAttribute('tabindex') === '0').map(run.name), ['Loop']);
  assert.equal(run.rows().length, 5, 'the loop is still open');
});

test('served markup without a node of the tab stops the page at once', t => {
  for (const key of ['partial', 'diagram', 'scroll', 'failed']) {
    const dom = detailDOM(), find = dom.root.querySelector;
    dom.root.querySelector = selector => selector === `[data-tree-${key}]` ? null : find(selector);
    assert.throws(() => mountTreeTab(dom.root, { metadata: settings(), actions: {} }), key);
  }
});

test('a read that finds no rows forgets the choices', async t => {
  let rows = loop;
  const run = await mount(t, async () => treePage(rows));
  run.dom.get('tree-failed').dispatchEvent(new Event('click'));
  rows = []; await run.refresh(); rows = loop; await run.refresh();
  assert.deepEqual([run.rows().length, run.dom.get('tree-failed').getAttribute('aria-pressed')], [3, 'false']);
});

test('another execution starts without the choices of the last one', async t => {
  const dom = detailDOM(), tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: async () => view });
  t.after(tab.dispose);
  const state = { open: true, phase: 'ready', page: treePage(loop), error: null, notice: '' };
  tab.render(state, false, detailResponse('17').data); await settle();
  dom.get('tree-failed').dispatchEvent(new Event('click')); assert.equal(treeRows(dom).length, 5);
  tab.render({ ...state, page: treePage(loop) }, false, detailResponse('18').data);
  assert.deepEqual([treeRows(dom).length, dom.get('tree-failed').getAttribute('aria-pressed')], [3, 'false']);
});

test('the view shows the newest state published while it loads, and nothing for a tab left meanwhile', async t => {
  const dom = detailDOM(), late = deferred(), tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: () => late.promise });
  t.after(tab.dispose);
  const state = { open: true, phase: 'ready', page: treePage(loop), error: null, notice: '' };
  tab.render(state, false, detailResponse('17').data);
  tab.render({ ...state, page: treePage([row('9', '\\Other')]) }, false, detailResponse('18').data);
  tab.render({ ...state, open: false, page: null }, false, detailResponse('18').data);
  late.resolve(view); await settle();
  assert.equal(dom.get('tree-panel').hidden, true); assert.equal(dom.treeDiagram.textContent, '');
  tab.render({ ...state, page: treePage([row('9', '\\Other')]) }, false, detailResponse('18').data);
  assert.match(dom.treeDiagram.textContent, /^Other/);
});

test('a refresh keeps rows, choices and focus; focus from a row that is gone goes to its nearest ancestor on view', async t => {
  let rows = loop;
  const run = await mount(t, async () => treePage(rows));
  run.find('Loop').dispatchEvent(new Event('click'));
  run.find('Iteration 3').dispatchEvent(new Event('click'));
  const load = run.rows().at(-1), prepare = run.find('Prepare');
  load.focus(); load.dispatchEvent(new Event('focus'));
  rows = [...loop.slice(0, 3), row('9', '\\Package\\Loop')]; await run.refresh();
  assert.equal(run.find('Prepare'), prepare);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2']);
  assert.equal(run.name(run.dom.document.activeElement), 'Loop');
  assert.equal(run.figures('Loop')[1], 'Success', 'the later row fills the same place');
  run.dom.get('overview-link').focus(); rows = loop; await run.refresh();
  assert.equal(run.dom.document.activeElement, run.dom.get('overview-link'));
  assert.ok(run.names().includes('Load'), 'an iteration that comes back is still open');
});

test('several rows of one path and rows without a usable path are listed with their IDs', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package\\T'), row('2', '\\Package\\T', { result: failure }), row('3', null), row('4', 'broken')]));
  assert.equal(run.detail('T'), '2 observations');
  assert.deepEqual(run.figures('T'), [null, null]);
  assert.equal(run.detail('Unplaced observations'), '2 observations without a usable execution path');
  run.find('Unplaced observations').dispatchEvent(new Event('click'));
  assert.deepEqual(run.rows().slice(-2).map(node => node.children[4].textContent),
    ['Statistics ID 3 · no execution path', 'Statistics ID 4 · path broken']);
});

test('a package goes by its file and has an icon, which no step and no other box has', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package', { package_path: '\\Package' }),
    row('2', '\\Package\\Run\\Child', { package_path: '\\Package', package_name: 'Child.dtsx' }), row('3', null)]));
  const icons = () => run.rows().filter(node => node.children[5]).map(run.name);
  assert.deepEqual(run.names(), ['Main.dtsx', 'Run', 'Child.dtsx', 'Unplaced observations']);
  assert.deepEqual([icons(), run.detail('Main.dtsx')], [['Main.dtsx', 'Child.dtsx'], '']);
  assert.equal(run.find('Main.dtsx').children[5].getAttribute('aria-hidden'), 'true');
  // Rows that name two files: the name in the path, and both files beside it. A step that is no package any more loses its icon.
  run.serve([row('2', '\\Package\\Run\\Child', childOf('A')), row('3', '\\Package\\Run\\Child\\Work', { package_path: '\\Package\\Work', package_name: 'B.dtsx' })]);
  await run.refresh();
  assert.deepEqual([run.names().slice(0, 3), run.detail('Child')], [['Package', 'Run', 'Child'], 'A.dtsx · B.dtsx · 1 observation']);
  run.serve([row('2', '\\Package\\Run\\Child')]); await run.refresh();
  assert.deepEqual([run.names(), icons()], [['Package', 'Run', 'Child'], ['Package']]);
});

const childOf = name => ({ package_path: '\\Package', package_name: `${name}.dtsx` });
const boxesOf = ({ treeDiagram }) => {
  const list = [], add = node => { for (const item of node.children) { if (item.getAttribute('role') === 'tree') list.push(item); add(item); } };
  add(treeDiagram);
  return list;
};
const linesOf = dom => dom.treeDiagram.children[0].children;

test('called packages are boxes joined to their caller, by a line and for assistive technology', async t => {
  let rows = [row('1', '\\Main\\Run A\\A', childOf('A')), row('2', '\\Main\\Run B\\B', { ...childOf('B'), result: failure }), row('3', '\\Main')];
  const run = await mount(t, async () => treePage(rows)), { dom } = run, boxes = () => boxesOf(dom), active = () => dom.document.activeElement;
  assert.deepEqual(boxes().map(box => box.getAttribute('aria-label')), ['Package Main', 'Package A.dtsx, called by Run A', 'Package B.dtsx, called by Run B']);
  assert.deepEqual(['Run A', 'Run B', 'A.dtsx'].map(label => run.find(label).getAttribute('aria-controls')), [boxes()[1].id, boxes()[2].id, null]);
  assert.equal(new Set(boxes().map(box => box.id)).size, 3);
  assert.deepEqual([linesOf(dom).map(line => String(line.dataset.result)), dom.treeDiagram.children[0].getAttribute('aria-hidden')], [['0', '1'], 'true']);
  const press = key => { run.key(key); active().dispatchEvent(new Event('focus')); return run.name(active()); };
  run.find('Run A').focus(); run.find('Run A').dispatchEvent(new Event('focus'));
  assert.equal(press('ArrowRight'), 'A.dtsx');
  assert.equal(press('ArrowDown'), 'B.dtsx', 'on to the next box');
  assert.equal(press('ArrowLeft'), 'Run B');
  press('ArrowLeft'); assert.deepEqual([boxes().length, linesOf(dom).length], [2, 1], 'closing a caller takes its box and line');
  rows = [rows[2]]; await run.refresh();
  assert.deepEqual([boxes().length, linesOf(dom).length], [1, 0]);
});

test('the callers in a loop are told apart, and Right follows the call past the rows of its own', async t => {
  const run = await mount(t, async () => treePage([1, 2].flatMap(n => [row(`${n}1`, `\\Main\\L[${n}]\\Run`), row(`${n}2`, `\\Main\\L[${n}]\\Run`),
    row(`${n}3`, `\\Main\\L[${n}]\\Run\\A`, childOf('A'))])));
  for (const label of ['L', 'Iteration 1', 'Iteration 2']) run.find(label).dispatchEvent(new Event('click'));
  assert.deepEqual(boxesOf(run.dom).map(box => box.getAttribute('aria-label')).slice(1),
    ['Package A.dtsx, called by L, Iteration 1, Run', 'Package A.dtsx, called by L, Iteration 2, Run']);
  run.find('Run').focus(); run.key('ArrowRight');
  assert.equal(run.name(run.dom.document.activeElement), 'A.dtsx');
  run.serve([1, 2].map(n => row(String(n), `\\Main\\L[${n}]\\Run\\A\\Inner\\B`, childOf('B')))
    .concat([1, 2].map(n => row(`${n}0`, `\\Main\\L[${n}]\\Run\\A`, childOf('A')))));
  await run.refresh();
  assert.deepEqual(boxesOf(run.dom).map(box => box.getAttribute('aria-label')).filter(label => label.startsWith('Package B')),
    [1, 2].map(n => `Package B.dtsx, called by L, Iteration ${n}, Run, A.dtsx, Inner`), 'the outer iteration too');
});

test('a row recorded in another package than its box says so', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Main', childOf('Main')),
    row('2', '\\Main\\Run', { package_path: null, package_name: 'A.dtsx' }), row('3', '\\Main\\Own', { package_path: '\\Package\\Own', package_name: 'Main.dtsx' })]));
  assert.deepEqual(['Run', 'Own'].map(run.detail), ['recorded in A.dtsx', '']);
});

test('a row without a package, or whose paths do not place it in the package of its box, says so even when the file is the same', async t => {
  const main = changes => ({ package_name: 'Main.dtsx', ...changes });
  const run = await mount(t, async () => treePage([row('1', '\\Main', childOf('Main')), row('2', '\\Main\\Nameless', { package_path: null, package_name: null }),
    row('3', '\\Main\\Pathless', main({ package_path: null })), row('4', '\\Main\\Own', main({ package_path: '\\Package\\Own' })),
    // Main calls itself, but the first row denies the start.
    row('5', '\\Main\\Self', main({ package_path: '\\Package\\Self' })), row('6', '\\Main\\Self\\Inner', main({ package_path: '\\Package\\Inner' })),
    // And the other way round: a step denies the start of its parent.
    row('7', '\\Main\\Twice', childOf('Main')), row('8', '\\Main\\Twice\\Step', main({ package_path: '\\Package\\Twice\\Step' }))]));
  assert.equal(boxesOf(run.dom).length, 1);
  assert.deepEqual(['Main.dtsx', 'Nameless', 'Own', 'Step'].map(run.detail), ['', 'Package not recorded', '', '']);
  for (const label of ['Pathless', 'Self', 'Inner', 'Twice']) assert.equal(run.detail(label), 'Package start uncertain', label);
});

test('packages of one file are told apart by their names in the path, for themselves and as callers', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Main', childOf('Main')), ...['AliasA', 'AliasC', 'A'].flatMap((name, n) => [
    row(`${n * 2 + 2}`, `\\Main\\Run\\${name}`, childOf('A')), row(`${n * 2 + 3}`, `\\Main\\Run\\${name}\\Call\\B`, childOf('B'))])]));
  const labels = () => boxesOf(run.dom).map(box => box.getAttribute('aria-label'));
  assert.deepEqual(labels(), ['Package Main.dtsx', ...['A.dtsx (AliasA)', 'A.dtsx (AliasC)', 'A.dtsx'].flatMap(name =>
    [`Package ${name}, called by Run`, `Package B.dtsx, called by Run, ${name}, Call`])]);
  run.serve(['One', 'Two'].map((name, n) => row(`${n + 1}`, `\\${name}\\Run\\B`, childOf('B')))); await run.refresh();
  assert.deepEqual(labels(), ['Package One', 'Package B.dtsx, called by One, Run', 'Package Two', 'Package B.dtsx, called by Two, Run']);
  run.serve([row('1', '\\One', childOf('Main')), row('2', '\\One\\Run\\B', childOf('B')),
    row('3', '\\One\\C', childOf('C')), row('4', null)]); await run.refresh();
  assert.deepEqual(labels(), ['Package Main.dtsx (One)', 'Package C.dtsx, called by Main.dtsx (One)', 'Package B.dtsx, called by Run',
    'Unplaced observations']);
});

test('several rows at one place each name another package than their box; a package never shows the result of another', async t => {
  const other = { package_path: null, package_name: 'A.dtsx', result: failure };
  const run = await mount(t, async () => treePage([row('1', '\\Main', childOf('Main')), row('2', '\\Main\\Run', other),
    row('3', '\\Main\\Run', { package_path: '\\Package\\Run' }), row('4', '\\Main\\Call\\B', other), row('5', '\\Main\\Call\\B\\Work',
      { package_path: '\\Package\\Work', package_name: 'B.dtsx' })]));
  const details = run.rows().map(node => node.children[4].textContent);
  assert.deepEqual(details.filter(text => text.startsWith('Statistics')),
    ['Statistics ID 2 · recorded in A.dtsx', 'Statistics ID 3', 'Statistics ID 4 · recorded in A.dtsx']);
  assert.deepEqual([run.detail('B.dtsx'), run.find('B.dtsx').children[3].hidden], ['1 observation', true]);
  assert.deepEqual([boxesOf(run.dom)[1].dataset.result, linesOf(run.dom)[0].dataset.result], ['', '']);
});

test('a step whose package start is in dispute says so', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Main\\Run\\C', { package_path: '\\Package\\Run\\C' }),
    row('2', '\\Main\\Run\\C\\Work', { package_path: '\\Package\\Work' })]));
  assert.equal(boxesOf(run.dom).length, 1);
  assert.equal(run.detail('C'), 'Package start uncertain');
});

test('the row with the focus shows its times and path below the diagram', async t => {
  const run = await mount(t), shown = () => run.dom.get('tree-current').textContent;
  assert.equal(shown(), '');
  run.find('Prepare').focus(); run.find('Prepare').dispatchEvent(new Event('focus'));
  assert.equal(shown(), 'Prepare · Started 17:00:00.123 · Ended 17:00:00.123 · \\Package\\Prepare');
  run.serve([row('2', '\\Package\\Prepare', {
    ended_at: '2026-10-17T16:00:01.1234567Z', duration_seconds: 1 })]); await run.refresh();
  assert.match(shown(), /Ended 17:00:01\.123/, 'a refresh updates it');
  run.dom.treeDiagram.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: run.find('Package') }));
  assert.notEqual(shown(), '');
  run.dom.treeDiagram.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: null }));
  assert.equal(shown(), '', 'without the focus there is no row to describe');
});

// A layout as the stylesheet makes it: boxes of 300 px with a border of 1 px, rows of 28.5 px, or 44 px with a detail
// line, 52 px between a box and those it calls, 18 px between two boxes; the margins are the ones the view sets.
function layOut(dom) {
  const margin = (node, side) => parseFloat(node.style[side]) || 0, rects = new Map(), scroll = dom.get('tree-scroll'), layout = { width: 300, reads: 0 };
  dom.window.getComputedStyle = () => ({ rowGap: '18px', columnGap: '52px' });
  const place = (branch, left, top) => {
    const [box, calls] = branch.children;
    let end = top + 1;
    for (const item of box.children) {
      const height = item.children[4].hidden ? 28.5 : 44;
      rects.set(item, { left: left + 1, top: end, width: layout.width - 2, height });
      end += height;
    }
    rects.set(box, { left, top, width: layout.width, height: end + 1 - top });
    let bottom = top;
    for (const [index, child] of (calls?.children ?? []).entries()) {
      bottom = place(child, left + layout.width + 52 + margin(calls, 'marginLeft'), bottom + (index ? 18 : 0) + margin(child, 'marginTop'));
    }
    return Math.max(end + 1, bottom);
  };
  const measure = () => {
    let top = -(scroll.scrollTop || 0); const left = -(scroll.scrollLeft || 0);
    rects.clear();
    rects.set(dom.treeDiagram, { left, top, width: 800, height: 600 });
    for (const branch of dom.treeDiagram.children[1]?.children ?? []) top = place(branch, left, top) + 18;
  };
  const rect = node => { measure(); return rects.get(node) ?? { left: 0, top: 0, width: 800, height: 600 }; };
  const proto = Object.getPrototypeOf(dom.treeDiagram), original = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () { if (this.dataset.treeRow === '') layout.reads += 1; return rect(this); };
  return Object.assign(layout, { rect, restore: () => { proto.getBoundingClientRect = original; } });
}
const inPackage = path => ({ package_path: `\\Package${path.slice(path.indexOf('\\', 1))}` });
const pathsOf = dom => linesOf(dom).map(line => line.getAttribute('d').match(/^M([\d.]+) ([\d.]+)H([\d.]+)V([\d.]+)H([\d.]+)$/)
  .slice(1).map(Number));
const middle = ({ top, height }) => top + Math.min(height / 2, 16);

test('lines run from a row to each box it calls, never upwards, and those of two rows do not cross or run together', async t => {
  // Calls between ordinary steps, several in a row, one package that calls others itself and one step with two packages.
  const steps = ['a', 'b', 'Run 1', 'c', 'd', 'Run 2', 'Run 3', 'Run 4', 'e', 'Run 5', ...Array.from({ length: 20 }, (_, n) => `Run ${n + 6}`)];
  const rows = steps.flatMap((name, n) => [row(String(n * 10 + 1), `\\Main\\${name}`), ...(name.startsWith('Run') ? [
    row(String(n * 10 + 2), `\\Main\\${name}\\C`, childOf('C')), row(String(n * 10 + 3), `\\Main\\${name}\\C\\Work`)] : []),
  ...(name === 'Run 2' ? [1, 2].map(m => row(String(n * 10 + 3 + m), `\\Main\\Run 2\\C\\Call ${m}\\D`, childOf('D'))) : []),
  ...(name === 'Run 4' ? [row(String(n * 10 + 6), '\\Main\\Run 4\\E', { ...childOf('E'), result: failure })] : [])]);
  const run = await mount(t, async () => treePage([])), { dom } = run, layout = layOut(dom);
  t.after(layout.restore);
  run.serve([...rows, row('999', null)]); await run.refresh();
  const boxes = boxesOf(dom), calls = run.rows().filter(node => node.getAttribute('aria-controls')), found = new Map();
  const paths = pathsOf(dom);
  for (const node of calls) for (const id of node.getAttribute('aria-controls').split(' ')) {
    const from = layout.rect(node), box = boxes.find(item => item.id === id), to = layout.rect(box), head = layout.rect(box.children[0]);
    assert.ok(middle(head) >= middle(from), `${run.name(node)}'s line does not run upwards`);
    const index = paths.findIndex(([x1, y1, , y2, x2]) => x1 === from.left + 299 && y1 === middle(from) && x2 === to.left && y2 === middle(head));
    assert.notEqual(index, -1, run.name(node));
    found.set(index, node);
  }
  assert.deepEqual([calls.length, found.size, paths.length], [27, 28, 28]);
  for (const [a, [left, y1, lane, y2, end]] of paths.entries()) {
    for (const [b, [x, y, other, last]] of paths.entries()) if (found.get(a) !== found.get(b)) {
      // The vertical part of b against both horizontal parts of a, then the two vertical parts.
      if (y < y1 && y1 < last) assert.ok(!(left < other && other < lane), `${a} crosses ${b}`);
      if (y < y2 && y2 < last) assert.ok(!(lane < other && other < end), `${a} crosses ${b}`);
      if (x === left && Math.max(y, y1) < Math.min(last, y2) + 8) assert.ok(Math.abs(lane - other) >= 7.99, `${a} runs along ${b}`);
    }
  }
  const two = linesOf(dom).filter((line, index) => run.name(found.get(index)) === 'Run 4');
  assert.deepEqual(two.map(line => line.dataset.result), ['', ''], 'the part two lines share has the colour of neither');
});

test('a line that starts just below the end of another gets a lane of its own', async t => {
  const run = await mount(t, async () => treePage([])), { dom } = run, layout = layOut(dom);
  t.after(layout.restore);
  // The detail lines of the first caller and of the step it calls put the third 6.75 px below the end of the second line.
  run.serve([row('1', '\\Main', childOf('Main')), row('2', '\\Main\\Run 1', { package_name: 'Other.dtsx' }), row('3', '\\Main\\Run 1\\C', childOf('C')),
    row('4', '\\Main\\Run 1\\C\\Work'), row('5', '\\Main\\Run 2\\C', childOf('C')),
    ...['Run 2', 'Step', 'Run 3'].map((name, n) => row(String(n + 6), `\\Main\\${name}`, inPackage(`\\Main\\${name}`))), row('9', '\\Main\\Run 3\\C', childOf('C'))]);
  await run.refresh();
  const [, second, third] = pathsOf(dom);
  assert.equal(third[1] - second[3], 6.75);
  assert.ok(second[2] - third[2] >= 8);
});

test('the lines of many calls stay within 320 px, and are drawn again when the frame changes its size', async t => {
  const run = await mount(t, async () => treePage([])), { dom } = run, layout = layOut(dom);
  t.after(layout.restore);
  run.serve(Array.from({ length: 60 }, (_, n) => [row(String(n * 9 + 1), `\\Main\\Run ${n}`), row(String(n * 9 + 2), `\\Main\\Run ${n}\\C`, childOf('C')),
    row(String(n * 9 + 3), `\\Main\\Run ${n}\\C\\Work`)]).flat());
  await run.refresh();
  assert.equal(new Set(pathsOf(dom).map(path => path[2])).size, 59, 'one lane each; the first line is straight and can share');
  assert.ok(pathsOf(dom).every(([left, , lane, , end]) => left < lane && lane < end && end === 620));
  const before = pathsOf(dom);
  layout.width = 380; run.resize();
  assert.deepEqual(pathsOf(dom), before.map(([left, y1, lane, y2, end]) => [left + 80, y1, lane + 80, y2, end + 80]));
});

test('lines too close together to show their colours take none', async t => {
  const run = await mount(t, async () => treePage([])), { dom } = run, layout = layOut(dom);
  t.after(layout.restore);
  for (const [calls, coloured] of [[100, true], [120, false], [200, false], [100, true]]) {
    run.serve(Array.from({ length: calls }, (_, n) => row(String(n + 1), `\\Main\\Run ${n}\\C`, { ...childOf('C'), result: n % 2 ? failure : success })));
    await run.refresh();
    const lanes = [...new Set(pathsOf(dom).map(path => path[2]))].sort((a, b) => a - b);
    const gap = Math.min(...lanes.slice(1).map((lane, index) => lane - lanes[index]));
    assert.equal(gap >= 3, coloured, `${calls} calls: ${gap} px`);
    assert.deepEqual([...new Set(linesOf(dom).map(line => String(line.dataset.result)))].sort(), coloured ? ['0', '1'] : [''], String(calls));
  }
});

async function inFrame(t, rows, size) {
  const run = await mount(t, async () => treePage(rows)), layout = layOut(run.dom), scroll = run.dom.get('tree-scroll');
  t.after(layout.restore);
  Object.assign(scroll, { clientWidth: 320, clientHeight: 600, scrollLeft: 0, scrollTop: 0, ...size });
  return { ...run, scroll, async change(next) { run.serve(next); await run.refresh(); } };
}

test('a focused row that moves to a new box is brought back into the frame', async t => {
  const work = row('5', '\\Main\\Run\\Child\\Work', { package_path: null }), run = await inFrame(t, [work]);
  run.find('Work').focus(); run.find('Work').dispatchEvent(new Event('focus'));
  await run.change([work, row('6', '\\Main\\Run\\Child', childOf('Child'))]);
  assert.equal(run.name(run.dom.document.activeElement), 'Work');
  assert.equal(run.scroll.scrollLeft, 331, 'the end of the row meets the end of the frame');
  await run.refresh(); assert.equal(run.scroll.scrollLeft, 331, 'an ordinary refresh moves nothing');
  run.scroll.scrollLeft = 0; await run.change([row('1', '\\Main\\More'), work, row('6', '\\Main\\Run\\Child', childOf('Child'))]);
  assert.equal(run.scroll.scrollLeft, 0, 'nor one after the reader moved away');
});

test('a focused row pushed out of the frame within its box, or replaced by its parent, is followed', async t => {
  const at = second => ({ started_at: `2026-10-17T16:00:${second}.0000000Z`, ended_at: null, duration_seconds: null });
  const work = row('50', '\\Main\\Work', at('30')), earlier = Array.from({ length: 12 }, (_, n) => row(String(n + 1), `\\Main\\Step ${n}`, at('10')));
  const run = await inFrame(t, [work], { clientHeight: 100 });
  run.find('Work').focus(); run.find('Work').dispatchEvent(new Event('focus'));
  await run.change([...earlier, work]);
  assert.equal(run.dom.document.activeElement, run.find('Work'));
  assert.equal(run.scroll.scrollTop, 1 + 14 * 44 - 100, 'its end meets the end of the frame');
  await run.change(earlier);
  assert.equal(run.name(run.dom.document.activeElement), 'Main');
  assert.equal(run.scroll.scrollTop, 1, 'its parent, at the top');
});

test('an execution response alone draws nothing again, unless the start changed', async t => {
  let start = null, hold = null;
  const base = () => { const response = detailResponse('17'); if (start) response.data.started_at = start; return response; };
  const run = await mount(t, () => hold ? hold.promise : treePage(loop), { base }), layout = layOut(run.dom);
  t.after(layout.restore);
  for (const [value, drawn] of [[null, false], ['2026-10-17T15:59:59.0000000Z', true]]) {
    start = value; hold = deferred(); layout.reads = 0;
    run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
    assert.equal(layout.reads > 0, drawn, String(value));
    hold.resolve(treePage(loop)); hold = null; await settle();
  }
});

test('an empty read leaves nothing to drag', async t => {
  const run = await mount(t), scroll = run.dom.get('tree-scroll');
  scroll.setAttribute('data-pannable', '');
  run.serve([]); await run.refresh();
  assert.equal(scroll.getAttribute('data-pannable'), null);
});

test('a package that started without a confirmed end is a box of its own that never says Running', async t => {
  const start = child('5', { execution_path: '\\Package\\Run\\Child' });
  const run = await mount(t, async () => treePage([loop[0]]), { base: () => runningDetailResponse('17'), starts: [start] });
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Run', 'Child.dtsx']);
  assert.deepEqual(run.figures('Child.dtsx'), ['—', 'End unconfirmed']);
  assert.equal(run.find('Child.dtsx').parentElement.dataset.result, 'incomplete');
  assert.doesNotMatch(run.dom.treeDiagram.textContent, /Running/);
  assert.equal(run.dom.get('tree-status').textContent, '1 observation');
});

test('a recording state gives no colour of a result; the executable that follows shows its own', async t => {
  const at = { execution_path: '\\Package\\Run\\Child' }, done = { ended_at: wireTime, duration_seconds: 0, state: 'complete' };
  let rows = [loop[0]], start = child('5', at);
  const run = await mount(t, async () => treePage(rows), { base: () => runningDetailResponse('17'), starts: () => [start] });
  const look = () => [run.find('Child.dtsx').parentElement.dataset.result, linesOf(run.dom)[0].dataset.result,
    run.find('Child.dtsx').children[3].dataset.result, run.figures('Child.dtsx')[1]].map(String);
  assert.deepEqual(look(), ['incomplete', '', 'none', 'End unconfirmed']);
  // Fields that belong to the other kind of observation say nothing.
  start = child('5', { ...at, ...done, statistics_id: '9', result: failure, name: 'Other' }); await run.refresh();
  assert.deepEqual(look(), ['complete', '', 'none', 'Start/end recorded']);
  rows = [loop[0], row('8', at.execution_path, { ...childOf('Child'), observation_id: '5', state: 'incomplete', result: failure })];
  await run.refresh(); assert.deepEqual(look(), ['1', '1', '1', 'Failure']);
});

test('several starts of one package are listed beneath it, each with its own state', async t => {
  const at = { execution_path: '\\Package\\Run\\Child', source_name: 'Child' };
  const run = await mount(t, async () => treePage([loop[0]]), { base: () => runningDetailResponse('17'), starts: [child('6', at),
    child('5', { ...at, ended_at: wireTime, duration_seconds: 0, state: 'complete' })] });
  assert.deepEqual(run.rows().slice(-3).map(node => [run.name(node), node.children[4].textContent, node.children[3].textContent]),
    [['Child.dtsx', '2 observations', ''], ['Child', 'Observation ID 5', 'Start/end recorded'], ['Child', 'Observation ID 6', 'End unconfirmed']]);
  assert.equal(run.detail('Package'), 'No observation loaded');
});

test('a loop counts the packages without a confirmed end; a full page of them says that more may be', async t => {
  const starts = Array.from({ length: 200 }, (_, n) => child(String(200 - n), { execution_path: `\\Package\\Loop[${200 - n}]\\Run\\Child` }));
  const run = await mount(t, async () => treePage(loop), { base: () => runningDetailResponse('17'), starts, coverage: { has_more: true, next_cursor: 'x' } });
  assert.match(run.detail('Loop'), /200 package starts without a confirmed end/);
  assert.match(run.dom.get('tree-status').textContent, /More package starts are recorded, perhaps some without a confirmed end$/);
});

test('the first package start shows before any step has a row; a recorded end is not a result', async t => {
  const start = child('5', { execution_path: '\\Package\\Run\\Child', ended_at: wireTime, duration_seconds: 0, state: 'complete' });
  const run = await mount(t, async () => treePage([]), { base: () => runningDetailResponse('17'), starts: [start],
    coverage: { has_unidentified_starts: true, availability: 'unknown' } });
  assert.deepEqual(run.figures('Child.dtsx'), ['0 ms', 'Start/end recorded']);
  assert.match(run.dom.get('tree-status').textContent, /Some package starts have no ID and are not shown/);
});

test('empty, failed and denied reads say what happened; a failed refresh keeps the previous tree', async t => {
  let answer = async () => treePage([], { availability: 'not-recorded' });
  const run = await mount(t, () => answer());
  assert.match(run.dom.treeDiagram.textContent, /Logging was disabled/);
  answer = async () => treePage(loop); await run.refresh();
  assert.equal(run.rows().length, 3);
  answer = async () => { throw new ApiError('http', { status: 503 }); }; await run.refresh();
  assert.equal(run.rows().length, 3);
  assert.match(run.dom.get('tree-status').textContent, /Previous tree shown/);
  assert.equal(run.dom.get('tree-retry').hidden, false);
  answer = async () => { throw new ApiError('http', { status: 403 }); }; await run.refresh();
  assert.doesNotMatch(run.dom.treeDiagram.textContent, /Prepare/);
  assert.match(run.dom.get('tree-status').textContent, /Access is denied/);
});

test('the view loads once, when the tab first opens; other tabs never ask for it', async t => {
  const dom = detailDOM(); let loads = 0;
  const tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: async () => { loads += 1; return view; } });
  t.after(tab.dispose);
  const state = { phase: 'success', page: treePage(loop), error: null, notice: '' };
  tab.render({ ...state, open: false }, false, detailResponse('17').data); await settle();
  assert.equal(loads, 0);
  tab.render({ ...state, open: true }, false, detailResponse('17').data);
  assert.equal(dom.get('tree-status').textContent, 'Loading the tree…');
  await settle();
  tab.render({ ...state, open: false }, false, detailResponse('17').data);
  tab.render({ ...state, open: true }, false, detailResponse('17').data); await settle();
  assert.equal(loads, 1); assert.equal(treeRows(dom).length, 3);
});

test('a view that cannot load asks for a reload and is not tried again', async t => {
  const dom = detailDOM(); let loads = 0;
  const tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: async () => { loads += 1; throw new TypeError('gone'); } });
  t.after(tab.dispose);
  const state = { open: true, phase: 'success', page: treePage(loop), error: null, notice: '' };
  for (let turn = 0; turn < 3; turn += 1) { tab.render(state, false, detailResponse('17').data); await settle(); }
  assert.equal(loads, 1);
  assert.equal(dom.get('tree-status').textContent, 'This part could not load. Reload the page.');
  assert.equal(dom.treeDiagram.textContent, 'This part could not load. Reload the page.');
  assert.equal(dom.get('tree-scroll').getAttribute('aria-busy'), 'false');
});

test('a view that arrives after disposal is not mounted; disposal removes every listener', async t => {
  const count = activeListeners(t), dom = detailDOM(), late = deferred(); let mounts = 0;
  const state = { open: true, phase: 'success', page: treePage(loop), error: null, notice: '' };
  const first = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: () => late.promise });
  first.render(state, false, detailResponse('17').data); first.dispose();
  late.resolve({ mountTree() { mounts += 1; } }); await settle();
  assert.equal(mounts, 0);
  const other = detailDOM(), base = count();
  const second = mountTreeTab(other.root, { metadata: settings(), actions: {}, load: async () => view });
  second.render(state, false, detailResponse('17').data); await settle();
  assert.equal(treeRows(other).length, 3);
  const perRow = 4, rows = treeRows(other).length;
  second.dispose();
  assert.equal(count() - base, perRow * rows, 'only the discarded rows keep theirs, and go with them');
  assert.equal(treeRows(other).length, 0);
});

test('package calls that cannot be read leave the tree in place, say so and offer Retry', async t => {
  let failure = new ApiError('timeout');
  const start = child('5', { execution_path: '\\Package\\Run\\Child' });
  const run = await mount(t, async () => treePage(loop), { base: () => runningDetailResponse('17'), starts: () => { if (failure) throw failure; return [start]; } });
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
  assert.equal(run.dom.get('tree-status').textContent, '4 observations · Package starts unavailable');
  assert.equal(run.dom.get('tree-retry').hidden, false);
  failure = null; run.dom.get('tree-retry').dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([run.names().at(-1), run.dom.get('tree-retry').hidden, run.dom.get('tree-status').textContent], ['Child.dtsx', true, '4 observations']);
  failure = new ApiError('timeout'); await run.refresh();
  assert.deepEqual([run.names().at(-1), run.dom.get('tree-status').textContent],
    ['Child.dtsx', '4 observations · Package starts unavailable. Previous ones shown']);
});

test('a denied read of the package calls leaves nothing of them in the page', async t => {
  let failure = null;
  const at = '\\Package\\Run\\Child', start = child('5', { execution_path: at });
  const run = await mount(t, async () => treePage([row('1', `${at}\\Work`, { package_path: '\\Package\\Work', package_name: 'Child.dtsx' })]),
    { base: () => runningDetailResponse('17'), starts: () => { if (failure) throw failure; return [start]; } });
  assert.equal(run.figures('Child.dtsx')[1], 'End unconfirmed');
  failure = new ApiError('http', { status: 403 }); await run.refresh();
  assert.equal(run.detail('Child.dtsx'), 'No observation loaded');
  assert.deepEqual([run.find('Child.dtsx').children[3].textContent, run.find('Child.dtsx').children[3].dataset.result], ['', undefined]);
  assert.doesNotMatch(run.dom.treeDiagram.textContent, /unconfirmed/);
});

test('a refresh is under way until the package calls are read, and drops what the last failure said', async t => {
  let answer = () => { throw new ApiError('timeout'); };
  const ended = () => { const response = detailResponse('17'); response.data.status = { code: 4, name: 'failed' }; return response; };
  const run = await mount(t, async () => treePage(loop), { base: ended, starts: () => answer() }), { dom } = run;
  const look = () => [dom.get('tree-status').textContent, dom.get('detail-status').textContent, dom.get('tree-scroll').getAttribute('aria-busy')];
  assert.deepEqual(look(), ['4 observations · Package starts unavailable', 'Failed', 'false']);
  const late = deferred(); answer = () => late.promise; await run.refresh();
  assert.deepEqual(look(), ['4 observations', 'Ended', 'true']);
  assert.equal(dom.get('tree-retry').hidden, false, 'Retry keeps its place');
  late.reject(new ApiError('timeout')); await settle();
  assert.deepEqual(look(), ['4 observations · Package starts unavailable', 'Failed', 'false']);
});

test('a cut page of package starts that all ended says so too', async t => {
  const starts = Array.from({ length: 200 }, (_, n) => child(String(200 - n), { ended_at: wireTime, duration_seconds: 0, state: 'complete' }));
  const run = await mount(t, async () => treePage(loop), { base: () => runningDetailResponse('17'), starts, coverage: { has_more: true, next_cursor: 'x' } });
  assert.equal(run.dom.get('tree-status').textContent, '4 observations · More package starts are recorded');
});

test('on an ended execution a refresh without its package calls says Failed; their Retry alone does not', async t => {
  let failure = new ApiError('timeout');
  const ended = () => { const response = detailResponse('17'); response.data.status = { code: 4, name: 'failed' }; return response; };
  const run = await mount(t, async () => treePage(loop), { base: ended, starts: () => { throw failure; } }), page = run.dom.get('detail-status');
  assert.equal(page.textContent, 'Failed');
  assert.match(page.title + run.dom.get('detail-poll-status').title, /Package starts unavailable · /);
  run.dom.get('tree-retry').dispatchEvent(new Event('click')); await settle();
  assert.equal(page.textContent, 'Ended');
});

test('before any step has a row, a closed package start stays closed on refresh; a page that ends in recorded ends still says that it is cut', async t => {
  const paths = ['\\Package\\Run\\Child', '\\Package\\Run\\Child\\Inner\\Deep'];
  const run = await mount(t, async () => treePage([]), { base: () => runningDetailResponse('17'), coverage: { has_more: true, next_cursor: 'x' },
    starts: [child('6', { execution_path: paths[0] }), ...Array.from({ length: 199 }, (_, n) => child(String(300 - n), { execution_path: paths[1],
      ended_at: wireTime, duration_seconds: 0, state: 'complete' }))] });
  run.find('Run').children[0].dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Run']);
  await run.refresh(); assert.deepEqual(run.names(), ['Package', 'Run']);
  assert.equal(run.dom.get('tree-status').textContent, 'More package starts are recorded');
});
