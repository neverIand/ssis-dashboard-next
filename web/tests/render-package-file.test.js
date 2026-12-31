import assert from 'node:assert/strict';
import test from 'node:test';
import { packageFile, packageText } from './package-fixture.js';
import { Node } from './overview-dom.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { child, childPage } from './child-fixture.js';
import { eventMetadata } from './event-fixture.js';
import { executable, executablePage } from './executable-fixture.js';
import { activeListeners, deferred, metadata, wireTime } from './fixtures.js';
import { ApiError } from '../src/api.js';
import * as view from '../src/render-package-file.js';
import { mountTreeTab } from '../src/tree-tab.js';

const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const press = node => node.dispatchEvent(new Event('click'));
// The button at the end of the details, and the path it leads to.
const leads = run => run.events().hidden ? null : [run.events().textContent, run.events().dataset.path];
const steps = [{ name: 'Prepare', at: [0, 0] },
  { name: 'Loop', type: 'STOCK:FORLOOP', at: [0, 100], after: ['Prepare'], steps: [
    { name: 'Load', type: 'Microsoft.Pipeline', at: [0, 0] }, { name: 'Notify', type: 'Contoso.Notify', disabled: true, at: [0, 90], after: [{ step: 'Load', value: 1, op: 3 }] }] },
  { name: 'Finish', at: [0, 300], after: [{ step: 'Loop', any: true, value: 2 }, { step: 'Prepare', any: true }] }];
const recordedView = { mountTree: () => ({ render() {}, dispose() {} }) };

// Rows of the package Load.dtsx, by what follows \Package in the execution path; `at` puts them into a call of it.
const success = { code: 0, name: 'success' }, failure = { code: 1, name: 'failure' };
let ids = 0;
const row = (path, changes = {}, at = '\\Package') => executable(String(ids += 1), { package_name: 'Load.dtsx', name: path.split('\\').at(-1),
  package_path: `\\Package${path.replace(/\[\d+\]/g, '')}`, execution_path: `${at}${path}`, ended_at: wireTime, duration_seconds: 0, result: success, ...changes });
const pageOf = (rows, meta) => executablePage(rows, { sort: 'statistics_id', limit: 200, ...meta });

const withEvents = eventMetadata();
async function mount(t, { load = async () => view, show = true, rows = null, meta = {}, about = withEvents, wordy = () => 50 } = {}) {
  Object.defineProperty(Node.prototype, 'offsetHeight', { configurable: true,
    get() { return this.className === 'package-dial' ? this.children[0].getAttribute('data-low') !== null ? 84 : 130 : this.className === 'package-head' && Number.parseFloat(this.parentElement.style.width) < 200 && /descriptive/.test(this.textContent) ? 80 : 40; } });
  Object.defineProperty(Node.prototype, 'offsetWidth', { configurable: true,
    // A step says how wide its longest word makes it, at that width alone.
    get() { return this.style?.width === 'min-content' ? wordy(this) : this.textContent === 'Unknown condition' ? 900 : 50; } });
  t.after(() => { delete Node.prototype.offsetHeight; delete Node.prototype.offsetWidth; });
  const dom = detailDOM(), get = key => dom.get(`file-${key}`);
  let textSize = '14px', resized = null;
  dom.window.getComputedStyle = () => ({ fontSize: textSize });
  dom.window.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} disconnect() {} };
  let picked = 0;
  const opened = [], frames = [];
  dom.window.requestAnimationFrame = callback => frames.push(callback);
  get('input').click = () => { picked += 1; };
  const tab = mountTreeTab(dom.root, { metadata: about, actions: { toggle() {}, events: chosen => opened.push(chosen) },
    load: async () => recordedView, loadFile: load });
  t.after(() => tab.dispose());
  const state = { open: true, phase: 'ready', page: rows && pageOf(rows, meta), calls: null, error: null, notice: '' }, { data } = detailResponse('17');
  tab.render(state, false, data);
  await settle();
  if (show) { press(dom.get('tree-to-file')); await settle(); }
  const boxes = () => get('diagram').children.filter(node => node.className === 'package-step');
  const words = node => node.children[0].children[1], name = node => words(node).children[0].textContent;
  return { dom, get, tab, state, resizeText(size) { textSize = size; resized(); for (const frame of frames.splice(0)) frame(); }, data, boxes, name, opened, picks: () => picked, names: () => boxes().map(name),
    find: label => boxes().find(node => name(node) === label),
    labels: () => get('diagram').children.filter(node => node.className === 'package-label').map(node => node.textContent),
    // Without the button beside the result, which `events` gives.
    details: () => get('current').children[0].children.filter(group => !group.hidden)
      .map(({ children: [, value] }) => (value.children[0] ?? value).textContent),
    events: () => get('current').children[1],
    // What stands under the name of a step, and its result; null where that is not shown.
    says(label) { const node = this.find(label), note = words(node).children.at(-1), result = node.children[0].children[2]; return [note, result].map(item => item.hidden || item.style.visibility === 'hidden' ? null : item.textContent); },
    toggle(label) { press(this.find(label).children[0].children[3]); },
    dials: () => get('diagram').children.filter(node => node.className === 'package-dial').map(node => node.children[0].children[2].children[1].children[1].textContent),
    turn(by, at = 0) { const wheel = get('diagram').children.filter(node => node.className === 'package-dial')[at].children[0].children[2].children[1]; press(wheel.children[by < 0 ? 0 : 2]); },
    refresh(next, changes = {}) { tab.render({ ...state, page: pageOf(next, meta), ...changes }, false, data); },
    async open(text, called) { get('input').files = [packageFile(text, called)]; get('input').dispatchEvent(new Event('change')); await settle(); },
    key(value, extra = {}) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), extra);
      Object.defineProperty(event, 'key', { value });
      dom.document.activeElement.dispatchEvent(event);
      return event.defaultPrevented;
    },
    focus(label) { const node = this.find(label); node.focus(); node.dispatchEvent(new Event('focus')); } };
}
test('a step is as wide as the longest word of its name needs, within bounds', async t => {
  let least = { Prepare: 210, Endless: 900 };
  const run = await mount(t, { wordy: node => least[run.name(node)] ?? 50 }), width = label => run.find(label).style.width;
  const steps = [{ name: 'Prepare', at: [0, 0], size: [160, 42] }, { name: 'Endless', at: [0, 90], size: [160, 42] }, { name: 'Short', at: [180, 0], size: [160, 42] }];
  await run.open(packageText(steps));
  assert.deepEqual([width('Prepare'), width('Endless'), width('Short')], ['211px', '600px', '160px'], 'a px more, as the page rounds');
  assert.ok(Number.parseFloat(run.find('Short').style.left) >= Number.parseFloat(run.find('Prepare').style.left) + 211);
  // A result that takes its place in the head, or another size of the text, changes what a name needs.
  least = { Prepare: 240 }; run.refresh([row('\\Prepare')]);
  assert.deepEqual([width('Prepare'), width('Endless')], ['241px', '160px']);
  run.focus('Prepare'); least = { Prepare: 300 }; run.resizeText('20px');
  assert.deepEqual([width('Prepare'), run.dom.document.activeElement === run.find('Prepare')], ['301px', true]);
});

// The double gives the focus without the event a browser sends.
const follow = run => run.dom.document.activeElement.dispatchEvent(new Event('focus'));

test('the view loads when it is first asked for, and the two diagrams take turns', async t => {
  let loads = 0;
  const run = await mount(t, { show: false, load: async () => { loads += 1; return view; } }), { dom, get } = run;
  get('open').disabled = true;   // as in the template: nothing hears it before the view is there
  assert.deepEqual([loads, dom.get('tree-panel').hidden, get('panel').hidden], [0, false, true]);
  press(dom.get('tree-to-file')); await settle();
  assert.deepEqual([loads, dom.get('tree-panel').hidden, get('panel').hidden, dom.document.activeElement === get('source')], [1, true, false, true]);
  assert.match(get('diagram').textContent, /^Open a package file/);
  assert.equal(get('open').disabled, false);
  assert.deepEqual([get('status').textContent, get('scroll').getAttribute('aria-busy'), get('expand').hidden, get('current').hidden], ['', 'false', true, true]);
  press(get('to-recorded')); press(dom.get('tree-to-file'));
  assert.equal(loads, 1);
  run.tab.render({ ...run.state, open: false }, false, run.data);
  assert.deepEqual([dom.get('tree-panel').hidden, get('panel').hidden], [true, true]);
  run.tab.render(run.state, false, run.data);
  assert.deepEqual([dom.get('tree-panel').hidden, get('panel').hidden], [true, false]);
});

