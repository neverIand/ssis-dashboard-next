import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { mountDetail } from '../src/render-detail.js';
import { mountTreeTab } from '../src/tree-tab.js';
import * as view from '../src/render-tree.js';
import { activeListeners, deferred, metadata, wireTime } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';
import { child, childPage } from './child-fixture.js';
import { eventMetadata, eventPage, eventRow } from './event-fixture.js';

// The import of the view and the reads after it take several turns of the loop.
const settle = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const success = { code: 0, name: 'success' }, failure = { code: 1, name: 'failure' };
const row = (id, path, changes = {}) => executable(id, { name: path?.split('\\').at(-1) ?? 'Task', execution_path: path,
  ended_at: wireTime, duration_seconds: 0, result: success, ...changes });
const loop = [row('1', '\\Package\\Prepare'), row('2', '\\Package\\Loop[1]\\Load'), row('3', '\\Package\\Loop[2]\\Load', { result: failure }),
  row('4', '\\Package\\Loop[3]\\Load')];
// A loop with fewer than three iterations lists them, others have a dial.
const pair = loop.slice(0, 3);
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

async function mount(t, get = async () => treePage(loop), { base = () => detailResponse('17'), missing = () => false, hash = '#tree', starts = [], coverage = {}, results = [success, failure], motion = false,
  events = false, kinds = eventMetadata().event_kinds } = {}) {
  const dom = detailDOM(), calls = [], observers = [], frames = new Map();
  let nextFrame = 0;
  let served = null;
  dom.window.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(node) { observers.push([node, this.callback]); }
    unobserve(node) { observers.splice(observers.findIndex(([seen]) => seen === node), 1); }
    disconnect() { for (let at = observers.length; at--;) if (observers[at][1] === this.callback) observers.splice(at, 1); }
  };
  if (motion) dom.window.matchMedia = () => ({ matches: false });
  dom.window.requestAnimationFrame = callback => { frames.set(nextFrame += 1, callback); return nextFrame; };
  dom.window.cancelAnimationFrame = id => frames.delete(id);
  const paint = () => { const all = [...frames.values()]; frames.clear(); for (const callback of all) callback(); return all.length; };
  dom.window.location.hash = hash;
  const screen = mountDetail(dom.root, { metadata: { ...eventMetadata(events), event_kinds: kinds, executable_results: results }, executionId: '17', appBase: '/ops/app/',
    api: { async get(resource, options) {
      calls.push({ resource, ...options });
      return resource.endsWith('/executables') && options.params.sort === 'statistics_id' ? served ?? get(options.params)
        : resource.endsWith('/executables') ? executablePage([]) : resource.endsWith('/events')
          ? eventPage([eventRow('1', options.params.kind === 'errors' ? { event_name: 'OnError', message_type: 120, message: 'Load failed',
            execution_path: options.params.path ?? '\\Package' } : {})], { ...options.params, has_more: true, next_cursor: 'v1.next.signature',
            ...(missing(options.params) && { has_unidentified_events: true, availability: 'unknown' }) })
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
    // The browser tells the face of a dial its width; the frames of an animation come at the times given.
    widen(face, width) { for (const [node, report] of observers) if (node === face) report([{ target: node, contentRect: { width } }]); },
    frame(now) { const all = [...frames.values()]; frames.clear(); for (const callback of all) callback(now); return all.length; },
    observed: () => observers.map(([node]) => node), serve(list) { served = treePage(list); }, names: () => rows().map(name),
    find: label => rows().find(node => name(node) === label),
    detail: label => detailOf(rows().find(node => name(node) === label)),
    // The text of the button that opens a row, or null without one.
    holds(label) { const button = part(this.find(label), 'tree-toggle'); return button.hidden ? null : button.textContent; },
    figures: label => ['tree-duration', 'tree-result'].map(key => part(rows().find(node => name(node) === label), key))
      .map(node => node.hidden || node.getAttribute('data-none') !== null ? null : node.textContent),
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
  assert.deepEqual([run.holds('Loop'), run.detail('Loop')], ['3 iterations · 1 failed', 'No row loaded']);
  assert.deepEqual([part(run.find('Loop'), 'tree-toggle').children[1].textContent, run.holds('Prepare'), run.holds('Package')], [' · 1 failed', null, '']);
  assert.deepEqual(run.figures('Prepare'), ['0 ms', 'Success']);
  assert.equal(run.dom.get('tree-status').textContent, '4 rows');
});

test('an ancestor without its own row says so and shows no time, result or running state, in a running execution too', async t => {
  const run = await mount(t, undefined, { base: () => runningDetailResponse('17') });
  for (const label of ['Package', 'Loop']) {
    assert.deepEqual(run.figures(label), [null, null], label);
    assert.match(run.detail(label), /No row loaded$/);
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
  assert.equal(dom.get('tree-partial').textContent, 'Partial data: only the first 4 executables are loaded.');
  assert.match(dom.treeDiagram.textContent, /3 iterations · 1 failedpartial data/);
  tab.render({ ...state, page: treePage(loop) }, false, detailResponse('17').data);
  assert.deepEqual([dom.get('tree-partial').hidden, dom.get('tree-partial').textContent], [true, '']);
});

// The button at the end of the details of the selected step, and what it leads to.
const eventsButton = ({ dom }) => dom.get('tree-current').children[1];
const leads = run => eventsButton(run).hidden ? null : [eventsButton(run).textContent, eventsButton(run).dataset.path];

test('a step with a failure at it or in it leads to its errors, any other to all of its messages', async t => {
  const base = () => { const value = detailResponse('17'), { data } = value; data.error_count = data.event_counts.errors = 1; return value; };
  const run = await mount(t, async () => treePage(pair), { events: true, base }), press = label => run.find(label).dispatchEvent(new Event('focus'));
  run.find('Loop').dispatchEvent(new Event('click'));
  for (const [label, path] of [['Package', '\\Package'], ['Loop', '\\Package\\Loop'], ['Iteration 2', '\\Package\\Loop[2]']]) {
    press(label); assert.deepEqual(leads(run), ['Show errors', path], label);
  }
  press('Prepare'); assert.deepEqual(leads(run), ['Show messages', '\\Package\\Prepare']);
  eventsButton(run).dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([run.calls.at(-1).params.kind, run.calls.at(-1).params.path, run.dom.window.location.hash], ['all', '\\Package\\Prepare', '#events']);
  assert.equal(run.dom.get('events-path').textContent, '\\Package\\Prepare');
  run.dom.get('tree-toggle').dispatchEvent(new Event('click')); await settle();
  press('Iteration 2');
  eventsButton(run).dispatchEvent(new Event('click')); await settle();
  const { resource, params } = run.calls.at(-1);
  assert.match(resource, /\/events$/);
  assert.deepEqual([params.kind, params.q, params.path], ['errors', null, '\\Package\\Loop[2]']);
  assert.equal(run.dom.window.location.hash, '#events/errors');
  // The first error of a step is not the first of the execution, which the line in the summary names.
  assert.equal(run.dom.get('first-error').hidden, true);
  assert.deepEqual([run.dom.get('events-step').hidden, run.dom.get('events-path').textContent], [false, '\\Package\\Loop[2]']);
  assert.equal(run.dom.document.activeElement, run.dom.get('events-toggle'));
  assert.match(run.dom.eventBody.textContent, /Load failed/);
});

test('the step stays through search, paging and refresh in Events whatever the category, until All steps, Reset or a count drops it', async t => {
  const run = await mount(t, async () => treePage(pair), { events: true }), { dom } = run, path = '\\Package\\Loop[2]';
  const act = async (key, type = 'click') => { dom.get(key).dispatchEvent(new Event(type, { cancelable: true })); await settle(); };
  const state = () => { const { kind, q, path: step } = run.calls.at(-1).params, { hidden } = dom.get('events-step');
    return [kind, q, step, hidden ? null : dom.get('events-path').textContent]; };
  const choose = async () => {
    await act('tree-toggle'); if (!run.find('Iteration 2')) run.find('Loop').dispatchEvent(new Event('click'));
    run.find('Iteration 2').dispatchEvent(new Event('focus'));
    eventsButton(run).dispatchEvent(new Event('click')); await settle();
    assert.deepEqual([state(), dom.get('events-reset').hidden], [['errors', null, path, path], false]);
  };
  await choose();
  dom.get('events-q').value = 'x'; await act('events-filters', 'submit');
  assert.deepEqual(state(), ['errors', 'x', path, path]);
  await act('events-next'); assert.deepEqual([state(), run.calls.at(-1).params.cursor], [['errors', 'x', path, path], 'v1.next.signature']);
  await act('detail-refresh'); assert.deepEqual(state(), ['errors', 'x', path, path]);
  dom.get('events-all').focus(); await act('events-all');
  assert.deepEqual(state(), ['errors', 'x', null, null]);
  assert.ok(dom.document.activeElement === dom.get('events-kind'));
  await choose(); dom.get('events-kind').value = 'warnings'; await act('events-kind', 'change');
  assert.deepEqual(state(), ['warnings', null, path, path]);
  dom.get('events-kind').value = 'all'; await act('events-kind', 'change');
  assert.deepEqual([state(), dom.get('events-reset').hidden], [['all', null, path, path], false]);
  await act('events-reset'); assert.deepEqual(state(), ['all', null, null, null]);
  await choose(); dom.field('errors').dispatchEvent(new Event('click', { cancelable: true })); await settle();
  assert.deepEqual(state(), ['errors', null, null, null]);
});

test('the step goes with the execution when that is denied or gone, and stays through a temporary failure', async t => {
  let failure = null;
  const base = () => { if (failure) throw new ApiError('http', { status: failure }); return detailResponse('17'); };
  const run = await mount(t, async () => treePage(pair), { events: true, base }), { dom } = run, path = '\\Package\\Loop';
  const choose = async () => {
    dom.get('tree-toggle').dispatchEvent(new Event('click')); await settle();
    run.find('Loop').dispatchEvent(new Event('focus'));
    eventsButton(run).dispatchEvent(new Event('click')); await settle();
    assert.deepEqual([dom.get('events-path').textContent, run.calls.at(-1).params.path], [path, path]);
  };
  for (const [status, kept] of [[503, path], [403, null], [404, null]]) {
    await choose();
    failure = status; await run.refresh();
    assert.deepEqual([dom.get('events-step').hidden, dom.get('events-path').textContent], [kept === null, kept ?? ''], String(status));
    if (kept === null) assert.equal(eventsButton(run).dataset.path, undefined);
    failure = null; await run.refresh();
    assert.deepEqual([run.calls.at(-1).params.kind, run.calls.at(-1).params.path], ['errors', kept], String(status));
  }
  await choose(); run.screen.dispose();
  assert.equal(dom.get('events-path').textContent, '');
});

test('errors of a step without a public ID take the line on the earliest error away until the whole list names it again', async t => {
  let incomplete = false;
  const base = () => { const value = detailResponse('17'), { data } = value; data.error_count = data.event_counts.errors = 1; return value; };
  const run = await mount(t, async () => treePage(pair), { events: true, base, missing: ({ path }) => incomplete && path !== null }), { dom } = run;
  dom.field('errors').dispatchEvent(new Event('click', { cancelable: true })); await settle();
  for (const hidden of [false, true]) {
    incomplete = hidden;
    dom.get('tree-toggle').dispatchEvent(new Event('click')); await settle();
    run.find('Loop').dispatchEvent(new Event('focus'));
    eventsButton(run).dispatchEvent(new Event('click')); await settle();
    assert.equal(dom.get('first-error').hidden, hidden);
  }
  dom.get('events-all').dispatchEvent(new Event('click')); await settle();
  assert.equal(dom.get('first-error').hidden, false);
});

test('several rows of one path lead to the errors of the path from the failed ones, and to all its messages from the others', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package\\T'), row('2', '\\Package\\T', { result: failure })]), { events: true });
  const [first, second] = run.rows().slice(-2), from = node => { node.dispatchEvent(new Event('focus')); return leads(run); };
  assert.deepEqual([from(first), from(second)], [['Show messages', '\\Package\\T'], ['Show errors', '\\Package\\T']]);
});

test('without the right to events or errors, or with a path the server refuses, there is no button', async t => {
  for (const name of ['x'.repeat(4000), 'Load\0Bad']) {
    const run = await mount(t, async () => treePage([row('1', `\\Package\\${name}`, { result: failure })]), { events: true });
    run.rows().at(-1).dispatchEvent(new Event('focus'));
    assert.equal(eventsButton(run).hidden, true, name.slice(0, 8));
    run.find('Package').dispatchEvent(new Event('focus'));
    assert.equal(eventsButton(run).hidden, false);
  }
  for (const options of [{}, { events: true, kinds: ['all'] }]) {
    const run = await mount(t, async () => treePage(loop), options);
    run.find('Loop').dispatchEvent(new Event('focus'));
    assert.equal(eventsButton(run).hidden, true);
  }
});

test('a step without a row of its own keeps a node on the line, without words; the header of a package has none', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package\\Prepare\\Copy')]));
  const node = label => part(run.find(label), 'tree-result'), look = label => {
    const { hidden, title, textContent } = node(label);
    return [hidden, node(label).getAttribute('data-none') !== null, title, textContent];
  };
  assert.deepEqual([look('Package'), look('Prepare'), look('Copy')], [[true, true, '', ''], [false, true, '', ''], [false, false, 'Success', 'Success']]);
  run.serve([row('1', '\\Package\\Prepare\\Copy'), row('2', '\\Package\\Prepare', { result: failure })]); await run.refresh();
  assert.deepEqual(look('Prepare'), [false, false, 'Failure', 'Failure']);
});

test('a recorded row without a result never says Running, even while the execution runs', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package', { package_path: '\\Package', ended_at: null, duration_seconds: null,
    result: null })]),
    { base: () => runningDetailResponse('17') });
  assert.deepEqual(run.figures('Main.dtsx'), ['—', 'No result recorded']);
});

