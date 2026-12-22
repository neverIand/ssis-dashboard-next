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

const part = (node, name) => node.children.find(child => (child.className || child.getAttribute('class')) === name);
const detailOf = node => part(node, 'cell-detail').textContent;

async function mount(t, get = async () => treePage(loop), { base = () => detailResponse('17'), hash = '#tree', starts = [], coverage = {}, results = [success, failure] } = {}) {
  const dom = detailDOM(), calls = [], observers = [], frames = new Map();
  let nextFrame = 0;
  let served = null;
  dom.window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(node) { observers.push([node, this.callback]); }
    unobserve(node) { observers.splice(observers.findIndex(([seen]) => seen === node), 1); }
    disconnect() {}
  };
  dom.window.requestAnimationFrame = callback => { frames.set(nextFrame += 1, callback); return nextFrame; };
  dom.window.cancelAnimationFrame = id => frames.delete(id);
  const paint = () => { const all = [...frames.values()]; frames.clear(); for (const callback of all) callback(); return all.length; };
  dom.window.location.hash = hash;
  const screen = mountDetail(dom.root, { metadata: { ...settings(), executable_results: results }, executionId: '17', appBase: '/ops/app/',
    api: { async get(resource, options) {
      calls.push({ resource, ...options });
      return resource.endsWith('/executables') && options.params.sort === 'statistics_id' ? served ?? get(options.params)
        : resource.endsWith('/executables') ? executablePage([])
          : resource.endsWith('/children') ? childPage(typeof starts === 'function' ? await starts() : starts, { ...options.params, ...coverage })
            : base();
    } } });
  t.after(() => screen.dispose());
  await settle();
  const sized = target => { const { width, height } = target.getBoundingClientRect(); return { target, borderBoxSize: [{ inlineSize: width, blockSize: height }] }; };
  const rows = () => treeRows(dom), name = node => part(node, 'tree-label').textContent;
  return { dom, screen, calls, rows, name, paint,
    // The browser reports a change of size, by default of the frame, and the next animation frame comes.
    resize(target = dom.get('tree-scroll'), times = 1) {
      for (let time = 0; time < times; time += 1) for (const [node, report] of observers) if (node === target) report([sized(target)]);
      return paint();
    },
    report(target) { for (const [node, report] of observers) if (node === target) report([sized(target)]); },
    observed: () => observers.map(([node]) => node), serve(list) { served = treePage(list); }, names: () => rows().map(name),
    find: label => rows().find(node => name(node) === label),
    detail: label => detailOf(rows().find(node => name(node) === label)),
    // The text of the button that opens a row, or null without one.
    holds(label) { const button = part(this.find(label), 'tree-toggle'); return button.hidden ? null : button.textContent; },
    figures: label => ['tree-duration', 'tree-result'].map(key => part(rows().find(node => name(node) === label), key))
      .map(node => node.hidden ? null : node.textContent),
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
  assert.deepEqual([run.holds('Loop'), run.detail('Loop')], ['3 iterations · 1 failed', 'No observation loaded']);
  assert.deepEqual([part(run.find('Loop'), 'tree-toggle').children[1].textContent, run.holds('Prepare'), run.holds('Package')], [' · 1 failed', null, '']);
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
  assert.match(dom.treeDiagram.textContent, /3 iterations · 1 failedpartial data/);
  tab.render({ ...state, page: treePage(loop) }, false, detailResponse('17').data);
  assert.deepEqual([dom.get('tree-partial').hidden, dom.get('tree-partial').textContent], [true, '']);
});

test('a recorded row without a result never says Running, even while the execution runs', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package', { package_path: '\\Package', ended_at: null, duration_seconds: null,
    result: null })]),
    { base: () => runningDetailResponse('17') });
  assert.deepEqual(run.figures('Main.dtsx'), ['—', 'No result recorded']);
});

test('Failed iterations only starts from the choices of the user, opens the way to each failure and gives the choices back', async t => {
  const run = await mount(t), button = run.dom.get('tree-failed');
  assert.equal(button.hidden, false);
  run.find('Loop').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2', 'Iteration 3']);
  button.dispatchEvent(new Event('click'));
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 2', 'Load']);
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2', 'Iteration 3']);
  // A package and a loop the user closed: the one with the failure opens, the other stays closed; then both are closed again.
  run.serve([...loop, row('5', '\\Package\\Run\\A', childOf('A')), row('6', '\\Package\\Run\\A\\Work', { package_path: '\\Package\\Work', package_name: 'A.dtsx' })]);
  await run.refresh();
  for (const label of ['A.dtsx', 'Loop']) run.find(label).dispatchEvent(new Event('click'));
  const before = run.names(); assert.deepEqual(before, ['Package', 'Prepare', 'Loop', 'Run', 'A.dtsx']);
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 2', 'Load', 'Run', 'A.dtsx']);
  run.find('A.dtsx').dispatchEvent(new Event('click')); run.find('Loop').dispatchEvent(new Event('click'));
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), before);
});