test('a view that cannot load says so, and the recorded diagram stays usable', async t => {
  const run = await mount(t, { load: async () => { throw new Error('gone'); } });
  const failure = 'This part could not load. Reload the page.', note = run.get('diagram').children[0];
  assert.deepEqual([note.textContent, 'error' in note.dataset], [failure, true]);
  assert.deepEqual(run.get('status').children.map(node => [node.className, node.textContent]), [['visually-hidden', failure]], 'announced, not shown twice');
  press(run.get('to-recorded'));
  assert.equal(run.dom.get('tree-panel').hidden, false);
});

test('an opened file shows its steps in reading order with their names, types and lines', async t => {
  const run = await mount(t);
  press(run.get('open')); assert.equal(run.picks(), 1);
  await run.open(packageText(steps));
  assert.deepEqual(run.names(), ['Prepare', 'Loop', 'Load', 'Notify', 'Finish']);
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · reading the results…');
  assert.deepEqual(run.boxes().map(node => ['level', 'posinset', 'setsize', 'expanded'].map(name => node.getAttribute(`aria-${name}`))),
    [['1', '1', '3', null], ['1', '2', '3', 'true'], ['2', '1', '2', null], ['2', '2', '2', null], ['1', '3', '3', null]]);
  assert.equal(run.find('Notify').textContent, 'Notify, Contoso.Notify, after Load (on failure and if an expression is true)Disabled');
  assert.deepEqual([run.says('Notify'), Boolean(run.find('Notify').title), run.find('Notify').children[0].title], [['Disabled', null], false, 'Contoso.Notify · Disabled']);
  assert.deepEqual(run.boxes().map(node => node.getAttribute('data-disabled') !== null), [false, false, false, true, false]);
  assert.match(run.find('Finish').textContent, /after any of Loop \(on completion\), Prepare$/);
  assert.deepEqual([run.labels(), run.get('diagram').getAttribute('role')], [['Completion', 'Failure · fx'], 'tree']);
  const [plain, any, heads] = run.get('diagram').children[0].children.map(path => path.getAttribute('d').match(/M/g).length);
  assert.deepEqual([plain, any, heads], [1, 2, 3]);
  assert.equal(run.find('Prepare').style.left, '24px');
});

test('containers open and close by their button, by assistive technology and all at once', async t => {
  const run = await mount(t);
  await run.open(packageText(steps));
  run.toggle('Loop');
  assert.deepEqual([run.names(), run.find('Loop').getAttribute('aria-expanded')], [['Prepare', 'Loop', 'Finish'], 'false']);
  press(run.find('Loop')); assert.equal(run.names().length, 5);
  assert.equal(run.get('collapse').textContent, 'Collapse all');
  press(run.get('collapse'));
  assert.deepEqual([run.names().length, run.get('collapse').textContent], [3, 'Expand all']);
  press(run.get('collapse')); assert.equal(run.names().length, 5);
  await run.open(packageText([{ name: 'Alone' }, { name: 'Empty', steps: [] }]));
  assert.deepEqual([run.names(), run.get('collapse').hidden, run.find('Empty').getAttribute('aria-expanded')], [['Alone', 'Empty'], true, null]);
  await run.open(packageText([{ name: 'Closed', at: [0, 0], open: false, steps }]));
  assert.deepEqual(run.names(), ['Closed']);
});

test('a name is measured at the width its step will have, whichever way a container goes', async t => {
  const run = await mount(t);
  await run.open(packageText([{ name: 'A descriptive name', at: [0, 0], size: [150, 42], open: false,
    steps: [{ name: 'Left', at: [0, 0] }, { name: 'Right', at: [210, 0] }] }, { name: 'Next', at: [0, 100], after: ['A descriptive name'] }]));
  const seen = () => [run.find('A descriptive name').style, run.find('A descriptive name').children[0].style, run.find('Next').style]
    .map(({ width, height, top }, index) => [width, height, height, top][[0, 1, 3][index]]);
  const closed = seen();
  assert.deepEqual(closed, ['150px', '80px', '146px']);
  for (let turn = 0; turn < 3; turn += 1) {
    press(run.find('A descriptive name').children[0].children[3]);
    assert.deepEqual(seen(), ['394px', '40px', '174px']);
    press(run.find('A descriptive name').children[0].children[3]);
    assert.deepEqual(seen(), closed);
  }
});

test('the keyboard goes through the steps on view and opens containers; the selected step is described', async t => {
  const run = await mount(t);
  await run.open(packageText(steps));
  assert.deepEqual([run.details(), run.get('current').hidden], [['', '', '', ''], true]);
  assert.deepEqual(run.boxes().map(node => node.getAttribute('tabindex')), ['0', '-1', '-1', '-1', '-1']);
  run.focus('Prepare'); assert.equal(run.get('current').hidden, false);
  const at = () => run.name(run.dom.document.activeElement), go = (...keys) => { for (const key of keys) { run.key(key); follow(run); } return at(); };
  assert.equal(go('ArrowDown'), 'Loop'); assert.equal(go('ArrowRight'), 'Load'); assert.equal(go('ArrowLeft'), 'Loop');
  go('ArrowLeft'); assert.equal(run.names().length, 3);
  assert.equal(go('ArrowDown'), 'Finish'); assert.equal(go('ArrowUp', 'Enter', 'End'), 'Finish');
  assert.equal(go('Home', 'PageDown'), 'Finish'); assert.equal(go('PageUp'), 'Prepare'); assert.equal(go('ArrowUp', 'ArrowLeft'), 'Prepare');
  assert.deepEqual([run.key('a'), run.key('ArrowDown', { ctrlKey: true })], [false, false]);
  assert.equal(go('ArrowDown', 'ArrowDown', 'ArrowDown'), 'Notify');
  assert.deepEqual(run.details(), ['Notify', 'Contoso.Notify · Disabled', 'Load (on failure and if an expression is true)', 'Package\\Loop\\Notify']);
  assert.deepEqual(run.boxes().filter(node => node.getAttribute('tabindex') === '0').map(run.name), ['Notify']);
  // Closing what holds the focused step gives the focus to the container.
  run.toggle('Loop');
  assert.deepEqual([at(), run.details()[0]], ['Loop', 'Loop']);
});

test('a press on the button of a container opens it before its details appear', async t => {
  const run = await mount(t), scroll = run.get('scroll'), hidden = () => run.get('current').hidden;
  await run.open(packageText(steps));
  const open = () => run.names().includes('Load'), before = open();
  const mouse = (node, type, buttons) => node.dispatchEvent(Object.assign(new Event(type), { button: 0, buttons }));
  const nextTask = () => new Promise(resolve => setTimeout(resolve));
  mouse(scroll, 'mousedown', 1); run.focus('Loop');
  assert.deepEqual([hidden(), open()], [true, before]);
  mouse(run.dom.window, 'mouseup', 0); run.toggle('Loop');
  assert.deepEqual([hidden(), open()], [true, !before]);
  await nextTask();
  assert.deepEqual([hidden(), run.details()[0]], [false, 'Loop']);
  await run.open(packageText(steps), 'Other.dtsx'); assert.equal(hidden(), true, 'another file has no selection yet');
  // An open container is as high as what it holds, so its head says whether it was dragged out of the frame.
  if (!open()) run.toggle('Loop');
  const loop = run.find('Loop'), top = () => hidden() ? 200 : 300;
  const rect = height => () => ({ left: 0, top: top() + 80 - scroll.scrollTop, width: 200, height });
  scroll.clientHeight = 400; scroll.clientWidth = 800;
  scroll.getBoundingClientRect = () => ({ left: 0, top: top(), width: 800, height: 400 });
  loop.getBoundingClientRect = rect(900); loop.children[0].getBoundingClientRect = rect(40);
  mouse(scroll, 'mousedown', 1); run.focus('Loop'); scroll.scrollTop = 150;
  mouse(run.dom.window, 'mouseup', 0); await nextTask();
  assert.deepEqual([hidden(), scroll.scrollTop], [false, 250], 'where the user stopped');
});