test('Failed iterations only starts from the choices of the user, opens the way to each failure and gives the choices back', async t => {
  const run = await mount(t, async () => treePage(pair)), button = run.dom.get('tree-failed');
  assert.equal(button.parentElement.hidden, false);
  run.find('Loop').dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2']);
  button.dispatchEvent(new Event('click'));
  assert.equal(button.checked, true);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 2', 'Load']);
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1', 'Iteration 2']);
  // A package and a loop the user closed: the one with the failure opens, the other stays closed; then both are closed again.
  run.serve([...pair, row('5', '\\Package\\Run\\A', childOf('A')), row('6', '\\Package\\Run\\A\\Work', { package_path: '\\Package\\Work', package_name: 'A.dtsx' })]);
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
  assert.equal(run.holds('Run'), '2 rows');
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
  assert.deepEqual([button.parentElement.hidden, run.holds('Loop')], [true, '1 iteration']);
  rows = [loop[1], loop[2]]; await run.refresh(); assert.equal(button.parentElement.hidden, false);
  // Once on, it stays until it is off, whatever a refresh brings; a loop without a failure has nothing to open there.
  button.dispatchEvent(new Event('click')); rows = [loop[1]]; await run.refresh();
  assert.deepEqual([button.parentElement.hidden, run.names(), run.holds('Loop'), run.detail('Loop')],
    [false, ['Package', 'Loop'], null, '1 iteration · No row loaded']);
  assert.equal(run.find('Loop').getAttribute('aria-expanded'), null);
  button.focus(); button.dispatchEvent(new Event('click'));
  assert.deepEqual([button.parentElement.hidden, run.dom.document.activeElement === run.dom.get('tree-scroll')], [true, true]);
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
  assert.deepEqual([run.rows().length, only.parentElement.hidden, only.disabled], [0, false, false]);
  only.dispatchEvent(new Event('click')); assert.deepEqual([only.checked, only.parentElement.hidden], [false, true]);
  only.dispatchEvent(new Event('click')); assert.equal(only.checked, false, 'nothing to switch on yet');
  hold.resolve(); await settle(); assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop']);
});

test('keys move between rows, open and close them, and keep one focus stop', async t => {
  const run = await mount(t, async () => treePage(pair)), focused = () => run.name(run.dom.document.activeElement);
  const stops = () => run.rows().filter(node => node.getAttribute('tabindex') === '0');
  assert.deepEqual(stops().map(run.name), ['Package']);
  run.rows()[0].focus(); run.rows()[0].dispatchEvent(new Event('focus'));
  assert.equal(run.key('ArrowDown'), true); assert.equal(focused(), 'Prepare');
  run.key('ArrowRight'); assert.equal(focused(), 'Prepare', 'a leaf has nothing to open');
  run.key('End'); assert.equal(focused(), 'Loop');
  run.key('ArrowRight'); assert.equal(run.rows().length, 5); assert.equal(focused(), 'Loop');
  run.key('ArrowRight'); assert.equal(focused(), 'Iteration 1');
  run.key('ArrowLeft'); assert.equal(focused(), 'Loop');
  run.key('Enter'); assert.equal(run.rows().length, 3);
  run.key(' '); assert.equal(run.rows().length, 5);
  run.key('PageDown'); assert.equal(focused(), 'Iteration 2');
  run.key('ArrowDown'); assert.equal(focused(), 'Iteration 2');
  run.key('PageUp'); assert.equal(focused(), 'Package');
  run.key('End', { ctrlKey: true }); assert.equal(focused(), 'Iteration 2');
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
  let rows = pair;
  const run = await mount(t, async () => treePage(rows)), go = async tab => {
    run.dom.window.location.hash = `#${tab}`; run.dom.window.dispatchEvent(new Event('hashchange')); await settle();
  };
  run.find('Loop').dispatchEvent(new Event('click')); run.find('Iteration 2').focus();
  run.find('Iteration 2').dispatchEvent(new Event('focus'));
  await go('children'); rows = loop.slice(0, 2); await go('tree');
  assert.deepEqual(run.rows().filter(node => node.getAttribute('tabindex') === '0').map(run.name), ['Loop']);
  assert.equal(run.rows().length, 4, 'the loop is still open');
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
  assert.deepEqual([run.rows().length, run.dom.get('tree-failed').checked], [3, false]);
});

test('another execution starts without the choices of the last one', async t => {
  const dom = detailDOM(), tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: async () => view });
  t.after(tab.dispose);
  const state = { open: true, phase: 'ready', page: treePage(loop), error: null, notice: '' };
  tab.render(state, false, detailResponse('17').data); await settle();
  dom.get('tree-failed').dispatchEvent(new Event('click')); assert.equal(treeRows(dom).length, 5);
  const [first] = treeRows(dom); first.focus(); first.dispatchEvent(new Event('focus'));
  tab.render({ ...state, page: treePage(loop) }, false, detailResponse('18').data);
  assert.deepEqual([treeRows(dom).length, dom.get('tree-failed').checked], [3, false]);
  // The row at the same place is another one: it has neither the focus nor the selection.
  assert.ok(dom.document.activeElement === dom.get('tree-scroll'));
  assert.deepEqual([treeRows(dom)[0].getAttribute('aria-selected'), dom.get('tree-current').hidden], ['false', true]);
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
  let rows = pair;
  const run = await mount(t, async () => treePage(rows));
  run.find('Loop').dispatchEvent(new Event('click'));
  run.find('Iteration 2').dispatchEvent(new Event('click'));
  const load = run.rows().at(-1), prepare = run.find('Prepare');
  load.focus(); load.dispatchEvent(new Event('focus'));
  rows = [...loop.slice(0, 2), row('9', '\\Package\\Loop')]; await run.refresh();
  assert.equal(run.find('Prepare'), prepare);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Loop', 'Iteration 1']);
  assert.equal(run.name(run.dom.document.activeElement), 'Loop');
  assert.equal(run.figures('Loop')[1], 'Success', 'the later row fills the same place');
  run.dom.get('overview-link').focus(); rows = pair; await run.refresh();
  assert.ok(run.dom.document.activeElement === run.dom.get('overview-link'));
  assert.ok(run.names().includes('Load'), 'an iteration that comes back is still open');
});

test('several rows of one path and rows without a usable path are listed with their IDs', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package\\T'), row('2', '\\Package\\T', { result: failure }), row('3', null), row('4', 'broken')]));
  assert.deepEqual([run.holds('T'), run.detail('T')], ['2 rows', '']);
  assert.deepEqual(run.figures('T'), [null, null]);
  assert.equal(run.detail('Unplaced rows'), '2 rows without a usable execution path');
  run.find('Unplaced rows').dispatchEvent(new Event('click'));
  assert.deepEqual(run.rows().slice(-2).map(detailOf),
    ['Statistics ID 3 · no execution path', 'Statistics ID 4 · path broken']);
});

test('a package goes by its file and has an icon, which no step and no other box has', async t => {
  const run = await mount(t, async () => treePage([row('1', '\\Package', { package_path: '\\Package' }),
    row('2', '\\Package\\Run\\Child', { package_path: '\\Package', package_name: 'Child.dtsx' }), row('3', null)]));
  const icons = () => run.rows().filter(node => part(node, 'tree-icon')).map(run.name);
  assert.deepEqual(run.names(), ['Main.dtsx', 'Run', 'Child.dtsx', 'Unplaced rows']);
  assert.deepEqual([icons(), run.detail('Main.dtsx')], [['Main.dtsx', 'Child.dtsx'], '']);
  assert.equal(part(run.find('Main.dtsx'), 'tree-icon').getAttribute('aria-hidden'), 'true');
  // Rows that name two files: the name in the path, and both files beside it. A step that is no package any more loses its icon.
  run.serve([row('2', '\\Package\\Run\\Child', childOf('A')), row('3', '\\Package\\Run\\Child\\Work', { package_path: '\\Package\\Work', package_name: 'B.dtsx' })]);
  await run.refresh();
  assert.deepEqual([run.names().slice(0, 3), run.detail('Child')], [['Package', 'Run', 'Child'], 'A.dtsx · B.dtsx · 1 row']);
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
  const said = label => [...run.find(label).children].findLast(node => node.className === 'visually-hidden' && node.textContent)?.textContent;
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
    'Unplaced rows']);
});

test('several rows at one place each name another package than their box; a package never shows the result of another', async t => {
  const other = { package_path: null, package_name: 'A.dtsx', result: failure };
  const run = await mount(t, async () => treePage([row('1', '\\Main', childOf('Main')), row('2', '\\Main\\Run', other),
    row('3', '\\Main\\Run', { package_path: '\\Package\\Run' }), row('4', '\\Main\\Call\\B', other), row('5', '\\Main\\Call\\B\\Work',
      { package_path: '\\Package\\Work', package_name: 'B.dtsx' })]));
  const details = run.rows().map(detailOf);
  assert.deepEqual(details.filter(text => text.startsWith('Statistics')),
    ['Statistics ID 2 · recorded in A.dtsx', 'Statistics ID 3', 'Statistics ID 4 · recorded in A.dtsx']);
  assert.deepEqual([run.detail('B.dtsx'), part(run.find('B.dtsx'), 'tree-result').hidden], ['1 row', true]);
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
  const none = { Step: '', Result: '', Started: '', Ended: '', Duration: '', 'Statistics ID': '', Path: '' };
  const hidden = () => run.dom.get('tree-current').hidden;
  assert.deepEqual([shown(), selected(), hidden()], [none, [], true], 'no room is taken without a selection');
  select(run, 'Prepare');
  const prepare = { Step: 'Prepare', Result: 'Success', Started: '17:00:00.123', Ended: '17:00:00.123', Duration: '0 ms', 'Statistics ID': '1',
    Path: '\\Package\\Prepare' };
  assert.deepEqual([shown(), selected(), hidden()], [prepare, ['Prepare'], false]);
  run.dom.get('overview-link').focus(); await run.refresh();
  assert.deepEqual([shown(), selected(), hidden()], [prepare, ['Prepare'], false]);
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
  assert.deepEqual([shown().Step, hidden()], ['Loop', false]);
  run.serve([loop[0]]); await run.refresh(); assert.deepEqual([shown().Step, selected()], ['Package', ['Package']]);
  run.serve([]); await run.refresh();
  assert.deepEqual([shown(), hidden()], [none, true]);
  run.serve(loop); await run.refresh(); assert.deepEqual([shown(), selected()], [none, []], 'the choice went with the data');
  assert.equal(hidden(), true);
});

