import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApiError, createApi } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createDisplay } from '../src/display.js';
import { overrideQuery, parameterQuery, readParameterPage } from '../src/values.js';
import { mountParameters, parameterTypeFamily } from '../src/render-values.js';
import { mountDetail } from '../src/render-detail.js';
import { deferred, jsonResponse } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { eventMetadata, eventPage } from './event-fixture.js';
import { parameterMetadata, parameterPage, parameterRow } from './parameter-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const metadata = parameterMetadata(), query = { section: 'parameters', limit: 50, sort: 'object_type', direction: 'asc' };
const display = createDisplay({ timeZone: metadata.display_timezone });
const response = resource => resource.endsWith('/values') ? parameterPage() : resource.endsWith('/events') ? eventPage()
  : resource.endsWith('/children') ? childPage() : resource.endsWith('/executables') ? executablePage() : detailResponse(resource.split('/')[1]);
function setup(t, get = async resource => response(resource), options = {}) {
  const calls = [], states = [];
  const owner = createDetailLoader({ executionId: '17', metadata, autoRefresh: false, monotonicNow: () => Date.now(), ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } }, publish: state => states.push(state) });
  t.after(() => owner.dispose()); return { owner, calls, get state() { return states.at(-1); } };
}
function screen(t, get, { hash = '', ...options } = {}) {
  const dom = detailDOM(), calls = [];
  dom.window.location.hash = hash;
  const mounted = mountDetail(dom.root, { executionId: '17', metadata, appBase: '/ops/app/', ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } } });
  t.after(() => mounted.dispose()); return { ...dom, mounted, calls };
}

test('parameter queries validate their section, order, bounded size and optional scope', () => {
  assert.deepEqual(parameterQuery({ ...query, section: undefined, limit: 8 }, metadata), { ...query, limit: 8 });
  for (const sort of ['object_type', 'name', 'sql_type']) {
    for (const direction of ['asc', 'desc']) {
      assert.deepEqual(parameterQuery({ ...query, sort, direction }, metadata), { ...query, sort, direction });
    }
  }
  for (const changes of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }, { section: 'overrides' }, { sort: undefined },
    { direction: undefined }, { sort: 'execution_parameter_id' }, { sort: 'Name' }, { direction: 'up' }, { direction: 'DESC' }]) {
    assert.throws(() => parameterQuery({ ...query, ...changes }, metadata));
  }
  for (const changes of [{ sort: 'property_id' }, { direction: 'asc' }]) {
    assert.throws(() => overrideQuery({ limit: 50, ...changes }, metadata));
  }
  for (const scope of ['project', 'package', 'system']) {
    assert.deepEqual(parameterQuery({ ...query, scope }, metadata), { ...query, scope });
    assert.throws(() => overrideQuery({ limit: 50, scope }, metadata));
  }
  for (const scope of ['', 'all', 'Project', 'unknown', '20', null]) {
    assert.throws(() => parameterQuery({ ...query, scope }, metadata));
  }
});

test('parameter requests send scope only for a filtered page and keep opaque cursors encoded', async () => {
  const urls = [], api = createApi('/api/v1/', { origin: 'https://example.test', fetchImpl: async url => {
    urls.push(url);
    return jsonResponse(parameterPage());
  } });
  for (const scope of [undefined, 'package']) {
    await api.get('executions/17/values', { params: { ...parameterQuery({ ...query, scope }, metadata), cursor: '+/%' } });
  }
  assert.deepEqual(urls.map(url => url.pathname + url.search), [
    '/api/v1/executions/17/values?section=parameters&limit=50&sort=object_type&direction=asc&cursor=%2B%2F%25',
    '/api/v1/executions/17/values?section=parameters&limit=50&sort=object_type&direction=asc&scope=package&cursor=%2B%2F%25',
  ]);
});

test('a scoped response rejects rows from another or unknown scope', () => {
  const packagePage = parameterPage();
  assert.equal(readParameterPage(packagePage, '17', { ...query, scope: 'package' }, metadata, display), packagePage);
  assert.throws(() => readParameterPage(packagePage, '17', { ...query, scope: 'project' }, metadata, display), ApiError);
  const unknown = parameterPage([parameterRow('1', { object_type: { code: 32767, name: 'unknown' } })]);
  assert.equal(readParameterPage(unknown, '17', query, metadata, display), unknown);
  assert.throws(() => readParameterPage(unknown, '17', { ...query, scope: 'system' }, metadata, display), ApiError);
});

test('Parameters renders the scope presets before the table with All initially pressed', () => {
  const template = readFileSync(new URL('../../dashboard/templates/app/execution.html', import.meta.url), 'utf8');
  const group = template.match(/<div[^>]+role="group" aria-label="Parameter scope">([\s\S]*?)<div class="toolbar-meta">/);
  assert.ok(group);
  assert.ok(group.index < template.indexOf('data-parameters-table'));
  assert.deepEqual([...group[1].matchAll(/data-parameters-scope-(\w+) aria-pressed="(true|false)">([^<]+)/g)]
    .map(match => match.slice(1)), [['all', 'true', 'All'], ['project', 'false', 'Project'],
    ['package', 'false', 'Package'], ['system', 'false', 'System']]);
});

const click = node => node.dispatchEvent(new Event('click'));
const scopeButton = (dom, scope) => dom.get(`parameters-scope-${scope}`);

test('Parameter, Scope and Type headers sort by name, scope or type, toggle direction, and survive a scope preset', async t => {
  const codes = { project: 20, package: 30, system: 50 };
  const dom = screen(t, async (resource, { params }) => resource.endsWith('/values')
    ? parameterPage([parameterRow('1', { object_type: { code: codes[params.scope ?? 'package'], name: params.scope ?? 'package' } })],
      params) : response(resource));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const name = dom.get('parameters-header-name'), scope = dom.get('parameters-header-object_type'), type = dom.get('parameters-header-sql_type');
  const sorted = () => [name, scope, type].map(header => header.parentElement.getAttribute('aria-sort'));
  assert.deepEqual(dom.calls.at(-1).params, query);
  assert.deepEqual(sorted(), [null, 'ascending', null]);
  for (const [header, sort, direction, expected] of [[name, 'name', 'asc', ['ascending', null, null]],
    [name, 'name', 'desc', ['descending', null, null]], [type, 'sql_type', 'asc', [null, null, 'ascending']],
    [type, 'sql_type', 'desc', [null, null, 'descending']], [scope, 'object_type', 'asc', [null, 'ascending', null]],
    [scope, 'object_type', 'desc', [null, 'descending', null]], [name, 'name', 'asc', ['ascending', null, null]]]) {
    header.focus(); click(header); await flush();
    assert.deepEqual(dom.calls.at(-1).params, { ...query, sort, direction });
    assert.deepEqual(sorted(), expected);
    assert.equal(dom.get('parameters-status').textContent, 'Page 1 · 1 parameter');
    assert.equal(dom.document.activeElement, header);
  }
  click(name); await flush();
  click(scopeButton(dom, 'system')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sort: 'name', direction: 'desc', scope: 'system' });
  assert.equal(dom.get('parameters-status').textContent, 'Page 1 · 1 parameter');
  assert.equal(dom.parameterBody.children[0].dataset.scope, 'system');
  click(scopeButton(dom, 'all')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sort: 'name', direction: 'desc' });
  assert.deepEqual(sorted(), ['descending', null, null]);
  assert.equal(dom.get('parameters-status').textContent, 'Page 1 · 1 parameter');
  assert.equal(dom.parameterBody.children[0].dataset.scope, 'package');
});

