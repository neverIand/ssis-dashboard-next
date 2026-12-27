import assert from 'node:assert/strict';
import test from 'node:test';
import { executionHref, readOverviewReturn } from '../src/detail-navigation.js';
import { createOverview } from '../src/overview.js';
import { mountOverview } from '../src/render-overview.js';
import { defaultSelection, parseSelection, selectionParams, selectionSearch } from '../src/selection.js';
import { calendarBound, createServerClock, nextDate, presetRange, projectTime, rangeLabel } from '../src/time-range.js';
import { deferred, envelope, wireTime } from './fixtures.js';
import { overviewDOM } from './overview-dom.js';
import { overviewPage, timelineBucket, timelineMetadata, timelinePage, timelineSummary } from './timeline-fixture.js';

const metadata = timelineMetadata();
const selection = query => parseSelection(query, metadata);
const navigation = { appBase: '/ops/app/', origin: 'https://example.test', metadata };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('preset tokens are validated, shareable and retained by detail-return links without API tokens', () => {
  for (const token of ['24h', '7d', '30d', 'today']) {
    const value = selection(`?created=${token}&folder=Folder&limit=37`);
    assert.deepEqual(selection(selectionSearch(value, metadata)), value);
    assert.equal('created' in selectionParams(value), false);
    assert.match(rangeLabel(value, 'Europe/London'), /Last|Today/);
    const detail = new URL(executionHref('1', value, navigation), navigation.origin);
    const returned = readOverviewReturn(detail.search, navigation);
    assert.deepEqual(returned.selection, value);
    assert.deepEqual(selection(new URL(returned.href, navigation.origin).search), value);
  }
  for (const query of ['?created=all', '?created=24h&created=7d', '?created=',
    '?created=24h&from=2026-10-17T00:00:00Z', '?created=today&to=2026-10-17T00:00:00Z']) {
    assert.throws(() => selection(query), query);
  }
  const small = { ...metadata, limits: { ...metadata.limits, max_range_hours: 24 } };
  assert.throws(() => parseSelection('?created=7d', small));
  assert.throws(() => parseSelection('?created=180d', metadata));
  assert.equal(parseSelection('?created=180d', { ...metadata, limits: { ...metadata.limits, max_range_hours: 4320 } }).created, '180d');
  assert.equal(parseSelection('?created=today', small).created, 'today');
});

test('server clock advances precise server instants using elapsed monotonic time', t => {
  let elapsed = 0;
  const clock = createServerClock(wireTime, () => elapsed);
  t.mock.method(Date, 'now', () => Date.parse('2099-01-01T00:00:00Z'));
  assert.equal(clock.read(), wireTime);
  elapsed = 30000;
  assert.equal(clock.read(), '2026-10-17T16:00:30.1234567Z');
  clock.observe('1969-12-31T23:59:59.9999999Z');
  assert.equal(clock.read(), '1969-12-31T23:59:59.9999999Z');
  elapsed += 1000;
  assert.equal(clock.read(), '1970-01-01T00:00:00.9999999Z');
  assert.throws(() => createServerClock(null).read(), /Server time/);
});