const mouse = (node, type, { button = 0, buttons = 0 } = {}) => node.dispatchEvent(Object.assign(new Event(type), { button, buttons }));
// A frame of 400 px, 100 px lower with the details on view, and a step `at` px below the top of its diagram.
const place = (run, label, at) => {
  const details = run.dom.get('tree-current'), scroll = run.dom.get('tree-scroll'), top = () => details.hidden ? 200 : 300;
  scroll.clientHeight = 400; scroll.clientWidth = 800;
  scroll.getBoundingClientRect = () => ({ left: 0, top: top(), width: 800, height: 400 });
  run.find(label).getBoundingClientRect = () => ({ left: 0, top: top() + at - scroll.scrollTop, width: 200, height: 24 });
  return { details, scroll, window: run.dom.window, down: () => mouse(scroll, 'mousedown', { buttons: 1 }) };
};
const nextTask = () => new Promise(resolve => setTimeout(resolve));

test('the details appear after a press, and the diagram stays in place under them as far as it can', async t => {
  for (const [at, dragged, scrolled, why] of [[250, 0, 100, 'in place'], [30, 0, 30, 'at the top of the frame, not beneath the details'],
    [390, 0, 100, 'at the bottom'], [80, 150, 250, 'dragged out of the frame: where the user stopped']]) {
    const run = await mount(t), { details, scroll, window, down } = place(run, 'Prepare', at);
    down(); select(run, 'Prepare');
    assert.deepEqual([details.hidden, run.find('Prepare').getAttribute('aria-selected')], [true, 'true']);
    await run.refresh(); assert.equal(details.hidden, true, 'a refresh during the press waits too');
    scroll.scrollTop = dragged;
    mouse(window, 'mouseup'); assert.equal(details.hidden, true, 'the click comes first');
    await nextTask();
    assert.deepEqual([details.hidden, detailsOf(run.dom).Step, scroll.scrollTop], [false, 'Prepare', scrolled], why);
    // With the details on view another selection moves nothing, and its text, which can be longer, waits as well.
    down(); select(run, 'Loop'); mouse(window, 'mouseup'); assert.equal(detailsOf(run.dom).Step, 'Prepare');
    run.find('Loop').children.find(node => node.className === 'tree-toggle').dispatchEvent(new Event('click'));
    assert.deepEqual([detailsOf(run.dom).Step, run.find('Loop').getAttribute('aria-expanded')], ['Prepare', 'true']);
    await nextTask();
    assert.deepEqual([detailsOf(run.dom).Step, scroll.scrollTop], ['Loop', scrolled]);
  }
});

test('a press that ends out of sight of the page holds nothing back', async t => {
  for (const end of ['blur', 'pointercancel', 'mousemove']) {
    const run = await mount(t), { details, window, down } = place(run, 'Prepare', 250);
    down(); select(run, 'Prepare');
    // A move with the button down, and the end of another button's press.
    mouse(window, 'mousemove', { buttons: 1 }); mouse(window, 'mouseup', { button: 2, buttons: 1 }); await nextTask();
    assert.equal(details.hidden, true, 'the main button is still down');
    mouse(window, end); await nextTask();
    assert.equal(details.hidden, false, end);
    select(run, 'Loop'); assert.equal(detailsOf(run.dom).Step, 'Loop');
    // Another button holds nothing back.
    mouse(run.dom.get('tree-scroll'), 'mousedown', { button: 2, buttons: 2 }); select(run, 'Prepare');
    assert.equal(detailsOf(run.dom).Step, 'Prepare');
  }
});

test('details that a press selected do not appear for data that has gone, nor in a closed tab', async t => {
  for (const leave of [async run => { run.serve([]); await run.refresh(); },
    async run => { run.dom.window.location.hash = '#children'; run.dom.window.dispatchEvent(new Event('hashchange')); await settle(); }]) {
    const run = await mount(t), { details, window, down } = place(run, 'Prepare', 250);
    down(); select(run, 'Prepare'); await leave(run);
    mouse(window, 'mouseup'); await nextTask();
    assert.deepEqual([details.hidden, detailsOf(run.dom).Step], [true, '']);
  }
});

