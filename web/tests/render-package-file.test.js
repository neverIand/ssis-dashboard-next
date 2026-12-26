import assert from 'node:assert/strict';
import test from 'node:test';
import { packageFile, packageText } from './package-fixture.js';
import { Node } from './overview-dom.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { activeListeners, deferred, metadata } from './fixtures.js';
import * as view from '../src/render-package-file.js';
import { mountTreeTab } from '../src/tree-tab.js';

const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const press = node => node.dispatchEvent(new Event('click'));
const steps = [{ name: 'Prepare', at: [0, 0] },
  { name: 'Loop', type: 'STOCK:FORLOOP', at: [0, 100], after: ['Prepare'], steps: [
    { name: 'Load', type: 'Microsoft.Pipeline', at: [0, 0] }, { name: 'Notify', type: 'Contoso.Notify', disabled: true, at: [0, 90], after: [{ step: 'Load', value: 1, op: 3 }] }] },
  { name: 'Finish', at: [0, 300], after: [{ step: 'Loop', any: true, value: 2 }, { step: 'Prepare', any: true }] }];
const recordedView = { mountTree: () => ({ render() {}, dispose() {} }) };

async function mount(t, { load = async () => view, show = true } = {}) {
  Object.defineProperty(Node.prototype, 'offsetHeight', { configurable: true,
    get() { return this.className === 'package-head' && Number.parseFloat(this.parentElement.style.width) < 200 && /descriptive/.test(this.textContent) ? 80 : 40; } });
  Object.defineProperty(Node.prototype, 'offsetWidth', { configurable: true, get() { return this.textContent === 'Unknown condition' ? 900 : 50; } });
  t.after(() => { delete Node.prototype.offsetHeight; delete Node.prototype.offsetWidth; });
  const dom = detailDOM(), get = key => dom.get(`file-${key}`);
  dom.window.getComputedStyle = () => ({ fontSize: '14px' });
  let picked = 0;
  get('input').click = () => { picked += 1; };
  const tab = mountTreeTab(dom.root, { metadata: metadata(), actions: { toggle() {} }, load: async () => recordedView, loadFile: load });
  t.after(() => tab.dispose());
  const state = { open: true, phase: 'ready', page: null, error: null, notice: '' }, { data } = detailResponse('17');
  tab.render(state, false, data);
  await settle();
  if (show) { press(dom.get('tree-to-file')); await settle(); }
  const boxes = () => get('diagram').children.filter(node => node.className === 'package-step');
  const name = node => node.children[0].children[1].textContent;
  return { dom, get, tab, state, data, boxes, name, picks: () => picked, names: () => boxes().map(name),
    find: label => boxes().find(node => name(node) === label),
    labels: () => get('diagram').children.filter(node => node.className === 'package-label').map(node => node.textContent),
    details: () => get('current').children[0].children.map(group => group.children[1].textContent),
    async open(text, called) { get('input').files = [packageFile(text, called)]; get('input').dispatchEvent(new Event('change')); await settle(); },
    key(value, extra = {}) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), extra);
      Object.defineProperty(event, 'key', { value });
      dom.document.activeElement.dispatchEvent(event);
      return event.defaultPrevented;
    },
    focus(label) { const node = this.find(label); node.focus(); node.dispatchEvent(new Event('focus')); } };
}
// The double gives the focus without the event a browser sends.
const follow = run => run.dom.document.activeElement.dispatchEvent(new Event('focus'));

test('the view loads when it is first asked for, and the two diagrams take turns', async t => {
  let loads = 0;
  const run = await mount(t, { show: false, load: async () => { loads += 1; return view; } }), { dom, get } = run;
  assert.deepEqual([loads, dom.get('tree-panel').hidden, get('panel').hidden], [0, false, true]);
  press(dom.get('tree-to-file')); await settle();
  assert.deepEqual([loads, dom.get('tree-panel').hidden, get('panel').hidden, dom.document.activeElement === get('source')], [1, true, false, true]);
  assert.match(get('diagram').textContent, /^Open a package file/);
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
  assert.deepEqual([run.get('status').textContent, 'error' in run.get('status').dataset], ['This part could not load. Reload the page.', true]);
  press(run.get('to-recorded'));
  assert.equal(run.dom.get('tree-panel').hidden, false);
});

