import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createDisplay } from '../src/display.js';
import { overrideQuery, readOverridePage } from '../src/values.js';
import { mountDetail } from '../src/render-detail.js';
import { deferred } from './fixtures.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { eventPage } from './event-fixture.js';
import { parameterPage, parameterRow } from './parameter-fixture.js';
import { overrideMetadata, overridePage, overrideRow } from './override-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const metadata = overrideMetadata(), query = { section: 'overrides', limit: 50, sort: 'property_path', direction: 'asc' };
const display = createDisplay({ timeZone: metadata.display_timezone });
const response = (resource, { params } = {}) => resource.endsWith('/values') ? (params.section === 'overrides' ? overridePage() : parameterPage())
  : resource.endsWith('/events') ? eventPage() : resource.endsWith('/children') ? childPage()
  : resource.endsWith('/executables') ? executablePage() : detailResponse(resource.split('/')[1]);
function setup(t, get = async (...args) => response(...args), options = {}) {
  const calls = [], states = [];
  const owner = createDetailLoader({ executionId: '17', metadata, autoRefresh: false, ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } }, publish: state => states.push(state) });
  t.after(() => owner.dispose()); return { owner, calls, states, get state() { return states.at(-1); } };
}
function screen(t, get = async (...args) => response(...args), { hash = '', ...options } = {}) {
  const dom = detailDOM(), calls = [];
  dom.window.location.hash = hash;
  const mounted = mountDetail(dom.root, { executionId: '17', metadata, appBase: '/ops/app/', ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } } });
  t.after(() => mounted.dispose()); return { ...dom, mounted, calls };
}
const click = (dom, key) => dom.get(key).dispatchEvent(new Event('click'));

test('overrides name the path order in either direction and cannot borrow parameter section, scope or sorts', () => {
  for (const direction of ['asc', 'desc']) {
    const sort = 'property_path';
    assert.deepEqual(overrideQuery({ limit: 8, sort, direction }, metadata), { section: 'overrides', limit: 8, sort, direction });
  }
  // The API's property-ID order has no column, so the screen never asks for it.
  for (const changes of [{ sort: 'property_id' }, { limit: 0 }, { limit: 201 }, { limit: 1.5 }, { section: 'parameters' }, { sort: undefined },
    { direction: undefined }, { sort: 'name' }, { sort: 'object_type' }, { sort: 'Property_Path' }, { direction: 'DESC' },
    { scope: 'package' }]) {
    assert.throws(() => overrideQuery({ ...query, ...changes }, metadata));
  }
});

test('the override reader leaves path order to the catalog collation and checks identical paths by ID', () => {
  const read = (specs, sort, direction, meta = {}) => readOverridePage(overridePage(specs.map(([id, path = `p${id}`]) =>
    overrideRow(id, { property_path: path })), { sort, direction, ...meta }), '17', { ...query, sort, direction }, metadata, display);
  for (const direction of ['asc', 'desc']) assert.throws(() => read([['2', 'a'], ['2', 'b']], 'property_path', direction), ApiError);
  // Paths compare under the catalog's collation (case, accents, trailing spaces), so differing paths may come in any
  // sequence; identical ones tie under every collation and their IDs must follow the direction.
  for (const direction of ['asc', 'desc']) {
    assert.doesNotThrow(() => read([['2', '\\b'], ['1', '\\B '], ['3', '\\a']], 'property_path', direction));
  }
  // What stands between two identical paths ties with them, so all of them go by ID; so do paths that differ by a space at the end.
  assert.throws(() => read([['1', 'same'], ['3', 'Same'], ['2', 'same']], 'property_path', 'asc'), ApiError);
  assert.throws(() => read([['2', 'a'], ['1', 'a ']], 'property_path', 'asc'), ApiError);
  assert.doesNotThrow(() => read([['1', 'same'], ['2', 'Same'], ['3', 'same']], 'property_path', 'asc'));
  assert.throws(() => read([['1', 'same'], ['3', 'Same'], ['2', 'same']], 'property_path', 'desc'), ApiError);
  assert.throws(() => read([['2', 'same'], ['3', 'Same'], ['1', 'same']], 'property_path', 'asc'), ApiError);
  assert.doesNotThrow(() => read([['3', 'same'], ['2', 'Same'], ['1', 'same']], 'property_path', 'desc'));
  assert.throws(() => read([['1', 'same'], ['3', 'same']], 'property_path', 'desc'), ApiError);
  assert.doesNotThrow(() => read([['1', 'same'], ['3', 'same']], 'property_path', 'asc'));
  for (const meta of [{ sort: 'property_id' }, { direction: 'desc' }]) {
    assert.throws(() => read([['1']], 'property_path', 'asc', meta), ApiError);
  }
});