test('a step that takes over the selection without the focus starts at the top of the details as well', async t => {
  const { rows } = calling(), run = await mount(t, async () => treePage(rows)), details = run.dom.get('tree-current');
  const button = run.dom.get('tree-collapse'), last = run.rows().at(-1);
  last.focus(); last.dispatchEvent(new Event('focus'));
  const before = detailsOf(run.dom).Path;
  details.scrollTop = 50; button.focus(); button.dispatchEvent(new Event('click')); await settle();
  assert.notEqual(detailsOf(run.dom).Path, before);
  assert.equal(details.scrollTop, 0);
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

test('a selected package start shows its recording state and its event ID', async t => {
  const run = await mount(t, async () => treePage([]), { base: () => runningDetailResponse('17'), starts: [child('5', { execution_path: '\\Package\\Run\\Child' })] });
  select(run, 'Child.dtsx');
  const shown = detailsOf(run.dom);
  assert.deepEqual([shown.Step, shown.Result, shown['Event ID'], shown.Path], ['Child.dtsx', 'End unconfirmed', '5', '\\Package\\Run\\Child']);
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
  escape.preventDefault(); dom.document.dispatchEvent(escape); assert.equal(button.getAttribute('aria-label'), 'Restore view');
  run.rows()[0].focus(); button.dispatchEvent(new Event('click'));
  assert.deepEqual([holder.getAttribute('tabindex'), dom.document.activeElement === run.rows()[0]], ['0', true]);
  button.dispatchEvent(new Event('click')); assert.ok(dom.document.activeElement === run.rows()[0], 'focus inside the panel stays');
});

test('Expand view fills the window and shuts off the rest of the page until Restore view, Escape or a closed tab', async t => {
  const run = await mount(t), { dom } = run, button = dom.get('tree-expand'), panel = dom.get('tree-panel');
  const toolbar = dom.get('detail-refresh'), expanded = () => [panel.getAttribute('data-expanded') !== null, button.getAttribute('aria-label')];
  // The refresh button stands for the rest of the page; the panel's own controls stay in reach.
  const rest = new Set(); for (let node = panel; node.parentElement; node = node.parentElement) for (const other of node.parentElement.children) if (other !== node) rest.add(other);
  const inert = () => [...rest].filter(node => node.inert).length, press = () => button.dispatchEvent(new Event('click'));
  assert.ok(rest.size > 0 && toolbar);
  const [already] = rest; already.inert = true;
  assert.deepEqual([button.hidden, expanded()[0]], [false, false]);
  press(); assert.deepEqual([expanded(), inert(), Boolean(panel.inert)], [[true, 'Restore view'], rest.size, false]);
  await run.refresh(); assert.deepEqual(expanded(), [true, 'Restore view'], 'a refresh keeps it');
  press(); assert.deepEqual([expanded(), inert(), already.inert], [[false, 'Expand view'], 1, true]);
  already.inert = false; run.rows()[0].focus(); button.focus(); press(); press();   // nothing is selected, so nothing moves
  run.rows()[0].focus(); run.rows()[0].dispatchEvent(new Event('focus'));
  // Back in the page, the selected step is brought on view, wherever the focus is; nothing moves when the view expands.
  const moved = []; for (const node of [run.rows()[0], button, dom.get('tree-scroll')]) node.scrollIntoView = options => moved.push([node !== run.rows()[0], options.block]);
  press(); assert.deepEqual(moved, []); press(); assert.deepEqual(moved.splice(0), [[false, 'nearest']]);
  button.focus(); press(); assert.deepEqual(moved, []); press(); assert.deepEqual(moved.splice(0), [[false, 'nearest']]);
  dom.get('tree-scroll').focus(); press(); press(); assert.deepEqual(moved.splice(0), [[false, 'nearest']]); run.rows()[0].focus();
  const escape = () => { const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' }); dom.document.dispatchEvent(event); return event.defaultPrevented; };
  assert.equal(escape(), false); press(); assert.deepEqual([escape(), expanded(), inert()], [true, [false, 'Expand view'], 0]);
  press(); dom.window.location.hash = '#children'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  assert.deepEqual([expanded(), inert(), button.hidden], [[false, 'Expand view'], 0, true]);
  dom.window.location.hash = '#tree'; dom.window.dispatchEvent(new Event('hashchange')); await settle();
  press(); run.serve([]); await run.refresh();
  assert.deepEqual([expanded(), inert()], [[false, 'Expand view'], 0], 'nothing to show, nothing to fill the window with');
  run.serve(loop); await run.refresh(); press(); run.screen.dispose(); assert.deepEqual([expanded()[0], inert()], [false, 0]);
});

test('Expand view and Restore view have an icon each, the words as name and tooltip, and the first icon is the one of the page', async t => {
  const run = await mount(t), button = run.dom.get('tree-expand'), press = () => button.dispatchEvent(new Event('click'));
  const words = () => [button.getAttribute('aria-label'), button.title, button.textContent], drawn = () => button.children[0].children[0].getAttribute('d');
  press(); const restore = drawn(); assert.deepEqual(words(), ['Restore view', 'Restore view', '']);
  press(); const expand = drawn(); assert.deepEqual(words(), ['Expand view', 'Expand view', '']);
  assert.notEqual(restore, expand);
  const icons = readFileSync(new URL('../../dashboard/templates/app/controls.html', import.meta.url), 'utf8');
  assert.equal(icons.match(/'expand': '([^']+)'/)[1], expand);
  const page = readFileSync(new URL('../../dashboard/templates/app/execution.html', import.meta.url), 'utf8');
  const buttons = page.match(/<button [^>]*data-(?:tree|file)-expand[^>]*>.*?<\/button>/g);
  assert.equal(buttons.length, 2);
  for (const markup of buttons) assert.match(markup, /data-icon="expand" aria-label="Expand view" title="Expand view" hidden>\{\{ icon\('expand'\) \}\}</);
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
  assert.deepEqual([run.dom.get('tree-failed').parentElement.hidden, run.holds('L')], [true, '1 iteration · 1 package']);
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
  for (let node = run.find(label).parentElement; ['tree-frame', 'tree-pass'].includes(node.className); node = node.parentElement) {
    if (node.className === 'tree-pass') continue;
    const name = run.name(node.children[0]);
    list.unshift(node.getAttribute('data-plain') === null ? name : `(${name})`);
  }
  return list;
};

test('a container or a loop stands in a frame with what it holds, closed or open; a closed iteration looks like a row', async t => {
  const inner = row('9', '\\Package\\Prepare\\Copy'), run = await mount(t, async () => treePage([...pair, inner]));
  const depth = label => String(run.find(label).parentElement.dataset.depth);
  assert.deepEqual([framesOf(run, 'Package'), framesOf(run, 'Prepare'), framesOf(run, 'Copy'), framesOf(run, 'Loop')], [[], ['Prepare'], ['Prepare'], ['Loop']]);
  const nodes = ['Loop', 'Prepare', 'Copy'].map(run.find), frame = nodes[0].parentElement;
  run.find('Loop').dispatchEvent(new Event('click'));
  assert.deepEqual([framesOf(run, 'Iteration 2'), depth('Loop'), depth('Iteration 2')], [['Loop', '(Iteration 2)'], '1', '2']);
  run.find('Iteration 2').dispatchEvent(new Event('click'));
  assert.deepEqual([framesOf(run, 'Load'), framesOf(run, 'Iteration 1')], [['Loop', 'Iteration 2'], ['Loop', '(Iteration 1)']]);
  assert.deepEqual([run.find('Loop').parentElement === frame, ...['Loop', 'Prepare', 'Copy'].map((label, index) => run.find(label) === nodes[index])], [true, true, true, true]);
  assert.deepEqual(run.names(), ['Package', 'Prepare', 'Copy', 'Loop', 'Iteration 1', 'Iteration 2', 'Load']);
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
  const empty = []; const look = item => { for (const child of item.children) { if (['tree-frame', 'tree-pass'].includes(child.className) && !child.children.length) empty.push(child); look(child); } };
  look(run.dom.treeDiagram); assert.deepEqual(empty, []);
});

// The dial of a loop, by the name of the loop.
const dialIn = (run, label) => {
  const node = run.find(label).parentElement.children.find(child => child.className === 'tree-dial');
  if (!node) return null;
  const [face, strip, controls, note, said] = node.children, [back, wheel, on] = controls.children, [, clock, , input] = face.children;
  return { node, face, strip, wheel, input, note, said, clock, seek: [back, on], steps: [wheel.children[0], wheel.children[2]],
    text: () => wheel.children[1].children.map(child => child.textContent).join(' '), says: () => input.getAttribute('aria-valuetext'),
    turn(number) { input.value = number; input.dispatchEvent(new Event('input')); },
    // `on` is the part of the target that the pointer is on.
    press(target, type, x, { on, ...extra } = {}) {
      const event = Object.assign(new Event(type), { button: 0, pointerId: 1, clientX: x, clientY: 0, ...extra });
      if (on) Object.defineProperty(event, 'target', { value: on });
      target.dispatchEvent(event);
    },
    // Where the needle stands on the scale, as a place counted from one, for a face of `width`.
    needle(width, gap) { return 1 + (width / 2 - Number(/-?[\d.]+/.exec(face.children[0].children[0].getAttribute('transform'))[0])) / gap; } };
};
const click = node => node.dispatchEvent(new Event('click'));
// What the iteration on view holds, on its ground beneath the dial.
const stepsOf = dial => { const next = dial.node.parentElement.children[dial.node.parentElement.children.indexOf(dial.node) + 1]; return next?.className === 'tree-pass' ? next : null; };
const long = (count, bad = []) => Array.from({ length: count }, (_, at) => ['Load', 'Check'].map((name, step) =>
  row(String(at * 2 + step + 1), `\\Package\\Loop[${at + 1}]\\${name}`, bad.includes(at + 1) ? { result: failure } : {}))).flat();

test('a loop with three iterations or more opens with a dial above the steps of one of them', async t => {
  const run = await mount(t);
  assert.equal(dialIn(run, 'Loop'), null);
  click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  assert.deepEqual([run.names(), dial.text(), dial.node.getAttribute('data-low')], [['Package', 'Prepare', 'Loop', 'Load'], '2 of 3', '']);
  assert.deepEqual([dial.node.getAttribute('role'), dial.node.getAttribute('aria-label'), dial.input.getAttribute('aria-label')],
    ['group', 'Iterations of Loop', 'Iteration']);
  assert.equal(dial.says(), '2 of 3, 0 ms from first start to last end, failure recorded');
  assert.deepEqual([dial.seek.map(node => node.hidden), dial.strip.getAttribute('hidden'), dial.note.hidden], [[true, true], '', true]);
  assert.deepEqual(dial.node.parentElement.children.map(node => node.className), ['tree-row', 'tree-dial', 'tree-pass']);
  assert.ok(run.find('Load').parentElement === stepsOf(dial));
  click(run.find('Loop')); assert.deepEqual([dialIn(run, 'Loop'), run.names()], [null, ['Package', 'Prepare', 'Loop']]);
});

test('only what the iteration holds stands on the ground beneath the dial, which goes with it', async t => {
  const rows = [...long(3), row('20', '\\Package\\Loop\\Handler')], run = await mount(t, async () => treePage(rows)); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), frame = dial.node.parentElement, steps = stepsOf(dial), names = node => node.children.map(run.name);
  assert.deepEqual([frame.children.map(node => node.className), names(steps)], [['tree-row', 'tree-row', 'tree-dial', 'tree-pass'], ['Load', 'Check']]);
  dial.turn(1); assert.ok(stepsOf(dial) === steps, 'another iteration keeps it');
  // Two iterations are listed: no dial, and no ground is left behind.
  const load = run.find('Load'); select(run, 'Load'); load.focus();
  run.serve([...long(2), rows.at(-1)]); await run.refresh();
  assert.deepEqual([frame.children.map(node => node.className).includes('tree-pass'), steps.parentElement ?? null], [false, null]);
  assert.ok(run.dom.document.activeElement === run.find('Load'), 'the focus stays with its step');
  run.serve(rows); await run.refresh(); assert.ok(run.find('Load').parentElement === stepsOf(dialIn(run, 'Loop')));
});

test('an iteration that only calls a package leaves no ground beneath the dial', async t => {
  const child = n => row(`${n}0`, `\\Package\\Loop[${n}]\\Child`, childOf('Child'));
  const run = await mount(t, async () => treePage([loop[1], child(2), child(3)]));
  click(run.find('Loop')); const dial = dialIn(run, 'Loop'), frame = dial.node.parentElement, held = () => frame.children.map(node => node.className);
  assert.deepEqual([dial.text(), held()], ['3 of 3', ['tree-row', 'tree-dial']]);
  dial.turn(1); assert.deepEqual([held(), run.find('Load').parentElement === stepsOf(dial)], [['tree-row', 'tree-dial', 'tree-pass'], true]);
  dial.turn(2); assert.deepEqual(held(), ['tree-row', 'tree-dial']);
});

test('turning the dial shows another iteration in the same rows, with what was opened, selected and focused there', async t => {
  const rows = [1, 2, 3].flatMap(n => [row(`${n}1`, `\\Package\\Loop[${n}]\\Box\\Load`, {
    ended_at: `2026-10-17T16:00:0${n}.1234567Z`, duration_seconds: n }), row(`${n}2`, `\\Package\\Loop[${n}]\\Last`)]);
  const run = await mount(t, async () => treePage(rows)); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), nodes = ['Box', 'Load', 'Last'].map(run.find); assert.equal(dial.text(), '3 of 3');
  select(run, 'Load'); dial.input.focus();
  dial.turn(1);
  assert.deepEqual([dial.text(), dial.input.value, run.figures('Load')[0]], ['1 of 3', 1, '1 s']);
  // The dial is no part of the tree, so the steps right beneath it name the iteration, and follow it.
  const within = () => ['Package', 'Loop', 'Box', 'Load', 'Last'].map(label => run.find(label).children[1].textContent);
  assert.deepEqual([within(), run.find('Box').children[1].className], [['', '', ', iteration 1', '', ', iteration 1'], 'visually-hidden']);
  dial.turn(3); assert.equal(within()[2], ', iteration 3'); assert.equal(dial.said.textContent, '', 'the input says it itself'); dial.turn(1);
  assert.deepEqual(['Box', 'Load', 'Last'].map((label, at) => run.find(label) === nodes[at]), [true, true, true]);
  assert.equal(detailsOf(run.dom).Path, '\\Package\\Loop[1]\\Box\\Load', 'the details follow');
  assert.ok(run.dom.document.activeElement === dial.input && dialIn(run, 'Loop').node === dial.node);
  click(run.find('Box')); for (const at of [2, 3, 1]) { dial.turn(at); assert.deepEqual(run.names(), ['Package', 'Loop', 'Box', 'Last']); }
  click(run.find('Box')); dial.turn(2); assert.ok(run.names().includes('Load'));
  click(dial.steps[0]); assert.equal(dial.text(), '1 of 3'); click(dial.steps[0]); assert.equal(dial.text(), '1 of 3', 'there is none before the first');
  click(dial.steps[1]); assert.equal(dial.text(), '2 of 3');
  // The rows keep their keys: the arrows go from the loop to the steps of its iteration and back.
  select(run, 'Loop'); run.key('ArrowDown'); assert.equal(run.name(run.dom.document.activeElement), 'Box');
  run.key('ArrowLeft'); run.dom.document.activeElement.dispatchEvent(new Event('focus')); run.key('ArrowLeft');
  assert.equal(run.name(run.dom.document.activeElement), 'Loop');
});

test('a refresh keeps the iteration on view; a loop at its newest follows it, but not away from a selected step', async t => {
  const run = await mount(t, async () => treePage(long(4))); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), serve = async rows => { run.serve(rows); await run.refresh(); return dial.text(); };
  assert.equal(dial.text(), '4 of 4');
  assert.equal(await serve(long(5)), '5 of 5');
  assert.equal(await serve(long(6, [2])), '6 of 6', 'a new failure does not turn the dial');
  dial.turn(3); assert.equal(await serve(long(7, [2])), '3 of 7');
  dial.turn(7); assert.equal(await serve(long(8, [2])), '8 of 8');
  select(run, 'Load'); assert.equal(await serve(long(9, [2])), '8 of 9');
  assert.equal(detailsOf(run.dom).Path, '\\Package\\Loop[8]\\Load');
  assert.equal(await serve(long(2, [2])), '8 of 9'); assert.equal(dialIn(run, 'Loop'), null, 'two are listed');
});

test('a long loop has a strip and buttons from failure to failure, around the ends', async t => {
  const run = await mount(t, async () => treePage(long(20, [4, 9]))); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), go = at => { click(dial.seek[at]); return dial.text(); };
  assert.deepEqual([dial.seek.map(node => node.hidden), dial.strip.getAttribute('hidden'), dial.node.getAttribute('data-low')], [[false, false], null, null]);
  assert.deepEqual([dial.text(), go(1), go(1), go(0), go(0)], ['4 of 20', '9 of 20', '4 of 20', '9 of 20', '4 of 20']);
  // The focus stays on the button, which does not say where it led.
  assert.deepEqual([dial.said.getAttribute('role'), dial.said.className, dial.said.textContent], ['status', 'visually-hidden', `Iteration ${dial.says()}`]);
  assert.match(dial.says(), /^4 of 20, .*failure recorded$/);
  await run.refresh(); assert.equal(dial.said.textContent, `Iteration ${dial.says()}`, 'a refresh with the same leaves it, and announces nothing');
  run.serve(long(20)); await run.refresh(); assert.deepEqual([dial.seek.map(node => node.hidden), dial.text()], [[true, true], '4 of 20']);
  assert.equal(dial.said.textContent, '', 'what is no longer so goes');
});

test('Failed iterations only puts the failures alone on the dial, each with its way open, and gives the choice back', async t => {
  const rows = [1, 2, 3, 4, 5].flatMap(n => [1, 2].map(m => row(`${n}${m}`, `\\Package\\Loop[${n}]\\Try[${m}]\\Run`, n > 2 && m === 2 ? { result: failure } : {})));
  const run = await mount(t, async () => treePage(rows)), only = run.dom.get('tree-failed');
  click(run.find('Loop')); dialIn(run, 'Loop').turn(1); click(only);
  const dial = dialIn(run, 'Loop'), all = ['Package', 'Loop', 'Try', 'Iteration 2', 'Run'];
  assert.deepEqual([dial.text(), Number(dial.input.max), run.names()], ['3 of 5', 3, all]);
  dial.turn(3); assert.deepEqual([dial.text(), run.names()], ['5 of 5', all]);
  click(only); assert.deepEqual([dialIn(run, 'Loop').text(), run.names()], ['1 of 5', ['Package', 'Loop', 'Try']]);
});

test('a loop in a loop opens at its own first failure, and the packages an iteration calls name it', async t => {
  const rows = [1, 2, 3].flatMap(n => [1, 2, 3].map(m => row(`${n}${m}`, `\\Main\\Day[${n}]\\Try[${m}]\\Run\\A`,
    { ...childOf('A'), ...(m === 3 - n ? { result: failure } : {}) })));
  const run = await mount(t, async () => treePage(rows)); click(run.find('Day')); click(run.find('Try'));
  const inner = dialIn(run, 'Try'), outer = dialIn(run, 'Day'), label = () => boxesOf(run.dom)[1].getAttribute('aria-label');
  assert.deepEqual([outer.text(), inner.text()], ['1 of 3', '2 of 3']);
  assert.match(label(), /called by Day, Iteration 1, Try, Iteration 2, Run$/);
  outer.turn(2); assert.deepEqual([inner.text(), dialIn(run, 'Try').node === inner.node], ['1 of 3', true]);
  assert.match(label(), /called by Day, Iteration 2, Try, Iteration 1, Run$/);
  inner.turn(3); outer.turn(3); assert.equal(inner.text(), '3 of 3'); outer.turn(2); assert.equal(inner.text(), '3 of 3', 'its own choice is kept');
});

test('dragging turns the dial without a click or a pan, holds the height of the loop and lets it go', async t => {
  const run = await mount(t, async () => treePage(long(40))); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), frame = dial.node.parentElement; Object.defineProperty(frame, 'offsetHeight', { value: 321 });
  dial.press(dial.face, 'pointerdown', 100); dial.press(dial.face, 'pointermove', 102); assert.equal(dial.text(), '40 of 40', 'not a drag yet');
  dial.press(dial.face, 'pointermove', 100 + 5 * 16); assert.deepEqual([dial.text(), frame.style.minHeight], ['35 of 40', '321px']);
  dial.press(dial.face, 'pointermove', 5000, { pointerId: 2 }); assert.equal(dial.text(), '35 of 40', 'another pointer');
  dial.press(dial.face, 'pointermove', 5000); assert.equal(dial.text(), '1 of 40');
  dial.press(dial.face, 'pointercancel', 5000); assert.deepEqual([frame.style.minHeight, run.dom.document.activeElement === dial.input], ['', true]);
  // The wheel turns the other way, ten pixels a step; the click that ends it is no step.
  dial.press(dial.wheel, 'pointerdown', 0); dial.press(dial.wheel, 'pointermove', 60); dial.press(dial.wheel, 'pointerup', 60);
  dial.steps[1].dispatchEvent(Object.assign(new Event('click'), { detail: 1 })); assert.equal(dial.text(), '7 of 40');
  dial.press(dial.wheel, 'pointerdown', 0); dial.press(dial.wheel, 'pointerup', 0);
  dial.steps[1].dispatchEvent(Object.assign(new Event('click'), { detail: 1 })); assert.equal(dial.text(), '8 of 40');
  assert.ok(dial.node.dataset.noPan === '');
});

