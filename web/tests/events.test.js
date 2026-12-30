import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createDisplay } from '../src/display.js';
import { eventMessage, eventQuery, readEventPage } from '../src/events.js';
import { clippedText, codePointCount, observationText } from '../src/observation-page.js';
import { mountDetail } from '../src/render-detail.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { deferred, wireTime, metadata as fixtureMetadata, requestId } from './fixtures.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { eventMetadata, eventRow, eventPage } from './event-fixture.js';
import { errorRow, mountedFailure, tabScreen as screen } from './detail-screen-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const metadata = eventMetadata(), display = createDisplay({ timeZone: metadata.display_timezone });
const query = { sort: 'message_time', direction: 'asc', limit: 50, kind: 'all', q: null, path: null };
function setup(t, get, options = {}) {
  const calls = [], states = [];
  const owner = createDetailLoader({ api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } },
    metadata: eventMetadata(), executionId: '17', autoRefresh: false, monotonicNow: () => Date.now(), publish: state => states.push(state),
    ...options });
  t.after(() => owner.dispose());
  return { owner, calls, get state() { return states.at(-1); } };
}
const response = (resource, params = {}) => resource.endsWith('/events') ? eventPage(undefined, params)
  : resource.endsWith('/executables') ? executablePage() : resource.endsWith('/children') ? childPage() : detailResponse(resource.split('/')[1]);

test('event selection preserves literal queries, code points and exact whitespace without wildcard processing', () => {
  const q = ' %_+[影狼] \r\n ';
  assert.equal(eventQuery({ ...query, q }, metadata).q, q);
  assert.equal(eventQuery({ ...query, q: '😀'.repeat(512) }, metadata).q.length, 1024);
  assert.equal(eventQuery({ ...query, q: '' }, metadata).q, null);
  for (const changes of [{ q: 'x'.repeat(513) }, { q: '😀'.repeat(513) }, { q: 'x\0y' }, { q: '\ud800' },
    { q: 1 }, { kind: 'unknown' }, { sort: 'started_at' }, { direction: 'sideways' }, { limit: 201 }]) {
    assert.throws(() => eventQuery({ ...query, ...changes }, metadata));
  }
});

test('a path is kept as it is with every category, up to what the API takes', () => {
  const errors = { ...query, kind: 'errors' };
  for (const path of ['\\Main\\Load 影狼 ', 'x'.repeat(4000), '😀'.repeat(2000)]) assert.equal(eventQuery({ ...errors, path }, metadata).path, path);
  for (const kind of metadata.event_kinds) assert.equal(eventQuery({ ...errors, kind, path: 'x' }, metadata).path, 'x');
  assert.equal(eventQuery({ ...query, path: undefined }, metadata).path, null);
  for (const path of ['', 'x'.repeat(4001), '😀'.repeat(2001), 'x\0y', '\ud800', 1]) {
    assert.throws(() => eventQuery({ ...errors, path }, metadata), TypeError, String(path).slice(0, 5));
  }
});

test('code-point counting and clipped previews match string iteration without building per-character arrays', () => {
  const spread = value => [...value];
  const lone = value => spread(value).some(character => character.codePointAt(0) >= 0xd800 && character.codePointAt(0) <= 0xdfff);
  const samples = ['', 'a', '\ud800', '\udc00', 'x\ud800', '\udc00\ud800', '𐀀', 'a\ud83d', '😀'.repeat(160), '😀'.repeat(161),
    'x'.repeat(159), 'x'.repeat(160), 'x'.repeat(161), 'x'.repeat(159) + '😀' + 'y', 'x'.repeat(160) + '\ud800', 'x'.repeat(160) + '…',
    '影'.repeat(32768), '😀'.repeat(16384), 'x'.repeat(159) + '\udc00\ud800'];
  for (const value of samples) {
    const characters = spread(value);
    assert.equal(codePointCount(value), lone(value) ? -1 : characters.length, JSON.stringify(value.slice(0, 12)));
    assert.equal(clippedText(value, 160), characters.length > 160 ? characters.slice(0, 160).join('') + '…' : null);
  }
  for (const [value, max, units] of [['😀'.repeat(4), 4], ['😀'.repeat(5), 4], ['😀'.repeat(2), 4, true], ['😀'.repeat(3), 4, true]]) {
    const ok = units ? value.length <= max : spread(value).length <= max;
    assert.equal((() => { try { observationText(value, max, units); return true; } catch { return false; } })(), ok);
  }
});

