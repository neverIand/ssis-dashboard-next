import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { mountTreeTab } from '../src/tree-tab.js';
import * as recordedView from '../src/render-tree.js';
import * as view from '../src/render-step-timeline.js';
import { deferred } from './fixtures.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';
import { child, childPage } from './child-fixture.js';
import { eventMetadata } from './event-fixture.js';
import { Node } from './overview-dom.js';

const settle = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const press = node => node.dispatchEvent(new Event('click'));
const success = { code: 0, name: 'success' }, failure = { code: 1, name: 'failure' };
const at = seconds => new Date(Date.UTC(2026, 11, 30, 2, 0, 0) + seconds * 1000).toISOString().replace('Z', '0000Z');
let ids = 0;
const row = (path, from, to, changes = {}) => executable(String(ids += 1), { name: path.split('\\').at(-1), execution_path: path, package_path: '',
  started_at: at(from), ended_at: to === null ? null : at(to), duration_seconds: to === null ? null : to - from, result: success, ...changes });
const loop = count => Array.from({ length: count }, (_, index) =>
  row(`\\Package\\Loop[${index + 1}]\\Load`, 20 + index * 10, 28 + index * 10, { result: index === 1 ? failure : success }));
const rowsOf = (count = 4) => [row('\\Package\\Prepare', 0, 10), ...loop(count), row('\\Package\\Loop', 20, 20 + count * 10, { result: failure }), row('\\Package', 0, 100, { result: failure })];

// 1,000 px of time on view beside 300 px of names and 100 px of durations.
async function mount(t, rows = rowsOf(), { meta = {}, calls = null, execution = {}, loadTime = async () => view, loadFile } = {}) {
  Object.defineProperty(Node.prototype, 'offsetWidth', { configurable: true, get() { return { 'time-name': 300, 'time-length': 100 }[this.className] ?? 0; } });
  Object.defineProperty(Node.prototype, 'offsetHeight', { configurable: true, get() { return 0; } });
  t.after(() => { delete Node.prototype.offsetWidth; delete Node.prototype.offsetHeight; });
  const dom = detailDOM(), get = key => dom.get(`time-${key}`), frames = [], opened = [];
  let resized = null;
  // The last one to be made is that of the timeline.
  dom.window.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} unobserve() {} disconnect() {} };
  dom.window.requestAnimationFrame = callback => frames.push(callback);
  dom.window.cancelAnimationFrame = () => { frames.length = 0; };
  get('scroll').clientWidth = 1400; get('scroll').clientHeight = 400;
  const tab = mountTreeTab(dom.root, { metadata: { ...eventMetadata(), display_timezone: 'UTC' }, actions: { toggle() {}, retry() {}, events: chosen => opened.push(chosen) },
    load: async () => recordedView, loadTime, loadFile });
  t.after(() => tab.dispose());
  const data = { ...detailResponse('17').data, started_at: at(0), ended_at: at(100), ...execution };
  const state = { open: true, phase: 'ready', page: executablePage(rows, { sort: 'statistics_id', limit: 200, ...meta }), calls, error: null, notice: '' };
  tab.render(state, false, data); await settle();
  press(dom.get('tree-to-time')); await settle();
  const all = (node, name) => node.children.flatMap(item => [...item.className === name ? [item] : [], ...all(item, name)]);
  const list = () => all(get('diagram'), 'time-row'), one = (node, name) => all(node, name)[0];
  const name = node => one(node, 'time-label').textContent, find = label => list().find(node => name(node) === label);
  return { dom, get, tab, state, data, opened, all, one, list, find, names: () => list().map(name),
    note: label => one(find(label), 'time-note').textContent, bars: label => [...all(find(label), 'time-bar'), ...all(find(label), 'time-pass')],
    span: () => Number.parseFloat(get('diagram').children[0].style['--span']), labels: () => one(get('diagram'), 'time-labels').children.map(node => node.textContent),
    toggle: label => { const event = new Event('click'); Object.defineProperty(event, 'target', { value: one(find(label), 'time-toggle') }); find(label).dispatchEvent(event); },
    part(label, index) { const event = new Event('click'); Object.defineProperty(event, 'target', { value: all(find(label), 'time-pass')[index] }); find(label).dispatchEvent(event); },
    select: label => find(label).focus() ?? find(label).dispatchEvent(new Event('focus')),
    key(value) { const event = new Event('keydown', { cancelable: true }), node = dom.document.activeElement; Object.defineProperty(event, 'key', { value }); node.dispatchEvent(event);
      const next = dom.document.activeElement; if (next !== node) next.dispatchEvent(new Event('focus')); return event.defaultPrevented; },
    frame() { for (const callback of frames.splice(0)) callback(); }, resize() { resized(); this.frame(); },
    async render(changes, busy = false, next = data) { Object.assign(state, changes); tab.render(state, busy, next); await settle(); } };
}
const place = ({ style }) => [style.left, style.width].map(value => Math.round(Number.parseFloat(value) * 100) / 100);