test('iterations that arrive beneath a drag leave the needle at the one it is on', async t => {
  const run = await mount(t, async () => treePage(long(20))); click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  dial.press(dial.face, 'pointerdown', 0); dial.press(dial.face, 'pointermove', 160); assert.equal(dial.text(), '10 of 20');
  run.serve(long(30)); await run.refresh(); assert.equal(dial.text(), '10 of 30');
  dial.press(dial.face, 'pointermove', 144); assert.equal(dial.text(), '11 of 30');
  dial.press(dial.face, 'pointercancel', 144); assert.equal(dial.text(), '11 of 30');
});

test('a loop at its newest iteration does not follow a new one while the user turns it, and stays there after', async t => {
  // The second drag is too short to reach another iteration.
  for (const way of [[60, 0], [5]]) {
    const run = await mount(t, async () => treePage(long(20))); click(run.find('Loop')); const dial = dialIn(run, 'Loop'); run.widen(dial.face, 320);
    dial.press(dial.wheel, 'pointerdown', 0); for (const x of way) dial.press(dial.wheel, 'pointermove', x);
    const place = dial.needle(320, 16); assert.equal(dial.text(), '20 of 20');
    run.serve(long(21)); await run.refresh(); assert.deepEqual([dial.text(), dial.needle(320, 16)], ['20 of 21', place]);
    dial.press(dial.wheel, 'pointercancel', way.at(-1)); run.serve(long(22)); await run.refresh(); assert.equal(dial.text(), '20 of 22');
    dial.turn(22); run.serve(long(23)); await run.refresh(); assert.equal(dial.text(), '23 of 23');
  }
});

test('the dial slides to the next iteration, and with reduced motion is there at once', async t => {
  const run = await mount(t, async () => treePage(long(20)), { motion: true }); click(run.find('Loop')); const dial = dialIn(run, 'Loop'); run.widen(dial.face, 320);
  dial.turn(10); assert.equal(dial.needle(320, 16), 20); for (let now = 0; run.frame(now); now += 100) assert.ok(now < 5000);
  assert.equal(dial.needle(320, 16), 10);
  run.dom.window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
  dial.turn(5); assert.deepEqual([dial.needle(320, 16), run.frame(0)], [5, 0]);
});

test('the arrow keys go on from the dial after a click on its buttons, or when the button in focus goes', async t => {
  const run = await mount(t, async () => treePage(long(20, [3]))); click(run.find('Loop')); const dial = dialIn(run, 'Loop'), { document } = run.dom;
  dial.steps[1].focus(); dial.steps[1].dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
  assert.ok(document.activeElement === dial.input); assert.equal(dial.text(), '4 of 20');
  dial.seek[1].focus(); assert.ok(document.activeElement === dial.seek[1]);
  run.serve(long(20)); await run.refresh(); assert.ok(dial.seek[1].hidden); assert.ok(document.activeElement === dial.input);
});

test('a drag keeps its pointer when it leaves the dial; a press does not take it', async t => {
  const run = await mount(t, async () => treePage(long(20))); click(run.find('Loop')); const dial = dialIn(run, 'Loop'), captured = [];
  dial.face.setPointerCapture = id => captured.push(id);
  dial.press(dial.face, 'pointerdown', 0, { pointerId: 7 }); dial.press(dial.face, 'pointermove', 1, { pointerId: 7 }); assert.deepEqual(captured, []);
  dial.press(dial.face, 'pointermove', 40, { pointerId: 7 }); dial.press(dial.face, 'pointermove', 60, { pointerId: 7 }); assert.deepEqual(captured, [7]);
  dial.press(dial.face, 'pointercancel', 60, { pointerId: 7 });
});

test('the box of a package that each iteration calls stays the same from one to the next', async t => {
  const run = await mount(t, async () => treePage([1, 2, 3].map(n => row(String(n), `\\Main\\Loop[${n}]\\Run\\A`, childOf('A'))))); click(run.find('Loop'));
  const [, box] = boxesOf(run.dom), step = run.find('A.dtsx'); assert.ok(box); assert.ok(step); dialIn(run, 'Loop').turn(1);
  assert.equal(boxesOf(run.dom).length, 2); assert.ok(boxesOf(run.dom)[1] === box); assert.ok(run.find('A.dtsx') === step);
});

test('a dial that goes leaves its focus to a row and no listener behind', async t => {
  const run = await mount(t), before = run.observed().length; click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  assert.equal(run.observed().length, before + 1);
  dial.input.focus(); run.serve(loop.slice(0, 2)); await run.refresh();
  assert.equal(run.name(run.dom.document.activeElement), 'Package');
  dial.turn(2); dial.press(dial.wheel, 'pointerdown', 0);
  assert.deepEqual([run.names(), run.observed().length], [['Package', 'Prepare', 'Loop', 'Iteration 1'], before]);
});

test('the dial says how long the iteration on view took, by its first start and last end', async t => {
  const at = second => `2026-10-17T16:00:0${second}.1234567Z`, timed = (id, path, from, to) => row(id, path,
    { started_at: at(from), ended_at: at(to), duration_seconds: to - from });
  const run = await mount(t, async () => treePage([timed('1', '\\P\\L[1]\\A', 0, 2), timed('2', '\\P\\L[1]\\B', 1, 5), timed('3', '\\P\\L[2]\\A', 5, 6),
    row('4', '\\P\\L[3]\\A', { ended_at: null, duration_seconds: null, result: null })]));
  click(run.find('L')); const dial = dialIn(run, 'L');
  assert.deepEqual([dial.clock.textContent, dial.says()], ['—', '3 of 3, time not recorded']);
  dial.turn(1); assert.deepEqual([dial.clock.textContent, dial.face.title], ['5 s', '5 s from first start to last end']);
  dial.turn(2); assert.equal(dial.clock.textContent, '1 s');
});

test('a held arrow goes on by itself until any end of the press, once however many pointers there are', async t => {
  const run = await mount(t, async () => treePage(long(20))); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), on = { closest: () => dial.steps[0] };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  dial.press(dial.wheel, 'pointerdown', 0, { on }); dial.press(dial.wheel, 'pointerdown', 0, { on, pointerId: 2 });
  t.mock.timers.tick(419); assert.equal(dial.text(), '20 of 20'); t.mock.timers.tick(1); assert.equal(dial.text(), '19 of 20');
  for (let time = 0; time < 2; time += 1) t.mock.timers.tick(75);
  assert.equal(dial.text(), '17 of 20');
  dial.press(dial.wheel, 'pointerup', 0, { on, pointerId: 2 }); dial.press(dial.wheel, 'pointerup', 0, { on });
  dial.steps[0].dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
  t.mock.timers.tick(5000); assert.equal(dial.text(), '17 of 20', 'the click that ends it is no step');
  for (const end of ['pointerleave', 'pointercancel']) {
    dial.press(dial.wheel, 'pointerdown', 0, { on }); dial.press(dial.wheel, end, 0); t.mock.timers.tick(5000); assert.equal(dial.text(), '17 of 20', end);
  }
  dial.press(dial.wheel, 'pointerdown', 0, { on }); click(run.find('Loop')); t.mock.timers.tick(5000);
  click(run.find('Loop')); assert.equal(dialIn(run, 'Loop').text(), '17 of 20', 'nor does a dial that went');
});

test('the needle comes to stand at the iteration on view, whatever ends its way there', async t => {
  const run = await mount(t, async () => treePage(long(20)), { motion: true }); click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  run.widen(dial.face, 320); const needle = () => dial.needle(320, 16), finish = () => { for (let now = 0; run.frame(now); now += 100) assert.ok(now < 5000); };
  assert.equal(needle(), 20);
  dial.turn(3); assert.equal(dial.text(), '3 of 20'); run.frame(0); run.frame(60); assert.ok(needle() > 3 && needle() < 20);
  dial.press(dial.wheel, 'pointerdown', 0); dial.press(dial.wheel, 'pointerup', 0); finish(); assert.equal(needle(), 3, 'a press on the number');
  dial.turn(9); run.frame(0); run.frame(60); dial.press(dial.face, 'pointerdown', 0); dial.press(dial.face, 'pointercancel', 0); finish();
  assert.equal(needle(), 9, 'a press that the browser takes over');
  dial.turn(18); run.frame(0); run.frame(60); dial.press(dial.wheel, 'pointerdown', 0);
  run.serve([...long(20), row('99', '\\Package\\Loop[0]\\Load')]); await run.refresh();
  dial.press(dial.wheel, 'pointerup', 0); finish(); assert.deepEqual([dial.text(), needle()], ['18 of 20', 19], 'a refresh with an earlier one');
  dial.turn(1); click(run.find('Loop')); assert.equal(run.frame(0) && run.frame(500), 0, 'no frame after the dial went');
});

test('a drag goes on from where it is when the scale changes beneath it', async t => {
  const run = await mount(t, async () => treePage(long(12))); click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  dial.press(dial.face, 'pointerdown', 0); dial.press(dial.face, 'pointermove', 76); assert.equal(dial.text(), '10 of 12');
  run.serve(long(13)); await run.refresh(); dial.press(dial.face, 'pointermove', 77); assert.equal(dial.text(), '10 of 13');
  // A touch gives the capture of the part it is on to the face.
  dial.press(dial.face, 'lostpointercapture', 77, { on: dial.clock }); dial.press(dial.face, 'pointermove', 93); assert.equal(dial.text(), '9 of 13');
  dial.press(dial.face, 'lostpointercapture', 93); dial.press(dial.face, 'pointermove', 500); assert.equal(dial.text(), '9 of 13');
});

test('the iteration that takes the place of one that is gone is kept like a choice', async t => {
  const run = await mount(t, async () => treePage(long(5))); click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  const serve = async rows => { run.serve(rows); await run.refresh(); return dialIn(run, 'Loop').text(); };
  dial.turn(2); assert.equal(await serve(long(5).slice(4)), '5 of 5'); assert.equal(await serve(long(6, [3]).slice(4)), '6 of 6', 'at the newest');
  dial.turn(1); click(run.dom.get('tree-failed')); assert.equal(await serve(long(9, [5, 6, 7])), '5 of 9');
  assert.equal(await serve(long(9, [2, 5, 6, 7])), '5 of 9', 'an earlier failure does not turn the dial');
});

test('turning the outer loop finds the like of a step inside an inner loop that shows another iteration', async t => {
  const rows = [1, 2, 3].flatMap(n => [1, 2, 3].flatMap(m => [row(`${n}${m}1`, `\\P\\Day[${n}]\\Try[${m}]\\Box\\Load`, m === n + 1 ? { result: failure } : {}),
    row(`${n}${m}2`, `\\P\\Day[${n}]\\Try[${m}]\\Last`)]));
  const run = await mount(t, async () => treePage(rows)); click(run.find('Day')); dialIn(run, 'Day').turn(1); click(run.find('Try'));
  click(run.find('Box')); select(run, 'Box'); const node = run.find('Box');
  dialIn(run, 'Day').turn(2);
  assert.deepEqual([dialIn(run, 'Try').text(), run.names(), run.find('Box') === node], ['3 of 3', ['P', 'Day', 'Try', 'Box', 'Last'], true]);
  assert.equal(detailsOf(run.dom).Path, '\\P\\Day[2]\\Try[3]\\Box');
});