test('the displayed event message drops only a leading "<source name>:" prefix', () => {
  const shown = changes => eventMessage(eventRow('1', changes));
  assert.equal(shown({ source_name: 'Probe', message: 'Probe:Validation has started.' }), 'Validation has started.');
  assert.equal(shown({ source_name: 'Load', message: 'Load:Error: SSIS Error Code' }), 'Error: SSIS Error Code');
  assert.equal(shown({ source_name: 'Probe', message: 'Beginning of package execution.' }), 'Beginning of package execution.');
  assert.equal(shown({ source_name: 'Probe', message: 'ProbeWork:Start' }), 'ProbeWork:Start');
  assert.equal(shown({ source_name: 'Probe', message: 'Probe:' }), '');
  assert.equal(shown({ source_name: '', message: ':x' }), ':x');
  assert.equal(shown({ source_name: null, message: 'a:b' }), 'a:b');
  assert.equal(shown({ source_name: 'Probe', message: null }), null);
});

test('event DTO preserves precise IDs/time, literal NULL/empty text, unknown codes, truncation and coverage', () => {
  const page = eventPage([eventRow('9007199254740993', { message: null, source_name: null, event_name: null }),
    eventRow('9223372036854775807', { message: '😀'.repeat(16384), truncated: true, message_type: -32768, source_type: 32767 })],
  { has_unidentified_events: true, availability: 'unknown' });
  assert.equal(readEventPage(page, '17', query, metadata, display), page);
  assert.equal(page.data[1].message_time, wireTime);
  assert.equal(readEventPage(eventPage([eventRow('1', { message: '' })]), '17', query, metadata, display).data[0].message, '');
  for (const mutate of [p => { p.data[0].event_id = null; }, p => { p.data[0].execution_id = '18'; },
    p => { p.data[0].event_id = p.data[1].event_id; }, p => { p.meta.upper_id = '1'; },
    p => { p.data[0].message_time = null; }, p => { p.data[0].message_type = null; }, p => { p.data[0].source_type = 32768; },
    p => { p.data[0].event_name = '😀'.repeat(513); }, p => { p.data[0].package_name = ''; },
    p => { p.data[0].execution_path = 'x'.repeat(16385); }, p => { p.data[1].truncated = 1; },
    p => { p.data[1].message = 'too short'; }, p => { p.meta.availability = 'available'; },
    p => { p.meta.has_unidentified_events = null; }, p => { p.meta.limit = 200; }]) {
    const bad = structuredClone(page); mutate(bad);
    assert.throws(() => readEventPage(bad, '17', query, metadata, display), error => error.kind === 'invalid_response');
  }
});

test('disabled events never request data through programmatic opening, filtering or refresh', async t => {
  const run = setup(t, async resource => detailResponse(resource.split('/')[1]), { metadata: eventMetadata(false) });
  await run.owner.load(); await run.owner.section('events').select(); await run.owner.section('events').applyEvents({ kind: 'errors' });
  await run.owner.refresh(); assert.equal(run.calls.length, 2); assert.equal(run.state.events.open, false);
  assert.equal(run.state.events.page, null);
});

test('events load lazily and keep their independent query, page path and fence during three-section refresh', async t => {
  const run = setup(t, async (resource, { params }) => resource.endsWith('/events')
    ? eventPage([eventRow(params.cursor ? '2' : '1')], { ...params, has_more: !params.cursor, next_cursor: params.cursor ? null : 'event-next' }) : response(resource));
  await run.owner.load(); assert.equal(run.calls.length, 1);
  await run.owner.section('executables').select(); await run.owner.section('children').select(); await run.owner.section('events').select();
  await run.owner.section('events').next(); assert.equal(run.state.events.pageNumber, 2);
  await run.owner.refresh(); assert.deepEqual(run.calls.slice(-4).map(call => call.resource),
    ['executions/17', 'executions/17/executables', 'executions/17/children', 'executions/17/events']);
  assert.equal(run.calls.at(-1).params.cursor, 'event-next');
  await run.owner.section('events').applyEvents({ kind: 'warnings', q: '  %_ +  ' });
  assert.equal(run.state.events.pageNumber, 1); assert.equal(run.calls.at(-1).params.q, '  %_ +  ');
  assert.equal(run.calls.at(-1).params.cursor, undefined); assert.equal(run.state.executables.pageNumber, 1);
  await run.owner.section('events').select(); await run.owner.refresh(); assert.equal(run.calls.at(-1).resource, 'executions/17/children');
});

test('applying a new search aborts obsolete event work and rejects late denial and stale old-query data', async t => {
  const pending = deferred(); let count = 0;
  const run = setup(t, resource => !resource.endsWith('/events') ? Promise.resolve(response(resource))
    : ++count === 1 ? pending.promise : Promise.resolve(eventPage([eventRow('2', { message: 'new search' })])));
  await run.owner.load(); const old = run.owner.section('events').select(); const signal = run.calls.at(-1).signal;
  await run.owner.section('events').applyEvents({ q: 'new search', kind: 'errors' });
  assert.equal(signal.aborted, true); const page = run.state.events.page;
  pending.reject(new ApiError('http', { status: 404 })); await old;
  assert.equal(run.state.events.page, page); assert.notEqual(run.state.response, null);
  assert.equal(run.state.events.query.q, 'new search');
});