test('the reader checks scope order in either direction and leaves name order to the catalog collation', () => {
  const rows = specs => specs.map(([id, code, name = `p${id}`]) => parameterRow(id, { name,
    object_type: { code, name: { 20: 'project', 30: 'package', 50: 'system' }[code] } }));
  const read = (specs, sort, direction, meta = {}) => readParameterPage(parameterPage(rows(specs), { sort, direction, ...meta }), '17',
    { ...query, sort, direction }, metadata, display);
  const ascending = [['1', 20], ['4', 20], ['2', 30], ['3', 50]], descending = [['3', 50], ['2', 30], ['4', 20], ['1', 20]];
  assert.doesNotThrow(() => read(ascending, 'object_type', 'asc'));
  assert.doesNotThrow(() => read(descending, 'object_type', 'desc'));
  for (const [specs, direction] of [[descending, 'asc'], [ascending, 'desc'], [[['4', 20], ['1', 20]], 'asc'],
    [[['1', 20], ['4', 20]], 'desc']]) {
    assert.throws(() => read(specs, 'object_type', direction), ApiError);
  }
  // Names compare under the catalog's collation (case, accents, trailing spaces), so differing names may come in any
  // sequence; identical neighbours tie under every collation and must follow the ID direction.
  for (const direction of ['asc', 'desc']) {
    assert.doesNotThrow(() => read([['2', 30, 'b'], ['1', 20, 'B '], ['3', 50, 'a']], 'name', direction));
    assert.throws(() => read([['2', 30, 'b'], ['2', 20, 'c']], 'name', direction), ApiError);
  }
  assert.doesNotThrow(() => read([['1', 20, 'same'], ['3', 30, 'same'], ['2', 50, 'other']], 'name', 'asc'));
  assert.doesNotThrow(() => read([['3', 30, 'same'], ['1', 20, 'same'], ['2', 50, 'other']], 'name', 'desc'));
  assert.throws(() => read([['3', 30, 'same'], ['1', 20, 'same']], 'name', 'asc'), ApiError);
  assert.throws(() => read([['1', 20, 'same'], ['3', 30, 'same']], 'name', 'desc'), ApiError);
  assert.doesNotThrow(() => read([['3', 30, 'same'], ['1', 20, 'Same']], 'name', 'asc'));
  // Identical names separated by a collation-equal one still go by ID.
  assert.throws(() => read([['3', 30, 'Alpha'], ['2', 20, 'alpha'], ['1', 50, 'Alpha']], 'name', 'asc'), ApiError);
  assert.throws(() => read([['1', 30, 'Alpha'], ['2', 20, 'alpha'], ['3', 50, 'Alpha']], 'name', 'desc'), ApiError);
  assert.doesNotThrow(() => read([['1', 30, 'Alpha'], ['2', 20, 'alpha'], ['3', 50, 'Alpha']], 'name', 'asc'));
  assert.doesNotThrow(() => read([['3', 30, 'Alpha'], ['2', 20, 'alpha'], ['1', 50, 'Alpha']], 'name', 'desc'));
  // Data types the same way, whatever the names say.
  const typed = (specs, direction) => readParameterPage(parameterPage(specs.map(([id, sql_type, name = 'same']) => parameterRow(id, { sql_type, name })),
    { sort: 'sql_type', direction }), '17', { ...query, sort: 'sql_type', direction }, metadata, display);
  assert.doesNotThrow(() => typed([['4', 'Boolean'], ['2', 'String'], ['3', 'string'], ['5', 'String']], 'asc'));
  assert.doesNotThrow(() => typed([['5', 'String'], ['3', 'string'], ['2', 'String'], ['4', 'Boolean']], 'desc'));
  assert.throws(() => typed([['5', 'String', 'a'], ['2', 'String', 'b']], 'asc'), ApiError);
  assert.throws(() => typed([['2', 'String', 'a'], ['5', 'String', 'b']], 'desc'), ApiError);
  for (const meta of [{ sort: 'object_type' }, { direction: 'desc' }]) {
    assert.throws(() => read(ascending, 'name', 'asc', meta), ApiError);
  }
});

test('selecting a parameter scope resets the page, updates the presets, and uses its own empty message', async t => {
  const dom = screen(t, async (resource, { params }) => resource.endsWith('/values') ? parameterPage(params.scope ? [] : [parameterRow()],
    { has_more: !params.scope && !params.cursor, next_cursor: params.scope || params.cursor ? null : 'all-next' }) : response(resource));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  assert.equal(scopeButton(dom, 'all').getAttribute('aria-pressed'), 'true');
  click(dom.get('parameters-next')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, cursor: 'all-next' });
  for (const scope of ['project', 'package', 'system']) {
    const button = scopeButton(dom, scope);
    button.focus(); click(button); await flush();
    assert.deepEqual(dom.calls.at(-1).params, { ...query, scope });
    assert.equal(dom.get('parameters-previous').getAttribute('aria-disabled'), 'true');
    assert.equal(dom.get('parameters-status').textContent, 'Page 1 · 0 parameters');
    assert.equal(dom.parameterBody.textContent, `No ${scope} parameters.`);
    assert.equal(dom.document.activeElement, button);
    for (const preset of ['all', 'project', 'package', 'system']) {
      assert.equal(scopeButton(dom, preset).getAttribute('aria-pressed'), String(preset === scope));
    }
    const count = dom.calls.length;
    click(button); await flush();
    assert.equal(dom.calls.length, count);
  }
  click(scopeButton(dom, 'all')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, query);
  assert.equal(dom.window.location.hash, '#parameters');
  assert.equal(dom.window.location.search, '');
});

test('Parameters keeps its scope and cursor across tab switches within a document', async t => {
  const get = async (resource, { params }) => resource.endsWith('/values')
    ? parameterPage([parameterRow(params.cursor ? '2' : '1')], { has_more: !params.cursor, next_cursor: params.cursor ? null : 'next' })
    : response(resource);
  const dom = screen(t, get);
  await flush(); click(dom.get('parameters-toggle')); await flush();
  click(scopeButton(dom, 'package')); await flush(); click(dom.get('parameters-next')); await flush();
  click(dom.get('executables-toggle')); await flush(); click(dom.get('parameters-toggle')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, scope: 'package', cursor: 'next' });
  assert.equal(dom.parameterBody.firstChild.dataset.parameterId, '2');
  assert.equal(scopeButton(dom, 'package').getAttribute('aria-pressed'), 'true');
  const { hash, search } = dom.window.location;
  assert.equal(hash, '#parameters');
  assert.equal(search, '');
  dom.mounted.dispose();
  const fresh = screen(t, get, { hash }); await flush();
  assert.deepEqual(fresh.calls.at(-1).params, query);
  assert.equal(fresh.parameterBody.firstChild.dataset.parameterId, '1');
  assert.equal(scopeButton(fresh, 'all').getAttribute('aria-pressed'), 'true');
});

test('selecting All during an in-flight scoped request aborts it and ignores a late response', async t => {
  const slow = deferred();
  const dom = screen(t, async (resource, { params }) => resource.endsWith('/values')
    ? params.scope ? slow.promise : parameterPage() : response(resource));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  click(scopeButton(dom, 'package')); await flush();
  const pending = dom.calls.at(-1);
  assert.equal(dom.parameterBody.textContent, 'Loading parameters…');
  click(scopeButton(dom, 'all')); await flush();
  assert.equal(pending.signal.aborted, true);
  assert.deepEqual(dom.calls.at(-1).params, query);
  slow.resolve(parameterPage([parameterRow('2', { value: 'late-scope-canary' })])); await flush();
  assert.doesNotMatch(dom.parameterBody.textContent, /late-scope-canary/);
  assert.equal(dom.parameterBody.firstChild.dataset.parameterId, '1');
});

