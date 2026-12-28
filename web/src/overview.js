import { ApiError, badResponse, transient } from './api.js';
import { createDisplay, formatCode, formatId, formatText } from './display.js';
import { selectionParams, timestampTicks, validateSelection } from './selection.js';
import { createRefreshLoop } from './refresh-loop.js';
import { defaultBucket, hourBucketsFit, readTimeline, timelineParams, timelineScope } from './timeline.js';
import { createServerClock, presetRange } from './time-range.js';
import { readEstimate } from './history.js';
import { observationOrder } from './observation-page.js';

const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/;
const copyPath = (path) => ({ ...path, entries: [...path.entries] });

function wireTime(value, display, nullable = true) {
  if (value === null && !nullable) throw new TypeError();
  if (value !== null && (typeof value !== 'string' || !utc.test(value))) throw new TypeError();
  display.timestamp(value);
}

function requiredCount(value, display) {
  if (value === null) throw new TypeError();
  display.count(value);
}

function code(value) {
  if (value === null || value.code < -2147483648 || value.code > 2147483647) throw new TypeError();
  formatCode(value);
}

function name(value, width) {
  formatText(value);
  if (!value || value.length > width || value.includes('\0')) throw new TypeError();
}

export function readExecutionPage(response, selection, metadata, display) {
  try {
    const { data, meta } = response;
    if (!Array.isArray(data) || data.length > selection.limit || meta.limit !== selection.limit
        || meta.sort !== selection.sort || meta.direction !== selection.direction
        || meta.consistency !== 'live'
        || typeof meta.has_more !== 'boolean'
        || (meta.has_more ? typeof meta.next_cursor !== 'string' || !meta.next_cursor
          || meta.next_cursor.length > metadata.limits.max_cursor_characters || !data.length
          : meta.next_cursor !== null)) throw new TypeError();
    if (meta.upper_id === null) { if (data.length) throw new TypeError(); }
    else formatId(meta.upper_id);
    wireTime(meta.from, display, false);
    wireTime(meta.to, display, false);
    wireTime(meta.as_of, display, false);
    wireTime(meta.generated_at, display, false);
    const span = timestampTicks(meta.to) - timestampTicks(meta.from);
    if (span <= 0n || span > BigInt(metadata.limits.max_range_hours) * 36000000000n) throw new TypeError();
    if ((selection.from !== null && timestampTicks(selection.from) !== timestampTicks(meta.from))
        || (selection.to !== null && timestampTicks(selection.to) !== timestampTicks(meta.to))) throw new TypeError();
    const ids = new Set(), sort = selection.sort, named = ['project_name', 'package_name', 'environment'].includes(sort);
    // Each order is followed by the ID in its direction, missing keys last. Names follow the catalog collation, so
    // only their missing values and identical names are checked. A duration page is not checked: its rows are ranked
    // before their times are read again, and an execution that ends in between may move.
    const order = sort === 'duration_seconds' ? () => {} : sort === 'environment' ? environmentOrder(selection.direction === 'desc')
      : observationOrder(selection.direction === 'desc', { collated: named });
    for (const row of data) {
      if (typeof row.execution_id !== 'string' || ids.has(row.execution_id)) throw new TypeError();
      formatId(row.execution_id);
      ids.add(row.execution_id);
      // Every row is at or below the page chain's fence.
      if (BigInt(row.execution_id) > BigInt(meta.upper_id)) throw new TypeError();
      name(row.folder_name, 128);
      name(row.project_name, 128);
      name(row.package_name, 260);
      code(row.status);
      // The name is the code's canonical name; a code the page does not know is named unknown.
      if (row.status.name !== (metadata.execution_statuses.find(item => item.code === row.status.code)?.name
        ?? 'unknown')) throw new TypeError();
      wireTime(row.created_at, display, false);
      const created = timestampTicks(row.created_at);
      // Status is live: a row can leave the selected statuses while its page is being read (API contract, paging).
      if (created < timestampTicks(meta.from) || created >= timestampTicks(meta.to)) throw new TypeError();
      wireTime(row.started_at, display);
      wireTime(row.ended_at, display);
      display.duration(row.duration_seconds);
      display.duration(row.elapsed_seconds);
      requiredCount(row.warning_count, display);
      requiredCount(row.error_count, display);
      if ((row.started_at === null && (row.duration_seconds !== null || row.elapsed_seconds !== null))
          || (row.ended_at === null && row.duration_seconds !== null)) throw new TypeError();
      // The API estimates only a started row that has not ended (NULL when the capability is off).
      if (row.estimate === undefined || (row.estimate !== null && row.ended_at !== null)) throw new TypeError();
      if (row.estimate !== null) readEstimate(row.estimate, row.started_at, display);
      order(BigInt(row.execution_id), overviewKey(row, sort));
    }
    order.done?.();
    return response;
  } catch { throw badResponse(response); }
}