test('a same-query Apply queues behind unrelated section work; multiple drafts coalesce to the last query', async t => {
  let slow = false; const pending = deferred();
  const run = setup(t, resource => resource.endsWith('/executables') && slow ? pending.promise : Promise.resolve(response(resource)));
  await run.owner.load(); await run.owner.section('events').select(); slow = true;
  const other = run.owner.section('executables').select(); await run.owner.section('events').applyEvents({ q: null });
  await run.owner.section('events').applyEvents({ q: 'first' }); await run.owner.section('events').applyEvents({ q: 'last' });
  const count = run.calls.length; pending.resolve(executablePage()); await other;
  assert.equal(run.calls.length, count + 1); assert.equal(run.calls.at(-1).params.q, 'last');
  assert.equal(run.state.events.phase, 'ready');
});

test('search supersession preserves another queued section and a failed new selection never retains the old rows', async t => {
  const pending = deferred(); let slow = false, fail = false;
  const run = setup(t, resource => resource.endsWith('/events') && fail ? Promise.reject(new ApiError('http', { status: 503 }))
    : resource.endsWith('/events') && slow ? pending.promise : Promise.resolve(response(resource)));
  await run.owner.load(); await run.owner.section('events').select(); slow = true;
  const old = run.owner.section('events').retry(); await run.owner.section('children').select(); slow = false;
  await run.owner.section('events').applyEvents({ q: 'current' }); assert.equal(run.state.children.phase, 'ready');
  pending.resolve(eventPage([eventRow('2')])); await old;
  fail = true; await run.owner.section('events').applyEvents({ q: 'unavailable' });
  assert.equal(run.state.events.page, null); assert.equal(run.state.events.stale, false);
  assert.equal(run.state.children.page.data.length, 1);
});

test('event errors remain scoped, expiry resets once, and a section 404 clears all protected observations', async t => {
  let failure = null;
  const run = setup(t, async (resource, { params }) => {
    if (!resource.endsWith('/events')) return response(resource);
    if (failure) throw failure;
    return eventPage([eventRow(params.cursor ? '2' : '1')], { ...params, has_more: !params.cursor, next_cursor: params.cursor ? null : 'event-next' });
  });
  await run.owner.load(); await run.owner.section('executables').select(); await run.owner.section('events').select(); await run.owner.section('events').next();
  const previous = run.state.events.page;
  failure = new ApiError('http', { status: 503 }); await run.owner.section('events').retry(); assert.equal(run.state.events.page, previous);
  failure = new ApiError('http', { status: 400, code: 'cursor_expired' }); const count = run.calls.length;
  await run.owner.section('events').retry(); assert.equal(run.calls.length, count + 2); assert.equal(run.state.events.page, null);
  assert.match(run.state.events.notice, /Reset to page one/);
  failure = new ApiError('http', { status: 403 }); await run.owner.section('events').retry(); assert.notEqual(run.state.executables.page, null);
  failure = new ApiError('http', { status: 404 }); await run.owner.section('events').retry();
  assert.equal(run.state.response, null); assert.equal(run.state.executables.page, null);
});

test('one completion-based scheduler waits for event work and coalesces manual and visibility recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const pending = deferred(); let count = 0;
  const run = setup(t, resource => resource === 'executions/17' ? runningDetailResponse('17')
    : resource.endsWith('/events') && ++count === 2 ? pending.promise : Promise.resolve(response(resource)),
    { autoRefresh: true, pollIntervalMs: 1000 });
  await run.owner.load(); await run.owner.section('events').select(); t.mock.timers.tick(1000); await flush();
  const requests = run.calls.length; run.owner.refresh(); run.owner.section('events').next(); run.owner.setVisible(false); run.owner.setVisible(true);
  t.mock.timers.tick(1000); await flush(); assert.equal(run.calls.length, requests);
  pending.resolve(eventPage()); await flush(); t.mock.timers.tick(0); await flush(); assert.equal(run.calls.length, requests);
  assert.equal(run.state.poll.nextAt, 7000);
  t.mock.timers.tick(4999); await flush(); assert.equal(run.calls.length, requests);
  t.mock.timers.tick(1); await flush(); assert.equal(run.calls.length, requests + 2);
});