test('Collapse all leaves the top package open and every other box, loop and container closed; Expand packages opens them again', async t => {
  const { a, rows } = calling(), run = await mount(t, async () => treePage(rows)), button = run.dom.get('tree-collapse');
  const press = async label => { assert.deepEqual([button.hidden, button.textContent], [false, label]); button.dispatchEvent(new Event('click')); };
  const all = ['Main.dtsx', 'Box', 'Inside', 'Loop', 'Run', 'A.dtsx', 'Work'];
  assert.deepEqual(run.names(), all);
  run.find('Loop').dispatchEvent(new Event('click')); await press('Collapse all');
  const closed = ['Main.dtsx', 'Box', 'Loop', 'Run', 'A.dtsx'];
  assert.deepEqual(run.names(), closed);
  // What a refresh brings is closed as well.
  run.serve([...rows, row('9', '\\Main\\Run 2\\B', childOf('B')), row('10', '\\Main\\Run 2\\B\\Work', { ...a, package_name: 'B.dtsx' })]); await run.refresh();
  assert.deepEqual(run.names(), ['Main.dtsx', 'Box', 'Loop', 'Run', 'Run 2', 'A.dtsx', 'B.dtsx']);
  run.serve(rows); await run.refresh();
  // Loops stay closed, but for one that the user opened meanwhile.
  await press('Expand packages'); assert.deepEqual(run.names(), all);
  await press('Collapse all'); run.find('Loop').dispatchEvent(new Event('click')); assert.equal(button.textContent, 'Collapse all');
  run.find('Loop').dispatchEvent(new Event('click')); run.find('Main.dtsx').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Main.dtsx']);
  await press('Expand packages'); assert.deepEqual(run.names(), all);
  await press('Collapse all'); for (const label of ['Loop', 'Main.dtsx']) run.find(label).dispatchEvent(new Event('click'));
  await press('Expand packages'); assert.deepEqual(run.names(), [...all.slice(0, 4), 'Iteration 1', ...all.slice(4)]);
  run.find('Loop').dispatchEvent(new Event('click'));
  // Nothing to close or to open again: a loop that is closed from the start is none.
  run.serve([row('1', '\\Main\\Loop[1]\\A')]); button.focus(); await run.refresh();
  assert.deepEqual([run.names(), button.hidden, run.dom.document.activeElement === run.dom.get('tree-scroll')], [['Main', 'Loop'], true, true]);
});
// Main has a container, a loop and a step that calls A.
function calling() {
  const main = path => ({ package_path: path, package_name: 'Main.dtsx' }), a = { package_path: '\\Package\\Work', package_name: 'A.dtsx' };
  return { a, rows: [row('1', '\\Main', childOf('Main')), row('2', '\\Main\\Box\\Inside', main('\\Package\\Box\\Inside')),
    row('3', '\\Main\\Loop[1]\\Each', main('\\Package\\Loop\\Each')), row('4', '\\Main\\Run', main('\\Package\\Run')),
    row('5', '\\Main\\Run\\A', childOf('A')), row('6', '\\Main\\Run\\A\\Work', a)] };
}

test('a step that calls a package has nothing to close: its box stays beside it and closes to its header', async t => {
  const run = await mount(t, async () => treePage(calling().rows)), step = run.find('Run');
  assert.deepEqual([step.getAttribute('aria-expanded'), run.holds('Run'), step.getAttribute('data-calls')], [null, null, '0']);
  assert.deepEqual(['Main.dtsx', 'Box', 'Work'].map(label => run.find(label).getAttribute('data-calls')), [null, null, null]);
  assert.equal(run.holds('Box'), '1 step');
  step.dispatchEvent(new Event('click')); step.focus(); step.dispatchEvent(new Event('focus'));
  for (const key of ['Enter', ' ']) assert.equal(run.key(key), true);
  assert.equal(boxesOf(run.dom).length, 2);
  run.key('ArrowRight'); assert.equal(run.name(run.dom.document.activeElement), 'A.dtsx');
  run.find('A.dtsx').dispatchEvent(new Event('click'));
  assert.deepEqual([boxesOf(run.dom).length, run.names().slice(-2)], [2, ['Run', 'A.dtsx']]);
  // With rows of its own, the step closes those; its package stays.
  run.serve([...calling().rows, row('7', '\\Main\\Run', { package_path: '\\Package\\Run', package_name: 'Main.dtsx' })]); await run.refresh();
  assert.equal(run.holds('Run'), '2 observations');
  run.find('Run').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names().slice(-2), ['Run', 'A.dtsx']);
  run.serve([calling().rows[3]]); await run.refresh();
  assert.equal(run.find('Run').getAttribute('data-calls'), null, 'no dot without a call');
});

test('a loop, a container and an iteration say what they hold, packages included; the header of a box does not', async t => {
  const run = await mount(t, async () => treePage([1, 2].flatMap(n => [row(`${n}1`, `\\Main\\L[${n}]\\Box\\Run\\A`, childOf('A')),
    row(`${n}2`, `\\Main\\L[${n}]\\Box\\Other`)])));
  assert.equal(run.holds('L'), '2 iterations · 2 packages');
  for (const label of ['L', 'Iteration 1']) run.find(label).dispatchEvent(new Event('click'));
  assert.deepEqual([run.holds('Iteration 1'), run.holds('Box'), run.holds('Main')], ['1 step · 1 package', '2 steps · 1 package', '']);
  // A failed iteration is not a failed package; a package that the row calls itself does not go when the row closes.
  run.serve([1, 2].flatMap(n => [row(`${n}1`, `\\Main\\L[${n}]\\Run\\A`, childOf('A')), row(`${n}2`, `\\Main\\L[${n}]\\Other`, n === 1 ? { result: failure } : {}),
    row(`${n}3`, `\\Main\\L[${n}]\\Run\\Check`)])); await run.refresh();
  assert.equal(run.holds('L'), '2 iterations · 1 failed · 2 packages');
  assert.equal(part(run.find('L'), 'tree-toggle').children[1].textContent, ' · 1 failed');
  assert.equal(run.holds('Run'), '1 step');
});