test('override DTO retains exact UTF-16 paths, BIGINTs, Unicode values and distinct redaction/NULL/empty states', () => {
  const path = '😀'.repeat(2000), values = [null, '', '<b>literal</b>\r\n尾 ', '1.2300'];
  const rows = values.map((value, index) => overrideRow(String(9007199254740993n + BigInt(index)), { value, property_path: path }));
  rows.push(overrideRow('9223372036854775807', { value: '😀'.repeat(16384), truncated: true }));
  const page = overridePage(rows);
  assert.equal(readOverridePage(page, '17', query, metadata, display), page);
  assert.equal(page.data[0].property_path.length, 4000); assert.equal(page.data.at(-1).value.length, 32768);
  const policy = overrideMetadata(true, false), redacted = overridePage([
    overrideRow('1', { redacted: true, redaction_reason: 'policy', value: null }),
    overrideRow('2', { sensitive: true, redacted: true, redaction_reason: 'sensitive', value: null })]);
  assert.equal(readOverridePage(redacted, '17', query, policy, display), redacted);
});

test('wrong section, path, identity, redaction or policy fails closed without stringifying supplied values', () => {
  let converted = false;
  const unsafe = { toString() { converted = true; throw new Error('must not stringify'); } };
  const mutations = [p => { p.meta.section = 'parameters'; }, p => { p.meta.sort = 'execution_parameter_id'; },
    p => { p.meta.upper_id = '0'; }, p => { p.data[0].property_id = null; }, p => { p.data[0].property_id = '0'; },
    p => { p.data.push(p.data[0]); }, p => { p.data[0].property_path = ''; }, p => { p.data[0].property_path = null; },
    p => { p.data[0].property_path = 'x\0y'; }, p => { p.data[0].property_path = '😀'.repeat(2001); },
    p => { p.data[0].property_path = '\ud800'; }, p => { p.data[0].sensitive = 0; }, p => { p.data[0].value = '\ud800'; },
    p => { p.data[0].truncated = true; }, p => { p.data[0].redaction_reason = 'policy'; },
    p => { Object.assign(p.data[0], { sensitive: true, redacted: true, redaction_reason: 'policy', value: null }); },
    p => { Object.assign(p.data[0], { redacted: true, redaction_reason: 'sensitive', value: null }); },
    p => { Object.assign(p.data[0], { redacted: true, redaction_reason: 'policy', value: unsafe }); },
    p => { Object.assign(p.data[0], { sensitive: true, value: unsafe }); }];
  for (const mutate of mutations) {
    const page = overridePage(); mutate(page);
    assert.throws(() => readOverridePage(page, '17', query, metadata, display), error => error.kind === 'invalid_response');
  }
  assert.throws(() => readOverridePage(overridePage([overrideRow('1', { value: unsafe })]), '17', query, overrideMetadata(true, false), display));
  assert.equal(converted, false);
  assert.throws(() => readOverridePage(overridePage([overrideRow('2'), overrideRow('1')]), '17', query, metadata, display));
});