test('parameter DTO keeps BIGINT order, exact names/types/value strings, NULL, empty and both redaction reasons', () => {
  const rows = [parameterRow('9007199254740993', { value: null }), parameterRow('9007199254740994', { value: '', sql_type: '' }),
    parameterRow('9007199254740995', { value: null, sensitive: true, redacted: true, redaction_reason: 'sensitive' }),
    parameterRow('9007199254740996', { value: null, redacted: true, redaction_reason: 'policy' }),
    parameterRow('9223372036854775807', { value: '😀'.repeat(16384), truncated: true, sql_type: 'Unknown future type', object_type: { code: 32767, name: 'unknown' } })];
  const page = parameterPage(rows);
  assert.equal(readParameterPage(page, '17', query, metadata, display), page);
  assert.equal(page.data[4].value.length, 32768);
  for (const value of ['0', '1.2300', '0xFF00', '2026-10-24T01:02:03.1234567', '<b>literal</b>\r\n尾 ']) {
    assert.equal(readParameterPage(parameterPage([parameterRow('1', { value })]), '17', query, metadata, display).data[0].value, value);
  }
});

test('malformed flags, identities, section/order/fence and leaked redacted text fail closed before conversion', () => {
  let converted = false;
  const unsafe = { toString() { converted = true; throw new Error('must not stringify'); } };
  const mutations = [p => { p.meta.section = 'overrides'; }, p => { p.meta.sort = 'name'; }, p => { p.meta.direction = 'desc'; },
    p => { p.data[0].execution_parameter_id = null; }, p => { p.data[0].execution_parameter_id = '0'; },
    p => { p.data[0].execution_parameter_id = '3'; p.meta.upper_id = '2'; }, p => { p.data.push(p.data[0]); },
    p => { p.data[0].name = ''; }, p => { p.data[0].name = 'x\0y'; }, p => { p.data[0].name = '😀'.repeat(65); },
    p => { p.data[0].sql_type = null; }, p => { p.data[0].object_type = { code: 30, name: 'project' }; },
    p => { p.data[0].value_set = 1; }, p => { p.data[0].required = null; }, p => { p.data[0].runtime_override = 'false'; },
    p => { p.data[0].value = {}; }, p => { p.data[0].value = '\ud800'; }, p => { p.data[0].truncated = true; },
    p => { Object.assign(p.data[0], { sensitive: true, redacted: true, redaction_reason: 'policy', value: null }); },
    p => { Object.assign(p.data[0], { redacted: true, redaction_reason: 'policy', value: unsafe }); },
    p => { Object.assign(p.data[0], { sensitive: true, value: unsafe }); }];
  for (const mutate of mutations) {
    const page = parameterPage(); mutate(page);
    assert.throws(() => readParameterPage(page, '17', query, metadata, display), error => error.kind === 'invalid_response');
  }
  assert.equal(converted, false);
  assert.throws(() => readParameterPage(parameterPage([parameterRow('2'), parameterRow('1')]), '17', query, metadata, display));
});

test('parameters keep server scope/ID order when BIGINT IDs fall across a scope boundary and reject duplicate IDs', () => {
  const scopes = [[-32768, 'unknown'], [20, 'project'], [30, 'package'], [50, 'system'], [32767, 'unknown']];
  const rows = scopes.map(([code, name], index) => parameterRow(String(9007199254740997n - BigInt(index)), {
    object_type: { code, name }
  }));
  const page = parameterPage(rows);
  assert.equal(readParameterPage(page, '17', query, metadata, display), page);
  for (const invalid of [
    [rows[2], rows[1]], [rows[1], { ...rows[2], execution_parameter_id: rows[1].execution_parameter_id }],
    [rows[1], { ...rows[1], execution_parameter_id: '1' }],
    [parameterRow('1', { object_type: { code: -32769, name: 'unknown' } })],
    [parameterRow('1', { object_type: { code: 32768, name: 'unknown' } })]
  ]) assert.throws(() => readParameterPage(parameterPage(invalid), '17', query, metadata, display),
    error => error.kind === 'invalid_response');
  const oldMeta = parameterPage(); oldMeta.meta.sort = 'execution_parameter_id';
  assert.throws(() => readParameterPage(oldMeta, '17', query, metadata, display), error => error.kind === 'invalid_response');
});

test('disabled Parameters blocks programmatic reads while base detail can refresh', async t => {
  const run = setup(t, undefined, { metadata: parameterMetadata(false) });
  await run.owner.load(); await run.owner.section('parameters').select(); await run.owner.section('parameters').retry(); await run.owner.section('parameters').latest();
  await run.owner.section('parameters').order({ limit: 8 }); await run.owner.refresh();
  assert.equal(run.calls.length, 2); assert.equal(run.state.parameters.open, false); assert.equal(run.state.parameters.page, null);
});

test('parameters page independently and share a five-read serial refresh with exact API query parameters', async t => {
  const allMetadata = eventMetadata(); allMetadata.capabilities.values = true;
  const run = setup(t, async (resource, { params }) => resource.endsWith('/values') ? parameterPage([parameterRow(params.cursor ? '2' : '1')],
    { limit: params.limit, has_more: !params.cursor, next_cursor: params.cursor ? null : 'parameter-next' }) : response(resource), { metadata: allMetadata });
  await run.owner.load(); assert.equal(run.calls.length, 1);
  await run.owner.section('executables').select(); await run.owner.section('children').select(); await run.owner.section('events').select(); await run.owner.section('parameters').select();
  await run.owner.section('parameters').next(); assert.equal(run.state.parameters.pageNumber, 2); assert.equal(run.state.events.pageNumber, 1);
  const start = run.calls.length; await run.owner.refresh();
  assert.deepEqual(run.calls.slice(start).map(call => call.resource), ['executions/17','executions/17/executables','executions/17/children','executions/17/events','executions/17/values']);
  assert.deepEqual(run.calls.at(-1).params, { ...query, cursor: 'parameter-next' });
  await run.owner.section('parameters').order({ limit: 8 }); assert.deepEqual(run.calls.at(-1).params, { ...query, limit: 8 });
  assert.equal(run.state.parameters.pageNumber, 1); await run.owner.section('parameters').next(); await run.owner.section('parameters').previous();
  assert.equal(run.state.parameters.pageNumber, 1); await run.owner.section('parameters').latest(); assert.equal(run.state.parameters.pageNumber, 1);
});

test('queued parameters survive event-search cancellation and closing in-flight values preserves queued sibling work', async t => {
  const old = deferred(), value = deferred(), allMetadata = eventMetadata(); allMetadata.capabilities.values = true;
  const run = setup(t, (resource, { params }) => resource.endsWith('/events') && params.q === 'old' ? old.promise
    : resource.endsWith('/values') ? value.promise : Promise.resolve(response(resource)), { metadata: allMetadata });
  await run.owner.load(); await run.owner.section('events').select(); const searching = run.owner.section('events').applyEvents({ q: 'old' });
  await run.owner.section('parameters').select(); const replacing = run.owner.section('events').applyEvents({ q: 'new' }); await flush();
  assert.equal(run.calls.at(-1).resource, 'executions/17/values');
  await run.owner.section('children').select(); await run.owner.section('parameters').select(); await flush();
  assert.equal(run.calls.at(-1).resource, 'executions/17/children');
  value.reject(new ApiError('http', { status: 404 })); old.reject(new ApiError('http', { status: 403 })); await Promise.all([searching, replacing]);
  assert.equal(run.state.phase, 'ready'); assert.equal(run.state.parameters.open, false); assert.ok(run.state.children.page);
});

test('parameter transient failures retain only their current page; denial/malformed clear it and 404 clears execution', async t => {
  for (const failure of [new ApiError('http', { status: 503 }), new ApiError('http', { status: 403 }), new ApiError('invalid_response'), new ApiError('http', { status: 404 })]) {
    let failed = false;
    const run = setup(t, async resource => { if (failed && resource.endsWith('/values')) throw failure; return response(resource); });
    await run.owner.load(); await run.owner.section('parameters').select(); failed = true; await run.owner.refresh();
    assert.equal(run.state.parameters.page !== null, failure.status === 503);
    assert.equal(run.state.response === null, failure.status === 404);
    if (failure.status === 503) { failed = false; await run.owner.section('parameters').retry(); assert.equal(run.state.parameters.error, null); }
  }
});