test('Failed iterations only is offered once a failed iteration is loaded, and stays while it is on', async t => {
  let rows = [loop[1]];
  const run = await mount(t, async () => treePage(rows));
  const button = run.dom.get('tree-failed');
  assert.deepEqual([button.hidden, run.holds('Loop')], [true, '1 iteration']);
  rows = [loop[1], loop[2]]; await run.refresh(); assert.equal(button.hidden, false);
  // Once on, it stays until it is off, whatever a refresh brings; a loop without a failure has nothing to open there.
  button.dispatchEvent(new Event('click')); rows = [loop[1]]; await run.refresh();
  assert.deepEqual([button.hidden, run.names(), run.holds('Loop'), run.detail('Loop')],
    [false, ['Package', 'Loop'], null, '1 iteration · No observation loaded']);
  assert.equal(run.find('Loop').getAttribute('aria-expanded'), null);
  button.focus(); button.dispatchEvent(new Event('click'));
  assert.deepEqual([button.hidden, run.dom.document.activeElement === run.dom.get('tree-scroll')], [true, true]);
});

test('Collapse all closes the ways to failures too; Expand packages opens them again', async t => {
  const run = await mount(t), only = run.dom.get('tree-failed'), button = run.dom.get('tree-collapse'), press = node => node.dispatchEvent(new Event('click'));
  const open = ['Package', 'Prepare', 'Loop', 'Iteration 2', 'Load'], closed = open.slice(0, 3);
  press(only); assert.deepEqual([run.names(), button.textContent], [open, 'Collapse all']);
  press(button); assert.deepEqual([run.names(), button.hidden, button.textContent], [closed, false, 'Expand packages']);
  await run.refresh(); assert.deepEqual(run.names(), closed, 'a refresh opens none of them again');
  // Nor does one that brings a failure to a container closed with the rest; a step that is new there is open to view.
  const box = row('8', '\\Package\\Box\\Step'); run.serve([...loop, box]); await run.refresh();
  press(button); press(button); const all = [...closed, 'Box']; assert.deepEqual(run.names(), all);
  run.serve([...loop, { ...box, result: failure }]); await run.refresh(); assert.deepEqual([run.names(), button.textContent], [all, 'Expand packages']);
  for (const tab of ['children', 'tree']) { run.dom.window.location.hash = `#${tab}`; run.dom.window.dispatchEvent(new Event('hashchange')); await settle(); }
  assert.deepEqual(run.names(), all, 'nor another tab and back');
  press(button); assert.deepEqual(run.names(), [...open, 'Box', 'Step']); press(button);
  run.serve(loop); await run.refresh();
  press(button); assert.deepEqual([run.names(), button.textContent], [open, 'Collapse all']);
  // The view opens the ways on entry, whatever was collapsed before it, and gives that back.
  press(only); press(only); press(button); press(only); assert.deepEqual(run.names(), closed);
  press(only); assert.deepEqual(run.names(), closed.concat(open.slice(3)));
});

test('in the failed-only view a refresh opens the way to a new failure, and none that the user closed there', async t => {
  const second = [1, 2].map(n => row(`1${n}`, `\\Package\\Other[${n}]\\Load`)), run = await mount(t, async () => treePage([...loop, ...second]));
  const press = label => run.find(label).dispatchEvent(new Event('click'));
  press('Other'); press('Other');   // closed by the user before the view
  run.dom.get('tree-failed').dispatchEvent(new Event('click')); press('Loop');
  const quiet = ['Package', 'Prepare', 'Loop', 'Other'];
  assert.deepEqual(run.names(), quiet);
  run.serve([...loop, second[0], { ...second[1], result: failure }]); await run.refresh();
  assert.deepEqual(run.names(), [...quiet, 'Iteration 2', 'Load']);
  press('Other'); await run.refresh(); assert.deepEqual(run.names(), quiet);
});

test('a container closed in the failed-only view stays closed when a failure comes inside it', async t => {
  const box = { ...row('8', '\\Package\\Box\\Step') }, run = await mount(t, async () => treePage([...loop, box])), only = run.dom.get('tree-failed');
  const press = node => node.dispatchEvent(new Event('click'));
  press(only); press(run.find('Box')); const closed = run.names(); assert.equal(closed.at(-1), 'Box');
  run.serve([...loop, { ...box, result: failure }]); await run.refresh(); assert.deepEqual(run.names(), closed);
  press(only); assert.equal(run.names().at(-1), 'Step', 'the view gives back the choice from before it');
});