test('an opened file shows its steps in reading order with their names, types and lines', async t => {
  const run = await mount(t);
  press(run.get('open')); assert.equal(run.picks(), 1);
  await run.open(packageText(steps));
  assert.deepEqual(run.names(), ['Prepare', 'Loop', 'Load', 'Notify', 'Finish']);
  assert.equal(run.get('status').textContent, 'Load.dtsx · 5 steps · as designed, not compared with this execution');
  assert.deepEqual(run.boxes().map(node => ['level', 'posinset', 'setsize', 'expanded'].map(name => node.getAttribute(`aria-${name}`))),
    [['1', '1', '3', null], ['1', '2', '3', 'true'], ['2', '1', '2', null], ['2', '2', '2', null], ['1', '3', '3', null]]);
  assert.equal(run.find('Notify').textContent, 'Notify, Contoso.Notify · Disabled, after Load (on failure and if an expression is true)Disabled');
  assert.match(run.find('Finish').textContent, /after any of Loop \(on completion\), Prepare$/);
  assert.deepEqual([run.labels(), run.get('diagram').getAttribute('role')], [['Completion', 'Failure · fx'], 'tree']);
  const [plain, any, heads] = run.get('diagram').children[0].children.map(path => path.getAttribute('d').match(/M/g).length);
  assert.deepEqual([plain, any, heads], [1, 2, 3]);
  assert.equal(run.find('Prepare').style.left, '24px');
});

test('containers open and close by their button, by assistive technology and all at once', async t => {
  const run = await mount(t);
  await run.open(packageText(steps));
  press(run.find('Loop').children[0].children[3]);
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
  assert.deepEqual(run.details(), ['', '', '', 'Select a step to see its details.']);
  assert.deepEqual(run.boxes().map(node => node.getAttribute('tabindex')), ['0', '-1', '-1', '-1', '-1']);
  run.focus('Prepare');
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
  press(run.find('Loop').children[0].children[3]);
  assert.deepEqual([at(), run.details()[0]], ['Loop', 'Loop']);
});

test('a refused file says why; one on view stays until another can be read', async t => {
  const run = await mount(t), problem = 'Bad.dtsx: The file is not valid XML.';
  await run.open('nothing', 'Bad.dtsx');
  assert.deepEqual([run.get('status').textContent, 'error' in run.get('status').dataset, run.boxes().length], [problem, true, 0]);
  await run.open(packageText(steps));
  assert.equal('error' in run.get('status').dataset, false);
  await run.open('nothing', 'Bad.dtsx');
  assert.match(run.get('status').textContent, /^⚠ Bad\.dtsx: The file is not valid XML\. Previous file shown\. Load\.dtsx · 5 steps/);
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
  assert.equal(run.get('status').textContent, 'Load.dtsx · 3 steps · as designed, not compared with this execution'
    + ' · 3 steps without a position in the file arranged here · 1 constraint between steps of different containers not shown · event handlers not shown');
});

test('conditions that cover something even with more height between the steps are counted', async t => {
  const run = await mount(t), three = value => packageText([...['A', 'C', 'D'].map((name, index) => ({ name, at: [index * 200, 0] })),
    { name: 'B', at: [0, 100], after: ['A', 'C', 'D'].map(step => ({ step, value })) }]);
  const gap = () => Number.parseFloat(run.find('B').style.top) - Number.parseFloat(run.find('A').style.top) - 42;
  await run.open(three(9));
  assert.match(run.get('status').textContent, / · \d conditions? partly covered, select the step it leads to$/);
  assert.equal(gap(), 96);
  await run.open('nothing', 'Bad.dtsx');
  assert.match(run.get('status').textContent, /^⚠ Bad\.dtsx.* · \d conditions? partly covered/);
  await run.open(three(1));
  assert.equal(run.get('status').textContent.includes('covered'), false);
  assert.ok(gap() < 96);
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

test('the view fills the window, gives it back when it goes, and leaves nothing on the page', async t => {
  const run = await mount(t);
  await run.open(packageText(steps));
  press(run.get('expand'));
  assert.deepEqual([run.get('panel').getAttribute('data-expanded'), run.get('expand').textContent, run.dom.get('tree-panel').inert], ['', 'Restore view', true]);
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
  assert.equal(count(), before);
  slow.resolve(new TextEncoder().encode(packageText(steps)).buffer); await settle();
  assert.deepEqual([run.get('diagram').textContent, run.get('status').textContent], ['', '']);
});