test('each step has a row with its result, its time and a bar at its place in the execution', async t => {
  const run = await mount(t);
  assert.deepEqual([run.dom.get('tree-panel').hidden, run.get('panel').hidden], [true, false]);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
  const prepare = run.find('Prepare'), [bar] = run.bars('Prepare');
  assert.deepEqual(place(bar), [0, 10]);
  assert.deepEqual([bar.dataset.result, bar.dataset.group, bar.title], ['0', undefined, 'Started 02:00:00\nEnded 02:00:10']);
  assert.equal(run.one(prepare, 'time-length').textContent, '10 s');
  assert.equal(run.one(prepare, 'visually-hidden').textContent, 'Success');
  assert.equal(run.all(prepare, 'visually-hidden')[1].textContent, '02:00:00 to 02:00:10');
  assert.equal(run.bars('Package')[0].dataset.group, '');
  assert.deepEqual([prepare.getAttribute('role'), prepare.getAttribute('aria-level'), prepare.getAttribute('aria-expanded')], ['row', '2', null]);
  assert.equal(run.get('status').textContent, '7 rows');
  assert.equal(run.span(), 1000);
  assert.deepEqual(run.labels(), ['02:00:00', '02:00:10', '02:00:20', '02:00:30', '02:00:40', '02:00:50', '02:01:00', '02:01:10', '02:01:20', '02:01:30']);
});

test('a loop has a part for each iteration, and opens at the one that is pressed', async t => {
  const run = await mount(t);
  assert.equal(run.note('Loop'), '4 iterations · 1 failed');
  const parts = run.bars('Loop');
  assert.deepEqual(parts.map(place), [[20, 8], [30, 8], [40, 8], [50, 8]]);
  assert.deepEqual(parts.map(({ dataset }) => dataset.failed), [undefined, '', undefined, undefined]);
  run.toggle('Loop');
  const at = () => run.one(run.find('Loop'), 'time-turn').children[1], load = () => place(run.bars('Load')[0])[0];
  assert.deepEqual([at().textContent, at().getAttribute('aria-label'), load()], ['2 of 4', 'Iteration 2 of 4, failure recorded', 30]);
  assert.equal(run.note('Loop'), '', 'the buttons say how many there are');
  run.part('Loop', 2);
  assert.deepEqual([at().textContent, load(), run.bars('Loop').map(({ dataset }) => dataset.chosen)], ['3 of 4', 40, [undefined, undefined, '', undefined]]);
  const [back, , next] = run.one(run.find('Loop'), 'time-turn').children;
  press(next); assert.deepEqual([at().textContent, next.getAttribute('aria-disabled')], ['4 of 4', 'true']);
  press(next); assert.equal(at().textContent, '4 of 4');
  press(back); press(back); press(back); assert.deepEqual([at().textContent, back.getAttribute('aria-disabled')], ['1 of 4', 'true']);
  run.toggle('Loop'); assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
});

test('the selected step passes to its like in another iteration, and stays when a refresh brings a newer one', async t => {
  const run = await mount(t); run.part('Loop', 3); run.select('Load');
  const path = () => run.get('current').children[0].children[6].children[1].textContent;
  assert.equal(path(), '\\Package\\Loop[4]\\Load');
  press(run.one(run.find('Loop'), 'time-turn').children[0]);
  assert.equal(path(), '\\Package\\Loop[3]\\Load');
  // Without a selected step the loop would follow its newest iteration.
  press(run.one(run.find('Loop'), 'time-turn').children[2]);
  await run.render({ page: executablePage(rowsOf(5), { sort: 'statistics_id' }) });
  assert.deepEqual([path(), run.one(run.find('Loop'), 'time-turn').children[1].textContent], ['\\Package\\Loop[4]\\Load', '4 of 5']);
});

test('a loop without a selected step in it follows its newest iteration', async t => {
  const run = await mount(t); run.part('Loop', 3);
  await run.render({ page: executablePage(rowsOf(5), { sort: 'statistics_id' }) });
  assert.equal(run.one(run.find('Loop'), 'time-turn').children[1].textContent, '5 of 5');
});

test('the details give the selected step in full and lead to its events', async t => {
  const run = await mount(t);
  assert.equal(run.get('current').hidden, true);
  run.select('Loop');
  const values = () => run.get('current').children[0].children.map(group => group.children[1].textContent), button = run.get('current').children[1];
  assert.equal(run.get('current').hidden, false);
  assert.deepEqual(values().slice(0, 5), ['Loop', 'Failure', '02:00:20', '02:01:00', '40 s']);
  press(button);
  assert.deepEqual([button.textContent, run.opened], ['Show errors', [{ path: '\\Package\\Loop', kind: 'errors' }]]);
});

test('several rows of one step have a bar each, and one without a row of its own is told apart', async t => {
  const run = await mount(t, [row('\\Package\\Twice', 0, 10), row('\\Package\\Twice', 50, 60), row('\\Package\\Group\\A', 20, 30)]);
  assert.deepEqual(run.bars('Twice').map(place), [[0, 10], [50, 10]]);
  assert.deepEqual([run.note('Twice'), run.one(run.find('Twice'), 'time-length').textContent], ['2 rows', '']);
  run.select('Twice'); assert.equal(run.get('current').children[0].children[1].children[1].textContent, '2 rows, see Recorded');
  const [group] = run.bars('Group');
  assert.deepEqual([place(group), group.dataset.none, run.note('Group'), run.one(run.find('Group'), 'time-length').textContent], [[20, 10], '', 'no row loaded', '']);
});

test('a package start without a confirmed end has a bar without an end, and no result', async t => {
  const starts = childPage([child('9', { execution_path: '\\Package\\Run\\Child', started_at: at(40) })]);
  const run = await mount(t, [row('\\Package\\Prepare', 0, 10), row('\\Package\\Run\\Child\\Work', 41, 80, { package_name: 'Child.dtsx' })], { calls: starts, execution: { ended_at: null, status: { code: 2, name: 'running' } } });
  const [bar] = run.bars('Child.dtsx');
  assert.deepEqual([bar.dataset.result, bar.dataset.open, bar.dataset.group, place(bar)], ['incomplete', '', '', [50, 0]]);
  assert.equal(run.all(run.get('diagram'), 'time-gap').length, 0);
});