test('Failed iterations only can be switched off while the tab reads its tree again', async t => {
  let hold = null; const run = await mount(t, async () => { await hold?.promise; return treePage(loop); }), { dom } = run, only = dom.get('tree-failed');
  only.dispatchEvent(new Event('click'));
  const go = async tab => { dom.window.location.hash = `#${tab}`; dom.window.dispatchEvent(new Event('hashchange')); await settle(); };
  await go('children'); hold = deferred(); await go('tree');
  assert.deepEqual([run.rows().length, only.hidden, only.disabled], [0, false, false]);
  only.dispatchEvent(new Event('click')); assert.deepEqual([only.getAttribute('aria-pressed'), only.hidden], ['false', true]);
  only.dispatchEvent(new Event('click')); assert.equal(only.getAttribute('aria-pressed'), 'false', 'nothing to switch on yet');
  hold.resolve(); await settle(); assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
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
  assert.ok(stops().length === 1 && stops()[0] === run.dom.document.activeElement);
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

test('focus is not lost when the tab goes, and Retry and the filter button leave theirs to the diagram', async t => {
  let rows = loop, fail = false;
  const run = await mount(t, async () => { if (fail) throw new ApiError('http', { status: 503 }); return treePage(rows); });
  const { dom } = run, active = () => dom.document.activeElement;
  dom.get('tree-failed').focus(); rows = [loop[0]]; await run.refresh();
  assert.ok(active() === dom.get('tree-scroll'), 'the filter button');
  fail = true; await run.refresh(); dom.get('tree-retry').focus(); fail = false;
  dom.get('tree-retry').dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([dom.get('tree-retry').hidden, active()], [true, dom.get('tree-scroll')], 'Retry');
  run.rows()[0].focus(); dom.window.location.hash = '#children'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  assert.ok(active() === dom.get('children-toggle'), 'the tab');
  dom.window.location.hash = '#tree'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  dom.get('tree-panel').parentElement.focus(); dom.window.location.hash = '#children'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  assert.ok(active() === dom.get('children-toggle'), 'the tab panel itself');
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
  for (const key of ['partial', 'diagram', 'scroll', 'failed', 'collapse', 'expand', 'current']) {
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
  const [first] = treeRows(dom); first.focus(); first.dispatchEvent(new Event('focus'));
  tab.render({ ...state, page: treePage(loop) }, false, detailResponse('18').data);
  assert.deepEqual([treeRows(dom).length, dom.get('tree-failed').getAttribute('aria-pressed')], [3, 'false']);
  // The row at the same place is another one: it has neither the focus nor the selection.
  assert.ok(dom.document.activeElement === dom.get('tree-scroll'));
  assert.deepEqual([treeRows(dom)[0].getAttribute('aria-selected'), dom.get('tree-current').getAttribute('data-selected')], ['false', null]);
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
  assert.ok(run.dom.document.activeElement === run.dom.get('overview-link'));
  assert.ok(run.names().includes('Load'), 'an iteration that comes back is still open');
});

test('several rows of one path and rows without a usable path are listed with their IDs', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package\\T'), row('2', '\\Package\\T', { result: failure }), row('3', null), row('4', 'broken')]));
  assert.deepEqual([run.holds('T'), run.detail('T')], ['2 observations', '']);
  assert.deepEqual(run.figures('T'), [null, null]);
  assert.equal(run.detail('Unplaced observations'), '2 observations without a usable execution path');
  run.find('Unplaced observations').dispatchEvent(new Event('click'));
  assert.deepEqual(run.rows().slice(-2).map(detailOf),
    ['Statistics ID 3 · no execution path', 'Statistics ID 4 · path broken']);
});

test('a package goes by its file and has an icon, which no step and no other box has', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package', { package_path: '\\Package' }),
    row('2', '\\Package\\Run\\Child', { package_path: '\\Package', package_name: 'Child.dtsx' }), row('3', null)]));
  const icons = () => run.rows().filter(node => part(node, 'tree-icon')).map(run.name);
  assert.deepEqual(run.names(), ['Main.dtsx', 'Run', 'Child.dtsx', 'Unplaced observations']);
  assert.deepEqual([icons(), run.detail('Main.dtsx')], [['Main.dtsx', 'Child.dtsx'], '']);
  assert.equal(part(run.find('Main.dtsx'), 'tree-icon').getAttribute('aria-hidden'), 'true');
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
  const said = label => part(run.find(label), 'visually-hidden')?.textContent;
  assert.deepEqual(['Run A', 'Run B', 'A.dtsx'].map(said), ['calls A.dtsx', 'calls B.dtsx', undefined]);
  // The rows are the way in by the keyboard; the frame takes the focus only from a control that goes.
  assert.deepEqual(run.rows().filter(node => node.getAttribute('tabindex') === '0').length, 1);
  assert.deepEqual([linesOf(dom).map(line => String(line.dataset.result)), dom.treeDiagram.children[0].getAttribute('aria-hidden')], [['0', '1'], 'true']);
  const press = key => { run.key(key); active().dispatchEvent(new Event('focus')); return run.name(active()); };
  run.find('Run A').focus(); run.find('Run A').dispatchEvent(new Event('focus'));
  assert.equal(press('ArrowRight'), 'A.dtsx');
  assert.equal(press('ArrowDown'), 'B.dtsx', 'on to the next box');
  assert.equal(press('ArrowLeft'), 'Run B');
  assert.equal(press('ArrowLeft'), 'Main'); press('ArrowLeft');
  assert.deepEqual([boxes().length, linesOf(dom).length], [1, 0], 'closing a box takes those it calls, and their lines');
  press('ArrowRight');
  rows = [row('1', '\\Main\\Run A'), rows[2]]; await run.refresh();
  assert.deepEqual([boxes().length, linesOf(dom).length, said('Run A')], [1, 0, undefined]);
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
  const details = run.rows().map(detailOf);
  assert.deepEqual(details.filter(text => text.startsWith('Statistics')),
    ['Statistics ID 2 · recorded in A.dtsx', 'Statistics ID 3', 'Statistics ID 4 · recorded in A.dtsx']);
  assert.deepEqual([run.detail('B.dtsx'), part(run.find('B.dtsx'), 'tree-result').hidden], ['1 observation', true]);
  assert.deepEqual([boxesOf(run.dom)[1].dataset.result, linesOf(run.dom)[0].dataset.result], ['', '']);
});

test('a step whose package start is in dispute says so', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Main\\Run\\C', { package_path: '\\Package\\Run\\C' }),
    row('2', '\\Main\\Run\\C\\Work', { package_path: '\\Package\\Work' })]));
  assert.equal(boxesOf(run.dom).length, 1);
  assert.equal(run.detail('C'), 'Package start uncertain');
});

// The details above the diagram, by label.
const detailsOf = dom => Object.fromEntries(dom.get('tree-current').children[0].children.map(({ children: [term, value] }) =>
  [term.textContent, value.textContent]));
const select = (run, label) => { run.find(label).focus(); run.find(label).dispatchEvent(new Event('focus')); };

