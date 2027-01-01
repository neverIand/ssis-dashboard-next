import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createHistoryLoader } from '../src/history-loader.js';
import { parseHistorySelection } from '../src/history-navigation.js';
import { createOverview } from '../src/overview.js';
import { createPackages } from '../src/packages.js';
import { defaultSelection, parseSelection } from '../src/selection.js';
import { deferred, metadata } from './fixtures.js';
import { runningDetailResponse } from './detail-fixture.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { eventMetadata, eventPage } from './event-fixture.js';
import { historyMetadata, historyPage, historyRow } from './history-fixture.js';
import { packageErrors, packageRow, packagesApi, packagesMetadata, firstError } from './packages-fixture.js';
import { overviewPage, timelineFrom, timelineMetadata, timelinePage, timelineSummary } from './timeline-fixture.js';

// The refresh owners with a change stream (P5.3e): a full read serves frames and confirms coverage only when it
// succeeds; a partial, replaced or abandoned read serves nothing.
const flush = () => new Promise(resolve => setImmediate(resolve));

function fakeStream() {
  return {
    current: 'c.1/0/1', covered: false, confirmed: [], owner: null,
    snapshot() { return { phase: 'live', covered: this.covered }; },
    token() { return this.current; },
    confirm(value) {
      this.confirmed.push(value);
      if (value !== this.current) return false;
      this.covered = true;
      this.owner.streamChanged();
      return true;
    },
  };
}

function owner(t, create, options) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const stream = fakeStream(), calls = [], states = [];
  const value = create({ monotonicNow: () => Date.now(), ...options, stream, publish: state => states.push(state),
    api: { get(resource, request) { calls.push(resource); return options.get(resource, request); } } });
  stream.owner = value;
  t.after(() => value.dispose());
  return { owner: value, stream, calls, get state() { return states.at(-1); } };
}

const ended = (bounds = {}) => {
  const page = overviewPage(bounds);
  Object.assign(page.data[0], { status: { code: 7, name: 'succeeded' }, started_at: timelineFrom, ended_at: timelineFrom,
    duration_seconds: 1 });
  return page;
};

test('overview: a summary-only retry serves no frame, so a full refresh follows it at once', async t => {
  let failing = true;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => {
      if (resource === 'executions') return ended();
      if (failing) throw new ApiError('timeout');
      return timelineSummary();
    } });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  assert.equal(run.state.phase, 'summary-error');
  run.owner.request();                     // the stream's opening resync
  failing = false;
  await run.owner.retrySummary();
  assert.deepEqual(run.stream.confirmed, [], 'the counts alone confirm nothing');
  t.mock.timers.tick(0);
  await flush();
  assert.deepEqual(run.calls, ['executions', 'metrics/summary', 'metrics/summary', 'executions', 'metrics/summary']);
  assert.deepEqual(run.stream.confirmed, ['c.1/0/1']);
  assert.equal(run.state.poll.nextAt, 300000, 'covered, no active row: the calibration');
});

test('overview: an open timeline is part of the full read, and closing it keeps the calibration', async t => {
  let timelineFails = false;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => {
      if (resource === 'executions') return ended();
      if (resource === 'metrics/summary') return timelineSummary();
      if (timelineFails) throw new ApiError('timeout');
      return timelinePage();
    } });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  await run.owner.toggleTimeline();
  t.mock.timers.tick(1000);
  run.stream.current = 'c.1/0/2';         // a new connection: only a read that completes confirms it
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(-3), ['executions', 'metrics/summary', 'metrics/timeline']);
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the read with its timeline confirms');
  assert.equal(run.state.poll.nextAt, 301000);
  t.mock.timers.tick(5000);
  await run.owner.toggleTimeline();
  assert.equal(run.state.timeline.open, false);
  assert.equal(run.state.poll.nextAt, 301000, 'closing the timeline keeps the due time');
  await run.owner.toggleTimeline();
  run.stream.current = 'c.1/1/1';
  timelineFails = true;
  await run.owner.refresh();
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'a read whose timeline failed confirms nothing');
});

test('overview: a running row keeps the timed refresh while covered', async t => {
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => resource === 'executions' ? overviewPage() : timelineSummary() });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  assert.equal(run.stream.covered, true);
  assert.equal(run.state.poll.nextAt, 1000);
});