// An environment orders by its folder, missing folders last, then within a folder by its name, missing names last; each
// part follows the catalog collation. Every row between two identical folders (trailing spaces aside; a missing folder
// counts as one) compares equal to them, so overlapping spans of identical folders form one group of equal folders, and
// within a group the names are checked as other collated names are: missing last, identical names by ID.
function environmentOrder(descending) {
  const rows = [];
  const order = (id, [folder, name]) => {
    if (rows.length && rows.at(-1).folder === null && folder !== null) throw new TypeError();
    rows.push({ id, folder: folder === null ? null : folder.replace(/ +$/, ''), name });
  };
  order.done = () => {
    const last = new Map(rows.map((row, index) => [row.folder, index]));
    for (let start = 0, end = 0; start < rows.length; start = end + 1) {
      end = start;
      for (let k = start; k <= end; k++) end = Math.max(end, last.get(rows[k].folder));
      const names = observationOrder(descending, { collated: true });
      for (let k = start; k <= end; k++) names(rows[k].id, rows[k].name);
    }
  };
  return order;
}

// The key a row was ordered by, or null for a missing one.
function overviewKey(row, sort) {
  if (sort === 'execution_id') return BigInt(row.execution_id);
  if (['created_at', 'started_at', 'ended_at'].includes(sort)) return row[sort] === null ? null : timestampTicks(row[sort]);
  if (sort === 'status') return row.status.code;
  if (sort === 'logging_level') return row.logging_level?.code ?? null;
  if (sort === 'warning_count' || sort === 'error_count') return BigInt(row[sort]);
  if (sort === 'environment') return [row.environment?.folder_name ?? null, row.environment?.name ?? null];
  return row[sort];
}

export function readSummary(response, page, metadata, display) {
  try {
    const { data, meta } = response;
    wireTime(meta.generated_at, display, false);
    if (meta.from !== page.meta.from || meta.to !== page.meta.to || meta.status_scope !== 'all'
        || !Array.isArray(data.by_status) || data.by_status.length > 65536) throw new TypeError();
    requiredCount(data.total, display);
    const codes = new Set();
    let total = 0n;
    for (const item of data.by_status) {
      code(item);
      requiredCount(item.count, display);
      if (codes.has(item.code)) throw new TypeError();
      codes.add(item.code);
      total += BigInt(item.count);
    }
    if (total !== BigInt(data.total) || [2, 4, 7].some((value) => !codes.has(value))
        || metadata.execution_statuses.some((item) => !codes.has(item.code))) {
      throw new TypeError();
    }
    return response;
  } catch { throw badResponse(response); }
}