test('the selected row shows its details above the diagram, and stays selected without the focus', async t => {
  const run = await mount(t), shown = () => detailsOf(run.dom), selected = () => {
    assert.ok(run.rows().every(node => ['true', 'false'].includes(node.getAttribute('aria-selected'))));
    return run.rows().filter(node => node.getAttribute('aria-selected') === 'true').map(run.name);
  };
  const none = { Step: '', Result: '', Started: '', Ended: '', Duration: '', 'Statistics ID': '', Path: 'Select a step to see its details.' };
  assert.deepEqual([shown(), selected()], [none, []]);
  select(run, 'Prepare');
  const prepare = { Step: 'Prepare', Result: 'Success', Started: '17:00:00.123', Ended: '17:00:00.123', Duration: '0 ms', 'Statistics ID': '1',
    Path: '\\Package\\Prepare' };
  assert.deepEqual([shown(), selected()], [prepare, ['Prepare']]);
  run.dom.get('overview-link').focus(); await run.refresh();
  assert.deepEqual([shown(), selected()], [prepare, ['Prepare']]);
  // A place without a row of its own has a path and no figures.
  select(run, 'Loop');
  assert.deepEqual(shown(), { ...prepare, Step: 'Loop', Result: '—', Started: '—', Ended: '—', Duration: '—', 'Statistics ID': '—', Path: '\\Package\\Loop' });
  assert.deepEqual(selected(), ['Loop']);
  // Another tab and back: the same row. Another set of rows that no longer holds it: its parent.
  for (const tab of ['children', 'tree']) {
    run.dom.window.location.hash = `#${tab}`; run.dom.window.dispatchEvent(new Event('hashchange'));
    if (tab === 'children') assert.deepEqual(shown(), none, 'nothing stays behind in a closed tab');
    await settle();
  }
  assert.equal(shown().Step, 'Loop');
  run.serve([loop[0]]); await run.refresh(); assert.deepEqual([shown().Step, selected()], ['Package', ['Package']]);
  assert.equal(run.dom.get('tree-current').getAttribute('data-selected'), '');
  run.serve([]); await run.refresh();
  assert.deepEqual([shown(), run.dom.get('tree-current').getAttribute('data-selected'), run.dom.get('tree-current').hidden], [none, null, true]);
  run.serve(loop); await run.refresh(); assert.deepEqual([shown(), selected()], [none, []], 'the choice went with the data');
  assert.equal(run.dom.get('tree-current').hidden, false);
});

test('details too long for their strip scroll in it, with a focus stop of their own; another step starts at its top', async t => {
  const run = await mount(t), details = run.dom.get('tree-current');
  details.clientHeight = details.scrollHeight = 100; select(run, 'Prepare'); assert.equal(details.getAttribute('tabindex'), null);
  // The browser reports the grown list in the strip; the strip itself keeps its size.
  const stop = () => details.getAttribute('tabindex'), report = () => { run.report(details.children[0]); run.paint(); };
  details.scrollHeight = 900; select(run, 'Loop'); report(); assert.equal(stop(), '0');
  details.scrollTop = 50; select(run, 'Prepare'); assert.equal(details.scrollTop, 0);
  details.scrollTop = 50; await run.refresh(); assert.equal(details.scrollTop, 50, 'a refresh leaves it where it is');
  details.focus(); details.scrollHeight = 100; await run.refresh(); assert.equal(stop(), '0', 'not taken from under the focus');
  run.find('Loop').focus(); details.dispatchEvent(new Event('blur')); assert.equal(stop(), null, 'but once the focus has left');
  // A wider window, and a tab that comes back.
  details.scrollHeight = 900; report(); details.scrollHeight = 100; run.dom.window.dispatchEvent(new Event('resize')); assert.equal(stop(), null);
  details.scrollHeight = 900;
  for (const tab of ['children', 'tree']) { run.dom.window.location.hash = `#${tab}`; run.dom.window.dispatchEvent(new Event('hashchange')); await settle(); }
  assert.equal(stop(), '0'); details.focus();
  run.serve([]); await run.refresh(); assert.ok(run.dom.document.activeElement === run.dom.get('tree-scroll'));
});

test('a selected package start shows its recording state and its observation ID', async t => {
  const run = await mount(t, async () => treePage([]), { base: () => runningDetailResponse('17'), starts: [child('5', { execution_path: '\\Package\\Run\\Child' })] });
  select(run, 'Child.dtsx');
  const shown = detailsOf(run.dom);
  assert.deepEqual([shown.Step, shown.Result, shown['Observation ID'], shown.Path], ['Child.dtsx', 'End unconfirmed', '5', '\\Package\\Run\\Child']);
  assert.equal(part(run.find('Child.dtsx'), 'tree-result').title, 'End unconfirmed');
});

test('each result has a mark of its own, named for the pointer and for assistive technology', async t => {
  const results = [success, failure, { code: 2, name: 'completion' }, { code: 3, name: 'cancelled' }, { code: 9, name: 'unknown' }, null];
  const run = await mount(t, async () => treePage(results.map((result, n) => row(String(n + 1), `\\Package\\T${n}`, { result }))), { results: results.slice(0, 4) });
  const marks = run.rows().slice(1).map(node => part(node, 'tree-result'));
  assert.deepEqual(marks.map(node => [node.dataset.result, node.title]), [['0', 'Success'], ['1', 'Failure'], ['2', 'Completion'], ['3', 'Cancelled'],
    ['unknown', 'Unknown (9)'], ['', 'No result recorded']]);
  assert.deepEqual(marks.map(node => node.textContent), marks.map(node => node.title));
  assert.equal(new Set(marks.map(node => node.children[0].children[1].getAttribute('d'))).size, 6);
  run.serve([row('1', '\\Package\\T0', { result: failure })]); await run.refresh();
  assert.equal(marks[0].children[0].children[1].getAttribute('d'), marks[1].children[0].children[1].getAttribute('d'), 'a refresh changes the mark');
});