test('values capability blocks both value sections while override display policy permits redacted metadata', async t => {
  const blocked = setup(t, undefined, { metadata: overrideMetadata(false) });
  await blocked.owner.load(); await blocked.owner.section('overrides').select(); await blocked.owner.section('parameters').select();
  await blocked.owner.section('overrides').order({ limit: 8 }); await blocked.owner.section('overrides').next(); await blocked.owner.section('overrides').previous();
  await blocked.owner.section('overrides').retry(); await blocked.owner.section('overrides').latest(); await blocked.owner.refresh();
  assert.equal(blocked.calls.length, 2); assert.equal(blocked.state.overrides.open, false);
  const allowed = setup(t, async (resource, options) => resource.endsWith('/values') ? overridePage([overrideRow('1',
    { redacted: true, redaction_reason: 'policy', value: null })]) : response(resource, options), { metadata: overrideMetadata(true, false) });
  await allowed.owner.load(); await allowed.owner.section('overrides').select();
  assert.equal(allowed.state.overrides.page.data[0].redaction_reason, 'policy');
  assert.deepEqual(allowed.calls.at(-1).params, query);
});

test('parameters and overrides page independently within one six-read serial refresh and separate cursor cohorts', async t => {
  const all = overrideMetadata(); all.capabilities.events = true;
  let inFlight = 0, peak = 0;
  const run = setup(t, async (resource, options) => {
    peak = Math.max(peak, ++inFlight); await flush(); inFlight--;
    const params = options.params;
    if (!resource.endsWith('/values')) return response(resource, options);
    const page = params.section === 'overrides' ? overridePage : parameterPage, row = params.section === 'overrides' ? overrideRow : parameterRow;
    return page([row(params.cursor ? '2' : '1')], { limit: params.limit, has_more: !params.cursor, next_cursor: params.cursor ? null : `${params.section}-next` });
  }, { metadata: all });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('children').select(); await run.owner.section('events').select();
  await run.owner.section('parameters').select(); await run.owner.section('overrides').select(); await run.owner.section('overrides').next();
  assert.equal(run.state.overrides.pageNumber, 2); assert.equal(run.state.parameters.pageNumber, 1);
  await run.owner.section('parameters').next(); const start = run.calls.length; await run.owner.refresh();
  assert.deepEqual(run.calls.slice(start).map(call => call.params?.section ?? call.resource.split('/').at(-1)),
    ['17','executables','children','events','parameters','overrides']);
  assert.deepEqual(run.calls.at(-1).params, { ...query, cursor: 'overrides-next' }); assert.equal(peak, 1);
  await run.owner.section('overrides').order({ limit: 8 }); assert.deepEqual(run.calls.at(-1).params, { ...query, limit: 8 });
  assert.equal(run.state.parameters.pageNumber, 2); await run.owner.section('overrides').next(); await run.owner.section('overrides').previous();
  await run.owner.section('overrides').latest(); assert.equal(run.state.overrides.pageNumber, 1);
});

test('invalid policy cursors reset once to redacted metadata and cannot retain values after failed fallback', async t => {
  for (const fail of [false, true]) {
    let changed = false;
    const run = setup(t, async (resource, options) => {
      if (!resource.endsWith('/values')) return response(resource, options);
      if (changed && options.params.cursor) throw new ApiError('http', { status: 400, code: 'invalid_cursor' });
      if (changed && fail) throw new ApiError('http', { status: 503 });
      return overridePage([overrideRow(options.params.cursor ? '2' : '1', changed ? { redacted: true, redaction_reason: 'policy', value: null } : {})],
        { has_more: !changed && !options.params.cursor, next_cursor: !changed && !options.params.cursor ? 'old-policy' : null });
    });
    await run.owner.load(); await run.owner.section('overrides').select(); await run.owner.section('overrides').next();
    changed = true; const start = run.calls.length; await run.owner.refresh();
    assert.equal(run.calls.length - start, 3); assert.equal(run.state.overrides.pageNumber, 1);
    assert.equal(run.state.overrides.page?.data[0].redaction_reason ?? null, fail ? null : 'policy');
    assert.equal(run.state.overrides.stale, false);
    assert.ok(run.states.some(state => state.overrides.notice.includes('Reset to page one')));
    assert.doesNotMatch(JSON.stringify(run.state.overrides.page), /1\.2300/);
  }
});