function rolling(t, options = {}) {
  let elapsed = 0, state;
  const calls = [], start = options.serverTime ?? wireTime, zone = (options.metadata ?? metadata).display_timezone;
  let asOf = start;
  // Elapsed milliseconds plus the start's four sub-millisecond digits.
  const serverNow = () => new Date(Date.parse(start) + elapsed).toISOString().replace(/Z$/, `${start.slice(23, 27)}Z`);
  const owner = createOverview({ metadata, serverTime: start, monotonicNow: () => elapsed,
    autoRefresh: false, ...options, publish: value => { state = value; }, api: {
      async get(resource, { params }) {
        calls.push({ resource, params });
        // The API answers with canonical seven-digit UTC bounds.
        const canonical = value => value?.replace(/:(\d{2})Z$/, ':$1.0000000Z');
        const bounds = { from: canonical(params.from), to: canonical(params.to), generated_at: serverNow() };
        if (resource === 'executions') {
          if (!params.cursor) asOf = serverNow();
          const page = overviewPage({ ...bounds, limit: params.limit,
            as_of: asOf, has_more: !params.cursor, next_cursor: params.cursor ? null : 'page-two' });
          return page;
        }
        if (resource === 'metrics/summary') return timelineSummary(bounds);
        const buckets = [];
        if (params.bucket === 'hour') {
          const hour = 3600000, end = Date.parse(bounds.to), wire = at => new Date(at).toISOString().replace('.000Z', '.0000000Z');
          for (let at = Math.floor(Date.parse(bounds.from) / hour) * hour; at < end; at += hour) {
            buckets.push(timelineBucket(wire(at), wire(at + hour)));
          }
          return timelinePage(buckets, { ...bounds, selected_statuses: [], bucket: 'hour' });
        }
        let date = projectTime(params.from, zone).date;
        while (calendarBound(date, '', zone) < params.to) {
          const next = nextDate(date);
          buckets.push(timelineBucket(calendarBound(date, '', zone), calendarBound(next, '', zone)));
          date = next;
        }
        // The API uses canonical seven-digit UTC bounds for calendar buckets.
        for (const bucket of buckets) for (const key of ['start','end']) bucket[key] = bucket[key].replace('Z', '.0000000Z');
        return timelinePage(buckets, { ...bounds, selected_statuses: [], bucket: 'day' });
      },
    } });
  t.after(owner.dispose);
  return { owner, calls, advance(ms) { elapsed += ms; }, get state() { return state; } };
}

test('Today starts at the first real instant when local midnight is skipped', async t => {
  // America/Santiago, 6 September 2026: clocks jump from 00:00 to 01:00, so the day starts at 04:00 UTC.
  const santiago = { ...metadata, display_timezone: 'America/Santiago' };
  const run = rolling(t, { metadata: santiago, serverTime: '2026-09-06T15:00:00.1234567Z' });
  await run.owner.apply(parseSelection('?created=today', santiago));
  assert.equal(run.state.error, null);
  const list = run.calls.find(call => call.resource === 'executions');
  assert.deepEqual([list.params.from, list.params.to], ['2026-09-06T04:00:00Z', '2026-09-06T15:00:00.1234567Z']);
  assert.equal(run.state.page.meta.from, '2026-09-06T04:00:00.0000000Z');
});

test('Today longer than the maximum is not read: on a restored link and on a refresh that crosses the cap', async t => {
  // Full-review R-07: the selection is valid, but its window grows through the day.
  const short = { ...metadata, display_timezone: 'UTC', limits: { ...metadata.limits, max_range_hours: 12 } };
  const late = rolling(t, { metadata: short, serverTime: '2026-10-17T13:00:00.1234567Z' });
  await late.owner.apply(parseSelection('?created=today', short));
  assert.equal(late.calls.length, 0);
  assert.equal(late.state.error.message, 'Today is now longer than the 12-hour maximum. Choose another period.');

  const run = rolling(t, { metadata: short, serverTime: '2026-10-17T11:59:00.1234567Z' });
  await run.owner.apply(parseSelection('?created=today', short));
  assert.equal(run.state.error, null);
  const reads = run.calls.length;
  run.advance(60000);
  await run.owner.refresh();
  assert.equal(run.calls.length, reads, 'nothing is read once Today is 12 hours and a second long');
  assert.match(run.state.error.message, /^Today is now longer than the 12-hour maximum/);

  // A Today choice checked at the cap reads with that time, though the clock has since moved past it.
  const checked = rolling(t, { metadata: short, serverTime: '2026-10-17T12:00:00.0010000Z' });
  await checked.owner.apply(parseSelection('?created=today', short), { serverTime: '2026-10-17T12:00:00Z' });
  assert.equal(checked.state.error, null);
  const list = checked.calls.find(call => call.resource === 'executions');
  assert.deepEqual([list.params.from, list.params.to], ['2026-10-17T00:00:00Z', '2026-10-17T12:00:00Z']);
});