test('a refused file says why; one on view stays until another can be read', async t => {
  const run = await mount(t), problem = 'Bad.dtsx: The file is not valid XML.';
  await run.open('nothing', 'Bad.dtsx');
  assert.deepEqual([run.get('status').textContent, 'error' in run.get('status').dataset, run.boxes().length], [problem, true, 0]);
  await run.open(packageText(steps));
  assert.equal('error' in run.get('status').dataset, false);
  await run.open('nothing', 'Bad.dtsx');
  assert.match(run.get('status').textContent, /^⚠\uFE0E Bad\.dtsx: The file is not valid XML\. Previous file shown\. Load\.dtsx · 5 steps/);
  assert.equal('error' in run.get('status').dataset, true);
  assert.equal(run.boxes().length, 5);
  run.get('input').files = [{ name: 'Gone.dtsx', size: 1, arrayBuffer: async () => { throw new Error('locked'); } }];
  run.get('input').dispatchEvent(new Event('change')); await settle();
  assert.match(run.get('status').textContent, /Gone\.dtsx: The file could not be read\./);
  await run.open(packageText([]));
  assert.deepEqual([run.get('diagram').textContent, run.get('expand').hidden], ['The package has no steps.', true]);
});

test('what the file leaves out or the page adds is said beside the count', async t => {
  const run = await mount(t);
  await run.open(packageText([{ name: 'A' }, { name: 'Box', steps: [{ name: 'In', after: ['Package\\A'] }] }],
    { extra: '<DTS:EventHandlers><DTS:EventHandler /></DTS:EventHandlers>' }));
  assert.equal(run.get('status').textContent, 'Load.dtsx · 3 steps · reading the results…'
    + ' · 3 steps arranged here, as positions are missing in the file · 1 constraint between steps of different containers not shown · event handlers not shown');
});

test('conditions that cover something even with more height between the steps are counted', async t => {
  const run = await mount(t), three = value => packageText([...['A', 'C', 'D'].map((name, index) => ({ name, at: [index * 200, 0] })),
    { name: 'B', at: [0, 100], after: ['A', 'C', 'D'].map(step => ({ step, value })) }]);
  const gap = () => Number.parseFloat(run.find('B').style.top) - Number.parseFloat(run.find('A').style.top) - 42;
  await run.open(three(9));
  assert.match(run.get('status').textContent, / · \d conditions? partly covered, select the step it leads to$/);
  assert.equal(gap(), 96);
  await run.open('nothing', 'Bad.dtsx');
  assert.match(run.get('status').textContent, /^⚠\uFE0E Bad\.dtsx.* · \d conditions? partly covered/);
  await run.open(three(1));
  assert.equal(run.get('status').textContent.includes('covered'), false);
  assert.ok(gap() < 96);
});

test('of conditions too many to place, the toolbar says where to read one', async t => {
  const run = await mount(t), first = Array.from({ length: 32 }, (_, index) => ({ name: `A${index}` }));
  await run.open(packageText([...first, ...first.map((_, index) => ({ name: `B${index}`, after: first.map(({ name }) => ({ step: name, value: 1 })) }))]));
  assert.match(run.get('status').textContent, / · too many conditions to keep them apart, select the step one leads to$/);
  assert.equal(run.labels().length, 1024);
  await run.open(packageText([]));
  assert.equal(run.get('status').textContent.includes('too many'), false);
});

test('of two files opened in a row the later one is shown, whichever is read first', async t => {
  const run = await mount(t), slow = deferred(), input = run.get('input');
  input.files = [{ name: 'Slow.dtsx', size: 1, arrayBuffer: () => slow.promise }];
  input.dispatchEvent(new Event('change'));
  assert.deepEqual([run.get('status').textContent, run.get('scroll').getAttribute('aria-busy')], ['Reading Slow.dtsx…', 'true']);
  await run.open(packageText([{ name: 'Second' }]));
  slow.resolve(new TextEncoder().encode(packageText(steps)).buffer); await settle();
  assert.deepEqual([run.names(), run.get('scroll').getAttribute('aria-busy')], [['Second'], 'false']);
});

test('the selected step is on view again when the view comes back, also once its results have moved it', async t => {
  const rows = [row('\\Prepare'), row('\\Loop[1]\\Load'), row('\\Loop[2]\\Load'), row('\\Finish')], run = await mount(t, { rows }), scroll = run.get('scroll');
  await run.open(packageText(steps), 'Load.dtsx'); Object.assign(scroll, { clientWidth: 800, clientHeight: 100 });
  const proto = Node.prototype, original = proto.getBoundingClientRect; t.after(() => { proto.getBoundingClientRect = original; });
  proto.getBoundingClientRect = function () { const box = this.className === 'package-head' ? this.parentElement : this, top = box.className === 'package-step' ? Number.parseFloat(box.style.top) - scroll.scrollTop : 0; return { left: 0, top, height: 40, bottom: top + 40, width: 200 }; };
  const finish = run.find('Finish'), end = () => run.find('Finish').getBoundingClientRect().top + 40; finish.focus(); finish.dispatchEvent(new Event('focus'));
  press(run.get('to-recorded')); scroll.scrollTop = 0; press(run.dom.get('tree-to-file')); assert.equal(end(), 100);
  scroll.scrollTop = 0; run.refresh(rows); assert.equal(scroll.scrollTop, 0, 'a refresh moves nothing');
  // From another tab the steps show before what was recorded for them, here without the dial of the loop.
  run.tab.render({ ...run.state, open: false }, false, run.data); scroll.scrollTop = 0; run.dom.get('tree-to-file').focus();
  run.tab.render({ ...run.state, page: null }, true, run.data); const first = scroll.scrollTop; assert.equal(end(), 100);
  run.refresh(rows); assert.equal(end(), 100); assert.ok(scroll.scrollTop > first, 'the dial has moved it');
});

test('in a tab that is shown after its views are rendered, the step comes back once the view has a size', async t => {
  const rows = [row('\\Prepare'), row('\\Finish')], run = await mount(t, { rows }), scroll = run.get('scroll');
  await run.open(packageText([{ name: 'Prepare', at: [0, 0] }, { name: 'Finish', at: [0, 300] }]), 'Load.dtsx'); Object.assign(scroll, { clientWidth: 800, clientHeight: 0 });
  const proto = Node.prototype, original = proto.getBoundingClientRect; t.after(() => { proto.getBoundingClientRect = original; });
  proto.getBoundingClientRect = function () { return { left: 0, top: this.className === 'package-step' ? 324 - scroll.scrollTop : 0, height: 40, width: 200 }; };
  run.find('Finish').focus(); run.find('Finish').dispatchEvent(new Event('focus')); scroll.scrollTop = 0;
  run.tab.render({ ...run.state, open: false }, false, run.data); run.refresh(rows); assert.equal(scroll.scrollTop, 0);
  scroll.clientHeight = 100; run.resizeText('14px'); assert.equal(scroll.scrollTop, 264);
  scroll.scrollTop = 0; run.resizeText('14px'); assert.equal(scroll.scrollTop, 0, 'only once');
  // Nothing has a size either while the tab is not shown, so the steps are measured again with it.
  const sizes = ['offsetHeight', 'offsetWidth'].map(name => [name, Object.getOwnPropertyDescriptor(proto, name)]), high = () => run.find('Finish').style.height, was = high();
  run.tab.render({ ...run.state, open: false }, false, run.data); Object.assign(scroll, { clientWidth: 0, clientHeight: 0 });
  for (const [name] of sizes) Object.defineProperty(proto, name, { configurable: true, get: () => 0 });
  run.refresh(rows); assert.notEqual(high(), was);
  for (const [name, own] of sizes) Object.defineProperty(proto, name, own);
  Object.assign(scroll, { clientWidth: 800, clientHeight: 100 }); run.resizeText('14px'); assert.deepEqual([high(), scroll.scrollTop], [was, 264]);
});

test('the view fills the window, gives it back when it goes, and leaves nothing on the page', async t => {
  const run = await mount(t);
  await run.open(packageText(steps));
  press(run.get('expand'));
  assert.deepEqual([run.get('panel').getAttribute('data-expanded'), run.get('expand').getAttribute('aria-label'), run.dom.get('tree-panel').inert], ['', 'Restore view', true]);
  // Of an open container its head is brought back on view, as the whole may be larger than the frame.
  const moved = [], loop = run.find('Loop'); loop.focus(); loop.dispatchEvent(new Event('focus'));
  for (const [name, node] of [['whole', loop], ['head', loop.children[0]]]) node.scrollIntoView = () => moved.push(name);
  press(run.get('expand')); assert.deepEqual(moved, ['head']); press(run.get('expand')); assert.deepEqual(moved, ['head']);
  run.get('collapse').focus(); press(run.get('expand')); assert.deepEqual(moved, ['head', 'head'], 'also with the focus on a control');
  press(run.get('expand'));
  press(run.get('to-recorded'));
  assert.deepEqual([run.get('panel').getAttribute('data-expanded'), run.dom.get('tree-panel').inert], [null, false]);
  press(run.dom.get('tree-to-file')); assert.equal(run.boxes().length, 5);
  run.tab.dispose();
  assert.deepEqual([run.get('diagram').textContent, run.get('status').textContent, run.get('current').children.length], ['', '', 0]);
});