test('override failures isolate siblings, correlate errors and clear the whole detail only on 404', async t => {
  for (const failure of [new ApiError('http', { status: 503 }), new ApiError('http', { status: 403 }), new ApiError('invalid_response'), new ApiError('http', { status: 404 })]) {
    let failed = false;
    const run = setup(t, async (resource, options) => {
      if (failed && options.params?.section === 'overrides') throw failure; return response(resource, options);
    });
    await run.owner.load(); await run.owner.section('parameters').select(); await run.owner.section('overrides').select(); failed = true; await run.owner.refresh();
    assert.equal(run.state.overrides.page !== null, failure.status === 503);
    assert.equal(run.state.parameters.page !== null, failure.status !== 404); assert.equal(run.state.response === null, failure.status === 404);
    if (failure.status === 503) { failed = false; await run.owner.section('overrides').retry(); assert.equal(run.state.overrides.error, null); }
  }
});

test('event-search replacement preserves queued overrides and closing their request drains remaining siblings', async t => {
  const old = deferred(), value = deferred(), all = overrideMetadata(); all.capabilities.events = true;
  const run = setup(t, (resource, options) => resource.endsWith('/events') && options.params.q === 'old' ? old.promise
    : options.params?.section === 'overrides' ? value.promise : Promise.resolve(response(resource, options)), { metadata: all });
  await run.owner.load(); await run.owner.section('events').select(); const searching = run.owner.section('events').applyEvents({ q: 'old' });
  await run.owner.section('overrides').select(); const replacing = run.owner.section('events').applyEvents({ q: 'new' }); await flush();
  assert.equal(run.calls.at(-1).params.section, 'overrides'); await run.owner.section('parameters').select(); await run.owner.section('children').select();
  await run.owner.section('overrides').select(); await flush();
  value.reject(new ApiError('http', { status: 404 })); old.reject(new ApiError('http', { status: 403 })); await Promise.all([searching,replacing]);
  assert.equal(run.state.overrides.open, false); assert.ok(run.state.parameters.page); assert.ok(run.state.children.page);
  assert.equal(run.state.phase, 'ready');
});

test('override deadline, A-to-B-to-A generations and disposal suppress late values and never start overlapping polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const pending = [], run = setup(t, (resource, options) => {
    if (options.params?.section !== 'overrides') return Promise.resolve(response(resource, options));
    const wait = deferred(); pending.push({ ...wait, signal: options.signal }); return wait.promise;
  }, { timeoutMs: 20, autoRefresh: true, pollIntervalMs: 100 });
  await run.owner.load(); const first = run.owner.section('overrides').select(); await flush();
  const b = run.owner.select('18'); await flush(); const a = run.owner.select('17'); await flush();
  pending[0].reject(new ApiError('http', { status: 404 })); pending[1].resolve(overridePage([overrideRow('2')])); pending[2].resolve(overridePage([overrideRow('3')]));
  await Promise.all([first,b,a]); assert.equal(run.state.overrides.page.data[0].property_id, '3');
  const late = run.owner.refresh(); await flush(); const count = run.calls.length; t.mock.timers.tick(1000); await run.owner.refresh();
  assert.equal(run.calls.length, count); assert.equal(pending[3].signal.aborted, true);
  pending[3].reject(new Error('aborted')); await late; assert.equal(run.state.overrides.error.kind, 'timeout');
  const disposed = run.owner.section('overrides').retry(); await flush(); const published = run.state;
  run.owner.dispose(); pending[4].resolve(overridePage()); await disposed; assert.equal(run.state, published);
  assert.equal(pending[4].signal.aborted, true);
  const reads = run.calls.length;
  await run.owner.section('overrides').select(); await run.owner.refresh();
  assert.equal(run.calls.length, reads);
});

