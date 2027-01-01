import { ApiError, badResponse, transient } from './api.js';
import { createDisplay, formatId } from './display.js';
import { readEstimate } from './history.js';
import { createRefreshLoop } from './refresh-loop.js';
import { selectionParams, timestampTicks, validateSelection } from './selection.js';
import { createServerClock, presetRange } from './time-range.js';
import { name, readPeriod, readStatusCounts, requiredCount, status, wireTime } from './wire-checks.js';

export const failedStatus = code => code === 4 || code === 6;
const errorBatch = 20, keptErrors = 500;
const packageKey = row => JSON.stringify([row.folder_name, row.project_name, row.package_name]);

// What a row was ordered by, or null for a missing value; names follow the catalog's collation, which the browser does not know.
const need = code => failedStatus(code) ? 0 : code === 2 ? 2 : code === 7 ? 3 : 1;
const orderKeys = {
  status: row => need(row.last_run.status.code),
  last_run: row => BigInt(row.last_run.execution_id),
  duration_seconds: ({ last_run: run }) => run.duration_seconds === null ? null
    : timestampTicks(run.ended_at) - timestampTicks(run.started_at),
  run_count: row => row.run_count,
  failed_count: row => row.failed_count,
};

function readRun(run, metadata, display) {
  formatId(run.execution_id);
  status(run.status, metadata);
  wireTime(run.created_at, display, false);
  wireTime(run.started_at, display);
  wireTime(run.ended_at, display);
  display.duration(run.duration_seconds);
  display.duration(run.elapsed_seconds);
  if ((run.started_at === null && (run.duration_seconds !== null || run.elapsed_seconds !== null))
      || (run.ended_at === null && run.duration_seconds !== null)) throw new TypeError();
}

// The latest runs and the typical duration of some of `rows`, each named by its last run.
function readRecent(items, rows, metadata, display) {
  const wanted = new Map(rows.map(row => [row.last_run.execution_id, row]));
  if (!Array.isArray(items)) throw new TypeError();
  for (const item of items) {
    const row = wanted.get(item.execution_id);
    if (!row || !item.latest_runs.length || item.latest_runs.length > 10) throw new TypeError();
    wanted.delete(item.execution_id);
    let previous = 0n;
    for (const run of item.latest_runs) {
      formatId(run.execution_id);
      status(run.status, metadata);
      if (BigInt(run.execution_id) <= previous) throw new TypeError();
      previous = BigInt(run.execution_id);
    }
    // A run can start between the two reads: its row has no start yet to compare the expected end with.
    if (item.estimate !== null) readEstimate(item.estimate, row.last_run.started_at ?? item.estimate.ended_at, display);
  }
  return items;
}

export function readPackagePage(response, request, metadata, display) {
  try {
    const { data, meta } = response, none = request.run === 'none', rows = data.packages;
    if (!Array.isArray(rows) || rows.length > request.limit || meta.consistency !== 'live' || meta.status_scope !== 'all'
        || ['run', 'limit', 'page', 'sort', 'direction'].some(key => meta[key] !== request[key])
        || typeof meta.has_more !== 'boolean' || (meta.has_more && !rows.length)) throw new TypeError();
    readPeriod(meta, request, metadata, display);
    readStatusCounts(data, metadata, display);
    const from = timestampTicks(meta.from), to = timestampTicks(meta.to), seen = new Set();
    const key = orderKeys[request.sort] ?? (() => null), after = request.direction === 'desc' ? (a, b) => a < b : (a, b) => a > b;
    let before = null;
    for (const row of rows) {
      const { last_run: run, last_failed_run: failed } = row;
      name(row.folder_name, 128);
      name(row.project_name, 128);
      name(row.package_name, 260);
      readRun(run, metadata, display);
      for (const identity of [run.execution_id, packageKey(row)]) {
        if (seen.has(identity)) throw new TypeError();
        seen.add(identity);
      }
      requiredCount(row.run_count, display);
      requiredCount(row.failed_count, display);
      const created = timestampTicks(run.created_at);
      if (created >= to || (created < from) !== none || (row.run_count === 0) !== none || row.failed_count > row.run_count
          || (failedStatus(run.status.code) && !none && !row.failed_count)) throw new TypeError();
      if (failed !== null) {
        formatId(failed.execution_id);
        wireTime(failed.created_at, display, false);
        if (!row.failed_count || BigInt(failed.execution_id) > BigInt(run.execution_id)) throw new TypeError();
      }
      // Ties follow by the last run, newest first, in either direction; a missing value comes last.
      const value = key(row), id = BigInt(run.execution_id);
      if (before && request.sort in orderKeys && (before.value === null ? value !== null || id > before.id
        : value !== null && (value === before.value ? id > before.id : !after(value, before.value)))) throw new TypeError();
      before = { value, id };
    }
    if (none) {
      requiredCount(data.no_run_count, display);
      readRecent(data.recent, rows, metadata, display);
    } else if (data.no_run_count !== null || data.recent !== null) throw new TypeError();
    return response;
  } catch { throw badResponse(response); }
}