test('history: an abandoned read confirms nothing, and a replacing read serves the frame it started after', async t => {
  const settings = historyMetadata(), selection = parseHistorySelection('', settings), reads = [];
  const run = owner(t, createHistoryLoader, { metadata: settings, selection, get: (resource, { params }) => {
    const answer = deferred();
    reads.push({ answer, page: () => historyPage([historyRow('5', { status: { code: 7, name: 'succeeded' } })], params) });
    return answer.promise;
  } });
  void run.owner.load();
  run.owner.clear();                       // the scope was cleared while the read ran
  reads[0].answer.resolve(reads[0].page());
  await flush();
  assert.deepEqual(run.stream.confirmed, []);
  run.owner.select(selection);
  run.owner.request();                     // a frame while that read runs
  run.owner.select({ ...selection, limit: 100 });   // a new scope replaces it, after the frame
  reads[2].answer.resolve(reads[2].page());
  await flush();
  assert.deepEqual(run.stream.confirmed, ['c.1/0/1']);
  t.mock.timers.tick(0);
  await flush();
  assert.equal(reads.length, 3, 'the frame came before the replacing read, so nothing repeats');
  assert.equal(run.state.poll.nextAt, 300000, 'covered, no active row: the calibration');
  run.owner.request();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(reads.length, 4, 'an idle frame refreshes at once');
});

test('detail: a section-only read serves no frame, and a frame for another execution asks for nothing', async t => {
  const section = deferred();
  let sectionFails = false;
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: metadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: resource => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17'))
      : sectionFails ? Promise.reject(new ApiError('timeout')) : section.promise });
  await run.owner.load();
  assert.deepEqual(run.stream.confirmed, ['c.1/0/1']);
  t.mock.timers.tick(500);
  run.owner.request({ type: 'changes', ids: ['18'] });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.length, 1, 'not this execution');
  const opened = run.owner.section('executables').select();
  run.owner.request({ type: 'changes', ids: ['17'] });
  section.resolve(executablePage());
  await opened;
  assert.equal(run.stream.confirmed.length, 1, 'a section read confirms nothing');
  t.mock.timers.tick(0);
  await flush();
  assert.deepEqual(run.calls, ['executions/17', 'executions/17/executables', 'executions/17',
    'executions/17/executables'], 'the frame brought a full read');
  assert.equal(run.stream.confirmed.length, 2);
  sectionFails = true;
  await run.owner.load();
  assert.equal(run.stream.confirmed.length, 2, 'a read whose open section failed confirms nothing');
});

test('overview: opening the timeline does not postpone the calibration', async t => {
  const chart = deferred();
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => resource === 'executions' ? ended() : resource === 'metrics/summary' ? timelineSummary()
      : chart.promise });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  assert.equal(run.state.poll.nextAt, 300000);
  t.mock.timers.tick(290000);
  const opened = run.owner.toggleTimeline();
  t.mock.timers.tick(1000);
  chart.resolve(timelinePage());
  await opened;
  assert.equal(run.state.poll.nextAt, 300000, 'still five minutes after the last full read');
});

test('overview: closing the timeline while its read runs completes the full read the frame asked for', async t => {
  const chart = deferred();
  let charts = 0;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => resource === 'executions' ? ended() : resource === 'metrics/summary' ? timelineSummary()
      : ++charts === 2 ? chart.promise : timelinePage() });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  await run.owner.toggleTimeline();
  t.mock.timers.tick(1000);
  run.stream.current = 'c.1/0/2';
  run.owner.request();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.state.phase, 'loading-timeline');
  await run.owner.toggleTimeline();
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the list and the counts were read');
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions').length, 2, 'no second extra refresh');
});

test('overview: a read whose counts failed confirms nothing, even when its timeline succeeds or closes', async t => {
  let failing = false, chart = null;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => {
      if (resource === 'executions') return ended();
      if (resource === 'metrics/summary' && failing) throw new ApiError('timeout');
      return resource === 'metrics/summary' ? timelineSummary() : chart?.promise ?? timelinePage();
    } });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  await run.owner.toggleTimeline();
  run.stream.current = 'c.1/0/2';
  failing = true;
  await run.owner.refresh();
  assert.equal(run.state.phase, 'summary-error');
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/1');
  chart = deferred();
  void run.owner.refresh();
  await flush();
  assert.equal(run.state.phase, 'loading-timeline');
  await run.owner.toggleTimeline();
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/1', 'closing the chart completes nothing after failed counts');
});

test('overview: an expired-cursor fallback keeps the mark of the read it replaces', async t => {
  const failing = deferred();
  let expire = false;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async (resource, { params }) => {
      if (resource !== 'executions') return timelineSummary();
      if (!params.cursor) return ended({ has_more: true, next_cursor: 'second' });
      return expire ? failing.promise : ended();
    } });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  await run.owner.next();
  expire = true;
  const refreshed = run.owner.refresh();
  run.owner.request();                     // after the refresh began, before its fallback
  failing.reject(new ApiError('http', { status: 400, code: 'cursor_expired' }));
  await refreshed;
  const lists = run.calls.filter(resource => resource === 'executions').length;
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions').length, lists + 1,
    'the fallback started after the frame but serves only what its read started with');
});