test('Today chosen again while page one loads reads again at the newer time', async t => {
  const utc = { ...metadata, display_timezone: 'UTC' };
  const held = [];
  const owner = createOverview({ metadata: utc, serverTime: '2026-10-17T23:59:55Z', monotonicNow: () => 0,
    autoRefresh: false, publish: () => {}, api: { get: (resource, { params }) => new Promise(resolve => held.push({ resource, params, resolve })) } });
  t.after(owner.dispose);
  const today = parseSelection('?created=today', utc);
  void owner.apply(today);
  await flush();
  void owner.apply(today, { serverTime: '2026-10-18T00:00:05Z' });
  await flush();
  assert.deepEqual(held.filter(call => call.resource === 'executions').map(call => [call.params.from, call.params.to]),
    [['2026-10-17T00:00:00Z', '2026-10-17T23:59:55.0000000Z'], ['2026-10-18T00:00:00Z', '2026-10-18T00:00:05Z']]);
  void owner.apply(today);
  await flush();
  assert.equal(held.filter(call => call.resource === 'executions').length, 2, 'the same selection without a new time waits');
});

test('a Today past the maximum offers no Retry or Refresh advice, only its way out', async t => {
  const short = { ...metadata, display_timezone: 'UTC', limits: { ...metadata.limits, max_range_hours: 12 } };
  const dom = overviewDOM();
  const view = mountOverview(dom.root, { metadata: short, appBase: '/ops/app/', serverTime: '2026-10-17T13:00:00Z',
    monotonicNow: () => 0, api: { get: async () => { throw new Error('no read expected'); } } });
  t.after(view.dispose);
  await view.apply(parseSelection('?created=today', short));
  const status = dom.root.querySelector('[data-poll-status]');
  assert.equal(dom.root.querySelector('[data-list-retry]').hidden, true);
  assert.match(status.title, /Today is now longer than the 12-hour maximum\. Choose another period\./);
  assert.doesNotMatch(status.title, /Refresh/);
});

test('the mounted Overview gives the filters its server-anchored time for Today', t => {
  const view = mountOverview(overviewDOM().root, { metadata, appBase: '/ops/app/', serverTime: wireTime, monotonicNow: () => 0,
    api: { get: async () => new Promise(() => {}) } });
  t.after(view.dispose);
  assert.equal(view.serverTime(), wireTime);
});

test('relative page one rolls on refresh, Previous and First page; deeper cursors replay exact bounds', async t => {
  const run = rolling(t), value = selection('?created=24h');
  await run.owner.apply(value);
  const first = run.state.page.meta;
  assert.equal(first.to, wireTime);
  assert.deepEqual(run.calls.map(call => call.resource), ['executions','metrics/summary']);
  run.advance(30000); await run.owner.refresh();
  assert.equal(run.state.page.meta.to, '2026-10-17T16:00:30.1234567Z');
  const refreshed = run.state.page.meta;
  await run.owner.next();
  assert.equal(run.state.pageNumber, 2);
  run.advance(30000); await run.owner.refresh();
  assert.equal(run.state.page.meta.to, refreshed.to);
  assert.equal(run.calls.at(-2).params.cursor, 'page-two');
  assert.equal(run.calls.at(-2).params.from, refreshed.from);
  await run.owner.previous();
  assert.equal(run.state.pageNumber, 1);
  assert.equal(run.state.page.meta.to, '2026-10-17T16:01:00.1234567Z');
  await run.owner.next(); run.advance(30000); await run.owner.latest();
  assert.equal(run.state.pageNumber, 1);
  assert.equal(run.calls.at(-2).params.cursor, undefined);
  assert.equal(run.state.page.meta.to, '2026-10-17T16:01:30.1234567Z');
  assert.equal(run.state.selection.created, '24h');
  assert.equal(run.calls.some(call => 'created' in call.params), false);
});

test('in-document Back reuses a deeper preset window and a fresh detail return starts at page one', async t => {
  const run = rolling(t), value = selection('?created=24h');
  await run.owner.apply(value); await run.owner.next();
  await run.owner.apply(selection('?created=7d'));
  run.advance(60000); await run.owner.apply(value, { restore: true });
  assert.equal(run.state.pageNumber, 2);
  assert.equal(run.state.page.meta.to, wireTime);
  assert.equal(run.calls.at(-2).params.cursor, 'page-two');
  const fresh = rolling(t); fresh.advance(60000);
  const returned = readOverviewReturn(new URL(executionHref('1', value, navigation), navigation.origin).search, navigation);
  await fresh.owner.apply(returned.selection);
  assert.equal(fresh.state.pageNumber, 1);
  assert.equal(fresh.state.page.meta.to, '2026-10-17T16:01:00.1234567Z');
});