test('times without a step are marked, with a legend, once the execution has ended', async t => {
  const run = await mount(t, [row('\\Package\\A', 0, 20), row('\\Package\\B', 60, 100)]);
  const gaps = () => run.all(run.get('diagram'), 'time-gap').map(({ style }) => [style.left, style.width]);
  assert.deepEqual([gaps(), run.one(run.get('diagram'), 'time-legend').hidden], [[['200px', '400px']], false]);
  await run.render({ page: executablePage([row('\\Package\\A', 0, 20), row('\\Package\\B', 60, 100)], { has_more: true }) });
  assert.deepEqual([gaps(), run.one(run.get('diagram'), 'time-legend').hidden], [[], true]);
  assert.equal(run.get('partial').textContent, 'Partial data: only the first 2 executables are loaded.');
});

test('a time without a step is claimed only once the steps and package starts were read after the end', async t => {
  const early = executablePage([row('\\Package\\A', 0, 10)]), running = { ended_at: null, status: { code: 2, name: 'running' } };
  const starts = childPage([]), over = { ended_at: at(100), status: { code: 4, name: 'failed' } };
  const run = await mount(t, [row('\\Package\\A', 0, 10)], { calls: starts, execution: running });
  const gaps = () => run.all(run.get('diagram'), 'time-gap').length, detail = { ...run.data, ...over };
  // The execution is read first: its end is known while the steps are still those from before.
  await run.render({ page: early }, true, detail); assert.equal(gaps(), 0);
  await run.render({ error: new ApiError('network_error'), stale: true }, false, detail); assert.equal(gaps(), 0, 'the refresh failed');
  const late = executablePage([row('\\Package\\A', 0, 10), row('\\Package\\B', 90, 100)]);
  await run.render({ error: null, stale: false, page: late }, true, detail); assert.equal(gaps(), 0, 'the package starts are still to come');
  await run.render({}, false, detail); assert.equal(gaps(), 1);
  assert.equal(run.one(run.get('diagram'), 'time-legend').hidden, false);
  await run.render({}, true, detail); assert.equal(gaps(), 1, 'a later refresh does not make it flicker');
  for (const change of [{ callsError: new ApiError('network_error') }, { calls: childPage([], { has_unidentified_starts: true }) }, { calls: null }]) {
    await run.render({ callsError: null, calls: starts }, false, detail); assert.equal(gaps(), 1);
    await run.render(change, false, detail); assert.equal(gaps(), 0, Object.keys(change)[0]);
  }
});

test('a loop with one or two iterations has a part for each too, and lists them once open', async t => {
  const run = await mount(t, [row('\\Package\\Loop[1]\\Load', 0, 10), row('\\Package\\Loop[2]\\Load', 30, 60, { result: failure })]);
  assert.deepEqual(run.bars('Loop').map(node => [...place(node), node.dataset.failed]), [[0, 10, undefined], [30, 30, '']]);
  run.part('Loop', 1);
  assert.deepEqual(run.names(), ['Package', 'Loop', 'Iteration 1', 'Iteration 2', 'Load'], 'the one that was pressed is open');
  run.toggle('Iteration 2');
  // Selected in the list, a step stays selected when a third iteration makes the loop show one at a time.
  run.toggle('Iteration 1'); run.select('Load');
  await run.render({ page: executablePage([row('\\Package\\Loop[1]\\Load', 0, 10), row('\\Package\\Loop[2]\\Load', 30, 60, { result: failure }), row('\\Package\\Loop[3]\\Load', 60, 70)]) });
  assert.equal(run.get('current').children[0].children[6].children[1].textContent, '\\Package\\Loop[1]\\Load');
  assert.equal(run.one(run.find('Loop'), 'time-turn').children[1].textContent, '1 of 3');
});

test('a step selected in a list of iterations stays selected when the third one arrives while another view shows', async t => {
  const rows = n => Array.from({ length: n }, (_, index) => row(`\\Package\\Loop[${index + 1}]\\Load`, index * 10, index * 10 + 5, { result: index === 1 ? failure : success }));
  const run = await mount(t, rows(2)); run.part('Loop', 0); run.select('Load');
  press(run.get('to-recorded'));
  await run.render({ page: executablePage(rows(3)) });
  press(run.dom.get('tree-to-time')); await settle();
  assert.equal(run.get('current').children[0].children[6].children[1].textContent, '\\Package\\Loop[1]\\Load');
  assert.equal(run.one(run.find('Loop'), 'time-turn').children[1].textContent, '1 of 3');
});

test('a row that a package shares with its call gives the times of both', async t => {
  const run = await mount(t, [row('\\Package\\Run\\Child\\Work', 11, 59, { package_name: 'Child.dtsx' }),
    row('\\Package\\Run\\Child', 10.5, 59.5, { package_name: 'Child.dtsx', package_path: '\\Package' }), row('\\Package\\Run', 10, 60)]);
  assert.deepEqual([run.names(), run.note('Run')], [['Package', 'Run', 'Work'], 'Child.dtsx']);
  assert.match(run.bars('Run')[0].title, /^Started 02:00:10\nEnded 02:01:00\nChild\.dtsx\nStarted 02:00:10\.5\d*\nEnded 02:00:59\.5\d*$/);
});