export function readPackageRecent(response, page, metadata, display) {
  try {
    const { data, meta } = response;
    if (meta.from !== page.meta.from || meta.to !== page.meta.to) throw new TypeError();
    requiredCount(data.no_run_count, display);
    readRecent(data.recent, page.data.packages, metadata, display);
    return response;
  } catch { throw badResponse(response); }
}

export function readPackageErrors(response, executions, display) {
  try {
    const wanted = new Set(executions);
    for (const { execution_id: id, error } of response.data) {
      if (!wanted.delete(id)) throw new TypeError();
      if (error === null) continue;
      if (error.event_id === null) throw new TypeError();
      formatId(error.event_id);
      wireTime(error.message_time, display, false);
      for (const text of [error.source_name, error.subcomponent_name, error.message]) {
        if (text !== null && typeof text !== 'string') throw new TypeError();
      }
      if (typeof error.truncated !== 'boolean') throw new TypeError();
    }
    return response;
  } catch { throw badResponse(response); }
}

// The Packages view's reads: the rows with their counts first, then at the same time what needs earlier runs and the first
// errors, so that the rows wait for neither.
export function createPackages({ api, metadata, publish, timeoutMs = 30000, autoRefresh = true, visible = true,
  serverTime = null, monotonicNow, stream = null }) {
  const display = createDisplay({ timeZone: metadata.display_timezone }), clock = createServerClock(serverTime, monotonicNow);
  const idle = { phase: 'idle', selection: null, page: null, counts: null, noRun: null, error: null, errorPart: null, operation: null,
    stale: false };
  let state = idle, number = 1, shownNumber = 1, generation = 0, suspended = true, disposed = false, requested = null;
  const active = new Set();
  // The page number of each selection, for Back and Forward; the latest runs by package, which a new last run does not
  // empty; and the first error of each failed run, which does not change once it is found (null: none recorded).
  const numbers = new Map(), errors = new Map();
  let recent = new Map();
  const key = selection => JSON.stringify([selectionParams(selection), selection.created, selection.run]);
  const scope = selection => JSON.stringify(['folder', 'project', 'package', 'created', 'from', 'to'].map(name => selection?.[name]));
  const loading = () => state.phase === 'loading';
  const busy = () => loading() || state.phase === 'completing';
  const loop = createRefreshLoop({ refresh, publish: show, paused: !autoRefresh, visible, stream, now: monotonicNow });

  function show(poll) {
    const { page } = state;
    publish({ ...state, poll, busy: busy(), refreshing: busy() && state.operation === 'refresh',
      rows: page?.data.packages.map(merged) ?? null, pageNumber: loading() && page ? shownNumber : number,
      hasPrevious: !loading() && number > 1, hasNext: !loading() && page?.meta.has_more === true });
  }

  function merged(row) {
    const known = recent.get(packageKey(row)), failed = row.last_failed_run?.execution_id ?? null;
    return { ...row, key: packageKey(row), latest_runs: known?.latest_runs ?? null,
      // A typical duration is that of one run, from its start: a new last run waits for its own, a row without a start has none.
      estimate: known?.execution_id === row.last_run.execution_id && row.last_run.started_at !== null ? known.estimate : null,
      // undefined: not read yet, or the read failed.
      error: failed === null ? undefined : errors.get(failed) };
  }

  function emit(changes) {
    state = { ...state, ...changes };
    show(loop.update({ busy: busy(), eligible: state.selection !== null && !suspended, failed: state.error !== null,
      retryable: state.error === null || transient(state.error),
      // A row that has not ended keeps the timed refresh: the stream reports no times inside it.
      active: state.page?.data.packages.some(row => row.last_run.ended_at === null) ?? true }));
  }

  function cancel() {
    generation += 1;
    for (const job of active) { clearTimeout(job.timer); job.controller.abort(); }
    active.clear();
  }

  async function request(resource, params) {
    const controller = new AbortController();
    let timedOut = false;
    const job = { controller, timer: setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) };
    active.add(job);
    try {
      const response = await api.get(resource, { params, signal: controller.signal });
      if (controller.signal.aborted) throw new ApiError('timeout');
      return response;
    } catch (error) {
      throw timedOut ? new ApiError('timeout') : error instanceof ApiError ? error : new ApiError('invalid_response');
    } finally {
      clearTimeout(job.timer);
      active.delete(job);
    }
  }

  function keepRecent(page, items) {
    const byRun = new Map(items.map(item => [item.execution_id, item]));
    recent = new Map(page.data.packages.flatMap(row => {
      const item = byRun.get(row.last_run.execution_id);
      return item ? [[packageKey(row), item]] : [];
    }));
  }

  // Each part names itself when it fails, and then leaves the rows as they are.
  async function recentPart(current, selection, page, cycle) {
    const ids = page.data.packages.map(row => row.last_run.execution_id);
    const response = await request('metrics/packages/recent', { folder: selection.folder, project: selection.project,
      package: selection.package, from: page.meta.from, to: page.meta.to, executions: ids.length ? ids.join(',') : null });
    if (disposed || current !== generation) return;
    loop.observe(cycle, response);
    const { data } = readPackageRecent(response, page, metadata, display);
    keepRecent(page, data.recent);
    emit({ noRun: data.no_run_count });
  }

  // An error that is not there yet can still be written, so only those that were found are not asked for again.
  async function errorPart(current, page, cycle) {
    const wanted = page.data.packages.map(row => row.last_failed_run?.execution_id).filter(id => id && !errors.get(id));
    for (let start = 0; start < wanted.length; start += errorBatch) {
      const ids = wanted.slice(start, start + errorBatch);
      const response = await request('metrics/packages/errors', { executions: ids.join(',') });
      if (disposed || current !== generation) return;
      loop.observe(cycle, response);
      const found = readPackageErrors(response, ids, display).data;
      // A run that is not there (any more) has no entry, and its row goes with the next read.
      for (const id of ids) errors.delete(id);
      for (const item of found) errors.set(item.execution_id, item.error);
      while (errors.size > keptErrors) errors.delete(errors.keys().next().value);
      emit({});
    }
  }

  async function load(target, { operation = 'page', keepRows = false, serverTime: at = null } = {}) {
    cancel();
    const current = generation, { selection } = state, cycle = loop.begin(), refreshing = operation === 'refresh';
    const held = refreshing || keepRows ? state.page : null;
    number = target;
    requested = null;
    // The counts of the same question stay through every read of it; apply() drops the others.
    emit({ phase: 'loading', page: held, stale: refreshing && held !== null, error: null, errorPart: null, operation });
    let part = 'Packages';
    try {
      const bounds = selection.created ? presetRange(selection.created, at ?? clock.read(), metadata.display_timezone,
        metadata.limits.max_range_hours) : {};
      if (selection.created) validateSelection({ ...selection, created: null, ...bounds }, metadata);
      if (bounds.from || bounds.to) requested = { from: bounds.from ?? null, to: bounds.to ?? null };
      const params = { ...selectionParams(selection), ...bounds, run: selection.run ?? 'period', page: target };
      const response = await request('metrics/packages', params);
      if (disposed || current !== generation) return;
      // The end of a relative period is the browser's, set before the server took its position: such a read has none.
      loop.observe(cycle, selection.created ? null : response);
      const page = readPackagePage(response, { ...selection, ...bounds, run: params.run, page: target }, metadata, display);
      clock.observe(page.meta.generated_at);
      shownNumber = target;
      numbers.delete(key(selection));
      numbers.set(key(selection), target);
      if (numbers.size > 8) numbers.delete(numbers.keys().next().value);
      const none = params.run === 'none';
      if (none) keepRecent(page, page.data.recent);
      emit({ phase: 'completing', page, stale: false, counts: page.data, noRun: none ? page.data.no_run_count : state.noRun });
      // A part that fails says so at once, whatever the other one still waits for. What it would have told is left out, as
      // it can have changed: the latest runs with the number of packages without a run, or that a run has no error.
      const failures = [], latest = 'Latest runs';
      const named = (name, read) => read.catch(error => {
        if (disposed || current !== generation) return;
        if ([401, 403].includes(error.status)) { part = name; throw error; }
        failures.push(error);
        if (name === latest) recent = new Map(); else for (const [id, found] of errors) if (found === null) errors.delete(id);
        // Of two failures the one that a retry does not help stops the refresh.
        emit({ error: failures.find(item => !transient(item)) ?? error,
          errorPart: failures.length > 1 ? `${latest} and error messages` : name, ...name === latest ? { noRun: null } : {} });
      });
      await Promise.all([none ? null : named(latest, recentPart(current, selection, page, cycle)),
        metadata.capabilities.events ? named('Error messages', errorPart(current, page, cycle)) : null]);
      if (disposed || current !== generation) return;
      if (!failures.length) loop.complete(cycle);
      emit({ phase: 'ready' });
    } catch (error) {
      if (disposed || current !== generation) return;
      cancel();
      const keep = transient(error) && refreshing && held !== null;
      // After a denial nothing that was read before comes back with a later answer.
      if ([401, 403].includes(error.status)) { errors.clear(); recent = new Map(); }
      emit({ phase: 'ready', page: keep ? held : null, stale: keep, counts: keep ? state.counts : null, noRun: keep ? state.noRun : null,
        error, errorPart: part });
    }
  }

  function apply(selection, { restore = false, serverTime: at = null } = {}) {
    if (disposed) return;
    if (!suspended && loading() && state.operation === 'page' && number === 1 && selection !== null && at === null
        && state.selection !== null && key(selection) === key(state.selection)) return;
    cancel();
    loop.reset();
    // Back from the executions to the same question, the rows that were on view stay until the new ones arrive.
    const keepRows = suspended && selection !== null && state.page !== null && key(selection) === key(state.selection);
    suspended = false;
    if (selection === null) { requested = null; emit(idle); return; }
    const counted = scope(selection) === scope(state.selection);
    if (!counted) recent = new Map();
    state = { ...state, selection, counts: counted ? state.counts : null, noRun: counted ? state.noRun : null };
    return load(restore ? numbers.get(key(selection)) ?? 1 : 1, { serverTime: at, keepRows });
  }

  function refresh() {
    if (disposed || suspended || busy() || state.selection === null) return;
    return load(number, { operation: 'refresh' });
  }

  return {
    apply, refresh,
    // The executions have the page: nothing is read until apply().
    suspend() {
      if (disposed || suspended) return;
      cancel();
      loop.reset();
      suspended = true;
      emit({ phase: state.page ? 'ready' : 'idle', operation: null, error: null, errorPart: null });
    },
    // A failed move reads its page again; a failed part, the whole page.
    retry() {
      if (state.page) return refresh();
      if (!disposed && !busy() && state.selection) return load(number, { operation: state.operation });
    },
    next() { if (!disposed && !loading() && state.page?.meta.has_more) return load(number + 1, { keepRows: true }); },
    previous() { if (!disposed && !loading() && number > 1) return load(number - 1, { keepRows: true }); },
    latest() { if (!disposed && !loading() && state.selection) return load(1, { keepRows: true }); },
    // As in the executions: the period on view, or the one that a read asked for and whose page is still to come.
    effectiveWindow() {
      if (state.page && !(loading() && state.operation === 'page')) return { from: state.page.meta.from, to: state.page.meta.to };
      return requested && { ...requested };
    },
    serverTime: () => clock.read(),
    setVisible: loop.setVisible,
    setPaused: value => loop.setPaused(value),
    togglePolling: () => loop.togglePaused(),
    request: frame => loop.request(frame),
    streamChanged: () => loop.streamChanged(),
    dispose() {
      if (disposed) return;
      disposed = true;
      loop.dispose();
      cancel();
      numbers.clear();
      errors.clear();
      recent = new Map();
    },
  };
}