test('override UI shows only property, value and sensitivity with exact path expansion and distinct value states', async t => {
  const path = '<b>path 影狼</b>\\Properties[ConnectionString]\r\n '.repeat(60);
  const rows = [overrideRow('1', { property_path: path, value: '<b>literal</b>\r\n尾 '.repeat(20) }),
    overrideRow('2', { value: null }), overrideRow('3', { value: '' }),
    overrideRow('4', { sensitive: true, redacted: true, redaction_reason: 'sensitive', value: null }),
    overrideRow('5', { redacted: true, redaction_reason: 'policy', value: null }), overrideRow('6', { value: '😀'.repeat(16384), truncated: true })];
  const dom = screen(t, async (resource, options) => options.params?.section === 'overrides' ? overridePage(rows) : response(resource, options));
  await flush(); assert.equal(dom.get('overrides-panel').hidden, true); click(dom, 'overrides-toggle'); await flush();
  const first = dom.overrideBody.children[0]; assert.equal(first.children.length, 3);
  assert.equal(first.children[0].children[0].textContent, [...path].slice(0,160).join('') + '…');
  assert.equal(first.children[0].children[1].children[1].textContent, path);
  assert.equal(first.children[1].children[1].children[1].textContent, rows[0].value);
  for (const value of ['NULL', '(empty)', 'Redacted (sensitive)', 'Redacted (policy)', 'First 16,384 characters.']) assert.ok(dom.overrideBody.textContent.includes(value));
  assert.equal(dom.get('overrides-policy').hidden, true);
  for (const index of [1,2,3,4]) assert.equal(dom.overrideBody.children[index].children[1].children[1].hidden, true);
});

test('override previews and full values use state hooks for raw text and all marker states', async t => {
  const rows = [overrideRow('1', { value: 'Redacted (policy)' }), overrideRow('2', { value: 'NULL' }),
    overrideRow('3', { value: '(empty)' }), overrideRow('4', { value: null }), overrideRow('5', { value: '' }),
    overrideRow('6', { value: null, sensitive: true, redacted: true, redaction_reason: 'sensitive' }),
    overrideRow('7', { value: null, redacted: true, redaction_reason: 'policy' })];
  const dom = screen(t, async (resource, options) => options.params?.section === 'overrides'
    ? overridePage(rows) : response(resource, options));
  await flush(); click(dom, 'overrides-toggle'); await flush();
  // What is on view, and the words for a screen reader.
  const shown = [['Redacted (policy)', ''], ['NULL', ''], ['(empty)', ''], ['NULL', ' database null'], ['(empty)', ' text of no characters'],
    ['Redacted (sensitive)', ''], ['Redacted (policy)', '']];
  rows.forEach((item, index) => {
    const row = dom.overrideBody.children[index], cell = row.children[1], kind = index < 3 ? 'raw' : 'marker';
    assert.equal(row.dataset.propertyId, item.property_id); assert.equal(row.dataset.scope, undefined);
    assert.equal(cell.children[0].dataset.valueKind, kind);
    assert.equal(cell.children[1].children[1].dataset.valueKind, kind);
    assert.equal(cell.children[1].children[1].textContent, kind === 'raw' ? item.value : '');
    assert.equal(cell.children[1].firstChild.textContent, `View value of ID ${item.property_id}`);
    assert.equal(row.children[0].children[1].firstChild.textContent, `View path of ID ${item.property_id}`);
    const told = cell.children[0].children[1];
    assert.deepEqual(cell.children[0].children.map(node => node.textContent), shown[index]);
    assert.deepEqual([told.className, Boolean(told.hidden), told.getAttribute('aria-hidden')], ['visually-hidden', false, null]);
  });
});

test('policy-hidden values keep paths available while redaction clears old expanded text without losing path focus or scroll', async t => {
  let redacted = false;
  const dom = screen(t, async (resource, options) => options.params?.section === 'overrides' ? overridePage([overrideRow('1', redacted
    ? { redacted: true, redaction_reason: 'policy', value: null } : { value: 'private-override-canary '.repeat(20) })]) : response(resource, options));
  await flush(); click(dom, 'overrides-toggle'); await flush(); const row = dom.overrideBody.children[0], path = row.children[0].children[1], value = row.children[1].children[1];
  path.open = value.open = true; dom.get('overrides-scroll').scrollLeft = 120; dom.get('overrides-scroll').scrollTop = 75;
  redacted = true; click(dom, 'detail-refresh'); value.children[0].focus(); await flush();
  assert.equal(dom.overrideBody.children[0], row); assert.equal(path.open, true); assert.equal(value.open, false);
  assert.doesNotMatch(row.textContent, /private-override-canary/); assert.equal(value.children[1].textContent, '');
  assert.equal(row.children[1].children[0].dataset.valueKind, 'marker');
  assert.equal(value.children[1].dataset.valueKind, 'marker');
  assert.equal(dom.document.activeElement, dom.get('overrides-scroll')); assert.equal(dom.get('overrides-scroll').scrollLeft, 120);
  path.children[0].focus(); click(dom, 'detail-refresh'); await flush(); assert.equal(dom.document.activeElement, path.children[0]);
});

