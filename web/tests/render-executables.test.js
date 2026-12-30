import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { mountDetail } from '../src/render-detail.js';
import { deferred, metadata, wireTime } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executable, executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { eventMetadata, eventPage } from './event-fixture.js';
import { detail } from './detail-screen-fixture.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const paths = row => row.children[1].children[1];
function mount(t, get, about = metadata()) {
  const dom = detailDOM(), calls = [];
  const screen = mountDetail(dom.root, { metadata: about, executionId: '17', appBase: '/ops/app/',
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } } });
  t.after(() => screen.dispose());
  const click = key => dom.get(`executables-${key}`).dispatchEvent(new Event('click'));
  return { dom, screen, calls, click };
}

test('default observations load once; keyed rows preserve literal paths, expansion and moved focus during refresh', async t => {
  const pending = deferred(); let sections = 0;
  const run = mount(t, async resource => !resource.endsWith('/executables') ? detailResponse('17')
    : ++sections === 1 ? executablePage([executable('1'), executable('2')]) : pending.promise);
  await settle(); assert.equal(run.calls.length, 2);
  run.click('toggle'); await settle();
  const { dom } = run, row = dom.body.children[0], summary = paths(row).firstChild;
  assert.match(summary.textContent, /^Paths of <b>Task 影狼<\/b>[^]* in .*, ID 1$/);
  assert.equal(dom.body.children.length, 2);
  assert.match(dom.body.textContent, /<b>Task 影狼<\/b>/);
  assert.match(dom.body.textContent, /\(empty\)/);
  // Separate one-line Started and Ended cells. The secondary line names the parent container; the entry
  // package is not repeated, and package plus executable ID stay in Paths (UX batch B4, D4).
  assert.equal(row.children.length, 7);
  assert.equal(row.children[1].children[2].textContent, 'in Package');
  assert.match(paths(row).textContent, /PackageMain\.dtsxExecutable ID2/);
  assert.equal(row.children[2].firstChild.attributes.get('datetime'), '2026-10-17T16:00:00.1234567Z');
  assert.equal(row.children[3].textContent, '—');
  paths(row).open = true; summary.focus();
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  run.click('next'); dom.get('detail-refresh').dispatchEvent(new Event('click'));
  dom.get('overview-link').focus(); dom.get('executables-scroll').scrollLeft = 160;
  pending.resolve(executablePage([executable('1', { name: 'Updated' }), executable('3')])); await settle();
  assert.equal(run.calls.length, 4);
  assert.equal(dom.body.children[0], row);
  assert.equal(paths(row).firstChild, summary);
  assert.equal(paths(row).open, true);
  assert.equal(dom.document.activeElement, dom.get('overview-link'));
  assert.equal(dom.get('executables-scroll').scrollLeft, 160);
  assert.match(dom.body.textContent, /Updated/);
});

test('each step leads to its messages in Events, a failed one to its errors, and none does without a path or the right', async t => {
  const rows = [executable('1', { name: 'Load', execution_path: '\\Package\\Loop[2]\\Load' }),
    executable('2', { name: 'Copy', execution_path: '\\Package\\Copy', result: { code: 1, name: 'failure' } }), executable('3', { execution_path: null })];
  for (const events of [true, false]) {
    const about = { ...eventMetadata(events), executable_results: [{ code: 0, name: 'success' }, { code: 1, name: 'failure' }] }, run = mount(t, async (resource, { params } = {}) => resource.endsWith('/executables') ? executablePage(rows)
      : resource.endsWith('/events') ? eventPage([], { ...params, limit: 50 }) : detailResponse('17'), about);
    await settle(); run.click('toggle'); await settle();
    const button = index => run.dom.body.children[index].children[5].firstChild;
    assert.deepEqual([...run.dom.eventColumn, run.dom.body.children[0].children[5]].map(node => node.hidden), Array(3).fill(!events));
    if (!events) { assert.ok(button(0).hidden && button(1).hidden); continue; }
    assert.deepEqual([0, 1].map(index => button(index).textContent), ['Messages of Load in Loop[2], ID 1', 'Errors of Copy in Package, ID 2']);
    assert.equal(button(2).hidden, true);
    for (const [index, kind, path] of [[0, 'all', '\\Package\\Loop[2]\\Load'], [1, 'errors', '\\Package\\Copy']]) {
      run.click('toggle'); await settle(); button(index).dispatchEvent(new Event('click')); await settle();
      const { resource, params } = run.calls.at(-1);
      assert.match(resource, /\/events$/); assert.deepEqual([params.kind, params.q, params.path], [kind, null, path]);
      assert.equal(run.dom.get('events-path').textContent, path);
      assert.ok(run.dom.document.activeElement === run.dom.get('events-toggle'));
    }
  }
});