test('disposal removes every listener outside the steps, and a file read too late shows nothing', async t => {
  const count = activeListeners(t), before = count(), run = await mount(t), slow = deferred();
  run.get('input').files = [{ name: 'Slow.dtsx', size: 1, arrayBuffer: () => slow.promise }];
  run.get('input').dispatchEvent(new Event('change'));
  run.tab.dispose();
  assert.deepEqual([count(), run.get('open').disabled], [before, true]);
  slow.resolve(new TextEncoder().encode(packageText(steps)).buffer); await settle();
  assert.deepEqual([run.get('diagram').textContent, run.get('status').textContent], ['', '']);
});

const loaded = [row('\\Prepare', { duration_seconds: 0 }), ...['1', '2', '3', '4'].flatMap(n => [row(`\\Loop[${n}]\\Load`, n === '2' ? { result: failure } : {})]),
  row('\\Loop', { result: failure }), row('', { package_path: '\\Package', result: failure })];

test('steps show what this execution recorded for them, and say so where it recorded nothing', async t => {
  const run = await mount(t, { rows: loaded });
  await run.open(packageText(steps));
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · Failure, 0 ms');
  assert.deepEqual(['Prepare', 'Loop', 'Load', 'Notify', 'Finish'].map(name => run.says(name)), [['0 ms', 'Success'],
    ['0 ms · 4 iterations · 1 failed', 'Failure'], ['0 ms', 'Failure'], ['Disabled', null], ['Not recorded', null]]);
  assert.deepEqual(['Prepare', 'Load', 'Finish'].map(name => run.find(name).dataset.result), ['0', '1', '']);
  run.focus('Load');
  assert.deepEqual(run.details().slice(0, 3), ['Load', 'Data Flow Task', 'Failure']);
  assert.deepEqual(run.details().slice(-3), ['0 ms', '—', '\\Package\\Loop[2]\\Load']);
  run.focus('Finish');
  assert.deepEqual(run.details().slice(2, 6), ['Not recorded', '—', '—', '—']);
  assert.equal(run.get('call').parentElement.hidden, true);
});

test('a step with a failure at it or in it leads to its errors in the iteration on view, any other recorded one to its messages', async t => {
  const run = await mount(t, { rows: loaded }), { opened } = run, paths = [];
  await run.open(packageText(steps));
  for (const name of ['Prepare', 'Loop', 'Load', 'Notify', 'Finish']) { run.focus(name); paths.push(leads(run)); }
  assert.deepEqual(paths, [['Show messages', '\\Package\\Prepare'], ['Show errors', '\\Package\\Loop'], ['Show errors', '\\Package\\Loop[2]\\Load'], null, null]);
  run.focus('Load'); press(run.get('expand')); assert.equal(run.get('expand').getAttribute('aria-label'), 'Restore view'); press(run.events());
  assert.deepEqual([opened, run.get('expand').getAttribute('aria-label')], [[{ path: '\\Package\\Loop[2]\\Load', kind: 'errors' }], 'Expand view']);
  // Another iteration, without a failure, leads to its messages; the button keeps the focus.
  run.events().focus(); run.turn(1);
  assert.deepEqual([leads(run), run.dom.document.activeElement === run.events()], [['Show messages', '\\Package\\Loop[3]\\Load'], true]);
  run.turn(-1); assert.deepEqual(leads(run), ['Show errors', '\\Package\\Loop[2]\\Load']);
  // The dial is no part of the tree, so the steps right beneath it name the iteration, and follow it.
  const within = () => ['Loop', 'Load', 'Notify', 'Finish'].map(name => run.find(name).children[0].children[1].children[2].textContent);
  assert.deepEqual(within(), ['', ', iteration 2', ', iteration 2', '']); run.turn(1); assert.equal(within()[1], ', iteration 3'); run.turn(-1);
  // A step without a row any more takes the button away and gives its focus to the diagram.
  run.refresh([row('', { package_path: '\\Package' })]);
  assert.deepEqual([leads(run), run.dom.document.activeElement === run.get('scroll')], [null, true]);
  // So does an execution that is gone.
  run.refresh(loaded); run.focus('Prepare'); assert.equal(leads(run)[0], 'Show messages');
  run.tab.render({ ...run.state, page: null }, false, null); assert.equal(run.events().dataset.path, undefined);
});

test('a container without a row of its own leads to the errors in it, and a failure of another call to none', async t => {
  const calls = [row('\\Loop[1]\\Load', { result: failure }, '\\Master\\A'), row('\\Prepare', {}, '\\Master\\B')];
  const run = await mount(t, { rows: calls });
  await run.open(packageText(steps)); run.focus('Loop');
  assert.deepEqual([run.details()[2], run.events().hidden, run.events().dataset.path], ['Not recorded', false, '\\Master\\A\\Loop']);
  run.get('call').value = '\\Master\\B'; run.get('call').dispatchEvent(new Event('change'));
  assert.equal(run.events().hidden, true);
});

test('only a failure that is certain to be of the step, or in what it holds, leads to errors, and only a row of its own to messages', async t => {
  const run = await mount(t), offered = name => { run.focus(name); const [label, path] = leads(run) ?? []; return label === 'Show errors' ? path : label ?? null; };
  await run.open(packageText(steps));
  const other = { package_name: 'Other.dtsx', package_path: '\\Package\\Else', result: failure }, unclear = { package_path: null, result: failure };
  const called = (path = '', changes = {}) => row(`\\Prepare\\Child${path}`, { package_name: 'Child.dtsx', package_path: `\\Package${path}`, ...changes });
  const cases = {
    'another package at the same path': [[row('\\Prepare'), row('\\Prepare', other)], 'Success', 'Show messages'],
    'another package alone': [[row('\\Prepare', other)], 'Not recorded', null],
    'another package that starts at the path of the step': [[row('\\Prepare'), row('\\Prepare', { ...other, package_path: '\\Package' })], 'Success', 'Show messages'],
    'a row of unclear origin beside two that succeeded': [[row('\\Prepare'), row('\\Prepare'), row('\\Prepare', unclear)], '3 rows, see Recorded', 'Show messages'],
    'one of three rows of the step': [[row('\\Prepare'), row('\\Prepare'), row('\\Prepare', { result: failure })], '3 rows, see Recorded', '\\Package\\Prepare'],
    'a package called from the step': [[row('\\Prepare\\Child', { package_name: 'Child.dtsx', package_path: '\\Package', result: failure })],
      'Not recorded', '\\Package\\Prepare'],
    'a step of a package called from there': [[row('\\Prepare'), called(), called('\\Copy', { result: failure })], 'Success', '\\Package\\Prepare'],
    'a row of unclear origin at a package that succeeded': [[row('\\Prepare'), called(), called('', unclear)], 'Success', 'Show messages'],
    'another package at the place of one that succeeded': [[row('\\Prepare'), called(), called('', other)], 'Success', 'Show messages'],
    'a row of unclear origin in a package that succeeded': [[row('\\Prepare'), called(), called('\\Copy', unclear)], 'Success', 'Show messages'],
  };
  for (const [label, [rows, result, path]] of Object.entries(cases)) {
    run.refresh([row('', { package_path: '\\Package' }), ...rows]);
    assert.deepEqual([offered('Prepare'), run.details()[2]], [path, result], label);
  }
  run.refresh([row('', { package_path: '\\Package' }), row('\\Loop[1]\\Load', other)]);
  assert.deepEqual([offered('Loop'), offered('Load')], [null, null]);
});

test('without the right to events or errors a failed step of a file has no way to the errors', async t => {
  for (const changes of [{ capabilities: { ...withEvents.capabilities, events: false } }, { event_kinds: withEvents.event_kinds.filter(kind => kind !== 'errors') }]) {
    await t.test(Object.keys(changes)[0], async t => {
      const run = await mount(t, { rows: loaded, about: { ...withEvents, ...changes } });
      await run.open(packageText(steps)); run.focus('Load');
      assert.deepEqual([run.details()[2], run.events().hidden], ['Failure', true]);
    });
  }
});