test('event generations and deadlines guard query switches, A to B to A, close and disposal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let slow = false;
  const run = setup(t, (resource, { signal }) => slow && resource.endsWith('/events')
    ? new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new ApiError('network'))))
    : Promise.resolve(resource.endsWith('/events') ? eventPage([eventRow('1', { execution_id: resource.split('/')[1] })]) : response(resource)), { timeoutMs: 20 });
  await run.owner.load(); await run.owner.section('events').select(); slow = true; const old = run.owner.section('events').retry();
  t.mock.timers.tick(20); await old; assert.equal(run.state.events.error.kind, 'timeout');
  slow = false; await run.owner.select('18'); await run.owner.select('17'); assert.equal(run.state.events.page.data[0].execution_id, '17');
  slow = true; const closing = run.owner.section('events').retry(); const signal = run.calls.at(-1).signal;
  await run.owner.section('events').select(); assert.equal(signal.aborted, true); await closing; assert.equal(run.state.events.page, null);
  const opening = run.owner.section('events').select(); const last = run.calls.at(-1).signal; run.owner.dispose(); await opening;
  assert.equal(last.aborted, true);
});

function mounted(t, get, options = {}) {
  const dom = detailDOM(), calls = [];
  const screen = mountDetail(dom.root, { executionId: '17', appBase: '/app/', metadata: eventMetadata(), ...options,
    api: { get(resource, options) { calls.push({ resource, ...options }); return get(resource, options); } } });
  t.after(() => screen.dispose());
  const action = key => dom.get(`events-${key}`).dispatchEvent(new Event(key === 'filters' ? 'submit' : 'click'));
  return { dom, screen, calls, action };
}

test('event category applies immediately without committing search drafts; Enter submission validates literal search', async t => {
  const run = mounted(t, async (resource, { params }) => response(resource, params)); await flush(); run.action('toggle'); await flush();
  const { dom } = run; dom.get('events-kind').value = 'warnings'; dom.get('events-q').value = ' %_ 影狼 ';
  assert.equal(dom.get('events-reset').hidden, true); const count = run.calls.length;
  dom.get('events-kind').dispatchEvent(new Event('change')); await flush();
  assert.equal(run.calls.length, count + 1); assert.equal(run.calls.at(-1).params.kind, 'warnings');
  assert.equal(run.calls.at(-1).params.q, null); assert.equal(dom.get('events-q').value, ' %_ 影狼 ');
  dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.equal(run.calls.at(-1).params.q, null); assert.equal(dom.get('events-q').value, ' %_ 影狼 ');
  run.action('filters'); await flush(); assert.equal(run.calls.at(-1).params.q, ' %_ 影狼 '); assert.equal(run.calls.at(-1).params.kind, 'warnings');
  assert.equal(dom.get('events-kind').value, 'warnings');
  assert.equal(dom.get('events-q').value, ' %_ 影狼 ');
  assert.equal(dom.get('events-reset').hidden, false);
  dom.get('events-q').value = 'x'.repeat(513); const current = run.calls.length; run.action('filters'); await flush();
  assert.equal(run.calls.length, current); assert.match(dom.get('events-notice').textContent, /512/);
  run.action('reset'); await flush(); assert.equal(run.calls.at(-1).params.q, null); assert.equal(run.calls.at(-1).params.kind, 'all');
  assert.equal(dom.get('events-q').value, ''); assert.ok(run.calls.length > count);
});

test('Search with the text that already applies reads nothing, unless the last read failed', async t => {
  let fail = false;
  const run = mounted(t, async (resource, { params }) => {
    if (fail && resource.endsWith('/events')) throw new ApiError('invalid_request', { status: 400 });
    return response(resource, params);
  });
  await flush(); run.action('toggle'); await flush();
  const { dom } = run, q = dom.get('events-q'), rows = () => [...dom.eventBody.children];
  const search = async text => { const before = run.calls.length; q.value = text; run.action('filters'); await flush(); return run.calls.length - before; };
  const shown = rows(), same = () => rows().length > 0 && rows().every((row, index) => row === shown[index]);
  assert.deepEqual([await search(''), same()], [0, true], 'an empty field without a search keeps the rows');
  assert.deepEqual([await search('x'.repeat(513)), await search(''), dom.get('events-notice').textContent], [0, 0, ''], 'back from a text that is too long');
  assert.deepEqual([await search('fuel'), await search('fuel')], [1, 0]);
  assert.deepEqual([await search(''), run.calls.at(-1).params.q], [1, null], 'an emptied field lifts the search');
  fail = true; await search('fuel');
  fail = false; assert.deepEqual([await search('fuel') > 0, run.calls.at(-1).params.q], [true, 'fuel']);
});