test('a cursor invalidated by policy on refresh resets once and a failed fallback clears old values', async t => {
  let invalidated = false;
  const run = setup(t, async (resource, { params }) => {
    if (!resource.endsWith('/values')) return response(resource);
    if (invalidated) {
      if (params.cursor) throw new ApiError('http', { status: 400, code: 'invalid_cursor' });
      throw new ApiError('http', { status: 503 });
    }
    return params.cursor ? parameterPage([parameterRow('2')])
      : parameterPage([parameterRow('1')], { has_more: true, next_cursor: 'old-policy' });
  });
  await run.owner.load(); await run.owner.section('parameters').select(); await run.owner.section('parameters').next();
  assert.equal(run.state.parameters.pageNumber, 2); assert.ok(run.state.parameters.page);
  invalidated = true;
  const start = run.calls.length;
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(start).map(call => call.params), [undefined, { ...query, cursor: 'old-policy' }, query]);
  assert.equal(run.state.parameters.pageNumber, 1);
  assert.equal(run.state.parameters.page, null); assert.equal(run.state.parameters.error.status, 503);
});

test('an old parameter order cursor resets once and successfully loads the first scope-ordered page', async t => {
  let upgraded = false;
  const run = setup(t, async (resource, { params }) => {
    if (!resource.endsWith('/values')) return response(resource);
    if (!upgraded) return parameterPage([parameterRow('1')], { has_more: true, next_cursor: 'old-id-order' });
    if (params.cursor) throw new ApiError('http', { status: 400, code: 'invalid_cursor' });
    return parameterPage([parameterRow('9', { object_type: { code: 20, name: 'project' } }), parameterRow('1')]);
  });
  await run.owner.load(); await run.owner.section('parameters').select();
  upgraded = true;
  await run.owner.section('parameters').next();
  assert.deepEqual(run.calls.slice(2).map(call => call.params), [{ ...query, cursor: 'old-id-order' }, query]);
  assert.equal(run.state.parameters.pageNumber, 1); assert.equal(run.state.parameters.error, null);
  assert.deepEqual(run.state.parameters.page.data.map(row => row.execution_parameter_id), ['9', '1']);
});

test('parameter deadlines, A to B to A generations and disposal reject late reads without leaking values', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const pending = [], run = setup(t, (resource, options) => {
    if (!resource.endsWith('/values')) return Promise.resolve(response(resource));
    const wait = deferred(); pending.push({ ...wait, signal: options.signal }); return wait.promise;
  }, { timeoutMs: 20 });
  await run.owner.load(); const first = run.owner.section('parameters').select(); await flush();
  const b = run.owner.select('18'); await flush(); const a = run.owner.select('17'); await flush();
  pending[0].reject(new ApiError('http', { status: 404 })); pending[1].resolve(parameterPage([parameterRow('2')]));
  pending[2].resolve(parameterPage([parameterRow('3')])); await Promise.all([first,b,a]);
  assert.equal(run.state.executionId, '17'); assert.equal(run.state.parameters.page.data[0].execution_parameter_id, '3');
  const late = run.owner.refresh(); await flush(); t.mock.timers.tick(20); assert.equal(pending[3].signal.aborted, true);
  pending[3].reject(new Error('aborted')); await late; assert.equal(run.state.parameters.error.kind, 'timeout');
  const disposed = run.owner.section('parameters').retry(); await flush(); const lastPublished = run.state;
  run.owner.dispose(); pending[4].resolve(parameterPage()); await disposed;
  assert.equal(pending[4].signal.aborted, true);
  assert.equal(run.state, lastPublished);
  const reads = run.calls.length;
  await run.owner.section('parameters').select(); await run.owner.refresh();
  assert.equal(run.calls.length, reads);
});

test('the completion-based scheduler coalesces refresh and visibility recovery behind pending parameter work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const wait = deferred(); let delay = true;
  const run = setup(t, resource => resource === 'executions/17' ? runningDetailResponse('17') : resource.endsWith('/values') && delay ? wait.promise : Promise.resolve(response(resource)), { autoRefresh: true, pollIntervalMs: 100 });
  await run.owner.load(); const opening = run.owner.section('parameters').select(); await flush(); t.mock.timers.tick(1000);
  await run.owner.refresh(); run.owner.setVisible(false); run.owner.setVisible(true); await flush(); assert.equal(run.calls.length, 2);
  delay = false; wait.resolve(parameterPage()); await opening; await flush();
  const completed = run.calls.length; t.mock.timers.tick(0); await flush(); assert.equal(run.calls.length, completed);
  assert.equal(run.state.poll.nextAt, 6000);
  t.mock.timers.tick(4999); await flush(); assert.equal(run.calls.length, completed);
  t.mock.timers.tick(1); await flush(); assert.equal(run.calls.length, completed + 2);
  const after = run.calls.length; t.mock.timers.tick(99); await flush(); assert.equal(run.calls.length, after);
  t.mock.timers.tick(1); await flush(); assert.equal(run.calls.length, after + 2);
});

test('parameter UI renders literal types/flags and distinct redacted, NULL, empty and truncated values', async t => {
  const rows = [parameterRow('1', { value: '<b>literal</b>\r\n尾 '.repeat(20) }), parameterRow('2', { value: null }),
    parameterRow('3', { value: '' }), parameterRow('4', { value: null, sensitive: true, redacted: true, redaction_reason: 'sensitive' }),
    parameterRow('5', { value: null, redacted: true, redaction_reason: 'policy' }),
    parameterRow('6', { value: '😀'.repeat(16384), truncated: true, object_type: { code: 32767, name: 'unknown' } })];
  const dom = screen(t, async resource => resource.endsWith('/values') ? parameterPage(rows) : response(resource));
  await flush(); assert.equal(dom.get('parameters-panel').hidden, true);
  dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush(); const text = dom.parameterBody.textContent;
  for (const value of ['Decimal(18,4)', 'NULL', '(empty)', 'Redacted (sensitive)', 'Redacted (policy)', 'Unknown (32767)', 'First 16,384 characters.']) assert.ok(text.includes(value));
  const first = dom.parameterBody.children[0]; assert.equal(first.children[0].children[0].textContent, rows[0].name);
  assert.equal(first.children[3].children[1].children[1].textContent, rows[0].value);
  assert.deepEqual(first.children[4].children[0].children.filter(node => !node.hidden).map(node => node.textContent), ['Required', 'Value set']);
  assert.equal(first.title, 'Parameter ID: 1'); assert.equal(first.children[0].children.length, 1);
});

test('Value set shows as the catalog reports it, except in the System scope and beside a runtime override', async t => {
  const scope = (code, name) => ({ object_type: { code, name }, required: false });
  const rows = [parameterRow('3', { ...scope(20, 'project'), runtime_override: true }), parameterRow('1', scope(30, 'package')),
    parameterRow('2', { ...scope(30, 'package'), value_set: false }), parameterRow('4', scope(50, 'system')),
    parameterRow('5', { ...scope(50, 'system'), runtime_override: true }), parameterRow('6', scope(32767, 'unknown'))];
  const dom = screen(t, async resource => resource.endsWith('/values') ? parameterPage(rows) : response(resource));
  await flush(); dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush();
  const byId = new Map(dom.parameterBody.children.map(row => [row.dataset.parameterId,
    row.children[4].firstChild.children.filter(node => !node.hidden).map(node => node.textContent)]));
  assert.deepEqual(rows.map(row => byId.get(row.execution_parameter_id)), [['Runtime override'], ['Value set'], ['—'], ['—'], ['Runtime override'], ['Value set']]);
});