test('a file whose package this execution did not record is shown as designed', async t => {
  const run = await mount(t, { rows: loaded });
  await run.open(packageText(steps), 'Other.dtsx');
  assert.equal(run.get('status').textContent, 'Other.dtsx · 5 steps · not recorded in this execution, shown as designed');
  assert.deepEqual([run.says('Prepare'), run.dials(), run.details().length], [[null, null], [], 4]);
  // File names differ in case only where Windows does not tell them apart.
  await run.open(packageText(steps), 'LOAD.dtsx');
  assert.deepEqual(run.says('Prepare'), ['0 ms', 'Success']);
});

test('a dial turns a loop from one iteration to another, for the steps inside it only', async t => {
  const run = await mount(t, { rows: loaded });
  await run.open(packageText(steps));
  assert.deepEqual(run.dials(), ['2of 4']);
  assert.ok(Number.parseFloat(run.find('Loop').style.width) >= 300, 'the dial has the room it needs');
  run.turn(1);
  assert.deepEqual([run.dials(), run.says('Load'), run.says('Prepare')], [['3of 4'], ['0 ms', 'Success'], ['0 ms', 'Success']]);
  run.toggle('Loop'); assert.deepEqual(run.dials(), []);
  run.toggle('Loop'); assert.deepEqual(run.dials(), ['3of 4']);
  // The iteration stays through a refresh; a loop at its newest follows it, unless a step inside is selected.
  const more = [...loaded, row('\\Loop[5]\\Load')];
  run.refresh(more); assert.deepEqual(run.dials(), ['3of 5']);
  run.turn(1); run.turn(1); assert.deepEqual(run.dials(), ['5of 5']);
  run.refresh([...more, row('\\Loop[6]\\Load')]); assert.deepEqual(run.dials(), ['6of 6']);
  run.focus('Load');
  run.refresh([...more, row('\\Loop[6]\\Load'), row('\\Loop[7]\\Load')]); assert.deepEqual(run.dials(), ['6of 7']);
  assert.equal(run.get('diagram').children.filter(node => node.className === 'package-dial').length, 1);
});

test('one iteration needs no dial, and a loop inside a loop has one for each outer iteration', async t => {
  const single = await mount(t, { rows: [row('\\Loop[1]\\Load')] });
  await single.open(packageText(steps));
  assert.deepEqual([single.dials(), single.says('Load'), single.says('Loop')], [[], ['0 ms', 'Success'], ['1 iteration', null]]);
  const nested = [{ name: 'Day', type: 'STOCK:FORLOOP', steps: [{ name: 'Try', type: 'STOCK:FORLOOP', steps: [{ name: 'Work' }] }] }];
  const run = await mount(t, { rows: ['1', '2'].flatMap(day => ['1', '2', '3'].map(n => row(`\\Day[${day}]\\Try[${n}]\\Work`))).concat(row('\\Day[3]\\Try[1]\\Work')) });
  await run.open(packageText(nested));
  assert.deepEqual(run.dials(), ['3of 3']);
  run.turn(-1); assert.deepEqual(run.dials(), ['2of 3', '3of 3']);
  run.turn(-1, 1); run.turn(-1); assert.deepEqual(run.dials(), ['1of 3', '3of 3']);
  run.turn(1); assert.deepEqual(run.dials(), ['2of 3', '2of 3']);
});

test('a loop inside keeps its place under its dial when another iteration of the outer loop gives that another height', async t => {
  const nested = [{ name: 'Day', type: 'STOCK:FORLOOP', steps: [{ name: 'Try', type: 'STOCK:FORLOOP', steps: [{ name: 'Work' }] }] }];
  const tries = (day, count) => Array.from({ length: count }, (_, n) => row(`\\Day[${day}]\\Try[${n + 1}]\\Work`));
  const run = await mount(t, { rows: [...tries(1, 13), ...tries(2, 2)] });
  await run.open(packageText(nested));
  const room = () => {
    const dial = run.get('diagram').children.filter(node => node.className === 'package-dial')[1];
    return Number.parseFloat(run.find('Work').style.top) - Number.parseFloat(dial.style.top) - dial.offsetHeight;
  };
  const low = room();
  assert.ok(low > 0);
  run.turn(-1); assert.deepEqual([run.dials(), room()], [['1of 2', '13of 13'], low]);
  run.turn(1); assert.deepEqual([run.dials(), room()], [['2of 2', '2of 2'], low]);
});

test('the iteration of a selected step stays when a newer one comes, and only then', async t => {
  const day = (n, changes = {}) => row(`\\Loop[${n}]\\Load`, changes);
  const run = await mount(t, { rows: [row('\\Prepare'), day(1)] });
  await run.open(packageText(steps));
  run.focus('Load');
  // The first iteration had no dial.
  run.refresh([row('\\Prepare'), day(1), day(2, { result: failure })]);
  assert.deepEqual([run.dials(), run.says('Load'), run.details().at(-1)], [['1of 2'], ['0 ms', 'Success'], '\\Package\\Loop[1]\\Load']);
  // A refresh that brings nothing new does not end the following.
  const other = await mount(t, { rows: [row('\\Prepare'), day(1), day(2)] });
  await other.open(packageText(steps));
  other.focus('Load');
  other.refresh([row('\\Prepare'), day(1), day(2)]);
  other.focus('Prepare');
  other.refresh([row('\\Prepare'), day(1), day(2), day(3)]);
  assert.deepEqual(other.dials(), ['3of 3']);
});

test('package starts that were not all read are no proof that the package was not called', async t => {
  const elsewhere = [row('', { package_name: 'Master.dtsx', package_path: '\\Package' }, '\\Master')];
  const run = await mount(t, { rows: elsewhere }), says = changes => { run.refresh(elsewhere, changes); return run.get('status').textContent; };
  await run.open(packageText(steps));
  const none = 'Load.dtsx · 5 steps · not recorded in this execution, shown as designed', part = none.replace('in this', 'in the loaded part of this');
  const down = { message: 'Down', requestId: null };
  assert.equal(says({ calls: childPage([]) }), none);
  assert.equal(says({ calls: childPage([child('1')], { has_more: true, next_cursor: 'c' }) }), `${part} · more package starts are recorded`);
  assert.equal(says({ calls: childPage([], { has_unidentified_starts: true }) }), `${part} · some package starts have no event ID`);
  assert.equal(says({ callsError: down }), `${part} · package starts unavailable`);
  assert.equal(says({ calls: childPage([]), callsError: down }), `${part} · package starts not refreshed`);
  run.tab.render({ ...run.state, page: pageOf(elsewhere) }, true, { ...run.data, status: { code: 2, name: 'running' } });
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · reading the results…');
  run.refresh(loaded, { callsError: down });
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · Failure, 0 ms · package starts unavailable · other calls of this package may be missing');
});

test('after a failed refresh the previous rows are no proof either, until another read succeeds', async t => {
  const elsewhere = [row('', { package_name: 'Master.dtsx', package_path: '\\Package' }, '\\Master')], down = { message: 'Down', requestId: null };
  const run = await mount(t, { rows: elsewhere });
  await run.open(packageText(steps));
  const says = (page, changes = {}) => { run.tab.render({ ...run.state, page, ...changes }, false, run.data); return run.get('status').textContent.slice(22); };
  const { page } = run.state, none = 'not recorded in this execution, shown as designed';
  const part = 'not recorded in the loaded part of this execution, shown as designed · the last refresh failed';
  assert.deepEqual([says(page), says(page, { error: down, stale: true }), says(page, { phase: 'loading', stale: true }), says(pageOf(elsewhere))],
    [none, part, part, none]);
  const found = pageOf(loaded), old = 'Failure, 0 ms · other calls of this package may be missing · previous results shown';
  assert.deepEqual([says(found), says(found, { error: down, stale: true }), says(found, { stale: true })], ['Failure, 0 ms', old, old]);
});

test('a package whose paths place none of its steps is not said to be missing', async t => {
  const loose = [row('\\Prepare', { package_path: null })], run = await mount(t, { rows: loose }), down = { message: 'Down', requestId: null };
  await run.open(packageText(steps));
  const text = 'Load.dtsx · 5 steps · recorded where its paths do not tell its steps apart, see Recorded; shown as designed';
  assert.equal(run.get('status').textContent, text);
  const others = 'other calls of this package may be missing';
  run.refresh(loose, { error: down }); assert.equal(run.get('status').textContent, `${text} · ${others} · the last refresh failed`);
  run.refresh(loose, { callsError: down }); assert.equal(run.get('status').textContent, `${text} · package starts unavailable · ${others}`);
  run.tab.render({ ...run.state, page: pageOf(loose, { has_more: true, next_cursor: 'c' }) }, false, run.data);
  assert.equal(run.get('status').textContent, `${text} · partial data: 1 row loaded · ${others}`);
  // Two files at one place: neither is said to be called there, nor to be missing.
  run.refresh([row('', { package_path: '\\Package' }), row('', { package_path: '\\Package', package_name: 'Other.dtsx' })]);
  assert.equal(run.get('status').textContent, text);
});