test('one of several observations stays selected in the next iteration, by its place among them', async t => {
  const rows = [1, 2, 3].flatMap(n => ['a', 'b'].map((name, at) => row(`${n}${at}`, `\\P\\L[${n}]`, { name })));
  const run = await mount(t, async () => treePage(rows)); click(run.find('L')); select(run, 'b');
  dialIn(run, 'L').turn(1); assert.deepEqual([detailsOf(run.dom)['Statistics ID'], detailsOf(run.dom).Step], ['11', 'b']);
  const uneven = rows.filter(item => item.statistics_id !== '21'); run.serve(uneven); await run.refresh();
  dialIn(run, 'L').turn(2); assert.equal(detailsOf(run.dom).Step, 'L', 'without its like the loop is selected');
});

test('a loop that changes between a list and a dial keeps the iteration that was open, with its selected step', async t => {
  const run = await mount(t, async () => treePage(long(2))); click(run.find('Loop')); click(run.find('Iteration 1')); select(run, 'Load'); run.find('Load').focus();
  const path = () => [detailsOf(run.dom).Path, run.name(run.dom.document.activeElement)];
  run.serve(long(3)); await run.refresh(); assert.deepEqual([dialIn(run, 'Loop').text(), ...path()], ['1 of 3', '\\Package\\Loop[1]\\Load', 'Load']);
  run.serve(long(2)); await run.refresh();
  assert.deepEqual([run.names(), ...path()], [['Package', 'Loop', 'Iteration 1', 'Load', 'Check', 'Iteration 2'], '\\Package\\Loop[1]\\Load', 'Load']);
});

test('of two open iterations the one with the selected step comes on the dial; the one on the dial stays open in a list', async t => {
  const run = await mount(t, async () => treePage(long(2))); click(run.find('Loop')); for (const at of [1, 2]) click(run.find(`Iteration ${at}`));
  const second = run.rows().findLast(node => run.name(node) === 'Load'); second.focus(); second.dispatchEvent(new Event('focus'));
  run.serve(long(3)); await run.refresh(); assert.equal(dialIn(run, 'Loop').text(), '2 of 3');
  const other = await mount(t, async () => treePage(long(3))); click(other.find('Loop')); dialIn(other, 'Loop').turn(1);
  other.serve(long(2)); await other.refresh(); assert.deepEqual(other.names(), ['Package', 'Loop', 'Iteration 1', 'Load', 'Check', 'Iteration 2']);
});

test('the failed-only view gives back the iteration that was open, also after a refresh there made a dial of the list', async t => {
  const run = await mount(t, async () => treePage(long(2, [2]))), only = run.dom.get('tree-failed'); click(run.find('Loop')); click(run.find('Iteration 1'));
  click(only); run.serve(long(3, [2])); await run.refresh(); click(only); assert.equal(dialIn(run, 'Loop').text(), '1 of 3');
});

test('a selected step holds the dial only when a newer iteration comes', async t => {
  const run = await mount(t, async () => treePage(long(3))); click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  select(run, 'Load'); await run.refresh(); select(run, 'Loop');
  run.serve(long(4)); await run.refresh(); assert.equal(dial.text(), '4 of 4');
});

test('no height is held once the dial or the diagram is gone', async t => {
  const run = await mount(t, async () => treePage(long(4))), scroll = run.dom.get('tree-scroll'); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), frame = dial.node.parentElement; Object.defineProperty(frame, 'offsetHeight', { value: 400 });
  Object.assign(scroll, { clientHeight: 800, clientWidth: 900 });
  dial.press(dial.face, 'pointerdown', 0); dial.press(dial.face, 'pointermove', 76);
  assert.deepEqual([frame.style.minHeight, run.dom.treeDiagram.style.minHeight], ['400px', '800px']);
  run.serve(long(2)); await run.refresh(); assert.deepEqual([frame.style.minHeight, run.dom.treeDiagram.style.minHeight], ['', '']);
  run.serve(long(4)); await run.refresh(); dialIn(run, 'Loop').turn(1); run.serve([]); await run.refresh();
  assert.equal(run.dom.treeDiagram.style.minHeight, '');
});

test('a refresh that moves the loop leaves the focus on its dial', async t => {
  const later = '2026-10-17T16:00:01.1234567Z', after = { started_at: later, ended_at: later };
  const rows = [row('1', '\\P\\First'), ...[1, 2, 3].map(n => row(`${n}0`, `\\P\\Loop[${n}]\\A`, after))];
  const run = await mount(t, async () => treePage(rows)); click(run.find('Loop')); select(run, 'First');
  const { input } = dialIn(run, 'Loop'); input.focus();
  run.serve([{ ...rows[0], ...after }, ...rows.slice(1), row('50', '\\P\\Loop')]); await run.refresh();
  assert.deepEqual([run.names().slice(0, 2), run.dom.document.activeElement === input], [['P', 'Loop'], true]);
});

test('a loop at the top of a tree has its dial beneath the header of its box', async t => {
  const run = await mount(t, async () => treePage([1, 2, 3].map(n => row(String(n), `\\Loop[${n}]\\Load`, { package_path: null }))));
  click(run.find('Loop')); const dial = dialIn(run, 'Loop'); assert.equal(dial.text(), '3 of 3');
  assert.deepEqual([dial.node.parentElement.className, run.find('Load').parentElement === stepsOf(dial)], ['tree-box', true]);
  dial.turn(1); assert.equal(dial.text(), '1 of 3'); select(run, 'Load'); assert.equal(detailsOf(run.dom).Path, '\\Loop[1]\\Load');
});

test('the strip of the loop keeps unknown times apart from none, and a failure from the success beside it', async t => {
  const run = await mount(t, async () => treePage(long(13).map(item => ({ ...item, ended_at: null, duration_seconds: null, result: null }))));
  click(run.find('Loop')); const dial = dialIn(run, 'Loop'), bars = at => dial.strip.children[at].getAttribute('d');
  run.widen(dial.face, 320); assert.equal(bars(0), '');
  run.serve(long(13)); await run.refresh(); assert.equal(bars(0).match(/v-1\.5h/g).length, 13);
  const end = '2026-10-17T16:00:09.1234567Z', slow = item => ({ ...item, ended_at: end, duration_seconds: 9 });
  run.widen(dial.face, 60); run.serve(long(90, [2]).map(item => item.execution_path.includes('Loop[1]') ? slow(item) : item)); await run.refresh();
  assert.deepEqual([bars(0).match(/v-17\.0h/g).length, bars(1).match(/v-17\.0h/g), bars(1).match(/v-1\.5h/g).length], [1, null, 1]);
});

// Two iterations of Day; Try has as many as given in each, with a container and a step in every one.
const tries = (...counts) => counts.flatMap((count, day) => Array.from({ length: count }, (_, at) => ['Box\\Load', 'Last'].map((name, step) =>
  row(String((day * 20 + at) * 2 + step + 1), `\\P\\Day[${day + 1}]\\Try[${at + 1}]\\${name}`)))).flat(2);

test('an inner loop that is listed in one outer iteration and on a dial in the next keeps the selection and what was closed', async t => {
  const run = await mount(t, async () => treePage(tries(2, 3, 1, 2))); click(run.find('Day')); dialIn(run, 'Day').turn(1);
  click(run.find('Try')); click(run.find('Iteration 1')); select(run, 'Load');
  const path = () => detailsOf(run.dom).Path;
  dialIn(run, 'Day').turn(2); assert.deepEqual([dialIn(run, 'Try').text(), path()], ['3 of 3', '\\P\\Day[2]\\Try[3]\\Box\\Load']);
  dialIn(run, 'Day').turn(3); assert.deepEqual([run.names(), path()], [['P', 'Day', 'Try', 'Iteration 1', 'Box', 'Load', 'Last'], '\\P\\Day[3]\\Try[1]\\Box\\Load']);
  // From list to list by the number of the iteration; one that is not there leaves the loop selected.
  dialIn(run, 'Day').turn(1); assert.equal(path(), '\\P\\Day[1]\\Try[1]\\Box\\Load');
  click(run.find('Iteration 2')); const second = run.rows().findLast(node => run.name(node) === 'Last'); second.focus(); second.dispatchEvent(new Event('focus'));
  assert.equal(path(), '\\P\\Day[1]\\Try[2]\\Last'); dialIn(run, 'Day').turn(3); assert.equal(detailsOf(run.dom).Step, 'Try');
  dialIn(run, 'Day').turn(1); click(run.find('Iteration 1')); const names = run.names(); dialIn(run, 'Day').turn(4);
  assert.deepEqual([run.names(), names.slice(3)], [names, ['Iteration 1', 'Iteration 2', 'Box', 'Load', 'Last']]);
});

test('from a dial to a list the iteration in the place of the one on view is open', async t => {
  const run = await mount(t, async () => treePage(tries(3, 3, 2))); click(run.find('Day')); dialIn(run, 'Day').turn(1); click(run.find('Try')); select(run, 'Last');
  dialIn(run, 'Day').turn(3); assert.deepEqual(run.names(), ['P', 'Day', 'Try', 'Iteration 1', 'Iteration 2', 'Box', 'Load', 'Last']);
  assert.equal(detailsOf(run.dom).Path, '\\P\\Day[3]\\Try[2]\\Last');
});

test('what was closed in the iteration on view stays closed, whatever stood open in one seen before', async t => {
  const run = await mount(t, async () => treePage(tries(3, 3, 3))); click(run.find('Day')); click(run.find('Try'));
  const day = dialIn(run, 'Day'), inner = () => dialIn(run, 'Try'), closed = () => run.find('Box').getAttribute('aria-expanded');
  inner().turn(1); assert.equal(closed(), 'true'); click(run.find('Box')); inner().turn(2); click(run.find('Box')); assert.equal(closed(), 'true');
  inner().turn(1); click(run.find('Box')); assert.equal(closed(), 'false');
  for (const at of [1, 2, 3]) { day.turn(at); assert.equal(closed(), 'false', `Day ${at}`); }
});

test('what was opened or closed goes along through iterations that do not have it', async t => {
  const rows = [1, 2, 3].flatMap(n => [row(`${n}1`, `\\P\\Day[${n}]\\Last`), ...(n === 2 ? [] : ['Try[1]\\A', 'Try[2]\\A', 'Box\\In\\B'].map((path, at) =>
    row(`${n}${at + 2}`, `\\P\\Day[${n}]\\${path}`)))]);
  const run = await mount(t, async () => treePage(rows)); click(run.find('Day')); const day = dialIn(run, 'Day'); assert.equal(day.text(), '3 of 3');
  click(run.find('Try')); click(run.find('Iteration 2')); click(run.find('In')); const open = run.names();
  assert.deepEqual(open, ['P', 'Day', 'Last', 'Try', 'Iteration 1', 'Iteration 2', 'A', 'Box', 'In']);
  day.turn(2); assert.deepEqual(run.names(), ['P', 'Day', 'Last']); day.turn(1); assert.deepEqual(run.names(), open);
  // A container within a closed one as well.
  click(run.find('Box')); day.turn(3); click(run.find('Box')); assert.deepEqual(run.names(), open);
});

test('a held arrow that becomes a drag goes on from where the needle is', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const run = await mount(t, async () => treePage(long(20)), { motion: true }); click(run.find('Loop'));
  const dial = dialIn(run, 'Loop'), on = { closest: () => dial.steps[0] }; run.widen(dial.face, 320);
  dial.press(dial.wheel, 'pointerdown', 0, { on }); t.mock.timers.tick(420); t.mock.timers.tick(75); t.mock.timers.tick(75);
  assert.equal(dial.text(), '17 of 20'); run.frame(0); run.frame(35);
  dial.press(dial.wheel, 'pointermove', 10, { on }); const place = dial.needle(320, 16);
  assert.equal(run.frame(70), 0, 'the old way there is over'); assert.equal(dial.needle(320, 16), place);
  assert.equal(dial.text(), `${Math.round(place)} of 20`);
  dial.press(dial.wheel, 'pointercancel', 10); for (let now = 0; run.frame(now); now += 100) assert.ok(now < 5000);
  assert.equal(dial.text(), `${dial.needle(320, 16)} of 20`);
});

test('a drag on the strip goes on from where it is when the loop grows, and ends there', async t => {
  const run = await mount(t, async () => treePage(long(20))); click(run.find('Loop')); const dial = dialIn(run, 'Loop'); run.widen(dial.face, 312);
  const at = place => 4 + (place - 1) / 19 * 304;
  dial.press(dial.strip, 'pointerdown', at(20)); dial.press(dial.strip, 'pointermove', at(10)); assert.equal(dial.text(), '10 of 20');
  run.serve(long(40)); await run.refresh(); dial.press(dial.strip, 'pointermove', at(10) + 1); assert.equal(dial.text(), '10 of 40');
  dial.press(dial.strip, 'lostpointercapture', 0); assert.equal(dial.text(), '10 of 40');
});