test('an empty event table says when matching events were recorded without an event ID', async t => {
  let meta = { has_unidentified_events: true, availability: 'unknown' };
  const run = mounted(t, resource => Promise.resolve(resource.endsWith('/events') ? eventPage([], meta) : response(resource)));
  await flush(); run.action('toggle'); await flush();
  assert.equal(run.dom.eventBody.textContent, 'Matching events were recorded, but none has an event ID, so none can be listed.');
  meta = { availability: 'unknown' }; run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.equal(run.dom.eventBody.textContent, 'No matching events. Some may not be recorded.');
});

test('keyed event rows keep literal text, expanded source/message and current focus/scroll across refresh', async t => {
  const pending = deferred(); let count = 0;
  const run = mounted(t, resource => resource.endsWith('/events') ? ++count === 1
    ? Promise.resolve(eventPage([eventRow('1', { message: '😀'.repeat(16384), truncated: true }), eventRow('2', { message: '' })],
      { has_unidentified_events: true, availability: 'unknown' })) : pending.promise : Promise.resolve(response(resource)));
  await flush(); run.action('toggle'); await flush();
  const row = run.dom.eventBody.firstChild, message = row.children[2].children[1], source = row.children[1].children[1];
  assert.match(row.textContent, /First 16,384 characters of the message\./); assert.equal(run.dom.get('events-status').dataset.whole, '');
  assert.match(run.dom.get('events-status').textContent, /^Page 1 · 2 events · Some matching events have no event ID and are not listed · /);
  assert.match(run.dom.eventBody.children[1].textContent, /\(empty\)/);
  message.open = source.open = true; source.firstChild.focus();
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  run.dom.get('legacy-detail-link').focus(); run.dom.get('events-scroll').scrollLeft = 140;
  pending.resolve(eventPage([eventRow('1', { message: '<b>updated</b>' })])); await flush();
  assert.equal(run.dom.eventBody.firstChild, row); assert.equal(source.open, true);
  assert.equal(run.dom.document.activeElement, run.dom.get('legacy-detail-link')); assert.equal(run.dom.get('events-scroll').scrollLeft, 140);
  assert.match(row.textContent, /<b>updated<\/b>/); assert.equal(row.children[0].firstChild.getAttribute('datetime'), wireTime);
});

test('event denial clears row text with a connected focus fallback; 404 also clears the visible entry heading', async t => {
  let failure = null;
  const run = mounted(t, async resource => {
    if (!resource.endsWith('/events')) return response(resource);
    if (failure) throw failure;
    return eventPage();
  });
  await flush(); run.action('toggle'); await flush();
  run.dom.eventBody.firstChild.children[1].children[1].firstChild.focus();
  failure = new ApiError('http', { status: 403 }); run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.doesNotMatch(run.dom.eventBody.textContent, /literal|影狼/);
  assert.equal(run.dom.document.activeElement, run.dom.get('events-scroll')); assert.equal(run.dom.field('package').textContent, 'Main.dtsx');
  failure = new ApiError('http', { status: 404 }); run.action('retry'); await flush();
  assert.equal(run.dom.field('package').textContent, 'Execution 17'); assert.equal(run.dom.field('status').textContent, '');
  assert.equal(run.dom.field('status').hidden, true);
});

test('refresh moves focus to the Events table when its message disclosure becomes hidden', async t => {
  let long = true;
  const get = async resource => resource.endsWith('/events')
    ? eventPage([eventRow('1', { message: long ? 'x'.repeat(200) : 'short' })]) : response(resource);
  const run = mounted(t, get); await flush(); run.action('toggle'); await flush();
  const row = run.dom.eventBody.firstChild, message = row.children[2].children[1], source = row.children[1].children[1];
  message.open = source.open = true; message.firstChild.focus();
  long = false;
  run.dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.equal(run.dom.eventBody.firstChild, row);
  assert.equal(message.hidden, true); assert.equal(message.open, false); assert.equal(source.open, true);
  assert.equal(run.dom.document.activeElement, run.dom.get('events-scroll'));
});

test('error rows show the whole returned message in a keyboard-scrollable region; others keep the preview', async t => {
  const dom = mountedFailure(t, { hash: '#events', events: params => eventPage([errorRow('1'),
    eventRow('2', { message: 'w'.repeat(300) })], params) });
  await flush(); await flush();
  const [error, warning] = dom.eventBody.children;
  // Each control names its event, for lists of controls.
  const said = [error, warning].flatMap(row => [row.children[1].children[1], row.children[2].children[1]]).map(node => node.firstChild.textContent);
  assert.deepEqual(said, [error, warning].flatMap(({ dataset: { eventId } }) => [`Details of event ${eventId}`, `View message of event ${eventId}`]));
  const errorPreview = error.children[2].children[0], warningPreview = warning.children[2].children[0];
  assert.match(errorPreview.textContent, /TAIL-1$/);
  assert.equal(errorPreview.dataset.full, 'true');
  assert.equal(errorPreview.getAttribute('tabindex'), '0');
  assert.equal(errorPreview.getAttribute('role'), 'region');
  assert.equal(error.children[2].children[1].hidden, true, 'no View message disclosure for whole text');
  assert.match(warningPreview.textContent, /…$/);
  assert.equal(warningPreview.dataset.full, 'false');
  assert.equal(warningPreview.getAttribute('tabindex'), null);
  assert.equal(error.children[1].children[2].textContent, 'Data Flow Task › OLE DB Destination');
  assert.equal(warning.children[1].children[2].hidden, true, 'empty source names are not shown');
});