test('a file without steps is compared with the execution as well', async t => {
  const run = await mount(t, { rows: [...loaded, ...['First', 'Second'].map(step => row('', { package_name: 'Empty.dtsx', package_path: '\\Package' }, `\\Master\\${step}\\Empty`))] });
  await run.open(packageText([]));
  assert.match(run.get('status').textContent, /^Load\.dtsx · 0 steps · Failure, 0 ms · \d recorded steps are not in this file, which may be another version$/);
  await run.open(packageText([]), 'Other.dtsx');
  assert.equal(run.get('status').textContent, 'Other.dtsx · 0 steps · not recorded in this execution, shown as designed');
  await run.open(packageText([]), 'Empty.dtsx');
  const choice = run.get('call');
  choice.value = '\\Master\\Second\\Empty'; choice.dispatchEvent(new Event('change'));
  assert.deepEqual([run.get('diagram').textContent, run.get('status').textContent], ['The package has no steps.', 'Empty.dtsx · 0 steps · Success, 0 ms']);
});

// A step and the package itself, of a call that `step` makes.
const called = (step, changes = {}, own = changes) => [row('', { package_path: '\\Package', ...own }, `\\Master\\${step}\\Load`),
  row('\\Prepare', changes, `\\Master\\${step}\\Load`)];
// Without the number before each, which only one test needs.
const optionsOf = run => run.get('call').children.map(option => option.textContent.replace(/^\d+ of \d+ · /, ''));

test('a call failed by its own result, not by that of a step in it', async t => {
  const run = await mount(t, { rows: [...called('First', { result: failure }, {}), ...called('Second', {}, { result: failure })] });
  await run.open(packageText(steps));
  assert.deepEqual([optionsOf(run), run.get('call').value], [['…\\First', '…\\Second · failed'], '\\Master\\Second\\Load']);
  assert.match(run.get('status').textContent, /Failure, 0 ms/);
  // Without a result of its own, a failure in it is the sign.
  const inner = await mount(t, { rows: [called('First')[1], called('Second', { result: failure })[1]] });
  await inner.open(packageText(steps));
  assert.deepEqual(optionsOf(inner), ['…\\First', '…\\Second · failed']);
});

test('the start of another package at the place of a call says nothing of it', async t => {
  const rows = [row('\\Prepare', {}, '\\Master\\Run\\Load')], start = changes => childPage([child('1', { execution_path: '\\Master\\Run\\Load', ...changes })]);
  const run = await mount(t, { rows }), says = changes => { run.refresh(rows, { calls: start(changes) }); return run.get('status').textContent; };
  await run.open(packageText(steps));
  for (const name of ['Other.dtsx', null]) assert.equal(says({ package_name: name, package_path: '\\Package' }), 'Load.dtsx · 5 steps');
  assert.match(says({ package_name: 'Load.dtsx', package_path: '\\Package' }), /^Load\.dtsx · 5 steps · (End unconfirmed|Start\/end recorded)/);
});

test('the call the user picked comes back with the package starts that are read after the rows', async t => {
  const rows = called('First'), calls = childPage([child('1', { package_name: 'Load.dtsx', package_path: '\\Package', execution_path: '\\Master\\Second\\Load' })]);
  const run = await mount(t, { rows }), choice = run.get('call'), show = (page, changes) => run.tab.render({ ...run.state, page, ...changes }, true, run.data);
  await run.open(packageText(steps));
  run.refresh(rows, { calls });
  choice.value = '\\Master\\Second\\Load'; choice.dispatchEvent(new Event('change'));
  show(null); show(pageOf(rows));
  assert.equal(choice.value, '\\Master\\First\\Load');
  show(pageOf(rows), { calls });
  assert.equal(choice.value, '\\Master\\Second\\Load');
  // One that is gone leaves the call shown in its place where it is, also when another fails.
  const third = called('Third'), late = [...called('Fourth', { result: failure }), ...third];
  run.refresh(third); run.refresh(late);
  assert.equal(choice.value, '\\Master\\Third\\Load');
});

test('calls from one place are told apart by their whole path', async t => {
  const at = name => row('\\Prepare', {}, `\\Master\\Run\\${name}`), run = await mount(t, { rows: [at('A'), at('B'), row('\\Prepare', {}, '\\Master\\Else\\A')] });
  await run.open(packageText(steps));
  assert.deepEqual(optionsOf(run), ['…\\Run\\A', '…\\Run\\B', '…\\Else\\A']);
  // One call can be made by a package that another one started.
  run.refresh([at('A'), at('B'), at('A\\Load')]);
  assert.deepEqual(optionsOf(run), ['…\\A', '…\\A\\Load', '…\\B']);
  run.refresh([at('A'), row('\\Prepare', {}, '\\Master\\Else\\A')]);
  assert.deepEqual(optionsOf(run), ['…\\Run', '…\\Else']);
  run.refresh([row('\\Prepare', { result: failure }, '\\Master\\Run\\A'), row('\\Prepare', {}, '\\Master\\Run · failed\\A')]);
  assert.deepEqual(optionsOf(run), ['…\\Run\\A · failed', '…\\Run · failed\\A']);
});

test('the calls are named without the steps that all of their paths start with, and the tooltip has the whole path', async t => {
  const at = path => row('\\Prepare', {}, path), day = n => `\\Package\\Nightly\\Each[${n}]\\Sources\\Run`;
  const run = await mount(t, { rows: [at(`${day(1)}\\Load`), at(`${day(2)}\\Load`)] }), choice = run.get('call');
  await run.open(packageText(steps));
  assert.deepEqual(optionsOf(run), ['…\\Each[1]\\Sources\\Run', '…\\Each[2]\\Sources\\Run']);
  assert.deepEqual([choice.title, ...choice.children.map(({ title }) => title)], [1, 1, 2].map(n => `${day(n)}\\Load`));
  choice.value = `${day(2)}\\Load`; choice.dispatchEvent(new Event('change'));
  assert.equal(choice.title, `${day(2)}\\Load`);
  // The package that was started counts for nothing there; a path that starts otherwise leaves all of them whole.
  run.refresh([at('\\Package'), at(`${day(1)}\\Load`), at(`${day(2)}\\Load`)]);
  assert.deepEqual(optionsOf(run), ['This execution', '…\\Each[1]\\Sources\\Run', '…\\Each[2]\\Sources\\Run']);
  run.refresh([at(`${day(1)}\\Load`), at('\\Other\\Run\\Load')]);
  assert.deepEqual(optionsOf(run), [day(1), '\\Other\\Run']);
});

test('the focus on the choice of a call stays in the view when one call is left', async t => {
  const run = await mount(t, { rows: [...called('First'), ...called('Second')] }), { document } = run.dom;
  await run.open(packageText(steps));
  run.get('call').focus();
  run.refresh([...called('First'), ...called('Second')]); assert.equal(document.activeElement, run.get('call'));
  run.refresh(called('First')); assert.equal(document.activeElement, run.get('scroll'));
});

test('the iteration of a selected step stays while the rows are read again', async t => {
  const day = (n, changes = {}) => row(`\\Loop[${n}]\\Load`, changes), days = [day(1), day(2)];
  const run = await mount(t, { rows: days });
  await run.open(packageText(steps));
  run.focus('Load');
  run.tab.render({ ...run.state, page: null, phase: 'loading' }, true, run.data);
  run.refresh([...days, day(3, { result: failure })]);
  assert.deepEqual([run.dials(), run.says('Load')], [['2of 3'], ['0 ms', 'Success']]);
});

test('a read that may still succeed keeps the call and the iteration, a refused one does not', async t => {
  const day = (n, changes = {}) => row(`\\Loop[${n}]\\Load`, changes, '\\Master\\First\\Load'), days = [day(1), day(2)];
  const rows = [...called('First'), ...days, ...called('Second', { result: failure })];
  for (const [status, shown] of [[503, ['\\Master\\First\\Load', ['2of 3']]], [403, ['\\Master\\Second\\Load', []]]]) {
    const run = await mount(t, { rows }), choice = run.get('call');
    await run.open(packageText(steps));
    choice.value = '\\Master\\First\\Load'; choice.dispatchEvent(new Event('change'));
    run.focus('Load');
    run.tab.render({ ...run.state, page: null, phase: 'loading' }, true, run.data);
    run.tab.render({ ...run.state, page: null, phase: 'error', error: new ApiError('http', { status }) }, false, run.data);
    assert.equal(run.get('diagram').textContent.includes('Success'), false);
    run.refresh([...rows, day(3)]);
    assert.deepEqual([choice.value, run.dials()], shown);
  }
});