test('parameter type families retain exact known, unknown and empty labels in chips', async t => {
  const families = {
    text: ['String'], integer: ['Byte', 'SByte', 'Int16', 'Int32', 'Int64', 'UInt32', 'UInt64'],
    decimal: ['Decimal', 'Double', 'Single'], boolean: ['Boolean'], datetime: ['DateTime'],
    other: ['', 'CustomType', 'Decimal(18,4)', 'string', '__proto__', 'constructor', '<b>type</b>']
  };
  const expected = Object.entries(families).flatMap(([family, types]) => types.map(type => ({ type, family })));
  for (const { type, family } of expected) assert.equal(parameterTypeFamily(type), family, type);
  const rows = expected.map(({ type }, index) => parameterRow(String(index + 1), { sql_type: type }));
  const dom = screen(t, async resource => resource.endsWith('/values') ? parameterPage(rows) : response(resource));
  await flush(); dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush();
  expected.forEach(({ type, family }, index) => {
    const chip = dom.parameterBody.children[index].children[2].firstChild;
    assert.equal(chip.className, 'type-chip'); assert.equal(chip.dataset.family, family);
    assert.equal(chip.textContent, type === '' ? '(empty)' : type);
  });
});

test('parameter rows expose scope hooks and mark values by state even when raw text resembles a marker', async t => {
  const rows = [parameterRow('6', { object_type: { code: 20, name: 'project' }, value: 'Redacted (sensitive)' }),
    parameterRow('1', { value: 'NULL' }), parameterRow('2', { value: '(empty)' }),
    parameterRow('3', { value: null }), parameterRow('4', { value: '' }),
    parameterRow('5', { value: null, sensitive: true, redacted: true, redaction_reason: 'sensitive' }),
    parameterRow('7', { object_type: { code: 50, name: 'system' }, value: null, redacted: true, redaction_reason: 'policy' }),
    parameterRow('8', { object_type: { code: 32767, name: 'unknown' }, value: '0' })];
  const dom = screen(t, async resource => resource.endsWith('/values') ? parameterPage(rows) : response(resource));
  await flush(); dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush();
  // What is on view, and the words for a screen reader.
  const shown = [['Redacted (sensitive)', ''], ['NULL', ''], ['(empty)', ''], ['NULL', ' database null'], ['(empty)', ' text of no characters'],
    ['Redacted (sensitive)', ''], ['Redacted (policy)', ''], ['0', '']];
  rows.forEach((item, index) => {
    const row = dom.parameterBody.children[index], cell = row.children[3];
    assert.equal(row.dataset.scope, item.object_type.name);
    assert.equal(row.dataset.parameterId, item.execution_parameter_id);
    const kind = [0, 1, 2, 7].includes(index) ? 'raw' : 'marker';
    assert.equal(cell.children[0].dataset.valueKind, kind);
    assert.equal(cell.children[1].children[1].dataset.valueKind, kind);
    if (kind === 'marker') assert.equal(cell.children[1].children[1].textContent, '');
    assert.equal(cell.children[1].firstChild.textContent, `View value of ${item.name}, ID ${item.execution_parameter_id}`);
    const told = cell.children[0].children[1];
    assert.deepEqual(cell.children[0].children.map(node => node.textContent), shown[index]);
    assert.deepEqual([told.className, Boolean(told.hidden), told.getAttribute('aria-hidden')], ['visually-hidden', false, null]);
  });
});

test('a keyed value becoming redacted clears expanded raw text and moves hidden-value focus to its table', async t => {
  let redacted = false;
  const dom = screen(t, async resource => resource.endsWith('/values') ? parameterPage([parameterRow('1', redacted
    ? { value: null, sensitive: true, redacted: true, redaction_reason: 'sensitive' } : { value: 'private-ordinary-value '.repeat(20) })]) : response(resource));
  await flush(); dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush();
  const row = dom.parameterBody.children[0], value = row.children[3].children[1], flags = row.children[4].children[0];
  value.open = true; dom.get('parameters-scroll').scrollLeft = 120; dom.get('parameters-scroll').scrollTop = 75;
  redacted = true; dom.get('detail-refresh').dispatchEvent(new Event('click')); value.children[0].focus(); await flush();
  assert.equal(dom.parameterBody.children[0], row); assert.equal(value.open, false); assert.equal(row.children[4].children[0], flags);
  assert.equal(flags.firstChild.textContent, 'Sensitive'); assert.equal(flags.firstChild.hidden, false);
  assert.doesNotMatch(row.textContent, /private-ordinary-value/); assert.equal(value.children[1].textContent, '');
  assert.equal(row.children[3].children[0].dataset.valueKind, 'marker');
  assert.equal(value.children[1].dataset.valueKind, 'marker');
  assert.equal(dom.document.activeElement, dom.get('parameters-scroll')); assert.equal(dom.get('parameters-scroll').scrollLeft, 120);
});

test('invalid redaction clears all parameter DOM text and 404 clears the visible execution heading', async t => {
  let mode = 'valid';
  const dom = screen(t, async resource => {
    if (!resource.endsWith('/values')) return response(resource);
    if (mode === '404') throw new ApiError('http', { status: 404 });
    return parameterPage([parameterRow('1', mode === 'invalid' ? { sensitive: true, value: 'forbidden-canary' } : {})]);
  });
  await flush(); dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush(); mode = 'invalid'; dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.doesNotMatch(dom.parameterBody.textContent, /1\.2300|forbidden-canary/); assert.equal(dom.field('package').textContent, 'Main.dtsx');
  mode = '404'; dom.get('parameters-retry').dispatchEvent(new Event('click')); await flush(); assert.equal(dom.field('package').textContent, 'Execution 17'); assert.equal(dom.field('status').hidden, true);
});

test('a direct Parameters link follows the current values capability', async t => {
  const get = async resource => response(resource);
  const blocked = screen(t, get, { hash: '#parameters', metadata: parameterMetadata(false) }); await flush();
  assert.deepEqual(blocked.calls.map(call => call.resource), ['executions/17', 'executions/17/executables']);
  assert.equal(blocked.get('parameters-panel').hidden, true);
  assert.equal(blocked.get('parameters-toggle').disabled, true);
  const enabled = screen(t, get, { hash: '#parameters' }); await flush();
  assert.deepEqual(enabled.calls.map(call => call.resource), ['executions/17', 'executions/17/values']);
  assert.deepEqual(enabled.calls.at(-1).params, query);
  assert.match(enabled.parameterBody.textContent, /1\.2300/);
});

test('invalid sizes remain editable, busy size changes cannot mislabel the applied page, and disposal removes handlers', async t => {
  const wait = deferred(); let slow = false;
  const dom = screen(t, resource => resource.endsWith('/values') && slow ? wait.promise : Promise.resolve(response(resource)));
  await flush(); dom.get('parameters-toggle').dispatchEvent(new Event('click')); await flush();
  dom.get('parameters-limit').value = '201'; dom.get('parameters-limit').dispatchEvent(new Event('change'));
  assert.match(dom.get('parameters-notice').textContent, /between 1 and 200/);
  const count = dom.calls.length; slow = true; dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  dom.get('parameters-limit').value = '8'; dom.get('parameters-limit').dispatchEvent(new Event('change'));
  assert.equal(dom.get('parameters-limit').value, '50'); assert.equal(dom.calls.length, count + 2);
  dom.get('overview-link').focus(); wait.resolve(parameterPage()); await flush(); assert.equal(dom.document.activeElement, dom.get('overview-link'));
  dom.mounted.dispose(); const closed = dom.calls.length; dom.get('parameters-toggle').dispatchEvent(new Event('click')); assert.equal(dom.calls.length, closed); assert.equal(dom.parameterBody.textContent, '');
});