test('the focus of an event that a refresh pushes off the page goes to the same control of the event beside it', async t => {
  const long = eventRow('1', { message: 'w'.repeat(300) }); let rows;
  const dom = mountedFailure(t, { hash: '#events', prepare: target => Object.assign(target.window, { navigator: { clipboard: { writeText: async () => {} } } }),
    events: params => eventPage(rows, params) });
  await flush(); await flush();
  const show = async (...next) => { rows = next; dom.get('detail-refresh').dispatchEvent(new Event('click')); await flush(); await flush(); };
  const cell = index => dom.eventBody.children[index].children[2], focused = () => dom.document.activeElement;
  const body = index => cell(index).children[0], copy = index => cell(index).children.at(-1);
  await show(errorRow('1'), errorRow('2')); body(1).focus();
  await show(errorRow('1')); assert.ok(focused() === body(0), 'from one message to the next');
  await show(long, eventRow('2')); copy(1).focus();
  await show(long); assert.ok(focused() === copy(0), 'not View message, which stands before Copy');
  await show(long, errorRow('2')); body(1).focus();
  await show(long); assert.ok(focused() === dom.eventBody.firstChild.querySelectorAll('summary')[0], 'else to the first control of the row');
});

test('Copy buttons are absent without clipboard.writeText', async t => {
  for (const navigator of [undefined, {}, { clipboard: {} }]) {
    const dom = mountedFailure(t, { hash: '#events', prepare: target => { target.window.navigator = navigator; } });
    await flush(); await flush();
    for (const row of dom.eventBody.children) assert.equal(row.children[2].children.length, 3);
    assert.equal(dom.get('events-copy-status').textContent, '');
  }
});

test('Copy writes the exact returned text and resets success feedback after two seconds', async t => {
  const written = [], timers = [];
  const message = '  Error\r\n\tmessage  ';
  const dom = mountedFailure(t, { hash: '#events', events: params => eventPage([
    errorRow('1', { message }), eventRow('2', { event_name: 'OnInformation' }), errorRow('3', { message: null })], params),
    prepare: target => Object.assign(target.window, {
    navigator: { clipboard: { writeText: async value => { written.push(value); } } },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return 1; }, clearTimeout: () => {} }) });
  await flush(); await flush();
  const copy = dom.eventBody.firstChild.children[2].children[3];
  assert.equal(copy.hidden, false);
  assert.equal(dom.eventBody.children[1].children[2].children[3].hidden, true, 'no Copy on information rows');
  assert.equal(dom.eventBody.children[2].children[2].children[3].hidden, true, 'no Copy on missing messages');
  copy.dispatchEvent(new Event('click')); await flush();
  assert.deepEqual(written, [message]);
  assert.equal(copy.textContent, 'Copied');
  assert.equal(copy.getAttribute('aria-label'), `Copy message of event ${dom.eventBody.firstChild.dataset.eventId}`);
  assert.equal(dom.get('events-copy-status').textContent, 'Message copied.');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 2000);
  timers[0].callback();
  assert.equal(copy.textContent, 'Copy');
});

test('the table shows a message without its "<source name>:" prefix while Copy writes the recorded text', async t => {
  const written = [];
  const recorded = 'Load:Error: SSIS Error Code DTS_E_OLEDBERROR.';
  const dom = mountedFailure(t, { hash: '#events', events: params => eventPage([
    errorRow('1', { source_name: 'Load', message: recorded }),
    eventRow('2', { event_name: 'OnInformation', source_name: 'Probe', message: `Probe:${'x'.repeat(16378)}`, truncated: true })], params),
    prepare: target => Object.assign(target.window, {
    navigator: { clipboard: { writeText: async value => { written.push(value); } } },
    setTimeout: () => 1, clearTimeout: () => {} }) });
  await flush(); await flush();
  const [error, information] = [...dom.eventBody.children].map(row => row.children[2]);
  // Cells hold the preview, the full-message disclosure, the truncation note and Copy.
  assert.equal(error.children[0].textContent, 'Error: SSIS Error Code DTS_E_OLEDBERROR.');
  assert.equal(information.children[0].textContent, `${'x'.repeat(160)}…`);
  assert.equal(information.children[1].children[1].textContent, 'x'.repeat(16378));
  // The truncation note names the server's limit on the recorded message, not the shortened display length.
  assert.match(information.children[2].textContent, /^First 16,384 characters of the message\. Search covers the full message\.$/);
  error.children[3].dispatchEvent(new Event('click')); await flush();
  information.children[3].dispatchEvent(new Event('click')); await flush();
  assert.deepEqual(written, [recorded, `Probe:${'x'.repeat(16378)}`]);
});