test('the frame takes the height the window has left, and never less than 300 px', async t => {
  const run = await mount(t), { dom, dom: { window } } = run, scroll = dom.get('tree-scroll');
  let top = 400; scroll.getBoundingClientRect = () => ({ left: 0, top: top - window.scrollY, width: 800, height: 300 });
  const height = () => { window.dispatchEvent(new Event('resize')); return scroll.style.maxHeight; };
  assert.equal(height(), '476px'); window.scrollY = 150; assert.equal(height(), '476px', 'whatever the page is scrolled by');
  window.innerHeight = 500; assert.equal(height(), '300px');
  window.innerHeight = 900; top = 500; await run.refresh(); assert.equal(scroll.style.maxHeight, '376px', 'a note above it takes from it');
  // Growing content above moves the frame without a change of its own size; many reports make one step.
  top = 550; assert.equal(run.resize(dom.root, 3), 1); assert.equal(scroll.style.maxHeight, '326px');
  dom.get('tree-expand').dispatchEvent(new Event('click')); assert.equal(scroll.style.maxHeight, '');
});

test('a step of the diagram that is still to come does not outlive it', async t => {
  const run = await mount(t), scroll = run.dom.get('tree-scroll');
  run.paint(); run.report(scroll); run.screen.dispose();
  assert.equal(run.paint(), 0);
});

test('the expanded view holds no focus stop outside the panel, and an Escape that closed a tip leaves it', async t => {
  const run = await mount(t), { dom } = run, button = dom.get('tree-expand'), panel = dom.get('tree-panel'), holder = panel.parentElement;
  holder.setAttribute('tabindex', '0'); holder.focus();
  button.dispatchEvent(new Event('click'));
  assert.deepEqual([holder.getAttribute('tabindex'), dom.document.activeElement === button], [null, true]);
  const escape = Object.defineProperty(new Event('keydown', { cancelable: true }), 'key', { value: 'Escape' });
  escape.preventDefault(); dom.document.dispatchEvent(escape); assert.equal(button.textContent, 'Restore view');
  run.rows()[0].focus(); button.dispatchEvent(new Event('click'));
  assert.deepEqual([holder.getAttribute('tabindex'), dom.document.activeElement === run.rows()[0]], ['0', true]);
  button.dispatchEvent(new Event('click')); assert.ok(dom.document.activeElement === run.rows()[0], 'focus inside the panel stays');
});

test('Expand view fills the window and shuts off the rest of the page until Restore view, Escape or a closed tab', async t => {
  const run = await mount(t), { dom } = run, button = dom.get('tree-expand'), panel = dom.get('tree-panel');
  const toolbar = dom.get('detail-refresh'), expanded = () => [panel.getAttribute('data-expanded') !== null, button.textContent];
  // The refresh button stands for the rest of the page; the panel's own controls stay in reach.
  const rest = new Set(); for (let node = panel; node.parentElement; node = node.parentElement) for (const other of node.parentElement.children) if (other !== node) rest.add(other);
  const inert = () => [...rest].filter(node => node.inert).length, press = () => button.dispatchEvent(new Event('click'));
  assert.ok(rest.size > 0 && toolbar);
  const [already] = rest; already.inert = true;
  assert.deepEqual([button.hidden, expanded()[0]], [false, false]);
  press(); assert.deepEqual([expanded(), inert(), Boolean(panel.inert)], [[true, 'Restore view'], rest.size, false]);
  await run.refresh(); assert.deepEqual(expanded(), [true, 'Restore view'], 'a refresh keeps it');
  press(); assert.deepEqual([expanded(), inert(), already.inert], [[false, 'Expand view'], 1, true]);
  already.inert = false; run.rows()[0].focus();
  const escape = () => { const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' }); dom.document.dispatchEvent(event); return event.defaultPrevented; };
  assert.equal(escape(), false); press(); assert.deepEqual([escape(), expanded(), inert()], [true, [false, 'Expand view'], 0]);
  press(); dom.window.location.hash = '#children'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  assert.deepEqual([expanded(), inert(), button.hidden], [[false, 'Expand view'], 0, true]);
  dom.window.location.hash = '#tree'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  press(); run.serve([]); await run.refresh();
  assert.deepEqual([expanded(), inert()], [[false, 'Expand view'], 0], 'nothing to show, nothing to fill the window with');
  run.serve(loop); await run.refresh(); press(); run.screen.dispose(); assert.deepEqual([expanded()[0], inert()], [false, 0]);
});

test('Retry that goes in the expanded view leaves its focus to the diagram', async t => {
  let fail = false;
  const run = await mount(t, async () => { if (fail) throw new ApiError('http', { status: 503 }); return treePage(loop); }), { dom } = run;
  dom.get('tree-expand').dispatchEvent(new Event('click'));
  fail = true; await run.refresh(); fail = false;
  const retry = dom.get('tree-retry'); retry.focus(); retry.dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([retry.hidden, dom.document.activeElement === dom.get('tree-scroll')], [true, true]);
});

test('a result without a known name takes no part of a failure, whatever its code', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Main'), row('2', '\\Main\\L[1]\\Run\\A', { ...childOf('A'), result: { code: 1, name: 'unknown' } })]), { results: [success] });
  assert.deepEqual([run.dom.get('tree-failed').hidden, run.holds('L')], [true, '1 iteration · 1 package']);
  for (const label of ['L', 'Iteration 1']) run.find(label).dispatchEvent(new Event('click'));
  assert.deepEqual(run.figures('A.dtsx')[1], 'Unknown (1)');
  assert.deepEqual([boxesOf(run.dom)[1].dataset.result, linesOf(run.dom)[0].dataset.result, run.find('Run').getAttribute('data-calls')], ['unknown', 'unknown', 'unknown']);
});