test('iterations are counted as they are recorded, and a step says which one it belongs to', async t => {
  const run = await mount(t, [1, 5, 7].map(n => row(`\\Package\\Loop[${n}]\\Load`, n * 10, n * 10 + 5)));
  run.part('Loop', 1);
  const words = run.one(run.find('Loop'), 'time-turn').children[1];
  assert.deepEqual([words.textContent, words.getAttribute('aria-label')], ['[5] 2 of 3', 'Iteration 5, 2 of 3']);
  assert.equal(run.all(run.find('Load'), 'visually-hidden')[1].textContent, 'Iteration 5. 02:00:50 to 02:00:55');
});

test('zooming keeps the selected bar in its place, and the whole execution comes back in one press', async t => {
  const rows = rowsOf(); Object.assign(rows[4], { ended_at: at(60), duration_seconds: 10 });   // the last iteration
  const run = await mount(t, rows), scroll = run.get('scroll'), pressed = () => run.get('whole').getAttribute('aria-pressed');
  assert.deepEqual([run.get('out').disabled, run.get('step').disabled, pressed()], [true, true, 'true']);
  run.select('Prepare');
  press(run.get('in'));   // its middle, 5 s, was at 50 px
  assert.deepEqual([run.span(), scroll.scrollLeft, pressed(), run.get('out').disabled], [2000, 50, 'false', false]);
  press(run.get('out')); assert.deepEqual([run.span(), scroll.scrollLeft, pressed()], [1000, 0, 'true']);
  run.select('Loop'); press(run.get('step'));   // its iterations, 40 s, take four fifths of the width
  assert.deepEqual([run.span(), scroll.scrollLeft], [2000, 300]);
  assert.equal(run.one(run.get('diagram'), 'time-overview').hidden, false);
  assert.deepEqual(place(run.one(run.get('diagram'), 'time-window')), [15, 50]);
  press(run.get('whole')); assert.deepEqual([run.span(), run.one(run.get('diagram'), 'time-overview').hidden], [1000, true]);
  for (let time = 0; time < 12; time += 1) press(run.get('in'));
  assert.deepEqual([run.span(), run.get('in').disabled], [20000, true], 'at most 200 px a second');
});

test('a bar outside the part on view has an arrow on its side, and going to its row brings it on view', async t => {
  const run = await mount(t), scroll = run.get('scroll');
  run.select('Prepare'); press(run.get('step'));
  const sides = () => run.list().map(node => node.getAttribute('data-off'));
  assert.deepEqual(sides(), [null, null, 'after']);
  run.select('Loop'); assert.deepEqual([scroll.scrollLeft, sides()], [1500, [null, 'before', null]]);
  scroll.scrollLeft = 0; scroll.dispatchEvent(new Event('scroll')); run.frame();
  assert.deepEqual(sides(), [null, null, 'after']);
  const [mark] = run.one(run.get('diagram'), 'time-labels').children;
  scroll.scrollTop = 20; scroll.dispatchEvent(new Event('scroll')); run.frame();
  assert.ok(run.one(run.get('diagram'), 'time-labels').children[0] === mark, 'nothing is drawn anew for rows that move up');
  await run.render({ page: executablePage(rowsOf(), { sort: 'statistics_id' }) });
  assert.equal(scroll.scrollLeft, 0, 'a refresh moves nothing');
});

test('the arrow and the way to a loop go by its iterations, not by the longer time of the loop itself', async t => {
  const run = await mount(t, [row('\\Package\\Loop[1]\\Load', 0, 5), row('\\Package\\Loop[2]\\Load', 10, 15), row('\\Package\\Loop', 0, 100),
    row('\\Package\\Other', 70, 80), row('\\Package', 0, 100)]);
  run.select('Other'); press(run.get('step'));
  assert.equal(run.find('Loop').getAttribute('data-off'), 'before');
  run.select('Loop');
  assert.equal(run.find('Loop').getAttribute('data-off'), null);
  assert.ok(run.get('scroll').scrollLeft < 15 / 100 * run.span());
});

test('between two iterations or two rows of a step the arrow points to the nearer one, and selecting the row goes there', async t => {
  const twice = [[0, 5], [90, 95]].map(([from, to]) => row('\\Package\\Twice', from, to));
  const run = await mount(t, [row('\\Package\\Loop[1]\\Load', 0, 5), row('\\Package\\Loop[2]\\Load', 88, 95), ...twice,
    row('\\Package\\Early', 40, 50), row('\\Package\\Late', 50, 60), row('\\Package', 0, 100)]);
  const side = label => run.find(label).getAttribute('data-off'), left = () => Math.round(run.get('scroll').scrollLeft / run.span() * 100);
  for (const [label, away, starts] of [['Early', 'before', false], ['Late', 'after', true]]) for (const name of ['Loop', 'Twice']) {
    run.select(label); press(run.get('step'));
    assert.deepEqual([side('Loop'), side('Twice'), side(label)], [away, away, null], label);
    run.select(name); assert.equal(side(name), null, name);
    assert.equal(left() > 50, starts, 'the nearer one');
  }
});