test('another tab in between changes nothing of what a refresh keeps', async t => {
  const run = await mount(t, async () => treePage(long(2, [2]))), path = () => detailsOf(run.dom).Path;
  const go = async tab => { run.dom.window.location.hash = `#${tab}`; run.dom.window.dispatchEvent(new Event('hashchange')); await settle(); };
  click(run.find('Loop')); click(run.find('Iteration 1')); select(run, 'Load');
  await go('children'); run.serve(long(3, [2])); await go('tree');
  assert.deepEqual([dialIn(run, 'Loop').text(), path()], ['1 of 3', '\\Package\\Loop[1]\\Load']);
  dialIn(run, 'Loop').turn(3); select(run, 'Load'); await go('children'); run.serve(long(4, [2])); await go('tree');
  assert.deepEqual([dialIn(run, 'Loop').text(), path()], ['3 of 4', '\\Package\\Loop[3]\\Load']);
});

test('a loop that follows its newest iteration keeps what is open inside it, in the same rows', async t => {
  const run = await mount(t, async () => treePage(tries(3, 3, 3))); click(run.find('Day')); click(run.find('Try')); click(run.find('Box'));
  const nodes = ['Try', 'Box', 'Last'].map(run.find), names = run.names(); select(run, 'Day');
  run.serve(tries(3, 3, 3, 3)); await run.refresh();
  assert.deepEqual([dialIn(run, 'Day').text(), run.names()], ['4 of 4', names]);
  assert.deepEqual(['Try', 'Box', 'Last'].map((label, at) => run.find(label) === nodes[at]), [true, true, true]);
});

test('another execution does not take over the iteration that was open in the last one', async t => {
  const dom = detailDOM(), tab = mountTreeTab(dom.root, { metadata: settings(), actions: {}, load: async () => view });
  t.after(tab.dispose);
  const render = (rows, id) => tab.render({ open: true, phase: 'ready', page: treePage(rows), error: null, notice: '' }, false, detailResponse(id).data);
  const run = { name: node => part(node, 'tree-label').textContent, find: label => treeRows(dom).find(node => run.name(node) === label) };
  render(long(2), '17'); await settle(); click(run.find('Loop')); click(run.find('Iteration 1'));
  render(long(3), '18'); click(run.find('Loop')); assert.equal(dialIn(run, 'Loop').text(), '3 of 3');
});

test('a refresh in the middle of a drag lets no height go; the end of the page does', async t => {
  const run = await mount(t, async () => treePage(long(4))), scroll = run.dom.get('tree-scroll'), { style } = run.dom.treeDiagram;
  Object.assign(scroll, { clientHeight: 800, clientWidth: 900 }); click(run.find('Loop')); const dial = dialIn(run, 'Loop');
  dial.press(dial.face, 'pointerdown', 0); dial.press(dial.face, 'pointermove', 76); await run.refresh();
  assert.deepEqual([style.minHeight, style.minWidth], ['800px', 'max(100%, 900px)']);
  dial.press(dial.face, 'pointercancel', 76); await run.refresh(); assert.equal(style.minHeight, '');
  dial.press(dial.face, 'pointerdown', 0); dial.press(dial.face, 'pointermove', -38); run.screen.dispose();
  assert.deepEqual([style.minHeight, style.minWidth], ['', '']);
});

test('turning one dial writes nothing to another', async t => {
  const run = await mount(t, async () => treePage(['A', 'B'].flatMap((name, at) => [1, 2, 3].map(n => row(`${at + 1}${n}`, `\\P\\${name}[${n}]\\Load`)))));
  for (const label of ['A', 'B']) click(run.find(label));
  const other = dialIn(run, 'B').input; let writes = 0; const { setAttribute } = other;
  other.setAttribute = function (...args) { writes += 1; return setAttribute.apply(this, args); };
  dialIn(run, 'A').turn(1); assert.deepEqual([dialIn(run, 'A').text(), writes], ['1 of 3', 0]);
  await run.refresh(); assert.ok(writes > 0);
});

test('leaving the failed-only view after a refresh there leaves no row, box, line or observer behind', async t => {
  const rows = (count, bad) => Array.from({ length: count }, (_, at) => at + 1).flatMap(n => [
    row(`${n}1`, `\\Main\\Loop[${n}]\\Run\\A`, childOf('A')), row(`${n}2`, `\\Main\\Loop[${n}]\\Load`, bad.includes(n) ? { result: failure } : {})]);
  const run = await mount(t, async () => treePage(rows(3, [3]))), only = run.dom.get('tree-failed'); click(run.find('Loop'));
  dialIn(run, 'Loop').turn(1); dialIn(run, 'Loop').turn(3); const names = run.names(), seen = run.observed().length;
  click(only); run.serve(rows(4, [3, 4])); await run.refresh(); click(only);
  assert.deepEqual([dialIn(run, 'Loop').text(), run.names(), boxesOf(run.dom).length, linesOf(run.dom).length, run.observed().length], ['4 of 4', names, 2, 1, seen]);
  for (const node of run.rows()) { node.focus(); node.dispatchEvent(new Event('focus')); }
  click(run.find('Loop')); assert.deepEqual([run.names(), boxesOf(run.dom).length], [['Main', 'Loop'], 1]);
});

test('a selected step of a package that an iteration calls by itself stays when the list becomes a dial', async t => {
  const rows = count => Array.from({ length: count }, (_, at) => row(String(at + 1), `\\P\\L[${at + 1}]\\Child\\Work`, { package_path: '\\Package\\Work', package_name: 'Child.dtsx' }));
  const run = await mount(t, async () => treePage(rows(2))); click(run.find('L')); select(run, 'Work');
  assert.equal(detailsOf(run.dom).Path, '\\P\\L[1]\\Child\\Work'); run.serve(rows(3)); await run.refresh();
  assert.deepEqual([dialIn(run, 'L').text(), detailsOf(run.dom).Path], ['1 of 3', '\\P\\L[1]\\Child\\Work']);
});

test('what is open or closed holds for a step in every iteration, whichever loops were closed or missing in between', async t => {
  const rows = [3, 0, 3, 3].map((count, day) => [...Array.from({ length: count }, (_, at) =>
    row(`${day + 1}${at + 10}`, `\\P\\Day[${day + 1}]\\Try[${at + 1}]\\Box\\In\\Load`)), row(`${day + 1}99`, `\\P\\Day[${day + 1}]\\Z`)]);
  const run = await mount(t, async () => treePage(rows.slice(0, 3).flat())); click(run.find('Day')); click(run.find('Try'));
  dialIn(run, 'Try').turn(1); click(run.find('In')); click(run.find('Box'));
  const state = () => { click(run.find('Box')); const list = [run.find('Try'), run.find('Box'), run.find('In')].map(node => node.getAttribute('aria-expanded')); click(run.find('Box')); return list; };
  const kept = ['true', 'true', 'false']; assert.deepEqual(state(), kept);
  for (const at of [2, 1]) dialIn(run, 'Day').turn(at); assert.deepEqual([dialIn(run, 'Try').text(), state()], ['3 of 3', kept], 'past a day without Try');
  click(run.find('Try')); dialIn(run, 'Day').turn(3); click(run.find('Try')); assert.deepEqual(state(), kept, 'with Try closed');
  click(run.find('Day')); run.serve(rows.flat()); await run.refresh(); click(run.find('Day'));
  assert.deepEqual([dialIn(run, 'Day').text(), state()], ['4 of 4', kept], 'with Day closed');
});

test('loops in loops that follow their newest iterations at once keep the focus on the innermost dial', async t => {
  const rows = (a, b) => Array.from({ length: a }, (_, x) => Array.from({ length: x === 2 ? b : 3 }, (__, y) => [1, 2, 3].map(z =>
    row(`${x + 1}${y + 1}${z}`, `\\P\\A[${x + 1}]\\B[${y + 1}]\\C[${z}]\\Load`)))).flat(2);
  const run = await mount(t, async () => treePage(rows(3, 3))); for (const label of ['A', 'B', 'C']) click(run.find(label));
  const { input } = dialIn(run, 'C'); input.focus(); run.serve(rows(4, 4)); await run.refresh();
  assert.deepEqual([['A', 'B', 'C'].map(label => dialIn(run, label).text()), run.dom.document.activeElement === input], [['4 of 4', '3 of 3', '3 of 3'], true]);
});

test('a drag on the strip stays where it is when the dial gets another width', async t => {
  const run = await mount(t, async () => treePage(long(90))); click(run.find('Loop')); const dial = dialIn(run, 'Loop'); run.widen(dial.face, 312);
  dial.press(dial.strip, 'pointerdown', 300); dial.press(dial.strip, 'pointermove', 250); const text = dial.text();
  run.widen(dial.face, 340); dial.press(dial.strip, 'pointermove', 251); assert.equal(dial.text(), text);
});

test('the height of the diagram is held until the last of two dials is let go', async t => {
  const run = await mount(t, async () => treePage(['A', 'B'].flatMap((name, at) => [1, 2, 3, 4].map(n => row(`${at + 1}${n}`, `\\P\\${name}[${n}]\\Load`)))));
  Object.assign(run.dom.get('tree-scroll'), { clientHeight: 800, clientWidth: 900 }); const { style } = run.dom.treeDiagram;
  const [a, b] = ['A', 'B'].map(label => { click(run.find(label)); return dialIn(run, label); });
  a.press(a.face, 'pointerdown', 0); a.press(a.face, 'pointermove', 40); b.press(b.face, 'pointerdown', 0, { pointerId: 2 }); b.press(b.face, 'pointermove', 40, { pointerId: 2 });
  a.press(a.face, 'pointercancel', 40); await run.refresh(); assert.equal(style.minHeight, '800px');
  b.press(b.face, 'pointercancel', 40, { pointerId: 2 }); await run.refresh(); assert.equal(style.minHeight, '');
});