test('a refresh updates the details of the selected row', async t => {
  const run = await mount(t); select(run, 'Prepare');
  run.serve([row('2', '\\Package\\Prepare', {
    ended_at: '2026-10-17T16:00:01.1234567Z', duration_seconds: 1 })]); await run.refresh();
  assert.equal(detailsOf(run.dom).Ended, '17:00:01.123');
});

// The frames around a row within its box, outermost first, each by its own row, a plain one in brackets.
const framesOf = (run, label) => {
  const list = [];
  for (let node = run.find(label).parentElement; node.className === 'tree-frame'; node = node.parentElement) {
    const name = run.name(node.children[0]);
    list.unshift(node.getAttribute('data-plain') === null ? name : `(${name})`);
  }
  return list;
};

test('a container or a loop stands in a frame with what it holds, closed or open; a closed iteration looks like a row', async t => {
  const inner = row('9', '\\Package\\Prepare\\Copy'), run = await mount(t, async () => treePage([...loop, inner]));
  const depth = label => String(run.find(label).parentElement.dataset.depth);
  assert.deepEqual([framesOf(run, 'Package'), framesOf(run, 'Prepare'), framesOf(run, 'Copy'), framesOf(run, 'Loop')], [[], ['Prepare'], ['Prepare'], ['Loop']]);
  const nodes = ['Loop', 'Prepare', 'Copy'].map(run.find), frame = nodes[0].parentElement;
  run.find('Loop').dispatchEvent(new Event('click'));
  assert.deepEqual([framesOf(run, 'Iteration 2'), depth('Loop'), depth('Iteration 2')], [['Loop', '(Iteration 2)'], '1', '2']);
  run.find('Iteration 2').dispatchEvent(new Event('click'));
  assert.deepEqual([framesOf(run, 'Load'), framesOf(run, 'Iteration 3')], [['Loop', 'Iteration 2'], ['Loop', '(Iteration 3)']]);
  assert.deepEqual([run.find('Loop').parentElement === frame, ...['Loop', 'Prepare', 'Copy'].map((label, index) => run.find(label) === nodes[index])], [true, true, true, true]);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Copy', 'Loop', 'Iteration 1', 'Iteration 2', 'Load', 'Iteration 3']);
});

test('opening and closing moves no row on view, so the focus stays where it is', async t => {
  const run = await mount(t), node = run.find('Loop'); select(run, 'Loop'); node.focus();
  const parent = node.parentElement; let moved = 0; const original = parent.parentElement.insertBefore;
  parent.parentElement.insertBefore = function (...args) { moved += 1; return original.apply(this, args); };
  t.after(() => { parent.parentElement.insertBefore = original; });
  assert.ok(run.key('ArrowRight')); assert.equal(node.getAttribute('aria-expanded'), 'true');
  assert.ok(run.key('ArrowLeft')); assert.equal(node.getAttribute('aria-expanded'), 'false');
  assert.deepEqual([run.dom.document.activeElement === node, moved, node.parentElement === parent], [true, 0, true]);
});

test('a refresh gives a step a frame once it holds others, and takes it away again', async t => {
  const run = await mount(t, async () => treePage([loop[0], loop[1]])); select(run, 'Prepare'); run.find('Prepare').focus();
  const node = run.find('Prepare'), focused = () => run.dom.document.activeElement === node;
  assert.deepEqual(framesOf(run, 'Prepare'), []);
  run.serve([...loop, row('9', '\\Package\\Prepare\\Copy')]); await run.refresh();
  assert.deepEqual([framesOf(run, 'Copy'), run.find('Prepare') === node, focused()], [['Prepare'], true, true]);
  run.serve(loop); await run.refresh();
  assert.deepEqual([framesOf(run, 'Prepare'), run.find('Prepare') === node, focused()], [[], true, true]);
  // No empty frame is left behind.
  const empty = []; const look = item => { for (const child of item.children) { if (child.className === 'tree-frame' && !child.children.length) empty.push(child); look(child); } };
  look(run.dom.treeDiagram); assert.deepEqual(empty, []);
});