test('a direct Overrides link follows current values and override display policies', async t => {
  const hash = '#overrides';
  const blocked = screen(t, undefined, { hash, metadata: overrideMetadata(false) }); await flush();
  assert.deepEqual(blocked.calls.map(call => call.resource), ['executions/17', 'executions/17/executables']);
  assert.equal(blocked.get('overrides-toggle').disabled, true);
  const redacted = overridePage([overrideRow('1', { redacted: true, redaction_reason: 'policy', value: null })]);
  const policy = screen(t, async (resource, options) => options.params?.section === 'overrides' ? redacted : response(resource, options),
    { hash, metadata: overrideMetadata(true, false) });
  await flush(); assert.equal(policy.get('overrides-policy').hidden, false); assert.equal(policy.get('overrides-toggle').disabled, false);
  const row = policy.overrideBody.firstChild;
  assert.match(row.textContent, /Redacted \(policy\)/);
  assert.equal(row.children[0].children[1].hidden, false);
  assert.equal(row.children[1].children[1].hidden, true);
  const enabled = screen(t, undefined, { hash }); await flush();
  assert.equal(enabled.get('overrides-policy').hidden, true); assert.ok(enabled.overrideBody.textContent.includes('1.2300'));
});

test('policy violations clear previous override DOM text and invalid sizes/busy controls cannot change the applied page', async t => {
  let mode = 'valid'; const wait = deferred();
  const dom = screen(t, (resource, options) => {
    if (options.params?.section !== 'overrides') return Promise.resolve(response(resource, options));
    return mode === 'slow' ? wait.promise : Promise.resolve(overridePage([overrideRow('1', mode === 'invalid' ? { sensitive: true, value: 'forbidden-override-canary' } : {})]));
  });
  await flush(); click(dom, 'overrides-toggle'); await flush(); dom.get('overrides-limit').value = '201'; dom.get('overrides-limit').dispatchEvent(new Event('change'));
  assert.match(dom.get('overrides-notice').textContent, /between 1 and 200/);
  mode = 'slow'; click(dom, 'detail-refresh'); await flush(); const count = dom.calls.length; click(dom, 'detail-refresh');
  dom.get('overrides-limit').value = '8'; dom.get('overrides-limit').dispatchEvent(new Event('change')); assert.equal(dom.get('overrides-limit').value, '50');
  assert.equal(dom.calls.length, count); dom.get('legacy-detail-link').focus(); wait.resolve(overridePage()); await flush(); assert.equal(dom.document.activeElement, dom.get('legacy-detail-link'));
  mode = 'invalid'; click(dom, 'detail-refresh'); await flush(); assert.doesNotMatch(dom.overrideBody.textContent, /1\.2300|forbidden-override-canary/);
  assert.equal(dom.field('package').textContent, 'Main.dtsx'); dom.mounted.dispose(); const closed = dom.calls.length;
  click(dom, 'overrides-toggle'); assert.equal(dom.calls.length, closed); assert.equal(dom.overrideBody.textContent, '');
});

test('Overrides start in Property order and the header toggles its direction', async t => {
  const dom = screen(t, async (resource, options) => options.params?.section === 'overrides'
    ? overridePage([overrideRow('1')], { sort: options.params.sort, direction: options.params.direction }) : response(resource, options));
  await flush(); click(dom, 'overrides-toggle'); await flush();
  const header = dom.get('overrides-header-property_path');
  const sorted = () => header.parentElement.getAttribute('aria-sort');
  assert.deepEqual(dom.calls.at(-1).params, query); assert.equal(sorted(), 'ascending');
  for (const [direction, expected] of [['desc', 'descending'], ['asc', 'ascending'], ['desc', 'descending']]) {
    header.focus(); click(dom, 'overrides-header-property_path'); await flush();
    assert.deepEqual(dom.calls.at(-1).params, { ...query, direction });
    assert.equal(sorted(), expected);
    assert.equal(dom.get('overrides-status').textContent, 'Page 1 · 1 override');
    assert.equal(dom.document.activeElement, header);
  }
});