test('relative cycles retain the serialized list-summary-open-timeline sequence', async t => {
  const run = rolling(t);
  await run.owner.apply(selection('?created=24h'));
  await run.owner.toggleTimeline();
  assert.equal(run.state.timeline.error, null);
  run.calls.length = 0; run.advance(30000);
  await run.owner.refresh();
  assert.deepEqual(run.calls.map(call => call.resource), ['executions','metrics/summary','metrics/timeline']);
  assert.equal(run.state.timeline.error, null);
  assert.equal(run.calls[2].params.to, run.calls[0].params.to);
  assert.deepEqual([run.calls[2].params.bucket, run.state.timeline.page.data.length], ['hour', 25]);
  run.calls.length = 0; await run.owner.toggleTimeline(); await run.owner.refresh();
  assert.deepEqual(run.calls.map(call => call.resource), ['executions','metrics/summary']);
});

test('scheduled preset refreshes advance page one without metadata requests or client wall time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout','Date'], now: Date.parse('2099-01-01T00:00:00Z') });
  const run = rolling(t, { autoRefresh: true });
  await run.owner.apply(selection('?created=24h'));
  for (let cycle = 1; cycle <= 2; cycle += 1) {
    run.advance(30000); t.mock.timers.tick(30000); await flush();
    assert.equal(run.state.phase, 'ready');
    assert.equal(run.state.page.meta.to, `2026-10-17T16:0${cycle === 2 ? '1:00' : '0:30'}.1234567Z`);
    assert.equal(run.calls.length, 2 * (cycle + 1));
  }
  assert.equal(run.calls.some(call => call.resource === 'meta'), false);
});

test('absolute bookmarked bounds retain exact wire values across refreshes', async t => {
  const run = rolling(t);
  const bounds = presetRange('24h', wireTime, 'Europe/London');
  await run.owner.apply({ ...defaultSelection(metadata), ...bounds });
  run.advance(60000); await run.owner.refresh();
  assert.equal(run.calls.at(-2).params.from, bounds.from);
  assert.equal(run.calls.at(-2).params.to, bounds.to);
  assert.equal(run.state.selection.created, null);
});

test('unavailable events keep overview count links on the execution without a category fragment', async t => {
  const dom = overviewDOM(), result = overviewPage();
  result.data[0].warning_count = 2; result.data[0].error_count = 3;
  const view = mountOverview(dom.root, { metadata, appBase: '/ops/app/',
    api: { get: async resource => resource === 'executions' ? result : timelineSummary() } });
  t.after(view.dispose);
  const applied = selection('?folder=Old&project=Old&status=2');
  await view.apply(applied);
  const cells = dom.body.firstChild.children;
  for (const [index, count] of [[6, '2'], [7, '3']]) {
    const link = cells[index].firstChild, url = new URL(link.href, navigation.origin);
    assert.equal(link.textContent, count);
    assert.equal(url.hash, ''); assert.equal(link.href, cells[0].firstChild.href);
    assert.deepEqual(readOverviewReturn(url.search, navigation).selection, applied);
  }
});

test('Failed counts and selects ended-unexpectedly runs (status 6) instead of hiding them under Other', async t => {
  const dom = overviewDOM(), changes = [];
  const withHalted = structuredClone(metadata);
  withHalted.execution_statuses.splice(3, 0, { code: 6, name: 'halted' });
  const summary = timelineSummary();
  summary.data.by_status.splice(3, 0, { code: 6, name: 'halted', count: 4 });
  summary.data.total += 4;
  const view = mountOverview(dom.root, { metadata: withHalted, appBase: '/ops/app/', onSelect: value => changes.push(value),
    api: { get: async resource => resource === 'executions' ? overviewPage() : summary } });
  t.after(view.dispose);
  await view.apply(selection('?folder=Old'));
  const card = key => dom.root.querySelector(`[data-status-card="${key}"]`);
  assert.equal(dom.root.querySelector('[data-count="failed"]').textContent, '6', '2 failed + 4 ended unexpectedly');
  assert.equal(card('other').hidden, true, 'nothing else is left for Other');
  card('failed').dispatchEvent(new Event('click', { cancelable: true }));
  assert.deepEqual(changes.at(-1), { status: [4, 6] });
  assert.deepEqual(parseSelection(new URL(card('failed').href, navigation.origin).search, withHalted).status, [4, 6]);
});