test('a rejected clipboard write reports failure for two seconds and leaves the message disclosure alone', async t => {
  const timers = [];
  const dom = mountedFailure(t, { hash: '#events', events: params => eventPage([
    eventRow('1', { message: 'warning '.repeat(40) })], params), prepare: target => Object.assign(target.window, {
    navigator: { clipboard: { writeText: async () => { throw new Error('Denied'); } } },
    setTimeout: (callback, delay) => { timers.push({ callback, delay }); return 1; }, clearTimeout: () => {} }) });
  await flush(); await flush();
  const cell = dom.eventBody.firstChild.children[2], copy = cell.children[3], message = cell.children[1];
  message.open = true;
  copy.dispatchEvent(new Event('click')); await flush();
  assert.equal(copy.textContent, 'Copy failed');
  assert.equal(dom.get('events-copy-status').textContent, 'Message not copied.');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 2000);
  timers[0].callback();
  assert.equal(copy.textContent, 'Copy');
  assert.deepEqual([message.tag, message.open], ['details', true]);
});

test('a clipboard completion after the copied row disconnects changes no feedback and sets no timer', async t => {
  const timers = [], pending = []; let read = 0;
  const late = mountedFailure(t, { hash: '#events', events: params => eventPage([errorRow(String(++read))], params), prepare: target => Object.assign(target.window, {
    navigator: { clipboard: { writeText: () => new Promise(resolve => pending.push(resolve)) } },
    setTimeout: () => timers.push(2), clearTimeout: () => {} }) });
  await flush(); await flush();
  const row = late.eventBody.firstChild, copy = row.children[2].children[3];
  copy.dispatchEvent(new Event('click'));
  const count = timers.length;
  late.get('detail-refresh').dispatchEvent(new Event('click')); await flush();
  assert.equal(row.isConnected, false);
  pending[0](); await flush();
  assert.equal(timers.length, count, 'no feedback timer after the copied row was replaced');
  assert.equal(copy.textContent, 'Copy');
  assert.equal(late.get('events-copy-status').textContent, '');
});

test('disposal clears a running feedback timer, and a clipboard result after disposal does nothing', async t => {
  const active = new Set(); let next = 0;
  const environment = target => Object.assign(target.window, {
    setTimeout: () => { active.add(++next); return next; }, clearTimeout: id => { active.delete(id); },
    navigator: { clipboard: { writeText: () => new Promise(resolve => pending.push(resolve)) } } });
  const pending = [];
  const running = mountedFailure(t, { hash: '#events', prepare: environment });
  await flush(); await flush();
  running.eventBody.firstChild.children[2].children[3].dispatchEvent(new Event('click'));
  pending.shift()(); await flush();
  assert.equal(active.size, 1, 'feedback timer running');
  running.dispose();
  assert.equal(active.size, 0, 'disposal cleared it');
  const late = mountedFailure(t, { hash: '#events', prepare: environment });
  await flush(); await flush();
  const copy = late.eventBody.firstChild.children[2].children[3];
  copy.dispatchEvent(new Event('click'));
  late.dispose();
  pending.shift()(); await flush();
  assert.equal(active.size, 0, 'no timer after disposal');
  assert.equal(late.get('events-copy-status').textContent, '');
});

function mount(dom, settings, get) {
  return mountDetail(dom.root, { metadata: settings, executionId: '17', appBase: '/app/', api: { get } });
}
const reply = resource => resource.endsWith('/executables') ? executablePage()
  : resource.endsWith('/children') ? childPage() : detailResponse('17');

test('remounting on the same DOM keeps one Events category option per kind', async () => {
  const dom = detailDOM(), settings = fixtureMetadata();
  settings.capabilities.events = true; settings.event_kinds = ['all', 'errors', 'warnings'];
  for (let mounts = 0; mounts < 2; mounts++) { mount(dom, settings, async resource => reply(resource)).dispose(); }
  assert.deepEqual(dom.get('events-kind').children.map(option => option.value), ['all', 'errors', 'warnings']);
});

const click = node => node.dispatchEvent(new Event('click'));