// A layout as the stylesheet makes it: boxes of 300 px with a border of 1 px, rows of 28.5 px, or 44 px with a detail
// line, 52 px between a box and those it calls, 18 px between two boxes; the margins are the ones the view sets. A frame
// within a box takes no room of its own.
function layOut(dom) {
  const margin = (node, side) => parseFloat(node.style[side]) || 0, rects = new Map(), scroll = dom.get('tree-scroll'), layout = { width: 300, text: 1, grown: null, reads: 0 };
  dom.window.getComputedStyle = () => ({ rowGap: '18px', columnGap: '52px' });
  const place = (branch, left, top) => {
    const [box, calls] = branch.children;
    let end = top + 1;
    const stack = items => {
      for (const item of items) {
        if (item.dataset.treeRow !== '') { stack(item.children); continue; }
        const height = part(item, 'cell-detail').hidden && !part(item, 'tree-toggle').textContent ? 28.5 * layout.text : 44 * layout.text + (item === layout.grown ? 19.5 : 0);
        rects.set(item, { left: left + 1, top: end, width: layout.width - 2, height });
        end += height;
      }
    };
    stack(box.children);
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

test('the selected row is on view again when the tab comes back', async t => {
  const rows = Array.from({ length: 20 }, (_, n) => row(String(n + 1), `\\Main\\Step ${n}`));
  const run = await inFrame(t, rows, { clientHeight: 100 }), { window } = run.dom;
  const go = async hash => { window.location.hash = hash; window.dispatchEvent(new Event('hashchange')); await settle(); };
  run.find('Step 15').focus(); run.find('Step 15').dispatchEvent(new Event('focus'));
  await go('#events'); run.scroll.scrollTop = 0; await go('#tree');
  const { top, height } = run.find('Step 15').getBoundingClientRect(); assert.deepEqual([run.scroll.scrollTop > 0, top + height], [true, 100]);
  run.scroll.scrollTop = 0; await run.refresh(); assert.equal(run.scroll.scrollTop, 0, 'a refresh moves nothing');
  // The tab can be shown after its views are rendered: without a size nothing is brought back yet.
  await go('#events'); Object.assign(run.scroll, { scrollTop: 0, clientHeight: 0 }); await go('#tree'); assert.equal(run.scroll.scrollTop, 0);
  run.scroll.clientHeight = 100; run.resize(); assert.ok(run.scroll.scrollTop > 0);
  run.scroll.scrollTop = 0; run.resize(); assert.equal(run.scroll.scrollTop, 0, 'only once');
});

test('a refresh or another tab keeps the place of the page that a shorter view could not show', async t => {
  const run = await mount(t), { window } = run.dom, file = run.dom.get('file-panel'), press = id => run.dom.get(id).dispatchEvent(new Event('click'));
  let most = 0, { hidden } = file;
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  Object.defineProperty(file, 'hidden', { get: () => hidden, set(value) { hidden = value; window.scrollY = Math.min(window.scrollY, most); } });
  window.scrollY = 131; press('tree-to-file'); await settle(); assert.equal(window.scrollY, 0);
  most = 1000; await run.refresh(); assert.equal(window.scrollY, 0, 'nothing moves until the view changes');
  press('file-to-recorded'); assert.equal(window.scrollY, 131);
  // Nor does another tab in between.
  most = 0; press('tree-to-file'); await settle(); assert.equal(window.scrollY, 0); press('children-toggle'); await settle(); press('tree-toggle'); await settle();
  assert.equal(window.scrollY, 0); most = 1000; press('file-to-recorded'); assert.equal(window.scrollY, 131);
});

test('an execution that is gone for a while takes the place of the page with it', async t => {
  let gone = false; const base = () => { if (gone) throw new ApiError('not_found', { status: 404 }); return detailResponse('17'); };
  const run = await mount(t, undefined, { base }), { window } = run.dom, file = run.dom.get('file-panel'), press = id => run.dom.get(id).dispatchEvent(new Event('click'));
  let most = 0, { hidden } = file;
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  Object.defineProperty(file, 'hidden', { get: () => hidden, set(value) { hidden = value; window.scrollY = Math.min(window.scrollY, most); } });
  for (const other of [false, true]) {
    window.scrollY = 131; most = 0; press('tree-to-file'); await settle(); assert.equal(window.scrollY, 0);
    if (other) { press('children-toggle'); await settle(); }
    gone = true; await run.refresh(); assert.equal(run.dom.get('tree-toggle').disabled, true);
    gone = false; most = 1000; await run.refresh(); if (other) { press('tree-toggle'); await settle(); }
    press('file-to-recorded'); assert.equal(window.scrollY, 0);
  }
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
  assert.equal(run.dom.get('tree-status').textContent, '1 row');
});

test('back in the tab the page waits for the package starts too, as they make the diagram longer', async t => {
  let gate = null, most = 1000;
  const run = await mount(t, async () => treePage([loop[0]]), { base: () => runningDetailResponse('17'), starts: async () => { await gate?.promise; return [child('5', { execution_path: '\\Package\\Run\\Child' })]; } }), { window } = run.dom;
  const go = async key => { run.dom.get(`${key}-toggle`).dispatchEvent(new Event('click')); await settle(); };
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  window.scrollY = 130; await go('executables'); most = window.scrollY = 0; gate = Promise.withResolvers(); await go('tree');
  assert.deepEqual([run.names().includes('Package'), window.scrollY], [true, 0], 'the rows alone are too short');
  most = 1000; gate.resolve(); await settle(); assert.equal(window.scrollY, 130);
});

test('another view chosen during a read, and one left while it loads, find the place of the page once they are complete', async t => {
  let gate = null, most = 1000;
  const start = child('5', { execution_path: '\\Package\\Run\\Child' });
  const run = await mount(t, async () => treePage([loop[0]]), { base: () => runningDetailResponse('17'), starts: async () => { await gate?.promise; return [start]; } }), { window } = run.dom, press = name => run.dom.get(name).dispatchEvent(new Event('click'));
  window.scrollTo = (x, y) => { window.scrollY = Math.min(y, most); };
  for (const name of ['tree-panel', 'time-panel']) { const panel = run.dom.get(name); let { hidden } = panel; Object.defineProperty(panel, 'hidden', { get: () => hidden, set(value) { hidden = value; window.scrollY = Math.min(window.scrollY, most); } }); }
  // The timeline measures its columns.
  Object.defineProperty(Object.getPrototypeOf(run.dom.root), 'offsetWidth', { configurable: true, get: () => 0 }); t.after(() => { delete Object.getPrototypeOf(run.dom.root).offsetWidth; });
  run.dom.get('time-scroll').clientWidth = 1400;
  // Left before the timeline has loaded, and after another change of the page: the tab keeps the place that the page had in the recorded tree.
  window.scrollY = 130; most = 0; press('tree-to-time'); assert.equal(window.scrollY, 0); press('detail-poll-toggle'); press('executables-toggle'); most = 1000;
  await settle(); await settle(); assert.equal(window.scrollY, 0, 'nor does it move the other tab');
  press('tree-toggle'); await settle(); assert.equal(window.scrollY, 130);
  // The starts come after the change of the view.
  press('time-to-recorded'); assert.equal(window.scrollY, 130);
  gate = Promise.withResolvers(); await run.refresh(); most = 56; press('tree-to-time'); assert.equal(window.scrollY, 56);
  most = 200; gate.resolve(); gate = null; await settle(); assert.equal(window.scrollY, 130);
});

test('a package that has only started keeps the choice when the tab comes back, unless the user makes another one', async t => {
  const start = child('5', { execution_path: '\\Package\\Run\\Child' });
  let gate = null, there = true, failure = null;
  const run = await mount(t, async () => treePage([loop[0]]), { base: () => runningDetailResponse('17'), starts: async () => { await gate?.promise; if (failure) throw failure; return there ? [start] : []; } }), { window } = run.dom;
  const go = async hash => { window.location.hash = hash; window.dispatchEvent(new Event('hashchange')); await settle(); };
  const chosen = () => run.name(run.rows().find(node => node.getAttribute('aria-selected') === 'true')), select = label => { run.find(label).focus(); run.find(label).dispatchEvent(new Event('focus')); };
  for (const [other, expected] of [[null, 'Child.dtsx'], ['Prepare', 'Prepare']]) {
    select('Child.dtsx'); await go('#executables'); gate = Promise.withResolvers(); await go('#tree');
    assert.deepEqual([run.names().includes('Child.dtsx'), chosen()], [false, 'Package'], 'the rows come first');
    if (other) select(other);
    gate.resolve(); gate = null; await settle(); assert.deepEqual([run.names().includes('Child.dtsx'), chosen()], [true, expected]);
  }
  // One that is not there once the read is over is given up, also where the starts could not be read.
  select('Child.dtsx'); await go('#executables'); failure = new ApiError('timeout'); await go('#tree'); assert.deepEqual([run.names().includes('Child.dtsx'), chosen()], [false, 'Package']);
  failure = null; await run.refresh(); assert.deepEqual([run.names().includes('Child.dtsx'), chosen()], [true, 'Package']);
  // Nor does it come back to a view that was not on screen when that read ended.
  const press = async name => { run.dom.get(name).dispatchEvent(new Event('click')); await settle(); };
  Object.defineProperty(Object.getPrototypeOf(run.dom.root), 'offsetWidth', { configurable: true, get: () => 0 }); t.after(() => { delete Object.getPrototypeOf(run.dom.root).offsetWidth; });
  run.dom.get('time-scroll').clientWidth = 1400;
  select('Child.dtsx'); await go('#executables'); gate = Promise.withResolvers(); await go('#tree'); await press('tree-to-time');
  failure = new ApiError('timeout'); gate.resolve(); gate = null; await settle(); failure = null; await run.refresh(); await press('time-to-recorded'); assert.equal(chosen(), 'Package');
  // Left again before the starts were there, the tab still keeps the choice.
  select('Child.dtsx'); await go('#executables'); gate = Promise.withResolvers(); await go('#tree'); await go('#executables'); gate.resolve(); gate = null; await go('#tree'); assert.equal(chosen(), 'Child.dtsx');
  select('Child.dtsx'); there = false; await run.refresh(); assert.equal(chosen(), 'Package'); there = true; await run.refresh(); assert.equal(chosen(), 'Package');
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
    [['Child.dtsx', '2 rows', ''], ['Child', 'Event ID 5', 'Start/end recorded'], ['Child', 'Event ID 6', 'End unconfirmed']]);
  assert.equal(run.detail('Package'), 'No row loaded');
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
  assert.match(run.dom.get('tree-status').textContent, /Some package starts have no event ID and are not shown/);
  assert.equal(run.dom.get('tree-status').dataset.whole, '');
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
  assert.equal(run.dom.get('tree-status').textContent, '4 rows · Package starts unavailable');
  assert.equal(run.dom.get('tree-retry').hidden, false);
  failure = null; run.dom.get('tree-retry').dispatchEvent(new Event('click')); await settle();
  assert.deepEqual([run.names().at(-1), run.dom.get('tree-retry').hidden, run.dom.get('tree-status').textContent], ['Child.dtsx', true, '4 rows']);
  failure = new ApiError('timeout'); await run.refresh();
  assert.deepEqual([run.names().at(-1), run.dom.get('tree-status').textContent],
    ['Child.dtsx', '4 rows · Package starts unavailable. Previous ones shown']);
});

test('a denied read of the package calls leaves nothing of them in the page', async t => {
  let failure = null;
  const at = '\\Package\\Run\\Child', start = child('5', { execution_path: at });
  const run = await mount(t, async () => treePage([row('1', `${at}\\Work`, { package_path: '\\Package\\Work', package_name: 'Child.dtsx' })]),
    { base: () => runningDetailResponse('17'), starts: () => { if (failure) throw failure; return [start]; } });
  assert.equal(run.figures('Child.dtsx')[1], 'End unconfirmed');
  failure = new ApiError('http', { status: 403 }); await run.refresh();
  assert.equal(run.detail('Child.dtsx'), 'No row loaded');
  assert.deepEqual([part(run.find('Child.dtsx'), 'tree-result').textContent, part(run.find('Child.dtsx'), 'tree-result').dataset.result], ['', '']);
  assert.doesNotMatch(run.dom.treeDiagram.textContent, /unconfirmed/);
});

test('a refresh is under way until the package calls are read, and drops what the last failure said', async t => {
  let answer = () => { throw new ApiError('timeout'); };
  const ended = () => { const response = detailResponse('17'); response.data.status = { code: 4, name: 'failed' }; return response; };
  const run = await mount(t, async () => treePage(loop), { base: ended, starts: () => answer() }), { dom } = run;
  const look = () => [dom.get('tree-status').textContent, dom.get('detail-status').textContent, dom.get('tree-scroll').getAttribute('aria-busy')];
  assert.deepEqual(look(), ['4 rows · Package starts unavailable', 'Refresh failed', 'false']);
  assert.equal(dom.get('tree-status').dataset.whole, '', 'what is missing is read in full');
  const late = deferred(); answer = () => late.promise; await run.refresh();
  assert.deepEqual(look(), ['4 rows', 'Ended', 'true']);
  assert.equal(dom.get('tree-retry').hidden, false, 'Retry keeps its place');
  late.reject(new ApiError('timeout')); await settle();
  assert.deepEqual(look(), ['4 rows · Package starts unavailable', 'Refresh failed', 'false']);
});

test('a cut page of package starts that all ended says so too, after a note that some are missing', async t => {
  const starts = Array.from({ length: 200 }, (_, n) => child(String(200 - n), { ended_at: wireTime, duration_seconds: 0, state: 'complete' }));
  const run = await mount(t, async () => treePage(loop), { base: () => runningDetailResponse('17'), starts, coverage: { has_more: true, next_cursor: 'x' } });
  assert.equal(run.dom.get('tree-status').textContent, '4 rows · More package starts are recorded');
  const missing = await mount(t, async () => treePage(loop), { base: () => runningDetailResponse('17'), starts,
    coverage: { has_more: true, next_cursor: 'x', has_unidentified_starts: true, availability: 'unknown' } });
  assert.equal(missing.dom.get('tree-status').textContent,
    '4 rows · Some package starts have no event ID and are not shown · More package starts are recorded');
});

test('on an ended execution a refresh without its package calls says Refresh failed; their Retry alone does not', async t => {
  let failure = new ApiError('timeout');
  const ended = () => { const response = detailResponse('17'); response.data.status = { code: 4, name: 'failed' }; return response; };
  const run = await mount(t, async () => treePage(loop), { base: ended, starts: () => { throw failure; } }), page = run.dom.get('detail-status');
  assert.equal(page.textContent, 'Refresh failed');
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