test('leaving the expanded view brings the selected row back on view, also after Fit step and from a button in a row', async t => {
  const run = await mount(t), moved = [], expand = run.get('expand'), step = run.get('step');
  const escape = () => { const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' }); run.dom.document.dispatchEvent(event); };
  const watch = (name, node) => { node.scrollIntoView = options => moved.push([name, options.block, options.inline]); };
  const label = run.names().at(-1);
  run.select(label); watch('row', run.find(label)); watch('control', step);
  press(expand); step.focus(); press(step); assert.deepEqual(moved, []);
  escape(); assert.deepEqual(moved.splice(0), [['row', 'nearest', 'nearest']]);
  assert.ok(run.dom.document.activeElement === step, 'the focus stays');
  press(expand); run.select(label); escape(); assert.deepEqual(moved.splice(0), [['row', 'nearest', 'nearest']]);
  // A button of a loop that has the focus is what the user is at.
  if (run.find('Loop').getAttribute('aria-expanded') !== 'true') run.toggle('Loop');
  run.select('Loop'); run.key('ArrowRight'); const back = run.dom.document.activeElement;
  assert.equal(back.getAttribute('aria-label'), 'Previous iteration'); watch('button', back); watch('row', run.find('Loop'));
  press(expand); escape(); assert.deepEqual(moved.splice(0), [['row', 'nearest', 'nearest'], ['button', 'nearest', 'nearest']], 'the button last');
  // What leaves the view by itself moves nothing.
  step.focus(); press(expand); press(run.get('to-recorded')); assert.deepEqual([run.get('panel').getAttribute('data-expanded'), moved], [null, []]);
});

test('a view that comes back shows the selected row again until its read is over, and leaves the time on view', async t => {
  const steps = count => rowsOf().concat(Array.from({ length: count }, (_, n) => row(`\\Package\\Step ${n}`, 60 + n, 61 + n)));
  const run = await mount(t, steps(30)), scroll = run.get('scroll'), proto = Node.prototype, original = proto.getBoundingClientRect;
  scroll.clientHeight = 200; t.after(() => { proto.getBoundingClientRect = original; });
  proto.getBoundingClientRect = function () { const at = this.className === 'time-row' ? run.list().indexOf(this) * 26 - scroll.scrollTop : 0; return { left: 0, top: at, height: 26, bottom: at + 26, width: 800 }; };
  const place = () => run.list().findIndex(node => node.getAttribute('aria-selected') === 'true') * 26 + 26 - 200;
  run.select('Step 25'); press(run.get('step')); const seen = place(); assert.ok(seen > 0); assert.equal(scroll.scrollTop, seen);
  scroll.scrollLeft = 40; scroll.dispatchEvent(new Event('scroll')); run.frame();
  const back = () => { scroll.scrollTop = 0; press(run.dom.get('tree-to-time')); };
  press(run.get('to-recorded')); back(); assert.deepEqual([scroll.scrollTop, scroll.scrollLeft], [seen, 40]);
  // Moved by the user, a refresh leaves it.
  scroll.scrollTop = 0; await run.render({}, true); await run.render({ page: executablePage(steps(31), { sort: 'statistics_id', limit: 200 }) }); assert.equal(scroll.scrollTop, 0);
  // From another tab the old rows show at first, and those of the read may push the row away.
  await run.render({ open: false }); scroll.scrollTop = 0; await run.render({ open: true }, true); assert.equal(scroll.scrollTop, place());
  const more = [row('\\Package\\Between', 20, 21), row('\\Package\\Between 2', 21, 22)];
  await run.render({ page: executablePage([...steps(31), ...more], { sort: 'statistics_id', limit: 200 }) }); assert.equal(place(), seen + 52); assert.equal(scroll.scrollTop, seen + 52);
  scroll.scrollTop = 0; await run.render({}, true); await run.render({}); assert.equal(scroll.scrollTop, 0, 'only once');
  // The tab can be shown after its views are rendered: without a size nothing is brought back yet.
  await run.render({ open: false }); scroll.clientHeight = 0; await run.render({ open: true }); assert.equal(scroll.scrollTop, 0);
  scroll.clientHeight = 200; run.resize(); assert.equal(scroll.scrollTop, place()); scroll.scrollTop = 0; run.resize(); assert.equal(scroll.scrollTop, 0);
  // Whoever moves or uses the diagram while the read is under way keeps it where it is, however the read ends.
  for (const [by, end] of [['wheel', {}], ['mousedown', { error: Object.assign(new Error('Busy'), { status: 503 }) }], ['touchstart', {}], ['keydown', {}]]) {
    await run.render({ open: false, error: null }); scroll.scrollTop = 0; await run.render({ open: true }, true); assert.equal(scroll.scrollTop, place(), by);
    scroll.dispatchEvent(new Event(by)); scroll.scrollTop = 0; run.resize(); assert.equal(scroll.scrollTop, 0, by);
    await run.render(end); assert.equal(scroll.scrollTop, 0, by);
  }
  // What was used before the view went does not count.
  await run.render({ open: false, error: null }); scroll.dispatchEvent(new Event('wheel')); await run.render({ open: true }); assert.equal(scroll.scrollTop, place());
});

test('the page stays where it is when one view takes the place of another', async t => {
  const run = await mount(t), { window } = run.dom, panel = run.get('panel');
  let hidden = panel.hidden;
  // While a view goes the page is short, and the browser takes it to the top.
  Object.defineProperty(panel, 'hidden', { get: () => hidden, set(value) { hidden = value; window.scrollY = 0; } });
  for (const button of [run.get('to-recorded'), run.dom.get('tree-to-time')]) { window.scrollY = 131; press(button); assert.equal(window.scrollY, 131); }
});

test('the page goes back to its place once a view that is still loading has its diagram, unless the user moves it', async t => {
  for (const [what, expected] of [['', 131], ['scrolls', 0], ['moves sideways', 0], ['switches', 131], ['reads', 131]]) {
    const gate = Promise.withResolvers(), run = await mount(t, rowsOf(), { loadTime: () => gate.promise }), { window } = run.dom;
    const panel = run.get('panel');
    let most = 1000, hidden = panel.hidden;
    window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
    // The loading message is short, and the browser takes the page to the top.
    Object.defineProperty(panel, 'hidden', { get: () => hidden, set(value) { hidden = value; window.scrollY = Math.min(window.scrollY, most); } });
    press(run.get('to-recorded')); window.scrollY = 131;
    most = 0; press(run.dom.get('tree-to-time')); assert.equal(window.scrollY, 0);
    // Only what is on screen counts as loading.
    assert.equal(run.tab.loading(), true); await run.render({ open: false }); assert.equal(run.tab.loading(), false); await run.render({ open: true });
    if (what === 'scrolls') for (const y of [40, 0]) { window.scrollY = y; window.dispatchEvent(new Event('scroll')); }
    if (what === 'switches') { most = 1000; press(run.get('to-recorded')); assert.equal(window.scrollY, 131, 'which is long enough again'); most = 0; press(run.dom.get('tree-to-time')); }
    if (what === 'moves sideways') { window.scrollX = 40; window.dispatchEvent(new Event('scroll')); }
    if (what === 'reads') await run.render({}, true);
    window.dispatchEvent(new Event('scroll'));   // the browser reports its own move as well
    most = 1000; gate.resolve(view); await settle(); assert.equal(window.scrollY, expected, what);
    assert.equal(window.scrollX, what === 'moves sideways' ? 40 : 0);
    // A refresh leaves the page where it is.
    window.scrollY = 10; await run.render({}); assert.equal(window.scrollY, 10);
  }
});

test('a view that fits in the window leaves the place of the page to the view after it, unless the user scrolls', async t => {
  const run = await mount(t), { window } = run.dom, recorded = run.dom.get('tree-panel');
  let most = 1000, { hidden } = recorded;
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  Object.defineProperty(recorded, 'hidden', { get: () => hidden, set(value) { hidden = value; window.scrollY = Math.min(window.scrollY, most); } });
  const scrolled = (...ways) => { for (const y of ways) { window.scrollY = y; window.dispatchEvent(new Event('scroll')); } };
  const there = end => { window.scrollY = 131; most = end; press(run.get('to-recorded')); scrolled(window.scrollY); };
  const back = () => { most = 1000; press(run.dom.get('tree-to-time')); return window.scrollY; };
  for (const end of [0, 56]) {
    there(end); assert.equal(window.scrollY, end);
    // Until then nothing moves it, also when a refresh makes this view longer.
    most = 1000; await run.render({}, true); await run.render({}); assert.equal(window.scrollY, end);
    assert.equal(back(), 131);
  }
  // Nor does a view that is still loading lose it, when the page moves as far as that one goes.
  const gate = Promise.withResolvers(), other = await mount(t, rowsOf(), { loadFile: () => gate.promise }), { window: page } = other.dom;
  let room = 1000, away = true;
  page.scrollTo = (x, y) => { page.scrollY = Math.min(y, room); };
  Object.defineProperty(other.dom.get('file-panel'), 'hidden', { get: () => away, set(value) { away = value; page.scrollY = Math.min(page.scrollY, room); } });
  page.scrollY = 131; room = 0; press(other.get('to-file')); room = 56; gate.reject(new TypeError('gone')); await settle(); page.dispatchEvent(new Event('scroll'));
  assert.equal(page.scrollY, 56); room = 1000; press(other.dom.get('file-to-time')); assert.equal(page.scrollY, 131);
  there(56); scrolled(20); assert.equal(back(), 20, 'the user has chosen another place');
  there(56); scrolled(20, 56); assert.equal(back(), 56, 'also one that is the same again');
});

test('a view that has loaded after the user went on to another one does not move the page', async t => {
  const gate = Promise.withResolvers(), run = await mount(t, rowsOf(), { loadFile: () => gate.promise }), { window } = run.dom;
  let most = 1000;
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  Object.defineProperty(run.dom.get('file-panel'), 'hidden', { get: () => run.hidden ?? true, set(value) { run.hidden = value; window.scrollY = Math.min(window.scrollY, most); } });
  window.scrollY = 131; most = 0; press(run.get('to-file')); assert.equal(window.scrollY, 0);
  most = 56; press(run.dom.get('file-to-time')); assert.equal(window.scrollY, 56, 'as far as this one goes');
  // The user opens a group, which makes the page longer.
  most = 1000; gate.reject(new TypeError('gone')); await settle(); assert.equal(window.scrollY, 56);
  press(run.get('to-recorded')); assert.equal(window.scrollY, 131, 'but the next change of the view still does');
});

test('a view that loads while it is hidden does not move the page of the one on screen during a read', async t => {
  const gate = Promise.withResolvers(), run = await mount(t, rowsOf(), { loadFile: () => gate.promise }), { window } = run.dom;
  let most = 0;
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  Object.defineProperty(run.dom.get('file-panel'), 'hidden', { get: () => run.hidden ?? true, set(value) { run.hidden = value; window.scrollY = Math.min(window.scrollY, most); } });
  window.scrollY = 131; press(run.get('to-file')); await run.render({}, true); assert.equal(window.scrollY, 0);
  most = 56; press(run.dom.get('file-to-time')); assert.equal(window.scrollY, 56);
  most = 1000; gate.reject(new TypeError('gone')); await settle(); assert.equal(window.scrollY, 56);
});

test('a package that has only started keeps the choice when the view comes back, unless the user makes another one', async t => {
  const calls = childPage([child('9', { execution_path: '\\Package\\Run\\Child', started_at: at(40) })]), running = { ended_at: null, status: { code: 2, name: 'running' } };
  const run = await mount(t, [row('\\Package\\Prepare', 0, 10)], { calls, execution: running }), chosen = () => run.names()[run.list().findIndex(node => node.getAttribute('aria-selected') === 'true')];
  const label = run.names().at(-1), detail = { ...run.data, ...running }; assert.match(label, /Child/);
  for (const [other, expected] of [[null, label], ['Prepare', 'Prepare']]) {
    run.select(label); await run.render({ open: false }, false, detail); await run.render({ open: true, calls: null }, true, detail);
    assert.equal(run.names().includes(label), false); assert.notEqual(chosen(), label);
    if (other) run.select(other);
    await run.render({ calls }, false, detail); assert.equal(chosen(), expected);
  }
  // One that is not there once the read is over is given up, also where the starts could not be read.
  run.select(label); await run.render({ open: false }, false, detail); await run.render({ open: true, calls: null }, true, detail);
  await run.render({ callsError: new ApiError('timeout') }, false, detail); const first = chosen(); assert.notEqual(first, label);
  await run.render({ callsError: null }, true, detail); await run.render({ calls }, false, detail); assert.deepEqual([chosen(), run.names().includes(label)], [first, true]);
  // Nor does it come back to a view that was not on screen when that read ended.
  run.select(label); await run.render({ open: false }, false, detail); await run.render({ open: true, calls: null }, true, detail); press(run.get('to-recorded'));
  await run.render({ callsError: new ApiError('timeout') }, false, detail); await run.render({ calls, callsError: null }, false, detail); press(run.dom.get('tree-to-time')); assert.equal(chosen(), first);
  // Left again before the starts were there, the tab still keeps the choice.
  run.select(label); const { page } = run.state;
  for (const changes of [{ open: false }, { open: true, calls: null }, { open: false }]) await run.render(changes, changes.open, detail);
  await run.render({ open: true, page: null, phase: 'loading' }, false, detail); await run.render({ page, phase: 'ready' }, true, detail); assert.equal(chosen(), first);
  await run.render({ calls }, false, detail); assert.equal(chosen(), label);
  run.select(label); await run.render({ calls: childPage([]) }, false, detail); const next = chosen(); await run.render({ calls }, false, detail); assert.equal(chosen(), next);
});

test('a refresh during a press moves the selection, and Escape goes to the row that is selected by then', async t => {
  const run = await mount(t), moved = [], label = run.names().at(-1);
  run.select(label); press(run.get('expand')); run.get('step').focus();
  const down = new Event('mousedown'); Object.defineProperty(down, 'button', { value: 0 }); run.get('scroll').dispatchEvent(down);
  await run.render({ page: executablePage([row('\\Package', 0, 100), row('\\Package\\Prepare', 0, 5)], { sort: 'statistics_id', limit: 200 }) });
  const now = run.list().find(node => node.getAttribute('aria-selected') === 'true'); assert.notEqual(run.names()[run.list().indexOf(now)], label);
  now.scrollIntoView = () => moved.push('row');
  const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' }); run.dom.document.dispatchEvent(event);
  assert.deepEqual(moved, ['row']);
});

test('the strip of the whole execution moves the part on view', async t => {
  const run = await mount(t), strip = run.one(run.get('diagram'), 'time-strip');
  strip.setPointerCapture = () => {};
  run.select('Prepare'); press(run.get('step'));
  const go = (name, clientX) => strip.dispatchEvent(Object.assign(new Event(name), { button: 0, pointerId: 1, clientX }));
  go('pointerdown', 400); assert.equal(run.get('scroll').scrollLeft, 3500);   // the middle of 8,000 px
  go('pointermove', 600); assert.equal(run.get('scroll').scrollLeft, 5500);
  go('pointerup', 600); go('pointermove', 100); assert.equal(run.get('scroll').scrollLeft, 5500);
  assert.equal(strip.dataset.noPan, '');
});

test('a wider window keeps the scale of a part and fits a whole execution again', async t => {
  const run = await mount(t);
  run.get('scroll').clientWidth = 2400; run.resize(); assert.equal(run.span(), 2000);
  press(run.get('in')); run.get('scroll').clientWidth = 1400; run.resize(); assert.equal(run.span(), 4000);
  run.get('scroll').clientWidth = 5400; run.resize(); assert.deepEqual([run.span(), run.get('whole').getAttribute('aria-pressed')], [5000, 'true']);
});

test('the keyboard goes through the rows, opens them and reaches the buttons of a loop, with one stop for Tab', async t => {
  const run = await mount(t), here = () => run.one(run.dom.document.activeElement, 'time-label').textContent;
  run.select('Package');
  assert.equal(run.key('ArrowDown'), true); assert.equal(here(), 'Prepare');
  run.key('End'); assert.equal(here(), 'Loop');
  run.key('ArrowRight'); assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Load']);
  run.key('ArrowDown'); assert.equal(here(), 'Load');
  run.key('ArrowLeft'); assert.equal(here(), 'Loop');
  run.key('Enter'); assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
  run.key('ArrowLeft'); assert.equal(here(), 'Package');
  assert.equal(run.key('x'), false);
  assert.deepEqual(run.list().map(node => node.getAttribute('tabindex')), ['0', '-1', '-1']);
  // From the row of an open loop Right leads to its two buttons and Left back; no other stop for Tab.
  run.select('Loop'); run.key('ArrowRight');
  const loop = run.find('Loop'), [back, , next] = run.one(loop, 'time-turn').children, focused = () => run.dom.document.activeElement;
  const press = value => { const event = new Event('keydown', { cancelable: true }); Object.defineProperties(event, { key: { value }, target: { value: focused() } });
    loop.dispatchEvent(event); return event.defaultPrevented; };
  assert.deepEqual([back, next].map(node => node.getAttribute('tabindex')), ['-1', '-1']);
  press('ArrowRight'); assert.equal(focused(), back);
  press('ArrowRight'); assert.equal(focused(), next);
  press('ArrowRight'); assert.equal(focused(), next);
  assert.equal(press('Enter'), false, "the button's own key");
  press('ArrowLeft'); press('ArrowLeft'); assert.equal(focused(), loop);
  press('ArrowRight'); press('ArrowDown'); assert.equal(here(), 'Load');
});

test('Collapse all closes what is below the top, and opens the packages and containers again', async t => {
  const run = await mount(t, [...rowsOf(), row('\\Package\\Group\\A', 80, 90)]), button = run.get('collapse');
  run.toggle('Loop'); assert.equal(button.textContent, 'Collapse all');
  press(button); assert.deepEqual([run.names(), button.textContent], [['Package', 'Prepare', 'Loop', 'Group'], 'Expand packages']);
  press(button); assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Group', 'A']);
});

test('a failed refresh keeps the timeline, a refusal clears it with the choices, and another execution starts anew', async t => {
  const run = await mount(t); run.toggle('Loop'); run.select('Load'); press(run.get('step'));
  const page = run.state.page;
  await run.render({ error: new ApiError('network_error') });
  assert.equal(run.names().length, 4); assert.match(run.get('status').textContent, /Previous timeline shown/);
  assert.equal(run.get('retry').hidden, false);
  await run.render({ page: null, error: new ApiError('forbidden', { status: 403 }) });
  assert.deepEqual([run.names(), run.get('current').hidden, run.get('current').children[0].textContent.includes('Load')], [[], true, false]);
  assert.deepEqual([run.get('step').disabled, run.get('whole').disabled, run.get('expand').hidden], [true, true, true]);
  await run.render({ page, error: null }); assert.deepEqual([run.names(), run.span()], [['Package', 'Prepare', 'Loop'], 1000]);
  run.toggle('Loop');
  await run.render({}, false, { ...run.data, execution_id: '18' }); assert.equal(run.names().length, 3);
});

test('without rows, times or usable paths the timeline says so', async t => {
  const run = await mount(t, []), words = () => run.get('diagram').textContent;
  assert.match(words(), /^No executables\. Some may not be recorded/);
  await run.render({ page: executablePage([row('\\Package\\A', 0, 1, { started_at: null, ended_at: null, duration_seconds: null })]) });
  assert.equal(words(), 'No start time is recorded for a step with a usable path.');
  await run.render({ page: executablePage([row('\\Package\\A', 0, 10), row('\\Package\\B', 0, 10, { execution_path: null })]) });
  assert.equal(run.get('status').textContent, '2 rows · 1 row without a usable path not shown, see Recorded');
});

test('an execution over several days has dates on its axis', async t => {
  const run = await mount(t, [row('\\Package\\A', 0, 172800)], { execution: { ended_at: at(172800) } });
  assert.deepEqual(run.labels().slice(0, 2), ['2026-12-30 12:00', '2026-12-31 00:00']);
});

test('the view loads on its first use, says so meanwhile, and keeps its place between visits', async t => {
  const { promise, resolve } = deferred();
  let loads = 0;
  const run = await mount(t, undefined, { loadTime: () => { loads += 1; return promise; } });
  assert.deepEqual([loads, run.get('diagram').textContent], [1, 'Loading this view…']);
  resolve(view); await settle();
  assert.equal(run.names().length, 3);
  run.toggle('Loop'); run.select('Load'); press(run.get('step'));
  const [left, span] = [run.get('scroll').scrollLeft, run.span()];
  press(run.get('to-recorded')); assert.deepEqual([run.get('panel').hidden, run.names()], [true, []]);
  press(run.dom.get('tree-to-time')); await settle();
  assert.deepEqual([loads, run.names().length, run.get('scroll').scrollLeft, run.span()], [1, 4, left, span]);
  press(run.get('to-file')); assert.equal(run.dom.get('file-panel').hidden, false);
  press(run.dom.get('file-to-time')); assert.equal(run.get('panel').hidden, false);
});

test('after disposal nothing is left on view and no control brings anything back', async t => {
  const run = await mount(t);
  run.select('Loop'); run.tab.dispose();
  assert.deepEqual([run.names(), run.get('current').children, run.get('status').textContent], [[], [], '']);
  const strip = run.get('scroll').scrollLeft;
  for (const key of ['whole', 'step', 'in', 'out', 'collapse', 'expand', 'retry', 'to-recorded']) press(run.get(key));
  run.get('scroll').dispatchEvent(new Event('scroll')); run.dom.window.dispatchEvent(new Event('resize')); run.frame();
  assert.deepEqual([run.names(), run.get('scroll').scrollLeft, run.get('panel').hidden, run.dom.get('tree-panel').hidden], [[], strip, true, true]);
});