// A layout as the stylesheet makes it: boxes of 300 px with a border of 1 px, rows of 28.5 px, or 44 px with a detail
// line, 52 px between a box and those it calls, 18 px between two boxes; the margins are the ones the view sets. A frame
// within a box has a margin of 8 px and a border of 1 px, a plain one neither.
function layOut(dom) {
  const margin = (node, side) => parseFloat(node.style[side]) || 0, rects = new Map(), scroll = dom.get('tree-scroll'), layout = { width: 300, text: 1, grown: null, reads: 0 };
  dom.window.getComputedStyle = () => ({ rowGap: '18px', columnGap: '52px' });
  const place = (branch, left, top) => {
    const [box, calls] = branch.children;
    let end = top + 1;
    const stack = (items, inset) => {
      for (const item of items) {
        if (item.dataset.treeRow !== '') {
          const edge = item.getAttribute('data-plain') === null ? 9 : 0;
          end += edge; stack(item.children, inset + edge); end += edge;
          continue;
        }
        const height = part(item, 'cell-detail').hidden && !part(item, 'tree-toggle').textContent ? 28.5 * layout.text : 44 * layout.text + (item === layout.grown ? 19.5 : 0);
        rects.set(item, { left: left + 1 + inset, top: end, width: layout.width - 2 - 2 * inset, height });
        end += height;
      }
    };
    stack(box.children, 0);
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
  const boxes = boxesOf(dom), calls = run.rows().filter(node => node.getAttribute('data-calls') !== null), found = new Map();
  const paths = pathsOf(dom);
  const caller = box => /called by (?:.*, )?(.+)$/.exec(box.getAttribute('aria-label'))?.[1];
  for (const node of calls) for (const box of boxes.filter(item => caller(item) === run.name(node))) {
    const from = layout.rect(node), to = layout.rect(box), head = layout.rect(box.children[0]);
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

test('the lines of many calls stay within 320 px, and are drawn again when the boxes change their size', async t => {
  const run = await mount(t, async () => treePage([])), { dom } = run, layout = layOut(dom);
  t.after(layout.restore);
  run.serve(Array.from({ length: 60 }, (_, n) => [row(String(n * 9 + 1), `\\Main\\Run ${n}`), row(String(n * 9 + 2), `\\Main\\Run ${n}\\C`, childOf('C')),
    row(String(n * 9 + 3), `\\Main\\Run ${n}\\C\\Work`)]).flat());
  await run.refresh();
  assert.equal(new Set(pathsOf(dom).map(path => path[2])).size, 59, 'one lane each; the first line is straight and can share');
  assert.ok(pathsOf(dom).every(([left, , lane, , end]) => left < lane && lane < end && end === 620));
  const before = pathsOf(dom);
  // A frame that only changes its height leaves every line where it is, and says whether there is something to drag.
  const scroll = dom.get('tree-scroll'); Object.assign(scroll, { clientWidth: 800, clientHeight: 100, scrollWidth: 800, scrollHeight: 100 });
  layout.reads = 0; run.resize(); assert.deepEqual([layout.reads, pathsOf(dom), scroll.getAttribute('data-pannable')], [0, before, null]);
  scroll.scrollHeight = 900; run.resize(); assert.deepEqual([layout.reads, scroll.getAttribute('data-pannable')], [0, '']);
  // Wider boxes, and then larger text, in the same frame.
  const [box] = boxesOf(dom); layout.width = 380; run.resize(box);
  assert.deepEqual(pathsOf(dom), before.map(([left, y1, lane, y2, end]) => [left + 80, y1, lane + 80, y2, end + 80]));
  layout.text = 1.5; run.resize(box);
  const starts = run.rows().filter(node => node.getAttribute('data-calls') !== null).map(node => middle(layout.rect(node)));
  assert.deepEqual(pathsOf(dom).map(path => path[1]), starts); assert.notEqual(starts[1], before[1][1]);
});

test('a row that grows in a box beside a taller one takes the lines beneath it along; closed and cleared boxes are watched no more', async t => {
  const run = await mount(t, async () => treePage([])), { dom } = run, layout = layOut(dom), watched = () => run.observed().filter(node => node.className === 'tree-box').length;
  t.after(layout.restore);
  const rows = [row('1', '\\Main\\Run'), row('2', '\\Main\\Run\\C', childOf('C')), ...Array.from({ length: 12 }, (_, n) => row(String(n + 3), `\\Main\\Run\\C\\S${n}`))];
  run.serve(rows); await run.refresh();
  const [box] = boxesOf(dom), start = () => pathsOf(dom)[0][1], [first] = run.rows(), before = start();
  layout.reads = 0; run.resize(box); assert.deepEqual([layout.reads, start()], [0, before], 'the same size draws nothing');
  layout.width = 300.1; run.resize(box); assert.equal(pathsOf(dom)[0][0], 300.1, 'fractions add up over many boxes');
  layout.width = 300.001; run.resize(box); assert.equal(pathsOf(dom)[0][0], 300.001);
  layout.reads = 0; layout.width = 300.003; run.resize(box); assert.equal(layout.reads, 0, 'rounding draws nothing'); layout.width = 300;
  layout.grown = first; run.resize(box); assert.equal(start(), before + 19.5);
  layout.reads = 0; run.resize(); assert.equal(layout.reads, 0, 'drawn once');
  assert.equal(watched(), 2);
  first.dispatchEvent(new Event('click')); assert.equal(watched(), 1);
  run.serve([]); await run.refresh(); assert.equal(watched(), 0);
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
  assert.ok(run.dom.document.activeElement === run.find('Work'));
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
  Object.assign(scroll, { scrollWidth: 900, clientWidth: 800 }); run.resize(); assert.equal(scroll.getAttribute('data-pannable'), null, 'nor a long message');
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
    part(run.find('Child.dtsx'), 'tree-result').dataset.result, run.figures('Child.dtsx')[1]].map(String);
  assert.deepEqual(look(), ['incomplete', '', 'incomplete', 'End unconfirmed']);
  // Fields that belong to the other kind of observation say nothing.
  start = child('5', { ...at, ...done, statistics_id: '9', result: failure, name: 'Other' }); await run.refresh();
  assert.deepEqual(look(), ['complete', '', 'complete', 'Start/end recorded']);
  rows = [loop[0], row('8', at.execution_path, { ...childOf('Child'), observation_id: '5', state: 'incomplete', result: failure })];
  await run.refresh(); assert.deepEqual(look(), ['1', '1', '1', 'Failure']);
});

test('several starts of one package are listed beneath it, each with its own state', async t => {
  const at = { execution_path: '\\Package\\Run\\Child', source_name: 'Child' };
  const run = await mount(t, async () => treePage([loop[0]]), { base: () => runningDetailResponse('17'), starts: [child('6', at),
    child('5', { ...at, ended_at: wireTime, duration_seconds: 0, state: 'complete' })] });
  assert.deepEqual(run.rows().slice(-3).map(node => [run.name(node), detailOf(node), part(node, 'tree-result').textContent]),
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
  assert.deepEqual([part(run.find('Child.dtsx'), 'tree-result').textContent, part(run.find('Child.dtsx'), 'tree-result').dataset.result], ['', '']);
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
  part(run.find('Child.dtsx'), 'tree-toggle').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Run', 'Child.dtsx']);
  await run.refresh(); assert.deepEqual(run.names(), ['Package', 'Run', 'Child.dtsx']);
  assert.equal(run.dom.get('tree-status').textContent, 'More package starts are recorded');
});