export function createOverview({ api, metadata, publish, timeoutMs = 30000,
  autoRefresh = true, visible = true, pollIntervalMs = 30000, maxPollIntervalMs = 300000,
  serverTime = null, monotonicNow, stream = null }) {
  const display = createDisplay({ timeZone: metadata.display_timezone });
  const clock = createServerClock(serverTime, monotonicNow);
  let state = { phase: 'idle', selection: null, page: null, summary: null, error: null, notice: '',
    operation: null, pageStale: false, summaryStale: false,
    timeline: { open: false, bucket: 'day', page: null, scope: null, error: null, stale: false } };
  let chosenBucket = null;   // the reader's Day or Hour; until then the window decides
  // Keep request paths for Back/Forward within this document.
  const contexts = new Map();
  const key = (selection) => JSON.stringify({ ...selectionParams(selection), created: selection.created ?? null });
  let context = null;
  let generation = 0;
  let active = null;
  let disposed = false;
  // timelineFor is the serial of the list page the kept timeline was read for, so no old page is held.
  // failedRefresh remembers that the failed list read belonged to a refresh, through an expired-cursor fallback.
  let timelineAfter = 'ready', timelineFor = null, pageSerial = 0, refreshCycle = false, failedRefresh = false;
  // The full read whose last step is the timeline read in flight, if any (P5.3e).
  let timelineCycle = null;
  // The bounds the latest list read sent, for the range editor until its page arrives.
  let requested = null;
  // The path index of the page on view, which a page move keeps showing until its own page arrives.
  let pageIndex = 0;
  const busy = () => ['loading-list', 'loading-summary', 'loading-timeline'].includes(state.phase);
  const show = (poll) => {
    if (!busy()) refreshCycle = false;
    publish({ ...state, poll, busy: busy(), refreshing: refreshCycle && busy(),
      pageNumber: (state.page && state.phase === 'loading-list' ? pageIndex : context?.index ?? 0) + 1,
      hasPrevious: !busy() && Boolean(context?.index),
      hasNext: !busy() && Boolean(state.page?.meta.has_more) });
  };
  const loop = createRefreshLoop({ refresh, publish: show, paused: !autoRefresh, visible,
    intervalMs: pollIntervalMs, maxIntervalMs: maxPollIntervalMs, stream, now: monotonicNow });
  const emit = (changes) => {
    if ('page' in changes && changes.page !== state.page) pageSerial++;
    state = { ...state, ...changes };
    // Rows that are not there yet leave the chart on view; rows that could not be read take it with them.
    if (state.page === null && state.phase !== 'loading-list') {
      state = {...state, timeline:{...state.timeline, page:null, scope:null, error:null, stale:false}};
    }
    if (state.timeline.page === null) timelineFor = null;
    const errors = [state.error, state.timeline.open ? state.timeline.error : null].filter(Boolean);
    show(loop.update({ busy: busy(), eligible: state.selection !== null,
      failed: errors.length > 0,
      retryable: errors.every(transient),
      // A row that has not ended keeps the timed refresh: the stream reports no counts or times inside it.
      active: state.page?.data.some(row => row.ended_at === null) ?? true }));
  };

  function remember() {
    if (state.selection === null || context === null) return;
    const id = key(state.selection);
    contexts.delete(id);
    contexts.set(id, copyPath(context));
    if (contexts.size > 8) contexts.delete(contexts.keys().next().value);
  }

  function denied() {
    contexts.clear();
    context = { entries: [null], index: 0, cohort: null };
  }

  function cancel() {
    generation += 1;
    if (active) { clearTimeout(active.timer); active.controller.abort(); }
    active = null;
  }

  async function request(resource, params) {
    const controller = new AbortController();
    let timedOut = false;
    const job = { controller, timer: setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) };
    active = job;
    try {
      const response = await api.get(resource, { params, signal: controller.signal });
      if (controller.signal.aborted) throw new ApiError('timeout');
      return response;
    } catch (error) {
      throw timedOut ? new ApiError('timeout') : error instanceof ApiError ? error : new ApiError('invalid_response');
    } finally {
      clearTimeout(job.timer);
      if (active === job) active = null;
    }
  }

  async function summary(current, selection, page, cycle = null) {
    // The counts on view stay, marked stale, until the new ones replace them, so that they do not blink at each refresh of
    // a moving period. A failed read keeps them only where they are of the page's own window.
    const held = state.summary;
    const previous = held?.meta.from === page.meta.from && held?.meta.to === page.meta.to ? held : null;
    if (!state.timeline.open && state.timeline.scope !== timelineScope(selection,page)) {
      state = {...state, timeline:{...state.timeline, page:null, error:null, stale:false, scope:null}};
      timelineFor = null;
    }
    let afterPhase = 'ready';
    emit({ phase: 'loading-summary', page, pageStale: false, summary: held, summaryStale: held !== null, error: null });
    try {
      const response = await request('metrics/summary', { folder: selection.folder, project: selection.project, package: selection.package,
        from: page.meta.from, to: page.meta.to });
      if (disposed || current !== generation) return;
      loop.observe(cycle, response);
      const counts = readSummary(response, page, metadata, display);
      if (cycle && !state.timeline.open) loop.complete(cycle);
      emit({ phase: state.timeline.open ? 'loading-summary' : 'ready', summary: counts,
        summaryStale: false });
    } catch (error) {
      if (!disposed && current === generation) {
        if ([401, 403].includes(error.status)) {
          denied();
          failedRefresh = refreshCycle;
          emit({ phase: 'list-error', page: null, summary: null, pageStale: false, summaryStale: false, error,
            errorPart: 'Summary' });
          return;
        }
        else { afterPhase = 'summary-error'; emit({ phase: state.timeline.open ? 'loading-summary' : afterPhase,
          summary: transient(error) ? previous : null,
          summaryStale: transient(error) && previous !== null, error, errorPart: 'Summary' });
        }
      }
    }
    if (!disposed && current === generation && state.timeline.open) await timeline(current,selection,page,afterPhase,cycle);
  }

  async function timeline(current,selection,page,afterPhase = state.phase === 'summary-error' ? 'summary-error' : 'ready',
    cycle = null) {
    // A window longer than the hour-bucket cap falls back to Day instead of requesting a certain 400.
    if (chosenBucket === 'hour' && !hourBucketsFit(page,metadata)) chosenBucket = null;
    const bucket = chosenBucket ?? defaultBucket(page,metadata);
    if (state.timeline.bucket !== bucket) state = {...state,timeline:{...state.timeline,bucket}};
    const scope = timelineScope(selection,page);
    // As with the counts: the chart on view stays, under the scope it was read for, also when the longer window is read by
    // day. It outlives a failed read only where it answers the same request.
    const held = state.timeline.page;
    const previous = state.timeline.scope === scope && held?.meta.bucket === bucket ? held : null;
    timelineAfter = afterPhase;
    timelineCycle = cycle;
    emit({phase:'loading-timeline', timeline:{...state.timeline, page:held, scope:held ? state.timeline.scope : scope, error:null,
      stale:held !== null}});
    try {
      const response = await request('metrics/timeline',timelineParams(selection,page,bucket));
      if (disposed || current !== generation) return;
      loop.observe(cycle, response);
      const result = readTimeline(response,selection,page,bucket,metadata,display);
      timelineFor = state.page === page ? pageSerial : null;
      if (cycle && afterPhase === 'ready') loop.complete(cycle);
      emit({phase:afterPhase,timeline:{...state.timeline,page:result,scope,error:null,stale:false}});
    } catch (error) {
      if (disposed || current !== generation) return;
      if ([401,403].includes(error.status)) {
        denied(); failedRefresh = refreshCycle;
        emit({phase:'list-error',page:null,summary:null,pageStale:false,summaryStale:false,error,errorPart:'Timeline'});
      } else emit({phase:afterPhase,timeline:{...state.timeline,scope,error,page:transient(error) ? previous : null,
        stale:transient(error) && previous !== null}});
    }
  }

  async function load(index, { notice = '', operation = 'page', cycle = loop.begin(),
    serverTime = null, keepRows = false } = {}) {
    const previousPage = operation === 'refresh' ? state.page : null;
    // A page move within one selection leaves the rows on view until the new page arrives, so the table does not
    // collapse to a loading row; unlike a refresh's, they are not stale (the status says the page loads), and a
    // failed move drops them.
    const shownPage = keepRows ? state.page : previousPage;
    requested = null;
    // The counts and the chart of the same question stay on view through every read of it; apply() drops the others.
    const previousSummary = state.summary;
    cancel();
    const current = generation;
    const selection = state.selection;
    context = { ...context, entries: [...context.entries], index };
    const cursor = context.entries[index];
    const cohort = index === 0 && (operation === 'refresh' || selection.created) ? null : context.cohort;
    emit({ phase: 'loading-list', page: shownPage, summary: previousSummary,
      timeline:{...state.timeline,error:null,stale:state.timeline.page !== null},
      pageStale: previousPage !== null, summaryStale: previousSummary !== null, operation, error: null, notice });
    try {
      const bounds = cohort ? { from: cohort.from, to: cohort.to }
        : selection.created ? presetRange(selection.created, serverTime ?? clock.read(), metadata.display_timezone,
          metadata.limits.max_range_hours) : {};
      if (selection.created) validateSelection({ ...selection, created: null, ...bounds }, metadata);
      if (bounds.from || bounds.to) requested = { from: bounds.from ?? null, to: bounds.to ?? null };
      const params = { ...selectionParams(selection), ...bounds, ...(cursor === null ? {} : { cursor }) };
      const response = await request('executions', params);
      if (disposed || current !== generation) return;
      // Page one of an open-ended window (a relative preset, the server's default or a start without an end) whose end
      // this page fixed before the server took its position: an execution created after that end is outside the read
      // whatever the position says, so such a read has none. Later pages keep their fence even on refresh.
      loop.observe(cycle, index === 0 && !selection.to && (selection.created || cohort) ? null : response);
      const page = readExecutionPage(response, { ...selection, ...bounds }, metadata, display);
      clock.observe(page.meta.generated_at);
      if (cohort && (page.meta.from !== cohort.from || page.meta.to !== cohort.to
          || (cursor !== null && (page.meta.as_of !== cohort.as_of || page.meta.upper_id !== cohort.upper_id)))) {
        throw badResponse(response);
      }
      // The API has no first-page cursor. Replaying page one establishes a new
      // fence inside the retained bounds; rebuild its subsequent path.
      context = { index, entries: context.entries.slice(0, index + 1),
        cohort: { from: page.meta.from, to: page.meta.to, as_of: page.meta.as_of, upper_id: page.meta.upper_id } };
      if (page.meta.has_more) context.entries.push(page.meta.next_cursor);
      remember();
      pageIndex = index;
      await summary(current, selection, page, cycle);
    } catch (error) {
      if (disposed || current !== generation) return;
      if (cursor !== null && ['invalid_cursor', 'cursor_expired'].includes(error.code)) {
        contexts.delete(key(selection));
        context = { entries: [null], index: 0, cohort: null };
        // This fallback has no cursor, so a second failure cannot reset again.
        return load(0, { notice: 'The page link expired or is no longer valid. Reset to page one.', cycle });
      }
      if ([401, 403].includes(error.status)) denied();
      const keep = transient(error) && previousPage !== null;
      failedRefresh = refreshCycle;
      emit({ phase: 'list-error', page: keep ? previousPage : null, summary: keep ? previousSummary : null,
        pageStale: keep, summaryStale: keep && previousSummary !== null, error, errorPart: 'Executions' });
    }
  }

  // serverTime: the time a Today choice was checked at, which its first read uses so the two agree.
  async function apply(selection, { restore = false, serverTime = null, keepRows = false } = {}) {
    if (disposed) return;
    // The same selection already loading page one is not read twice, unless Today was chosen again at a newer time.
    if (busy() && state.operation === 'page' && context?.index === 0 && selection !== null && serverTime === null
        && state.selection !== null && key(selection) === key(state.selection)) return;
    remember();
    cancel();
    loop.reset();
    refreshCycle = failedRefresh = false;
    if (selection === null) {
      context = null; requested = null;
      emit({ phase: 'idle', selection: null, page: null, summary: null, error: null, notice: '',
        operation: null, pageStale: false, summaryStale: false });
      return;
    }
    const saved = restore ? contexts.get(key(selection)) : null;
    // The counts cover every status of the scope and period, the chart the chosen ones; neither depends on the sort, the
    // page or its size.
    const counted = ['folder', 'project', 'package', 'created', 'from', 'to'].every(field => state.selection?.[field] === selection[field]);
    const charted = counted && String(state.selection.status) === String(selection.status);
    context = saved ? { ...saved, entries: [...saved.entries] } : { entries: [null], index: 0, cohort: null };
    state = { ...state, selection, summary: counted ? state.summary : null,
      timeline: charted ? state.timeline : { ...state.timeline, page: null, scope: null } };
    return load(context.index, { serverTime, keepRows });
  }

  function refresh() {
    if (disposed || busy() || state.selection === null) return;
    refreshCycle = true;
    return load(context.index, { operation: 'refresh' });
  }

  function retryTimeline() {
    if (disposed || busy() || !state.timeline.open || !state.page) return;
    if (state.pageStale) return refresh();
    state = {...state,operation:'timeline'};
    return timeline(generation,state.selection,state.page);
  }

  function toggleTimeline() {
    if (disposed || !state.page) return;
    const open = !state.timeline.open;
    if (!open && state.phase === 'loading-timeline') {
      cancel();
      loop.abandon();
      state = {...state,phase:timelineAfter};
      // The list and the counts were read; closing the chart leaves nothing of this full read unread.
      if (timelineCycle && timelineAfter === 'ready') loop.complete(timelineCycle);
    }
    timelineCycle = null;
    // Hiding keeps a same-scope chart; reopening shows it at once and reads again only if the list moved on meanwhile.
    const kept = state.timeline.scope === timelineScope(state.selection,state.page) ? state.timeline.page : null;
    const current = kept !== null && timelineFor === pageSerial && !state.pageStale && !state.timeline.stale
      && state.timeline.error === null;
    state = {...state,timeline:{...state.timeline,open,page:kept,scope:kept ? state.timeline.scope : null,
      error:kept ? state.timeline.error : null,stale:kept !== null && !current}};
    if (!open && !state.error) loop.clearBackoff();
    else if (!open && transient(state.error)) loop.unblock();
    emit({});
    // retryTimeline refreshes the list first when the list itself is stale.
    if (open && !busy() && !current) return retryTimeline();
  }

  return {
    apply,
    refresh,
    // The loaded page's window; before a page arrives (or after the read failed), the bounds that read sent: a
    // relative preset's window from the server-anchored clock at the time, or the retained cohort's bounds. The
    // server default window stays unknown until its page arrives, as AS_OF_DATE can fix it.
    effectiveWindow() {
      // A page move shows the old page while it reads, but the window it asked for (or, unknown yet, none) is the
      // one it will show.
      const moving = state.phase === 'loading-list' && state.operation === 'page';
      if (state.page && !moving) return { from: state.page.meta.from, to: state.page.meta.to };
      return requested && { ...requested };
    },
    // The server-anchored time now, for presets that depend on it (Today).
    serverTime: () => clock.read(),
    toggleTimeline, retryTimeline,
    setTimelineBucket(bucket) {
      if (!['day','hour'].includes(bucket)) throw new TypeError('Choose Day or Hour.');
      if (disposed || busy() || !state.timeline.open || !state.page || state.timeline.bucket === bucket
        || bucket === 'hour' && !hourBucketsFit(state.page,metadata)) return;
      chosenBucket = bucket;
      state = {...state,timeline:{...state.timeline,bucket,page:null,error:null,stale:false}};
      return retryTimeline();
    },
    setVisible: loop.setVisible,
    // A frame from the change stream asks for a refresh; any frame it delivers may change this page or its counts.
    request: frame => loop.request(frame),
    streamChanged: () => loop.streamChanged(),
    togglePolling: () => loop.togglePaused(),
    next() {
      if (!disposed && !busy() && state.page?.meta.has_more) return load(context.index + 1, { keepRows: true });
    },
    previous() {
      if (!disposed && !busy() && context?.index > 0) return load(context.index - 1, { keepRows: true });
    },
    latest() {
      if (!disposed && !busy() && state.selection !== null) return apply(state.selection, { keepRows: true });
    },
    retryList() {
      if (!disposed && !busy() && state.phase === 'list-error') {
        refreshCycle = failedRefresh;
        return load(context.index, { notice: state.notice, operation: state.operation });
      }
    },
    retrySummary() {
      if (disposed || busy() || state.phase !== 'summary-error') return;
      cancel();
      state = { ...state, operation: 'summary-retry' };
      refreshCycle = true;
      return summary(generation, state.selection, state.page);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      loop.dispose();
      cancel();
      contexts.clear();
      context = null;
      emit({ phase: 'idle', selection: null, page: null, summary: null, error: null, notice: '',
        operation: null, pageStale: false, summaryStale: false });
    },
  };
}