test('without status 6 in the metadata, Failed counts and selects only 4 and Other keeps the rest', async t => {
  const dom = overviewDOM(), changes = [];
  const summary = timelineSummary();
  summary.data.by_status.splice(3, 0, { code: 6, name: 'unknown', count: 1 });
  summary.data.total += 1;
  const view = mountOverview(dom.root, { metadata, appBase: '/ops/app/', onSelect: value => changes.push(value),
    api: { get: async resource => resource === 'executions' ? overviewPage() : summary } });
  t.after(view.dispose);
  await view.apply(selection('?folder=Old'));
  const card = key => dom.root.querySelector(`[data-status-card="${key}"]`);
  assert.equal(dom.root.querySelector('[data-count="failed"]').textContent, '2');
  assert.equal(dom.root.querySelector('[data-count="other"]').textContent, '1');
  card('failed').dispatchEvent(new Event('click', { cancelable: true }));
  assert.deepEqual(changes.at(-1), { status: [4] });
});

test('a Failed card with no listed failure codes is never marked current', async t => {
  const dom = overviewDOM();
  const bare = structuredClone(metadata);
  bare.execution_statuses = bare.execution_statuses.filter(item => item.code !== 4);
  const summary = timelineSummary();   // status 4 keeps its bucket (count 0), which the summary reader requires
  summary.data.by_status.find(item => item.code === 4).count = 0;
  summary.data.total -= 2;
  const view = mountOverview(dom.root, { metadata: bare, appBase: '/ops/app/', onSelect: () => {},
    api: { get: async resource => resource === 'executions' ? overviewPage() : summary } });
  t.after(view.dispose);
  await view.apply(parseSelection('?folder=Old', bare));
  const card = key => dom.root.querySelector(`[data-status-card="${key}"]`);
  assert.equal(dom.root.querySelector('[data-count="total"]').textContent, '8', 'the summary loaded');
  assert.equal(card('total').getAttribute('aria-current'), 'true');
  assert.equal(card('failed').getAttribute('aria-disabled'), 'true');
  assert.equal(card('failed').getAttribute('aria-current'), null);
});