test('detail: closing the section being read completes the full read; resync and anonymous frames ask', async t => {
  const section = deferred();
  let sections = 0;
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: metadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: resource => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17'))
      : ++sections === 2 ? section.promise : Promise.resolve(executablePage()) });
  await run.owner.load();
  await run.owner.section('executables').select();
  t.mock.timers.tick(500);
  run.stream.current = 'c.1/0/2';
  run.owner.request({ type: 'resync', reason: 'subscribe' });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.state.sectionBusy, 'executables');
  run.owner.section('executables').select();   // close it while it is read
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the execution was read');
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions/17').length, 2, 'no second extra read');
  run.owner.request({ type: 'changes', ids: null });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions/17').length, 3, 'an anonymous frame asks');
});

test('history: a row that has not ended keeps the timed refresh while covered', async t => {
  const settings = historyMetadata(), selection = parseHistorySelection('', settings);
  const run = owner(t, createHistoryLoader, { metadata: settings, selection,
    get: async (resource, { params }) => historyPage([historyRow('5', { status: { code: 2, name: 'running' },
      ended_at: null, duration_seconds: null })], params) });
  await run.owner.load();
  assert.equal(run.stream.covered, true);
  assert.equal(run.state.poll.nextAt, 30000);
});

test('detail: another tab chosen while a full read reads its section carries that read on', async t => {
  const section = deferred();
  let sections = 0;
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: metadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: resource => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17'))
      : resource.endsWith('/children') ? Promise.resolve(childPage())
      : ++sections === 2 ? section.promise : Promise.resolve(executablePage()) });
  await run.owner.load();
  await run.owner.section('executables').select();
  t.mock.timers.tick(500);
  run.stream.current = 'c.1/0/2';
  run.owner.request({ type: 'changes', ids: ['17'] });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.state.sectionBusy, 'executables');
  await run.owner.selectTab({ tab: 'children' });
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the execution and the tab now shown were read');
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions/17').length, 2, 'no second extra read');
});

test('detail: a base read that changes the package reads an open History again before it completes', async t => {
  let failing = false, renamed = false;
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: historyMetadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: resource => {
      if (resource === 'executions/17') {
        if (failing) return Promise.reject(new ApiError('timeout'));
        const response = runningDetailResponse('17');
        if (renamed) response.data.package_name = 'Renamed.dtsx';
        return Promise.resolve(response);
      }
      return Promise.resolve(resource === 'history' ? historyPage() : executablePage());
    } });
  await run.owner.load();
  await run.owner.section('history').select();
  failing = true;
  await run.owner.load();                  // fails and keeps what it showed
  assert.equal(run.state.phase, 'error');
  failing = false;
  renamed = true;
  run.stream.current = 'c.1/0/2';
  await run.owner.section('executables').select();   // reads the execution again: another package
  assert.deepEqual(run.calls.slice(-3), ['executions/17', 'executions/17/executables', 'history']);
  assert.notEqual(run.state.history.page, null);
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2');
});

test('detail: a changed query for the section being read carries the full read on', async t => {
  const events = deferred();
  let eventReads = 0;
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: eventMetadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: (resource, request) => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17'))
      : ++eventReads === 2 ? events.promise : Promise.resolve(eventPage(undefined, request.params)) });
  await run.owner.load();
  await run.owner.section('events').select();
  t.mock.timers.tick(500);
  run.stream.current = 'c.1/0/2';
  run.owner.request({ type: 'resync', reason: 'subscribe' });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.state.sectionBusy, 'events');
  await run.owner.section('events').applyEvents({ kind: 'errors' });
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the execution and the events now shown were read');
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions/17').length, 2, 'no second extra read');
});

test('detail: the sections left after a cancel carry the full read, which serves only the frames before it', async t => {
  const executables = deferred();
  let executableReads = 0;
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: metadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: resource => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17'))
      : resource.endsWith('/children') ? Promise.resolve(childPage())
      : ++executableReads === 2 ? executables.promise : Promise.resolve(executablePage()) });
  await run.owner.load();
  await run.owner.section('executables').select();
  await run.owner.section('children').select();
  t.mock.timers.tick(500);
  run.stream.current = 'c.1/0/2';
  run.owner.request({ type: 'changes', ids: ['17'] });
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.state.sectionBusy, 'executables');
  run.owner.request({ type: 'changes', ids: null });   // after the full read began
  await run.owner.section('executables').select();    // close it: the children are left to read
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the children completed the full read');
  assert.equal(run.calls.filter(resource => resource === 'executions/17').length, 2);
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions/17').length, 3,
    'the second frame came after that read began, so one more full read follows');
});