test('rows refused while the view is away take the iteration with them, as well as after a change of tab', async t => {
  const day = (n, changes = {}) => row(`\\Loop[${n}]\\Load`, changes), days = [day(1), day(2)];
  for (const [status, shown] of [[503, '2of 3'], [403, '3of 3']]) {
    const run = await mount(t, { rows: days }), step = changes => run.tab.render({ ...run.state, page: null, ...changes }, false, run.data);
    await run.open(packageText(steps));
    run.focus('Load');
    step({}); press(run.get('to-recorded'));
    step({ error: new ApiError('http', { status }) });
    run.refresh([...days, day(3, { result: failure })]);
    press(run.dom.get('tree-to-file'));
    assert.deepEqual(run.dials(), [shown]);
  }
});

test('the calls stand in the order of the tree, not of the reading', async t => {
  const start = (id, n) => child(id, { package_name: 'Load.dtsx', package_path: '\\Package', execution_path: `\\Master\\Each[${n}]\\Run\\Load` });
  const run = await mount(t, { rows: [row('\\Other', { package_name: 'Master.dtsx' }, '\\Master')] });
  await run.open(packageText(steps));
  run.refresh([row('\\Other', { package_name: 'Master.dtsx' }, '\\Master')], { calls: childPage([start('12', 10), start('2', 2), start('1', 1)]) });
  assert.deepEqual([optionsOf(run).map(name => name.match(/\d+/)[0]), run.get('call').value], [['1', '2', '10'], '\\Master\\Each[1]\\Run\\Load']);
});

test('another file of the same name starts at the first failed call again', async t => {
  const run = await mount(t, { rows: [...called('First'), ...called('Second', { result: failure })] }), choice = run.get('call');
  await run.open(packageText(steps));
  choice.value = '\\Master\\First\\Load'; choice.dispatchEvent(new Event('change'));
  await run.open(packageText(steps));
  assert.deepEqual([choice.value, run.says('Prepare')], ['\\Master\\Second\\Load', ['0 ms', 'Failure']]);
});

test('a file read while the view is away starts at the first failure once it is seen', async t => {
  const day = (n, changes = {}) => row(`\\Loop[${n}]\\Load`, changes), days = [day(1), day(2)];
  const run = await mount(t, { rows: days }), held = deferred(), file = packageFile(packageText(steps));
  file.arrayBuffer = () => held.promise;
  run.get('input').files = [file]; run.get('input').dispatchEvent(new Event('change'));
  press(run.get('to-recorded'));
  held.resolve(await packageFile(packageText(steps)).arrayBuffer()); await settle();
  run.refresh([...days, day(3, { result: failure }), day(4)]);
  press(run.dom.get('tree-to-file'));
  assert.deepEqual(run.dials(), ['3of 4']);
  // So does the choice of a call.
  const other = await mount(t, { rows: [...called('First'), ...called('Second')] }), late = deferred(), next = packageFile(packageText(steps));
  next.arrayBuffer = () => late.promise;
  other.get('input').files = [next]; other.get('input').dispatchEvent(new Event('change'));
  press(other.get('to-recorded'));
  late.resolve(await packageFile(packageText(steps)).arrayBuffer()); await settle();
  other.refresh([...called('First'), ...called('Second', { result: failure })]);
  press(other.dom.get('tree-to-file'));
  assert.deepEqual([other.get('call').value, other.says('Prepare')], ['\\Master\\Second\\Load', ['0 ms', 'Failure']]);
  // From then on it stays, also where the first look brought nothing new.
  const third = await mount(t, { rows: [...called('First'), ...called('Second')] }), last = deferred(), file3 = packageFile(packageText(steps));
  file3.arrayBuffer = () => last.promise;
  third.get('input').files = [file3]; third.get('input').dispatchEvent(new Event('change'));
  press(third.get('to-recorded'));
  last.resolve(await packageFile(packageText(steps)).arrayBuffer()); await settle();
  press(third.dom.get('tree-to-file'));
  third.refresh([...called('First'), ...called('Second', { result: failure })]);
  assert.equal(third.get('call').value, '\\Master\\First\\Load');
});

test('a loop that opens late starts at its first failure, and then follows as any other', async t => {
  const day = (n, changes = {}) => row(`\\Loop[${n}]\\Load`, changes), days = [day(1), day(2)], more = [...days, day(3, { result: failure }), day(4)];
  const run = await mount(t, { rows: days });
  await run.open(packageText([{ name: 'Loop', type: 'STOCK:FORLOOP', at: [0, 0], open: false, steps: [{ name: 'Load', at: [0, 0] }] }]));
  run.refresh(more); run.toggle('Loop');
  assert.deepEqual(run.dials(), ['3of 4']);
  const other = await mount(t, { rows: days });
  await other.open(packageText([{ name: 'Loop', type: 'STOCK:FORLOOP', at: [0, 0], open: false, steps: [{ name: 'Load', at: [0, 0] }] }]));
  other.toggle('Loop'); other.refresh(more);
  assert.deepEqual(other.dials(), ['4of 4']);
});

test('what an execution recorded leaves the page with the access to it, also while the view is away', async t => {
  const rows = [...called('First'), ...called('Second')], texts = run => [run.get('status').title, run.get('call').title, run.get('call').textContent, run.get('current').textContent, run.get('diagram').textContent].join(' ');
  for (const [away, last] of [[false, run => run.tab.render({ ...run.state, page: null }, false, null)],
    [true, run => run.tab.render({ ...run.state, page: null, phase: 'error', error: { message: 'Denied', status: 403, requestId: null } }, false, run.data)],
    [false, run => run.tab.dispose()]]) {
    const run = await mount(t, { rows });
    await run.open(packageText(steps));
    run.focus('Prepare');
    assert.match(texts(run), /Master.*Success.*Success/s);
    if (away) press(run.get('to-recorded'));
    last(run);
    assert.doesNotMatch(texts(run), /Master|Success|0 ms/);
  }
});

test('a refused read of the package starts takes a call that only they told from a view that is away', async t => {
  const rows = called('First'), calls = childPage([child('1', { package_name: 'Load.dtsx', package_path: '\\Package', execution_path: '\\Master\\Second\\Load' })]);
  const run = await mount(t, { rows });
  await run.open(packageText(steps));
  run.refresh(rows, { calls });
  assert.deepEqual(optionsOf(run), ['…\\First', '…\\Second']);
  press(run.get('to-recorded'));
  run.refresh(rows, { callsError: new ApiError('http', { status: 403 }) });
  assert.deepEqual([optionsOf(run), run.get('status').title.includes('End unconfirmed')], [['\\Master\\First'], false]);
  // One of them that was picked does not come back by itself; one with rows of its own stays.
  for (const [picked, kept, status] of [['Third', 'Second', 403], ['First', 'First', 403], ['Third', 'Third', 503]]) {
    const some = [...called('First'), ...called('Second', { result: failure })], third = childPage([child('1', { package_name: 'Load.dtsx',
      package_path: '\\Package', execution_path: '\\Master\\Third\\Load' })]), other = await mount(t, { rows: some }), choice = other.get('call');
    await other.open(packageText(steps));
    other.refresh(some, { calls: third });
    choice.value = `\\Master\\${picked}\\Load`; choice.dispatchEvent(new Event('change'));
    press(other.get('to-recorded'));
    other.refresh(some, { callsError: new ApiError('http', { status }) });
    other.refresh(some, { calls: third });
    press(other.dom.get('tree-to-file'));
    assert.deepEqual([optionsOf(other).length, choice.value], [3, `\\Master\\${kept}\\Load`]);
    // Nor when the rows came first, and the refusal after them.
    choice.value = `\\Master\\${picked}\\Load`; choice.dispatchEvent(new Event('change'));
    const page = pageOf(some), step = changes => other.tab.render({ ...other.state, page, ...changes }, false, other.data);
    step({ page: null }); step({}); step({ callsError: new ApiError('http', { status }) });
    step({ page: null }); step({}); step({ calls: third });
    assert.equal(choice.value, `\\Master\\${kept}\\Load`);
    // Nor when the other view was on by the time of the refusal.
    choice.value = `\\Master\\${picked}\\Load`; choice.dispatchEvent(new Event('change'));
    step({ page: null }); step({});
    press(other.get('to-recorded'));
    step({ callsError: new ApiError('http', { status }) }); step({ calls: third });
    press(other.dom.get('tree-to-file'));
    assert.equal(choice.value, `\\Master\\${kept}\\Load`);
  }
});