test('parameter queries canonicalize scope and type sets and refuse malformed ones', () => {
  assert.deepEqual(parameterQuery({ ...query, scope: 'system,project', sql_type: 'String,Int32' }, metadata),
    { ...query, scope: 'project,system', sql_type: 'Int32,String' });
  assert.deepEqual(parameterQuery({ ...query, scope: undefined, sql_type: undefined }, metadata), query);
  for (const scope of ['project,project', 'project,', ',system', 'project, system', 'project,unknown']) {
    assert.throws(() => parameterQuery({ ...query, scope }, metadata), TypeError, scope);
  }
  for (const sql_type of ['', 'string', 'Int32,Int32', 'Int32,', 'Int32, String', 'Object', null, 7]) {
    assert.throws(() => parameterQuery({ ...query, sql_type }, metadata), TypeError, String(sql_type));
  }
  // A valid override query is refused only for the parameter filter it carries.
  const overrides = { limit: 50, sort: 'property_path', direction: 'asc' };
  assert.deepEqual(overrideQuery(overrides, metadata), { section: 'overrides', ...overrides });
  assert.throws(() => overrideQuery({ ...overrides, sql_type: 'String' }, metadata));
  assert.throws(() => overrideQuery({ ...overrides, scope: 'project' }, metadata));
});

test('a filtered response rejects rows outside its scopes or types', async () => {
  const rows = [parameterRow('1', { object_type: { code: 20, name: 'project' }, sql_type: 'String' }),
    parameterRow('2', { object_type: { code: 50, name: 'system' }, sql_type: 'Int32' })];
  const page = parameterPage(rows);
  for (const filter of [{ scope: 'project,system' }, { sql_type: 'Int32,String' }, { scope: 'project,system', sql_type: 'Int32,String' }]) {
    assert.equal(readParameterPage(page, '17', { ...query, ...filter }, metadata, display), page);
  }
  for (const filter of [{ scope: 'project,package' }, { sql_type: 'String' }, { sql_type: 'Int32,Single' }]) {
    assert.throws(() => readParameterPage(page, '17', { ...query, ...filter }, metadata, display), ApiError);
  }
  // A type that differs only in case or a trailing space is another type.
  const spelled = parameterPage([parameterRow('1', { sql_type: 'String ' })]);
  assert.throws(() => readParameterPage(spelled, '17', { ...query, sql_type: 'String' }, metadata, display), ApiError);
  const urls = [], api = createApi('/api/v1/', { origin: 'https://example.test', fetchImpl: async url => {
    urls.push(url); return jsonResponse(parameterPage());
  } });
  await api.get('executions/17/values', { params: parameterQuery({ ...query, scope: 'package,system', sql_type: 'String' }, metadata) });
  assert.deepEqual([urls[0].searchParams.get('scope'), urls[0].searchParams.get('sql_type')], ['package,system', 'String']);
});

test('the Custom button opens the scope and type filter beside the scope presets', () => {
  const template = readFileSync(new URL('../../dashboard/templates/app/execution.html', import.meta.url), 'utf8');
  const group = template.match(/<div[^>]+role="group" aria-label="Parameter scope">([\s\S]*?)<div class="toolbar-meta">/);
  assert.match(group[1], /data-parameters-custom aria-pressed="false" aria-haspopup="dialog" popovertarget="parameters-filter-picker">Custom…</);
  assert.match(template, /id="parameters-filter-picker"[^>]+data-parameters-filter-options role="dialog"[^>]+popover="auto"/);
  for (const node of ['scope-choices', 'type-choices', 'types-all', 'types-none', 'apply']) {
    assert.match(template, new RegExp(`data-parameters-${node}`));
  }
});

const pointer = (dom, target, type = 'pointerdown') => {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, 'target', { value: target });
  dom.document.dispatchEvent(event);
};
const escape = dom => {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperty(event, 'key', { value: 'Escape' });
  Object.defineProperty(event, 'target', { value: dom.document.activeElement });
  dom.document.dispatchEvent(event); return event;
};
const choice = (dom, kind, name) => [...dom.get(`parameters-${kind}-choices`).children]
  .map(label => label.firstChild).find(input => input.value === name);
function choose(dom, { scopes, types }) {
  for (const label of dom.get('parameters-scope-choices').children) label.firstChild.checked = !scopes || scopes.includes(label.firstChild.value);
  for (const label of dom.get('parameters-type-choices').children) label.firstChild.checked = !types || types.includes(label.firstChild.value);
}
// Answers as the server would: one row in the first selected scope and type, or none when it asks for Byte.
const filteredPage = (resource, { params }) => {
  if (!resource.endsWith('/values')) return response(resource);
  const scope = params.scope?.split(',')[0] ?? 'package', type = params.sql_type?.split(',')[0] ?? 'String';
  return parameterPage(type === 'Byte' ? [] : [parameterRow('1', { object_type: { code: { project: 20, package: 30, system: 50 }[scope],
    name: scope }, sql_type: type })], params);
};

test('Custom sends the chosen scopes and types; presets keep the types and Escape drops a draft', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options');
  assert.equal(dom.get('parameters-scope-choices').children.length, 3);
  assert.deepEqual([...dom.get('parameters-type-choices').children].map(label => label.firstChild.value),
    ['Boolean', 'Byte', 'DateTime', 'Decimal', 'Double', 'Int16', 'Int32', 'Int64', 'SByte', 'Single', 'String', 'UInt32', 'UInt64']);
  click(custom);
  assert.equal(popover.matches(':popover-open'), true);
  assert.ok([...dom.get('parameters-type-choices').children].every(label => label.firstChild.checked));
  click(dom.get('parameters-types-none'));
  assert.ok([...dom.get('parameters-type-choices').children].every(label => !label.firstChild.checked));
  choice(dom, 'type', 'String').checked = choice(dom, 'type', 'Int32').checked = true;
  choice(dom, 'scope', 'project').checked = false;
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.equal(popover.matches(':popover-open'), false);
  assert.deepEqual(dom.calls.at(-1).params, { ...query, scope: 'package,system', sql_type: 'Int32,String' });
  assert.equal(custom.getAttribute('aria-pressed'), 'true');
  assert.equal(custom.title, 'Scope: Package, System · Type: Int32, String');
  assert.equal(dom.document.activeElement, custom);
  for (const preset of ['all', 'project', 'package', 'system']) assert.equal(scopeButton(dom, preset).getAttribute('aria-pressed'), 'false');
  // A preset changes the scope alone; All drops it, and Custom stays pressed while a type is chosen.
  click(scopeButton(dom, 'project')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, scope: 'project', sql_type: 'Int32,String' });
  assert.equal(scopeButton(dom, 'project').getAttribute('aria-pressed'), 'true');
  assert.equal(custom.title, 'Scope: Project · Type: Int32, String');
  click(scopeButton(dom, 'all')); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sql_type: 'Int32,String' });
  // The boxes show the applied filter when reopened; Escape closes without sending.
  click(custom);
  assert.deepEqual([...dom.get('parameters-scope-choices').children].map(label => label.firstChild.checked), [true, true, true]);
  assert.equal(choice(dom, 'type', 'Boolean').checked, false);
  const count = dom.calls.length;
  choice(dom, 'type', 'Boolean').checked = true;
  // Escape reaches the document from wherever the focus is (this DOM double does not bubble), Custom included.
  assert.equal(escape(dom).defaultPrevented, true); await flush();
  assert.equal(popover.matches(':popover-open'), false);
  assert.equal(dom.calls.length, count);
  assert.equal(choice(dom, 'type', 'Boolean').checked, false);
  assert.equal(dom.document.activeElement, custom);
  click(custom); choice(dom, 'type', 'Boolean').checked = true; custom.focus();
  assert.equal(popover.matches(':popover-open'), true);
  escape(dom); await flush();
  assert.equal(popover.matches(':popover-open'), false);
  assert.equal(dom.calls.length, count);
  assert.equal(choice(dom, 'type', 'Boolean').checked, false);
  // Ticking every box clears the filter, so unknown scopes and types show again.
  click(custom); click(dom.get('parameters-types-all'));
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.deepEqual(dom.calls.at(-1).params, query);
  assert.equal(custom.getAttribute('aria-pressed'), 'false');
  assert.equal(custom.title, '');
  assert.equal(scopeButton(dom, 'all').getAttribute('aria-pressed'), 'true');
});