test('a result applies at once, text with Search, and Reset lifts both; the order and the page size stay', async t => {
  const about = { ...metadata(), executable_results: [{ code: 0, name: 'success' }, { code: 1, name: 'failure' }] };
  let logged = 'unknown', broken = false, slow = null;
  const run = mount(t, async (resource, { params } = {}) => {
    if (!resource.endsWith('/executables')) return detailResponse('17');
    if (slow) await slow.promise;
    if (broken) throw new ApiError('http', { status: 503 });
    const { cursor: _cursor, result, q, ...meta } = params;
    return executablePage(q ? [] : [executable('1', result === 'failure' ? { result: { code: 1, name: 'failure' } } : {})], { ...meta, availability: q ? logged : 'available' });
  }, about), { dom } = run, get = key => dom.get(`executables-${key}`);
  const send = async (key, type = 'click') => { get(key).dispatchEvent(new Event(type, { cancelable: true })); await settle(); };
  const sent = () => { const { result, q, sort, limit } = run.calls.at(-1).params; return [result, q, sort, limit]; };
  await settle(); run.click('toggle'); await settle();
  assert.deepEqual(get('result').children.map(option => [option.value, option.textContent]),
    [['', 'All results'], ['success', 'Success'], ['failure', 'Failure'], ['none', 'No result']]);
  assert.deepEqual([sent(), get('reset').hidden], [[null, null, 'started_at', 50], true]);
  dom.get('executables-header-name').dispatchEvent(new Event('click')); await settle();
  get('limit').value = '100'; await send('limit', 'change');
  get('result').value = 'failure'; await send('result', 'change');
  assert.deepEqual([sent(), get('reset').hidden, dom.body.children[0].children[6].firstChild.textContent], [['failure', null, 'name', 100], false, 'Failure']);
  get('q').value = 'Load'; get('q').dispatchEvent(new Event('input')); assert.equal(get('apply').className, 'button-primary');
  let calls = run.calls.length; await settle(); assert.equal(run.calls.length, calls, 'typing sends nothing');
  await send('filters', 'submit');
  assert.deepEqual([sent(), get('apply').className], [['failure', 'Load', 'name', 100], '']);
  assert.match(dom.body.textContent, /^No matching executables\. Some may not be recorded\.$/);
  logged = 'not-recorded'; dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.match(dom.body.textContent, /Logging was disabled/); assert.deepEqual(sent(), ['failure', 'Load', 'name', 100]);
  // The same text again sends nothing, unless its read failed.
  calls = run.calls.length; await send('filters', 'submit'); assert.equal(run.calls.length, calls);
  broken = true; dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  broken = false; get('q').value = 'x'.repeat(513); await send('filters', 'submit');
  assert.match(get('notice').textContent, /at most 512 characters/);
  get('q').value = 'Load'; get('reset').focus(); await send('reset');
  assert.deepEqual([sent(), get('q').value, get('result').value, get('reset').hidden], [[null, null, 'name', 100], '', '', true]);
  assert.ok(dom.document.activeElement === get('result'));
  // A read under way holds back paging, not the filters: another choice takes its place, and only its rows are shown.
  slow = deferred(); get('result').value = 'success'; await send('result', 'change');
  const held = () => ['latest', 'result', 'q', 'apply', 'reset'].map(key => get(key).getAttribute('aria-disabled') === 'true' || get(key).disabled);
  assert.deepEqual(held(), [true, false, false, false, false]); const first = slow; slow = null;
  get('result').value = 'failure'; await send('result', 'change'); first.resolve(); await settle();
  assert.deepEqual([sent(), dom.body.children[0].children[6].firstChild.textContent], [['failure', null, 'name', 100], 'Failure']);
  // Another tab and back: the filter is still there.
  get('result').value = 'none'; await send('result', 'change'); dom.get('children-toggle').dispatchEvent(new Event('click')); await settle();
  run.click('toggle'); await settle(); assert.deepEqual([sent(), get('result').value], [['none', null, 'name', 100], 'none']);
  get('q').value = 'typed'; run.screen.dispose(); assert.equal(get('q').value, '');
});