test('overview: closing a timeline whose read failed keeps the calibration date', async t => {
  let charts = 0;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => {
      if (resource === 'executions') return ended();
      if (resource === 'metrics/summary') return timelineSummary();
      if (++charts === 1) throw new ApiError('timeout');
      return timelinePage();
    } });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  t.mock.timers.tick(2000);
  await run.owner.toggleTimeline();
  assert.equal(run.state.timeline.error?.kind, 'timeout');
  assert.equal(run.state.poll.nextAt, 3000, 'the backoff');
  t.mock.timers.tick(500);
  await run.owner.toggleTimeline();
  assert.equal(run.state.poll.failures, 0);
  assert.equal(run.state.poll.nextAt, 300000, 'five minutes after the last full read');
});

test('detail: selecting another execution confirms the token its own read began with', async t => {
  const second = deferred();
  const run = owner(t, createDetailLoader, { executionId: '17', metadata: metadata(), pollIntervalMs: 1000,
    maxPollIntervalMs: 10000,
    get: resource => resource === 'executions/17' ? Promise.resolve(runningDetailResponse('17')) : second.promise });
  await run.owner.load();
  run.stream.current = 'c.1/0/2';
  const selected = run.owner.select('18');
  run.owner.request({ type: 'changes', ids: null });   // after the new read began
  run.stream.current = 'c.1/0/3';
  second.resolve(runningDetailResponse('18'));
  await selected;
  assert.equal(run.stream.confirmed.at(-1), 'c.1/0/2', 'the token taken when the read of 18 began');
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions/18').length, 2, 'the frame brings one more read');
});

test('overview: closing a slow timeline read does not stretch the polling wait', async t => {
  const chart = deferred();
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => resource === 'executions' ? overviewPage() : resource === 'metrics/summary'
      ? timelineSummary() : chart.promise });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  t.mock.timers.tick(1000);
  void run.owner.toggleTimeline();
  await flush();
  t.mock.timers.tick(20000);
  await run.owner.toggleTimeline();
  assert.equal(run.state.poll.nextAt, 22000, 'the interval after the close, not five times the cancelled read');
});

test('overview: closing a timeline whose read failed for good lifts the block, and a pending frame refreshes', async t => {
  let charts = 0;
  const run = owner(t, createOverview, { metadata: timelineMetadata(), pollIntervalMs: 1000, maxPollIntervalMs: 10000,
    get: async resource => resource === 'executions' ? ended() : resource === 'metrics/summary' ? timelineSummary()
      : ++charts === 1 ? timelinePage(undefined, { bucket: 'day' }) : timelinePage() });
  await run.owner.apply(defaultSelection(timelineMetadata()));
  await run.owner.toggleTimeline();
  assert.equal(run.state.poll.mode, 'blocked', 'a malformed chart is not retried');
  run.owner.request();
  t.mock.timers.tick(0);
  await flush();
  const lists = run.calls.filter(resource => resource === 'executions').length;
  await run.owner.toggleTimeline();
  t.mock.timers.tick(0);
  await flush();
  assert.equal(run.calls.filter(resource => resource === 'executions').length, lists + 1);
});

test('packages: a read counts for the stream only with all its parts; a run in progress keeps the timed refresh', async t => {
  const settings = packagesMetadata(), rows = [packageRow('5', 4)];
  let failing = true;
  const { api } = packagesApi({ rows, errors: () => { if (failing) throw new ApiError('timeout'); return packageErrors([['5', firstError()]]); } });
  const run = owner(t, createPackages, { metadata: settings, get: api.get });
  await run.owner.apply(parseSelection('?view=packages', settings));
  assert.deepEqual([run.state.errorPart, run.stream.confirmed], ['Error messages', []]);
  failing = false;
  await run.owner.refresh();
  assert.deepEqual([run.stream.confirmed, run.state.poll.nextAt], [['c.1/0/1'], 300000], 'covered, nothing runs: the calibration');
  rows.push(packageRow('4', 2));
  await run.owner.refresh();
  assert.equal(run.state.poll.nextAt, 30000);
});

test('packages and executions: a view that is not on the page plans no refresh and takes no frame', async t => {
  const settings = packagesMetadata(), { api } = packagesApi({ rows: [packageRow('5', 2)] });
  const packages = owner(t, createPackages, { metadata: settings, get: api.get });
  const overview = createOverview({ metadata: timelineMetadata(), monotonicNow: () => Date.now(), publish: () => {},
    api: { async get(resource) { reads.push(resource); return resource === 'executions' ? ended() : timelineSummary(); } } }), reads = [];
  t.after(() => overview.dispose());
  await packages.owner.apply(parseSelection('?view=packages', settings));
  await overview.apply(defaultSelection(timelineMetadata()));
  packages.owner.suspend(); overview.suspend();
  const before = [packages.calls.length, reads.length];
  packages.owner.request(); overview.request();
  for (let minute = 0; minute < 10; minute += 1) { t.mock.timers.tick(60000); await flush(); }
  assert.deepEqual([packages.calls.length, reads.length], before);
  assert.equal(packages.state.poll.mode, 'idle');
});