test('Reset shows while a custom filter is applied, and clears its scopes and types at once', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const reset = dom.get('parameters-reset'), custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options');
  const submit = async () => { dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush(); };
  assert.equal(reset.hidden, true);
  click(scopeButton(dom, 'project')); await flush(); assert.equal(reset.hidden, true, 'a preset is not a custom filter');
  for (const chosen of [{ types: ['String'] }, { scopes: ['package', 'system'] }]) {
    click(custom); choose(dom, chosen); await submit();
    assert.equal(reset.hidden, false);
    // Pressed over an open draft, as a preset: the draft is not sent.
    click(custom); choose(dom, { types: ['Int32'] });
    const count = dom.calls.length;
    pointer(dom, reset); popover.hidePopover(); click(reset); pointer(dom, reset, 'click'); await flush();
    assert.equal(dom.calls.length, count + 1);
    assert.deepEqual(dom.calls.at(-1).params, query);
    assert.deepEqual([reset.hidden, dom.document.activeElement === custom, scopeButton(dom, 'all').getAttribute('aria-pressed')], [true, true, 'true']);
    assert.ok([...dom.get('parameters-type-choices').children].every(label => label.firstChild.checked));
  }
});

test('a press on the text or background of the filter leaves it open', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const popover = dom.get('parameters-filter-options'), count = dom.calls.length;
  click(dom.get('parameters-custom')); choose(dom, { types: ['String'] }); popover.focus(); pointer(dom, popover, 'focusin');
  assert.deepEqual([popover.matches(':popover-open'), dom.calls.length], [true, count]);
  pointer(dom, dom.get('parameters-limit'), 'focusin'); await flush();
  assert.deepEqual([popover.matches(':popover-open'), dom.calls.length], [false, count + 1]);
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sql_type: 'String' });
});

test('a preset or Reset pressed after a header press that never clicked drops the held draft', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options'), header = dom.get('parameters-header-name');
  const hold = chosen => { click(custom); choose(dom, chosen); pointer(dom, header); popover.hidePopover(); };
  click(custom); choose(dom, { types: ['String'] }); popover.hidePopover(); await flush();
  let count = dom.calls.length;
  // The held draft is a preset of its own: sent first, it would have hidden Reset before the click.
  hold({ scopes: ['project'] }); const reset = dom.get('parameters-reset');
  pointer(dom, reset); await flush(); assert.deepEqual([dom.calls.length, reset.hidden], [count, false]);
  click(reset); pointer(dom, reset, 'click'); await flush();
  assert.deepEqual([dom.calls.length, dom.calls.at(-1).params], [count + 1, query]);
  count = dom.calls.length; hold({ types: ['Int32'] });
  const all = scopeButton(dom, 'all'); pointer(dom, all); click(all); pointer(dom, all, 'click'); await flush();
  assert.equal(dom.calls.length, count, 'the preset already applies');
  assert.ok([...dom.get('parameters-type-choices').children].every(label => label.firstChild.checked), 'and the boxes show it');
  // A press on Reset or a preset that ends elsewhere sends the draft alone.
  hold({ types: ['Int32'] }); pointer(dom, all); pointer(dom, dom.get('parameters-limit'), 'click'); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sql_type: 'Int32' });
});

test('Custom refuses an empty choice, names a filter with no matches, and a preset pressed while open drops the draft', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options');
  click(custom); click(dom.get('parameters-types-none'));
  let count = dom.calls.length;
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.equal(dom.calls.length, count);
  assert.equal(dom.get('parameters-notice').textContent, 'Choose at least one scope and one type.');
  assert.ok([...dom.get('parameters-type-choices').children].every(label => label.firstChild.checked));
  click(custom); choose(dom, { scopes: [], types: ['String'] });
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.equal(dom.calls.length, count);
  click(custom); choose(dom, { types: ['Byte'] });
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sql_type: 'Byte' });
  assert.equal(dom.parameterBody.textContent, 'No parameters match this filter.');
  assert.equal(dom.get('parameters-notice').textContent, '');
  // The preset's press dismisses the popover natively first: its draft is not sent, the preset is.
  click(custom); choose(dom, { scopes: ['system'], types: ['Int32'] });
  count = dom.calls.length;
  pointer(dom, scopeButton(dom, 'project')); popover.hidePopover(); await flush();
  assert.equal(dom.calls.length, count);
  click(scopeButton(dom, 'project')); pointer(dom, scopeButton(dom, 'project'), 'click'); await flush();
  assert.equal(dom.calls.length, count + 1);
  assert.deepEqual(dom.calls.at(-1).params, { ...query, scope: 'project', sql_type: 'Byte' });
  assert.equal(choice(dom, 'type', 'Int32').checked, false);
});

test('a sort header pressed with a Custom draft open sends the draft with its order as one request', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options'), header = dom.get('parameters-header-name');
  let count = dom.calls.length;
  click(custom); choose(dom, { scopes: ['project', 'system'], types: ['String'] });
  pointer(dom, header); pointer(dom, header, 'focusin');
  assert.equal(popover.matches(':popover-open'), true, 'Focus moving to the header leaves the popover to the press');
  popover.hidePopover(); await flush();
  assert.equal(dom.calls.length, count, 'Native dismissal before the header click sends nothing');
  click(header); pointer(dom, header, 'click'); await flush();
  assert.equal(dom.calls.length, count + 1);
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sort: 'name', scope: 'project,system', sql_type: 'String' });
  // A press dragged off the header sends the draft alone.
  count = dom.calls.length;
  click(custom); choose(dom, { types: ['Int32'] });
  pointer(dom, header); popover.hidePopover(); await flush();
  pointer(dom, dom.get('parameters-table'), 'click'); await flush();
  assert.equal(dom.calls.length, count + 1);
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sort: 'name', sql_type: 'Int32' });
  // A click outside the popover (not a header) sends the draft at once.
  click(custom); choose(dom, { scopes: ['package'] });
  pointer(dom, dom.get('parameters-table')); popover.hidePopover(); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, sort: 'name', scope: 'package' });
});

// The Parameters table alone, rendered with the states a loader would publish.
function parameterTable(t, dom = detailDOM(), filters = []) {
  const view = mountParameters(dom.root, { metadata, actions: { toggle() {}, order() {}, retry() {}, previous() {}, next() {},
    latest() {}, filter: changes => filters.push(changes) } });
  t.after(() => view.dispose());
  const show = (shownQuery, { busy = false, data = [parameterRow('1', { object_type: { code: 20, name: 'project' },
    sql_type: 'Int32' })], pageNumber = 1 } = {}) => view.render({ open: true, phase: busy ? 'loading' : 'ready',
    page: parameterPage(data), query: shownQuery, pageNumber, hasPrevious: pageNumber > 1, hasNext: false, error: null,
    stale: false, notice: '' }, busy, true);
  return { dom, view, show, filters };
}