test('a refused read empties the details during a press as well', async t => {
  const run = await mount(t, { rows: loaded });
  await run.open(packageText(steps));
  run.focus('Prepare');
  assert.match(run.get('current').textContent, /Success/);
  run.get('scroll').dispatchEvent(Object.assign(new Event('mousedown'), { button: 0, buttons: 1 }));
  run.tab.render({ ...run.state, page: null }, false, null);
  assert.doesNotMatch(run.get('current').textContent, /Success|0 ms/);
});

test('a recorded path of thousands of levels is no obstacle', async t => {
  const deep = '\\A'.repeat(8000), run = await mount(t, { rows: [row(deep)] });
  await run.open(packageText(steps));
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · 1 recorded step is not in this file, which may be another version');
});

test('steps that share a name, or whose name reads as a path, take no result', async t => {
  const run = await mount(t, { rows: [row('\\Work', { result: failure }), row('\\Box\\Load')] });
  const text = packageText([{ name: 'Work' }, { name: 'Unused', disabled: true }, { name: 'Odd' }, { name: 'Box', steps: [{ name: 'Load' }] }])
    .replace('DTS:ObjectName="Unused"', 'DTS:ObjectName="Work"').replace('DTS:ObjectName="Odd"', 'DTS:ObjectName="Box\\Load"');
  await run.open(text);
  assert.deepEqual(['Work', 'Box\\Load', 'Load'].map(name => run.says(name)), [['Not recorded', null], ['Not recorded', null], ['0 ms', 'Success']]);
  run.focus('Work'); assert.equal(run.events().hidden, true);
});

test('a disabled step that was recorded says both, on one line', async t => {
  const run = await mount(t, { rows: [row('\\Work', { result: failure })] });
  await run.open(packageText([{ name: 'Work', disabled: true }, { name: 'Box', disabled: true, steps: [{ name: 'Load' }] }]));
  assert.deepEqual(['Work', 'Box', 'Load'].map(name => run.says(name)), [['Disabled · 0 ms', 'Failure'], ['Disabled', null], ['Not recorded', null]]);
  run.focus('Box'); assert.equal(run.details()[2], 'Not recorded', 'the details still say it');
});

test('a step with a bracket in its name does not pass for an event handler', async t => {
  const run = await mount(t, { rows: [row('\\Loop.EventHandlers[OnError]\\Mail', { result: failure })] });
  await run.open(packageText([{ name: 'Loop.EventHandlers[OnError]', steps: [{ name: 'Mail' }] }]));
  assert.deepEqual(run.says('Mail'), ['Not recorded', null]);
});

test('a refresh that changes no size keeps the layout, and says that another file is being read', async t => {
  const run = await mount(t, { rows: loaded }), held = deferred(), next = packageFile(packageText(steps), 'Next.dtsx');
  await run.open(packageText(steps));
  const path = run.get('diagram').children[0].children[0].getAttribute('d'), { left } = run.find('Finish').style;
  // Finding places for the names is the slow part: it goes back through the parts of each line.
  const { toReversed } = Array.prototype;
  let laid = 0;
  Array.prototype.toReversed = function () { if (this[0]?.upright !== undefined) laid += 1; return toReversed.call(this); };
  t.after(() => { Array.prototype.toReversed = toReversed; });
  run.refresh(loaded.map(item => ({ ...item, result: success })));
  assert.equal(laid, 0);
  run.toggle('Loop'); run.toggle('Loop');
  assert.ok(laid > 0);
  assert.deepEqual([run.get('diagram').children[0].children[0].getAttribute('d'), run.find('Finish').style.left], [path, left]);
  next.arrayBuffer = () => held.promise;
  run.get('input').files = [next]; run.get('input').value = 'Next.dtsx'; run.get('input').dispatchEvent(new Event('change'));
  assert.equal(run.get('input').value, '', 'the page keeps no way to the file');
  run.refresh(loaded);
  assert.deepEqual([run.get('status').textContent, run.get('status').title], ['Reading Next.dtsx…', 'Reading Next.dtsx…']);
  held.resolve(await packageFile(packageText([])).arrayBuffer()); await settle();
  assert.match(run.get('status').textContent, /^Next\.dtsx · 0 steps/);
});

test('of several calls of one package the first failed one is on view, and the user picks another', async t => {
  const call = (step, changes = {}) => [row('', { package_path: '\\Package', ...changes }, `\\Master\\${step}\\Load`),
    row('\\Prepare', changes, `\\Master\\${step}\\Load`)];
  const run = await mount(t, { rows: [...call('First'), ...call('Second', { result: failure }), ...call('Third')] });
  await run.open(packageText(steps));
  const choice = run.get('call');
  assert.deepEqual([choice.parentElement.hidden, choice.children.map(option => option.textContent)],
    [false, ['1 of 3 · …\\First', '2 of 3 · …\\Second · failed', '3 of 3 · …\\Third']], 'numbered, as a closed list shows only the start');
  assert.deepEqual([choice.value, run.says('Prepare')], ['\\Master\\Second\\Load', ['0 ms', 'Failure']]);
  choice.value = '\\Master\\Third\\Load'; choice.dispatchEvent(new Event('change'));
  assert.deepEqual([run.says('Prepare'), run.get('status').textContent], [['0 ms', 'Success'], 'Load.dtsx · 5 steps · Success, 0 ms']);
  run.refresh([...call('First', { result: failure }), ...call('Third')]);
  assert.deepEqual([choice.value, choice.children.length], ['\\Master\\Third\\Load', 2]);
});

test('another version of the file, partial data, a failed read and another execution are told apart', async t => {
  const run = await mount(t, { rows: [...loaded, row('\\Loop[1]\\Gone'), row('\\Loop[2]\\Gone'), row('\\Old')], meta: { has_more: true } });
  await run.open(packageText(steps));
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · Failure, 0 ms · 2 recorded steps are not in this file, which may be another version'
    + ' · partial data: 10 rows loaded · other calls of this package may be missing');
  assert.deepEqual([run.says('Finish'), run.says('Notify')], [['Not loaded', null], ['Disabled · Not loaded', null]], 'a disabled step too');
  const twice = [row('\\Prepare'), row('\\Prepare'), row('\\Finish', { ended_at: null, duration_seconds: null, result: null })];
  run.refresh(twice, { error: { message: 'Down', requestId: null } });
  assert.deepEqual([run.says('Prepare'), run.says('Finish')], [['2 rows', null], ['—', 'No result recorded']]);
  assert.match(run.get('status').textContent, /previous results shown$/);
  run.focus('Prepare'); assert.equal(run.details()[2], '2 rows, see Recorded');
  run.tab.render({ ...run.state, page: null, error: { message: 'Down', requestId: null } }, false, run.data);
  assert.deepEqual([run.get('status').textContent, run.says('Prepare')], ['Load.dtsx · 5 steps · results unavailable, see Recorded', [null, null]]);
  run.tab.render({ ...run.state, page: pageOf(loaded) }, false, { ...run.data, execution_id: '18' });
  assert.deepEqual([run.dials(), run.get('status').textContent], [['2of 4'], 'Load.dtsx · 5 steps · Failure, 0 ms']);
});

test('steps recorded in event handlers are no sign of another version of the file', async t => {
  const run = await mount(t, { rows: [...loaded, row('\\Loop.EventHandlers[OnError]\\Mail'), row('.EventHandlers[OnError]\\Mail')] });
  await run.open(packageText(steps));
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · Failure, 0 ms');
});

test('rows of another package at the same path are not taken for a step, and those of unclear origin give no result', async t => {
  const run = await mount(t, { rows: [row('', { package_path: '\\Package' }), row('\\Prepare', { package_name: 'Other.dtsx', package_path: '\\Package\\Else' }),
    row('\\Finish', { package_path: null, result: failure }), row('\\Loop'), row('\\Loop', { package_path: null }), row('.EventHandlers[OnError]\\Mail')] });
  await run.open(packageText(steps));
  assert.deepEqual(['Prepare', 'Finish', 'Loop'].map(name => run.says(name)), [['Not recorded', null], ['1 row', null], ['2 rows', null]]);
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · Success, 0 ms · 2 rows of this package not matched to its steps, see Recorded');
  run.focus('Finish'); assert.deepEqual(run.details().slice(2, 6), ['1 row, see Recorded', '—', '—', '—']);
});