test('empty availability is explicit and invalid page size sends no request', async t => {
  let availability = 'unknown';
  const run = mount(t, async (resource, { params }) => !resource.endsWith('/executables') ? detailResponse('17')
    : executablePage([], { ...params, availability }));
  await settle(); run.click('toggle'); await settle();
  assert.match(run.dom.body.textContent, /Some may not be recorded/);
  availability = 'not-recorded';
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.match(run.dom.body.textContent, /Logging was disabled/);
  const count = run.calls.length;
  run.dom.get('executables-limit').value = '201';
  run.dom.get('executables-limit').dispatchEvent(new Event('change'));
  assert.equal(run.calls.length, count);
  assert.match(run.dom.get('executables-notice').textContent, /between 1 and 200/);
});

test('section denial retains base identity; a later 404 clears it and moves removed row focus to main', async t => {
  let failure = null;
  const run = mount(t, async resource => {
    if (!resource.endsWith('/executables')) return detailResponse('17');
    if (failure) throw failure;
    return executablePage();
  });
  await settle(); run.click('toggle'); await settle();
  paths(run.dom.body.children[0]).firstChild.focus();
  failure = new ApiError('http', { status: 403 });
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.equal(run.dom.get('execution-detail').hidden, false);
  assert.equal(run.dom.field('folder').textContent, 'Folder 影狼');
  assert.doesNotMatch(run.dom.body.textContent, /Task 影狼/);
  failure = null; run.click('retry'); await settle();
  paths(run.dom.body.children[0]).firstChild.focus();
  failure = new ApiError('http', { status: 404 });
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.equal(run.dom.get('execution-detail').hidden, true);
  assert.equal(run.dom.document.activeElement, run.dom.main);
  assert.doesNotMatch(run.dom.body.textContent, /Task 影狼/);
});