test('Overrides markup names the Property header button, with no Sort select or fixed-order tip', () => {
  const template = readFileSync(new URL('../../dashboard/templates/app/execution.html', import.meta.url), 'utf8');
  const panel = template.slice(template.indexOf('data-overrides-panel'), template.indexOf('data-detail-tab-panel="history"'));
  assert.doesNotMatch(panel, />Sort<|data-overrides-sort/);
  assert.match(panel, /<th scope="col"><button type="button" data-overrides-header-property_path>Property<\/button> \/ ID<\/th>/);
  assert.doesNotMatch(panel, /Fixed order|aria-sort/);
});

test('a new order from page two starts page one, continues in that order, and an expired path cursor resets once keeping it', async t => {
  let expire = false;
  const run = setup(t, async (resource, options) => {
    if (!resource.endsWith('/values')) return response(resource, options);
    const { sort, direction, cursor } = options.params;
    if (expire && cursor) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
    // Paths that do not follow the IDs, sorted in the requested direction: path asc 3, 1, 2 and desc 2, 1, 3.
    const paths = { 1: 'pB', 2: 'pC', 3: 'pA' }, key = id => sort === 'property_path' ? paths[id] : Number(id);
    const ids = ['1', '2', '3'].sort((a, b) => (key(a) < key(b) ? -1 : 1) * (direction === 'desc' ? -1 : 1));
    const start = cursor ? Number(cursor.split(':').at(-1)) : 0, end = start + options.params.limit;
    return overridePage(ids.slice(start, end).map(id => overrideRow(id, { property_path: paths[id] })),
      { sort, direction, limit: options.params.limit, has_more: end < ids.length,
        next_cursor: end < ids.length ? `${sort}:${direction}:${end}` : null });
  });
  const section = () => run.owner.section('overrides');
  await run.owner.load(); await section().select();
  assert.equal(run.state.overrides.error, null);
  assert.deepEqual(run.state.overrides.page.data.map(row => row.property_id), ['3', '1', '2']);
  assert.equal(run.state.overrides.page.meta.has_more, false); assert.equal(run.state.overrides.hasNext, false);
  await section().order({ limit: 1 }); assert.equal(run.state.overrides.page.meta.limit, 1); await section().next();
  assert.equal(run.state.overrides.pageNumber, 2); assert.equal(run.state.overrides.page.data[0].property_id, '1');
  await section().order({ sort: 'property_path', direction: 'desc' });
  assert.deepEqual(run.calls.at(-1).params, { ...query, limit: 1, sort: 'property_path', direction: 'desc' });
  assert.equal(run.state.overrides.pageNumber, 1); assert.equal(run.state.overrides.page.data[0].property_id, '2');
  await section().next();
  assert.deepEqual(run.calls.at(-1).params, { ...query, limit: 1, sort: 'property_path', direction: 'desc', cursor: 'property_path:desc:1' });
  assert.equal(run.state.overrides.pageNumber, 2); assert.equal(run.state.overrides.page.data[0].property_id, '1');
  expire = true; const start = run.calls.length; await run.owner.refresh();
  const reads = run.calls.slice(start).filter(call => call.resource.endsWith('/values')).map(call => call.params);
  assert.deepEqual(reads, [{ ...query, limit: 1, sort: 'property_path', direction: 'desc', cursor: 'property_path:desc:1' },
    { ...query, limit: 1, sort: 'property_path', direction: 'desc' }]);
  assert.equal(run.state.overrides.pageNumber, 1); assert.equal(run.state.overrides.page.data[0].property_id, '2');
  assert.match(run.state.overrides.notice, /override page link expired or is no longer valid\. Reset to page one\./);
  assert.deepEqual(run.state.overrides.query, { ...query, limit: 1, sort: 'property_path', direction: 'desc' });
});