test('summary cards include Other, apply exact statuses and clear with Total; row links retain selection', async t => {
  const dom = overviewDOM(), changes = [];
  const enabled = structuredClone(metadata); enabled.capabilities.events = true;
  const summary = timelineSummary(); summary.data.by_status[0].count = 2; summary.data.total += 2;
  const view = mountOverview(dom.root, { metadata: enabled, appBase: '/ops/app/', onSelect: value => changes.push(value),
    api: { get: async resource => resource === 'executions' ? overviewPage() : summary } });
  t.after(view.dispose);
  await view.apply(selection('?folder=Old&project=Old&status=2'));
  const card = key => dom.root.querySelector(`[data-status-card="${key}"]`);
  assert.equal(card('other').hidden, false);
  assert.equal(dom.root.querySelector('[data-count="other"]').textContent, '2');
  for (const [key, expected] of [['running',[2]],['succeeded',[7]],['failed',[4]],['other',[1]],['total',[]]]) {
    card(key).dispatchEvent(new Event('click', { cancelable: true }));
    assert.deepEqual(changes.at(-1), { status: expected });
    assert.deepEqual(selection(new URL(card(key).href, navigation.origin).search).status, expected);
  }
  const cells = dom.body.firstChild.children;
  assert.equal(cells[2].firstChild.href, cells[0].firstChild.href);
  for (const [index, kind] of [[6,'warnings'],[7,'errors']]) {
    const url = new URL(cells[index].firstChild.href, navigation.origin);
    assert.equal(url.hash, `#events/${kind}`);
    assert.deepEqual(readOverviewReturn(url.search, navigation).selection, selection('?folder=Old&project=Old&status=2'));
    assert.match(cells[index].firstChild.getAttribute('aria-label'), new RegExp(kind));
  }
  const folder = cells[1].children[0], project = cells[1].children[1];
  folder.dispatchEvent(new Event('click', { cancelable: true }));
  assert.deepEqual(changes.at(-1), { folder: 'Folder', project: null });
  project.dispatchEvent(new Event('click', { cancelable: true }));
  assert.deepEqual(changes.at(-1), { folder: 'Folder', project: 'Project' });
  assert.equal(selection(new URL(folder.href, navigation.origin).search).project, null);
  assert.equal(selection(new URL(project.href, navigation.origin).search).project, 'Project');
  assert.deepEqual(selection(new URL(project.href, navigation.origin).search).status, [2]);
  const before = changes.length;
  const modified = new Event('click', { cancelable: true }); Object.defineProperty(modified, 'ctrlKey', { value: true });
  project.dispatchEvent(modified);
  assert.equal(changes.length, before); assert.equal(modified.defaultPrevented, false);
  summary.data.by_status[0].count = 0; summary.data.total -= 2;
  const packageLink = cells[2].firstChild; packageLink.focus(); await view.refresh();
  assert.equal(card('other').hidden, true);
  assert.equal(dom.body.firstChild.children[2].firstChild, packageLink);
  assert.equal(dom.document.activeElement, packageLink);
  summary.data.by_status.push({ code: 42, name: 'unknown', count: 3 }); summary.data.total += 3;
  await view.refresh();
  assert.equal(dom.root.querySelector('[data-count="other"]').textContent, '3');
  assert.equal(dom.get('summary-other-note').hidden, false);
  assert.match(dom.get('summary-other-note').textContent, /3 executions with unknown status codes/);
  await view.apply(null); assert.equal(card('failed').href, '');
  assert.equal(dom.get('summary-other-note').textContent, '');
});

test('keyboard summary activation keeps its link and focus through list and summary reloads', async t => {
  const dom = overviewDOM(), pending = [];
  let slow = false, applied = selection(''), applying;
  const summary = timelineSummary(); summary.data.by_status[0].count = 2; summary.data.total += 2;
  const page = () => ({ ...overviewPage(), data: [] });
  const card = key => dom.root.querySelector(`[data-status-card="${key}"]`);
  const view = mountOverview(dom.root, { metadata, appBase: '/ops/app/', onSelect(changes) {
    applied = { ...applied, ...changes }; applying = view.apply(applied);
  }, api: { get(resource) {
    if (!slow) return Promise.resolve(resource === 'executions' ? page() : summary);
    const wait = deferred(); pending.push(wait); return wait.promise;
  } } });
  t.after(view.dispose);
  await view.apply(applied); slow = true;
  for (const key of ['failed','total','other']) {
    const link = card(key); link.focus();
    // Enter activates a native link with a click (detail=0), not a keydown handler.
    const enter = new Event('click', { cancelable: true }); Object.defineProperty(enter, 'detail', { value: 0 });
    link.dispatchEvent(enter);
    assert.equal(enter.defaultPrevented, true);
    await flush();
    for (const stage of ['list','summary']) {
      assert.equal(dom.document.activeElement, link, stage);
      assert.equal(link.hidden, false, stage);
      assert.ok(link.href, stage);
      assert.equal(link.getAttribute('aria-disabled'), 'true');
      assert.deepEqual(selection(new URL(link.href, navigation.origin).search).status, applied.status);
      const duplicate = new Event('click', { cancelable: true }); link.dispatchEvent(duplicate);
      assert.equal(duplicate.defaultPrevented, true);
      assert.equal(pending.length, 1, 'Disabled activation must not start more work');
      pending.shift().resolve(stage === 'list' ? page() : summary);
      await flush();
    }
    await applying;
    assert.equal(dom.document.activeElement, link);
    assert.equal(link.getAttribute('aria-disabled'), 'false');
  }
  const refresh = view.refresh();
  pending.shift().resolve(page()); await flush();
  const zero = timelineSummary();
  pending.shift().resolve(zero); await refresh;
  assert.equal(card('other').hidden, true);
  assert.equal(dom.document.activeElement, card('total'), 'A withdrawn Other card has a visible focus fallback');
});