test('event drafts signal Search without requests; filters and errors occupy the existing meta line', async t => {
  let fail = false;
  const dom = screen(t, { tab: 'events', read: () => {
    if (fail) throw new ApiError('http', { status: 503, requestId });
    return eventPage();
  } }); await flush(); const count = dom.calls.length;
  const q = dom.get('events-q'), apply = dom.get('events-apply');
  assert.equal(dom.get('events-reset').hidden, true);
  q.value = 'literal %_'; q.dispatchEvent(new Event('input'));
  assert.equal(apply.className, 'button-primary'); assert.equal(dom.calls.length, count);
  dom.get('events-filters').dispatchEvent(new Event('submit')); await flush();
  assert.equal(dom.calls.length, count + 1); assert.equal(apply.className, '');
  assert.equal(dom.get('events-reset').hidden, false);
  fail = true; click(dom.get('detail-refresh')); await flush();
  assert.ok(dom.get('events-status').title.includes(requestId));
  assert.match(dom.get('events-status').textContent, /Previous event page shown/);
  assert.equal(dom.get('events-retry').hidden, false);
  assert.equal(dom.get('app-status').textContent, '');
  // Reset goes with the filter it cleared, and the focus on to the category.
  fail = false; dom.get('events-reset').focus(); click(dom.get('events-reset')); await flush();
  assert.equal(dom.get('events-reset').hidden, true); assert.ok(dom.document.activeElement === dom.get('events-kind'));
});

test('the event reader checks time order with ties by event ID in the direction; the ID order is not a screen order', () => {
  const at = second => `2026-10-17T12:00:${String(second).padStart(2, '0')}.0000000Z`;
  const read = (rows, direction) => readEventPage(eventPage(rows, { sort: 'message_time', direction }), '17',
    { ...query, direction }, metadata, display);
  // Times one 100-ns tick apart: a millisecond comparison would tie them and expect the IDs in order instead.
  const tick = n => `2026-10-17T12:00:01.000000${n}Z`;
  for (const rows of [[eventRow('2', { message_time: at(1) }), eventRow('1', { message_time: at(2) }), eventRow('3', { message_time: at(2) })],
    [eventRow('3', { message_time: tick(1) }), eventRow('1', { message_time: tick(2) }), eventRow('2', { message_time: tick(2) })]])
  for (const direction of ['asc', 'desc']) {
    const ordered = direction === 'asc' ? rows : [...rows].reverse();
    assert.doesNotThrow(() => read(ordered, direction), direction);
    for (let i = 0; i + 1 < ordered.length; i++) {
      const swapped = [...ordered]; [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      assert.throws(() => read(swapped, direction), ApiError, `${direction} swap ${i}`);
    }
    assert.throws(() => eventQuery({ ...query, sort: 'event_id', direction }, metadata));
  }
});

test('a link to a category takes away a search that was typed but not applied; the tab itself keeps it', async t => {
  const run = mounted(t, async (resource, { params }) => response(resource, params)); await flush(); run.action('toggle'); await flush();
  const { dom } = run, q = dom.get('events-q');
  const follow = async hash => { dom.window.location.hash = hash; dom.window.dispatchEvent(new Event('hashchange')); await flush(); await flush(); };
  for (const from of ['events', 'executables']) {
    await follow('#events/errors'); q.value = 'draft'; q.dispatchEvent(new Event('input'));
    if (from !== 'events') { await follow(`#${from}`); dom.get('events-toggle').dispatchEvent(new Event('click')); await flush(); await flush(); }
    assert.equal(q.value, 'draft'); assert.equal(dom.get('events-apply').className, 'button-primary');
    if (from !== 'events') await follow(`#${from}`);
    await follow('#events/warnings');
    assert.equal(run.calls.at(-1).params.kind, 'warnings'); assert.equal(run.calls.at(-1).params.q, null);
    assert.equal(q.value, '', from); assert.equal(dom.get('events-apply').className, '', from);
  }
});

test('a link to the category being read takes the typed search away at once, not what is typed after it', async t => {
  let slow = false; const pending = deferred();
  const run = mounted(t, async (resource, { params }) => {
    if (slow && resource.endsWith('/events')) await pending.promise;
    return response(resource, params);
  });
  await flush(); run.action('toggle'); await flush();
  const { dom } = run, q = dom.get('events-q');
  const follow = async hash => { dom.window.location.hash = hash; dom.window.dispatchEvent(new Event('hashchange')); await flush(); await flush(); };
  const type = value => { q.value = value; q.dispatchEvent(new Event('input')); };
  slow = true; await follow('#events/errors'); const count = run.calls.length;
  type('before'); dom.window.location.hash = ''; await follow('#events/errors');
  assert.equal(q.value, ''); assert.equal(run.calls.length, count, 'the read under way serves the same choice');
  type('after'); pending.resolve(); await flush(); await flush();
  assert.equal(q.value, 'after'); assert.equal(dom.get('events-apply').className, 'button-primary');
});