test('the open popover keeps a draft through a refresh of its filter and shows a new applied filter', t => {
  const { dom, show, filters } = parameterTable(t);
  const applied = { ...query, sql_type: 'String' };
  show(applied); click(dom.get('parameters-custom'));
  choose(dom, { types: ['Boolean'] });
  show({ ...applied });
  assert.equal(choice(dom, 'type', 'Boolean').checked, true, 'a refresh of the same filter keeps the draft');
  show({ ...query, scope: 'project', sql_type: 'Int32' });
  assert.deepEqual([...dom.get('parameters-type-choices').children].filter(label => label.firstChild.checked)
    .map(label => label.firstChild.value), ['Int32']);
  assert.deepEqual([...dom.get('parameters-scope-choices').children].map(label => label.firstChild.checked), [true, false, false]);
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true }));
  assert.deepEqual(filters, [], 'Done on the shown applied filter sends nothing');
});

test('Custom and Done stay available while a read runs, like the presets, and disposal removes the generated boxes', t => {
  const dom = detailDOM();
  const first = parameterTable(t, dom);
  first.show(query, { busy: true });
  for (const key of ['custom', 'apply', 'scope-all']) assert.notEqual(dom.get(`parameters-${key}`).getAttribute('aria-disabled'), 'true');
  first.show(query);
  first.view.dispose();
  assert.equal(dom.get('parameters-scope-choices').children.length, 0);
  assert.equal(dom.get('parameters-type-choices').children.length, 0);
  const second = parameterTable(t, dom);
  second.show(query);
  assert.equal(dom.get('parameters-scope-choices').children.length, 3);
  assert.equal(dom.get('parameters-type-choices').children.length, 13);
});

test('a preset clears a refused Custom notice and focuses itself; later empty pages name the filter', t => {
  const { dom, show } = parameterTable(t);
  show(query); click(dom.get('parameters-custom')); click(dom.get('parameters-types-none'));
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(dom.get('parameters-notice').textContent, 'Choose at least one scope and one type.');
  click(scopeButton(dom, 'all'));
  assert.equal(dom.get('parameters-notice').textContent, '');
  assert.equal(dom.document.activeElement, scopeButton(dom, 'all'));
  show({ ...query, sql_type: 'Byte' }, { data: [], pageNumber: 2 });
  assert.equal(dom.parameterBody.textContent, 'No parameters matching this filter remain on this page. Use Previous or First page.');
  show({ ...query, scope: 'package' }, { data: [], pageNumber: 2 });
  assert.equal(dom.parameterBody.textContent, 'No package parameters remain on this page. Use Previous or First page.');
});

test('Done during a read sends its filter at once, and a valid Done clears a refused choice note', t => {
  const { dom, show, filters } = parameterTable(t);
  const popover = dom.get('parameters-filter-options'), submit = () =>
    dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true }));
  show(query, { busy: true });
  click(dom.get('parameters-custom'));
  assert.equal(popover.matches(':popover-open'), true, 'Custom opens during a read');
  choose(dom, { types: ['String'] });
  submit();
  assert.equal(popover.matches(':popover-open'), false);
  assert.equal(dom.document.activeElement, dom.get('parameters-custom'));
  assert.deepEqual(filters, [{ scope: undefined, sql_type: 'String' }], 'the filter goes out during the read');
  show(query);
  // A refusal, then an unchanged valid choice: the note goes.
  click(dom.get('parameters-custom')); click(dom.get('parameters-types-none')); submit();
  assert.equal(dom.get('parameters-notice').textContent, 'Choose at least one scope and one type.');
  click(dom.get('parameters-custom')); submit();
  assert.equal(dom.get('parameters-notice').textContent, '');
  assert.equal(filters.length, 1);
});

test('Escape drops a draft held for a header press and returns the focus to Custom', async t => {
  const dom = screen(t, async (resource, options) => filteredPage(resource, options));
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options'), header = dom.get('parameters-header-name');
  const count = dom.calls.length;
  click(custom); choose(dom, { types: ['String'] });
  pointer(dom, header); popover.hidePopover(); await flush();
  header.focus();
  escape(dom); await flush();
  assert.equal(dom.document.activeElement, custom);
  assert.equal(choice(dom, 'type', 'String').checked, true, 'the boxes show the applied filter (every type)');
  assert.equal(choice(dom, 'type', 'Int32').checked, true);
  pointer(dom, dom.get('parameters-table'), 'click'); await flush();
  assert.equal(dom.calls.length, count, 'a later click sends nothing');
});

test('Done pressed while a slow read runs replaces it: the newer filter is the one shown', async t => {
  const slow = []; let hold = false;
  const dom = screen(t, async (resource, options) => {
    if (hold) return new Promise(resolve => slow.push(() => resolve(filteredPage(resource, options))));
    return filteredPage(resource, options);
  });
  await flush(); click(dom.get('parameters-toggle')); await flush();
  hold = true; click(scopeButton(dom, 'package')); await flush();
  assert.equal(slow.length, 1, 'the preset read is in flight');
  assert.equal(scopeButton(dom, 'package').getAttribute('aria-pressed'), 'true');
  assert.deepEqual([...dom.get('parameters-scope-choices').children].map(label => label.firstChild.checked), [false, true, false],
    'the boxes show the filter being read');
  hold = false;
  click(dom.get('parameters-custom')); choose(dom, { scopes: ['package'], types: ['Int32'] });
  const presetRead = dom.calls.at(-1);
  dom.get('parameters-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.deepEqual(dom.calls.at(-1).params, { ...query, scope: 'package', sql_type: 'Int32' });
  assert.equal(presetRead.signal?.aborted, true, 'the preset read is aborted');
  const shown = () => [dom.get('parameters-status').textContent, [...dom.parameterBody.children].map(row => row.textContent)];
  const before = shown();
  assert.match(before[0], /^Page 1 · 1 parameter$/);
  assert.equal(before[1].length, 1); assert.match(before[1][0], /Int32/);
  slow.shift()(); await flush();
  assert.deepEqual(shown(), before, 'the late preset response changes nothing shown');
  // Nor anything held for the next publication: one forced by a visibility change shows the same page.
  const calls = dom.calls.length;
  for (const state of ['hidden', 'visible']) {
    dom.document.visibilityState = state; dom.document.dispatchEvent(new Event('visibilitychange')); await flush();
  }
  assert.equal(dom.calls.length, calls, 'the republication reads nothing');
  assert.deepEqual(shown(), before, 'the late response did not reach the section state');
  assert.equal(dom.get('parameters-custom').getAttribute('aria-pressed'), 'true');
  assert.equal(dom.get('parameters-custom').title, 'Scope: Package · Type: Int32');
});

test('a header press with a Custom draft during a read: the busy table refuses the order and the draft goes out alone, once', async t => {
  const slow = []; let hold = false;
  const dom = screen(t, async (resource, options) => {
    if (hold) return new Promise(resolve => slow.push(() => resolve(filteredPage(resource, options))));
    return filteredPage(resource, options);
  });
  await flush(); click(dom.get('parameters-toggle')); await flush();
  const custom = dom.get('parameters-custom'), popover = dom.get('parameters-filter-options'), header = dom.get('parameters-header-name');
  hold = true; click(scopeButton(dom, 'system')); await flush();
  const count = dom.calls.length;
  click(custom); choose(dom, { scopes: ['system'], types: ['Boolean'] });
  pointer(dom, header); popover.hidePopover(); await flush();
  assert.equal(dom.calls.length, count, 'nothing goes out before the press ends');
  click(header); pointer(dom, header, 'click'); await flush();
  const sent = dom.calls.slice(count).filter(call => call.resource.endsWith('/values'));
  assert.equal(sent.length, 1, 'one request');
  assert.deepEqual(sent[0].params, { ...query, scope: 'system', sql_type: 'Boolean' }, 'the draft, in the applied order');
  hold = false; while (slow.length) slow.shift()(); await flush();
});