test('disposing a detail view clears executable rows and disables section actions', async t => {
  const get = async resource => resource.endsWith('/executables') ? executablePage() : detailResponse('17');
  const run = mount(t, get); await settle();
  assert.equal(run.calls.length, 2);
  assert.equal(run.dom.body.children.length, 1);
  run.screen.dispose(); run.click('toggle'); await settle();
  assert.equal(run.calls.length, 2);
  assert.equal(run.dom.body.children.length, 0);
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('executable rows name their parent container, and the package only for child packages', async t => {
  const dom = detail(t, detailResponse('17'), () => executablePage([
    executable('1', { execution_path: '\\Main', name: 'Main' }),
    executable('2', { execution_path: '\\Main\\Load City Dimension\\Get Lineage Key', name: 'Get Lineage Key' }),
    executable('3', { execution_path: '\\Main\\Run Child\\Probe\\ProbeWork', name: 'ProbeWork', package_name: 'Probe.dtsx' })]));
  await flush(); await flush();
  const lines = dom.body.children.map(row => row.children[1].children[2].textContent);
  assert.deepEqual(lines, ['', 'in Load City Dimension', 'in Probe · package Probe.dtsx']);
  assert.ok(dom.body.children.every(row => !/Executable ID: /.test(row.children[1].children[2].textContent)));
});

test('a NULL execution path renders a row without a parent line instead of clearing the page', async t => {
  const dom = detail(t, detailResponse('17'), () => executablePage([executable('1', { execution_path: null })]));
  await flush(); await flush();
  assert.equal(dom.body.children.length, 1);
  assert.equal(dom.body.children[0].children[1].children[2].textContent, '');
  assert.equal(dom.get('execution-detail').hidden, false);
});

function mountWithSettings(dom, settings, get) {
  return mountDetail(dom.root, { metadata: settings, executionId: '17', appBase: '/app/', api: { get } });
}
const reply = resource => resource.endsWith('/executables') ? executablePage()
  : resource.endsWith('/children') ? childPage() : detailResponse('17');

test('a first page without executables has a compact message without "on this page"', async t => {
  const dom = detailDOM(), view = mountWithSettings(dom, metadata(), async resource =>
    resource.endsWith('/executables') ? executablePage([], { availability: 'available' }) : reply(resource));
  t.after(view.dispose); await flush();
  assert.equal(dom.body.textContent, 'No executables.');
});

const badge = row => row.children[6].firstChild;
const ended = { ended_at: wireTime, duration_seconds: 0 };

test('a missing result reads Running only for a started, unfinished step of a running execution', async t => {
  // Started order: the step without a start comes last.
  // A recorded result wins over a missing end, and the step without a start comes last.
  const steps = [executable('1'), executable('2', ended), executable('3', { result: { code: 0, name: 'success' } }),
    executable('4', { ...ended, result: { code: 0, name: 'success' } }), executable('5', { started_at: null })];
  const running = detail(t, runningDetailResponse('17'), () => executablePage(steps));
  await flush(); await flush();
  assert.deepEqual(running.body.children.map(row => badge(row).textContent),
    ['Running', '—No result recorded', 'Success', 'Success', '—No result recorded']);
  assert.deepEqual(running.body.children.map(row => badge(row).dataset.result), ['running', '', '0', '0', '']);
  // The unfinished step's duration stays empty.
  assert.equal(running.body.children[0].children[4].textContent, '—');
  const missing = ['—No result recorded', '—No result recorded', 'Success', 'Success', '—No result recorded'];
  // Pending and stopping executions, and a status 2 that has an end, show no Running.
  for (const status of [{ code: 5, name: 'pending' }, { code: 8, name: 'stopping' }]) {
    const response = runningDetailResponse('17');
    response.data.status = status;
    const dom = detail(t, response, () => executablePage(steps));
    await flush(); await flush();
    assert.deepEqual(dom.body.children.map(row => badge(row).textContent), missing, status.name);
  }
  const ending = runningDetailResponse('17');
  Object.assign(ending.data, { ended_at: wireTime, duration_seconds: 0 });
  const ended2 = detail(t, ending, () => executablePage(steps));
  await flush(); await flush();
  assert.deepEqual(ended2.body.children.map(row => badge(row).textContent), missing);
  // The dash is decoration; the cell's text for assistive technology names what it means.
  const [dash, hidden] = badge(running.body.children[1]).children;
  assert.equal(dash.attributes.get('aria-hidden'), 'true');
  assert.equal(hidden.className, 'visually-hidden');
  const finished = detail(t, detailResponse('17'), () => executablePage(steps));
  await flush(); await flush();
  assert.deepEqual(finished.body.children.map(row => badge(row).textContent),
    missing);
});

test('rows on view stop reading Running when the execution ends, before the next executables page', async t => {
  const pending = deferred(); let base = 0, pages = 0;
  const run = mount(t, async resource => resource.endsWith('/executables')
    ? ++pages === 1 ? executablePage([executable('1'), executable('2', { ...ended, result: { code: 1, name: 'unknown' } })])
      : pending.promise
    : ++base === 1 ? runningDetailResponse('17') : detailResponse('17'));
  await settle(); run.click('toggle'); await settle();
  const [first, second] = run.dom.body.children, node = badge(first);
  assert.equal(node.textContent, 'Running');
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.equal(run.dom.body.children[0], first);
  assert.equal(badge(first), node);
  assert.equal(node.textContent, '—No result recorded');
  assert.equal(node.dataset.result, '');
  assert.equal(badge(second).textContent, 'Unknown (1)');
  assert.equal(badge(second).dataset.result, 'unknown');
  pending.resolve(executablePage([executable('1', { ...ended, result: { code: 0, name: 'success' } })])); await settle();
  assert.equal(badge(run.dom.body.children[0]).textContent, 'Success');
  assert.equal(badge(run.dom.body.children[0]).dataset.result, '0');
});

test('rows on view start reading Running when a pending execution starts running', async t => {
  const pending = deferred(); let base = 0, pages = 0;
  const waiting = runningDetailResponse('17');
  waiting.data.status = { code: 5, name: 'pending' };
  const run = mount(t, async resource => resource.endsWith('/executables')
    ? ++pages === 1 ? executablePage([executable('1')]) : pending.promise
    : ++base === 1 ? waiting : runningDetailResponse('17'));
  await settle(); run.click('toggle'); await settle();
  const node = badge(run.dom.body.children[0]);
  assert.equal(node.textContent, '—No result recorded');
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await settle();
  assert.equal(badge(run.dom.body.children[0]), node);
  assert.equal(node.textContent, 'Running');
  assert.equal(node.dataset.result, 'running');
});
