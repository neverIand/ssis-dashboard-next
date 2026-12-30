import { ApiError, badResponse, safeRequestId, transient } from './api.js';
import { createDisplay, formatCode, formatId, formatText } from './display.js';
import { createRefreshLoop } from './refresh-loop.js';
import { executableQuery, readExecutablePage } from './executables.js';
import { childQuery, readChildPage } from './children.js';
import { eventQuery, readEventPage } from './events.js';
import { parameterQuery, readParameterPage, overrideQuery, readOverridePage, valueSorts } from './values.js';
import { historyQuery, readHistoryPage, historyIdentity, sameHistoryIdentity, allHistoryStatuses, readEstimate }
  from './history.js';
import { defaultDetailTab, detailFragment, tabAllowed } from './detail-navigation.js';

export function readExecutionDetail(response, executionId, display) {
  try {
    const { data, meta } = response;
    if (!safeRequestId(meta.request_id) || meta.generated_at === null) throw new TypeError();
    display.timestamp(meta.generated_at);
    if (typeof data.execution_id !== 'string' || formatId(data.execution_id) !== executionId) throw new TypeError();
    const name = (value, width, nullable = false) => {
      if (value === null && nullable) return;
      if (typeof value !== 'string' || !value || value.length > width || value.includes('\0')
          || [...value].some(character => {
            const point = character.codePointAt(0);
            return point >= 0xd800 && point <= 0xdfff;
          })) throw new TypeError();
    };
    name(data.folder_name, 128);
    name(data.project_name, 128);
    name(data.package_name, 260);
    name(data.environment.folder_name, 128, true);
    name(data.environment.name, 128, true);
    name(data.caller_name, 128, true);
    if (data.project_lsn !== null && data.project_lsn !== '0') formatId(data.project_lsn);
    const code = value => {
      if (value === null || value.code < -2147483648 || value.code > 2147483647) throw new TypeError();
      formatCode(value);
    };
    code(data.status);
    if (data.logging_level !== null) code(data.logging_level);
    if (data.created_at === null) throw new TypeError();
    for (const field of ['created_at', 'started_at', 'ended_at']) display.timestamp(data[field]);
    display.duration(data.duration_seconds);
    display.duration(data.elapsed_seconds);
    if ((data.started_at === null && (data.duration_seconds !== null || data.elapsed_seconds !== null))
        || (data.ended_at === null && data.duration_seconds !== null)) throw new TypeError();
    for (const count of [data.warning_count, data.error_count, ...['all', 'warnings', 'errors',
      'duplicate_warnings', 'memory_warnings'].map(field => data.event_counts[field])]) {
      if (count === null) throw new TypeError();
      display.count(count);
    }
    const counts = data.event_counts;
    if (data.warning_count !== counts.warnings || data.error_count !== counts.errors
        || counts.duplicate_warnings > counts.warnings
        || BigInt(counts.errors) + BigInt(counts.warnings) + BigInt(counts.memory_warnings) > BigInt(counts.all)) {
      throw new TypeError();
    }
    // The API estimates only a started execution that has not ended.
    if (data.estimate === undefined || (data.estimate !== null && data.ended_at !== null)) throw new TypeError();
    if (data.estimate !== null) readEstimate(data.estimate, data.started_at, display);
    return response;
  } catch { throw badResponse(response); }
}

// The tree is read in full on every refresh, up to this many rows.
const treeRows = 2000;

export function createDetailLoader({ api, executionId, metadata, publish, timeoutMs = 30000,
  autoRefresh = true, visible = true, pollIntervalMs = 30000, maxPollIntervalMs = 300000,
  initialTab = null, stream = null, monotonicNow }) {
  if (executionId === null) throw new TypeError('Missing execution ID.');
  formatId(executionId);
  const display = createDisplay({ timeZone: metadata.display_timezone });
  const definitions = {
    executables: { query: executableQuery, read: readExecutablePage, label: 'executable' },
    // The tree reads the same rows by ID, whatever the order of the Executables tab.
    tree: { query: executableQuery, read: readExecutablePage, label: 'tree', resource: 'executables', whole: treeRows },
    children: { query: childQuery, read: readChildPage, label: 'child' },
    events: { query: eventQuery, read: readEventPage, label: 'event' },
    parameters: { query: parameterQuery, read: readParameterPage, label: 'parameter', resource: 'values' },
    overrides: { query: overrideQuery, read: readOverridePage, label: 'override', resource: 'values' },
    history: { query: historyQuery, read: readHistoryPage, label: 'history', resource: 'history', global: true },
  };
  const keys = Object.keys(definitions);
  const emptyPath = () => ({ entries: [null], index: 0, cohort: null });
  const allowed = key => ['parameters', 'overrides'].includes(key)
    ? metadata.capabilities.values : key !== 'events' || metadata.capabilities.events;
  const noCalls = { calls: null, callsError: null, callsFailedIn: null };
  const initialSection = key => ({ open: false, query: Object.hasOwn(valueSorts, key)
    ? { section: key, sort: valueSorts[key][0].key, direction: 'asc', limit: metadata.limits.default_limit }
    : key === 'history' ? { status: allHistoryStatuses(metadata), sort: 'execution_id', direction: 'desc',
      limit: metadata.limits.default_limit }
    : key === 'tree' ? { sort: 'statistics_id', direction: 'asc', limit: Math.min(200, metadata.limits.max_limit) }
    : { sort: key === 'events' ? 'message_time' : 'started_at', direction: 'asc',
      limit: metadata.limits.default_limit, ...(key === 'events' ? { kind: 'all', q: null, path: null }
        : key === 'executables' ? { result: null, q: null } : {}) },
    phase: 'idle', page: null, error: null, stale: false, notice: '',
    ...(key === 'tree' ? noCalls : {}) });
  let paths = Object.fromEntries(keys.map(key => [key, emptyPath()]));
  const sections = Object.fromEntries(keys.map(key => [key, initialSection(key)]));
  let active = null, disposed = false, generation = 0, tabInitialized = false;
  let state = { phase: 'idle', executionId, response: null, terminal: false, error: null, stale: false,
    operation: 'initial', sectionBusy: null, activeTab: null, ...sections };
  const busy = () => state.phase === 'loading';
  // Next needs the following cursor in the current path, not just a page that once had more.
  const canNext = key => Boolean(state[key].page?.meta.has_more) && paths[key].entries[paths[key].index + 1] !== undefined;
  const show = poll => publish({ ...state, busy: busy(), poll, ...Object.fromEntries(keys.map(key => [key, {
    ...state[key], pageNumber: paths[key].index + 1, hasPrevious: !busy() && paths[key].index > 0,
    hasNext: !busy() && canNext(key),
  }])) });
  const loop = createRefreshLoop({ refresh: load, publish: show, paused: !autoRefresh, visible,
    intervalMs: pollIntervalMs, maxIntervalMs: maxPollIntervalMs, stream, now: monotonicNow });
  function emit(changes) {
    state = { ...state, ...changes };
    const open = keys.filter(key => state[key].open);
    const errors = [state.error, ...open.flatMap(key => [state[key].error, state[key].callsError])].filter(Boolean);
    show(loop.update({ busy: busy(), eligible: !state.terminal, failed: errors.length > 0,
      retryable: errors.every(transient) }));
  }
  // The package calls beside a tree go with it.
  const updateSection = (key, changes) => {
    const gone = key === 'tree' && changes.page === null ? noCalls : {};
    state = { ...state, [key]: { ...state[key], ...gone, ...changes } };
  };
  function cancel() {
    generation += 1;
    if (active) { clearTimeout(active.timer); active.controller?.abort(); }
    active = null;
  }
  async function request(job, resource, params) {
    const controller = new AbortController();
    job.controller = controller;
    let timedOut = false;
    job.timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const response = await api.get(resource, { ...(params ? { params } : {}), signal: controller.signal });
      if (controller.signal.aborted) throw new ApiError('timeout');
      loop.observe(job.cycle, response);
      return response;
    } catch (error) {
      throw timedOut ? new ApiError('timeout') : error instanceof ApiError ? error : new ApiError('invalid_response');
    } finally { clearTimeout(job.timer); }
  }
  // A section shown whole: from page one up to its row limit, published only when complete, so rows of two reads never
  // mix. Every page before the last must be full, under a new link and with rising IDs, which bounds the requests. An
  // expired link starts the read again, once.
  async function readWhole(job, current, key, again = true) {
    const { read, resource, whole } = definitions[key], query = state[key].query;
    const links = new Set();
    let first = null, rows = [], cursor = null, more = true;
    try {
      while (more && rows.length < whole) {
        const response = await request(job, `executions/${state.executionId}/${resource}`,
          { ...query, ...(cursor === null ? {} : { cursor }) });
        if (disposed || current !== generation) return null;
        const { data, meta } = read(response, state.executionId, query, metadata, display);
        first ??= meta;
        if (meta.as_of !== first.as_of || meta.upper_id !== first.upper_id
            || (meta.has_more && (data.length < query.limit || links.has(meta.next_cursor)))
            || (rows.length && data.length && BigInt(data[0].statistics_id) <= BigInt(rows.at(-1).statistics_id))) {
          throw new ApiError('invalid_response', { requestId: meta.request_id });
        }
        links.add(meta.next_cursor);
        rows = rows.concat(data);
        ({ has_more: more, next_cursor: cursor } = meta);
      }
    } catch (error) {
      if (again && !disposed && current === generation && cursor !== null
          && ['invalid_cursor', 'cursor_expired'].includes(error.code)) return readWhole(job, current, key, false);
      throw error;
    }
    return { data: rows.slice(0, whole), meta: { ...first, has_more: more || rows.length > whole, next_cursor: null } };
  }
  // The package calls beside the tree: one page, those without a confirmed end first. An execution that succeeded is read
  // without them, by choice: its packages have ended. A failure leaves the tree in place and says so beside it.
  async function readCalls(job, current, key) {
    if (state.response.data.status.code === 7) return updateSection(key, noCalls);
    emit({});
    const query = childQuery({ sort: 'state', direction: 'desc', limit: state[key].query.limit }, metadata);
    try {
      const response = await request(job, `executions/${state.executionId}/children`, query);
      if (disposed || current !== generation) return;
      updateSection(key, { ...noCalls, calls: readChildPage(response, state.executionId, query, metadata, display) });
    } catch (error) {
      if (disposed || current !== generation || error.status === 404) throw error;
      updateSection(key, { calls: transient(error) ? state[key].calls : null, callsError: error,
        callsFailedIn: job.cycle ? 'full' : 'section' });
    }
  }
  async function readSection(job, current, key, index, notice) {
    const query = state[key].query, path = paths[key], cursor = path.entries[index];
    updateSection(key, { phase: 'loading', error: null, notice });
    emit({ sectionBusy: key });
    try {
      const definition = definitions[key];
      if (definition.whole) {
        const page = await readWhole(job, current, key);
        // The read may have been cancelled, or the execution changed, after its last page passed the check.
        if (!page || disposed || current !== generation) return;
        updateSection(key, { page, phase: 'ready', error: null, failedIn: null, stale: false });
        paths[key] = { ...emptyPath(), cohort: { as_of: page.meta.as_of, upper_id: page.meta.upper_id } };
        return readCalls(job, current, key);
      }
      const response = await request(job,
        definition.global ? definition.resource : `executions/${state.executionId}/${definition.resource ?? key}`,
        { ...query, ...(definition.global ? historyIdentity(state.response.data) : {}), ...(cursor === null ? {} : { cursor }) });
      if (disposed || current !== generation) return;
      const page = definition.read(response, state.executionId, query, metadata, display);
      if (cursor !== null && (page.meta.as_of !== path.cohort?.as_of || page.meta.upper_id !== path.cohort?.upper_id)) {
        throw new ApiError('invalid_response', { requestId: page.meta.request_id });
      }
      paths[key] = { index, entries: path.entries.slice(0, index + 1),
        cohort: { as_of: page.meta.as_of, upper_id: page.meta.upper_id } };
      if (page.meta.has_more) paths[key].entries.push(page.meta.next_cursor);
      updateSection(key, { page, phase: 'ready', error: null, failedIn: null, stale: false, notice });
    } catch (error) {
      if (disposed || current !== generation) return;
      if (cursor !== null && ['invalid_cursor', 'cursor_expired'].includes(error.code)) {
        job.reset.add(key);
        paths[key] = emptyPath();
        updateSection(key, { page: null, stale: false });
        return readSection(job, current, key, 0,
          `The ${definitions[key].label} page link expired or is no longer valid. Reset to page one.`);
      }
      throw error;
    }
  }
  // A base read that failed after a refresh keeps that kind, so the next Refresh of the same execution turns too.
  let failedRefresh = false;
  // A base read is a full read with its own mark. A section read that continues a full read whose section was
  // cancelled carries that mark (`cycle`): the execution was read, so it completes once the sections left succeed.
  // keepRows: a page move shows the section's current rows (not stale, so its status says it loads) until its page
  // arrives; a failed move still drops them, as before.
  async function run({ base = true, only = null, index, keep = true, keepRows = false, pending = [],
    cycle: carried = null } = {}) {
    if (disposed || active) return;
    const current = ++generation, previous = state.response, cycle = base ? loop.begin() : carried;
    const job = { controller: null, timer: null, section: null, reset: new Set(), cycle, only,
      queue: new Set(only ? [only, ...pending] : base ? keys.filter(key => state[key].open) : pending), move: null };
    if (only && index !== undefined && paths[only].entries[index] !== undefined) {
      // A new page move replaces any kept from an earlier failure. It belongs to the path as it is now;
      // a reset of that path during the run cancels it.
      paths[only] = { ...paths[only], target: null };
      job.move = { index, path: paths[only] };
    }
    active = job;
    const refreshing = base && (previous !== null || failedRefresh);
    // A section that shows its last failure loads from here on, not once the execution has been read: its old request ID
    // goes, and a second failure is a change of its status. Rows it kept stay, as the previous ones.
    if (base) for (const key of job.queue) if (state[key].error) updateSection(key, { phase: 'loading', error: null });
    emit({ phase: 'loading', error: null, stale: base && previous !== null, refreshing,
      operation: base ? state.operation : 'section', sectionBusy: only });
    try {
      if (base) {
        const response = await request(job, `executions/${state.executionId}`);
        if (disposed || current !== generation) return;
        const detail = readExecutionDetail(response, state.executionId, display);
        if (initialTab !== null && !tabInitialized) {
          const target = defaultDetailTab(initialTab, detail.data.status, metadata);
          for (const key of keys) updateSection(key, { open: key === target.tab });
          // A category asked for by name shows all of it, as when the execution is on view.
          if (target.tab === 'events') {
            paths.events = emptyPath();
            updateSection('events', { query: eventQuery({ ...state.events.query, kind: target.kind, q: null, path: null }, metadata) });
          }
          state = { ...state, activeTab: target.tab };
          tabInitialized = true;
          job.queue = new Set([target.tab]);
        }
        if (previous && !sameHistoryIdentity(previous.data, detail.data)) {
          paths.history = emptyPath();
          updateSection('history', { page: null, error: null, stale: false });
          // An open History of the old package is read again, even when this read was for another section.
          if (state.history.open) job.queue.add('history');
        }
        // Only a successful base read changes polling eligibility; failures keep it.
        emit({ response: detail, terminal: detail.data.ended_at !== null, stale: false });
      }
      while (job.queue.size && state.response) {
        const key = job.queue.values().next().value;
        job.queue.delete(key);
        if (!state[key].open) continue;
        job.section = key;
        const previousPage = key === only && !keep ? null : state[key].page;
        updateSection(key, { page: key === only && keepRows ? state[key].page : previousPage,
          stale: previousPage !== null, error: null });
        const attempted = requested(job, key);
        try { await readSection(job, current, key, attempted, ''); }
        catch (error) {
          if (disposed || current !== generation) return;
          const failure = error instanceof ApiError ? error : new ApiError('invalid_response');
          if (failure.status === 404 && !definitions[key].global) throw failure;
          const retained = transient(failure) && !job.reset.has(key) ? previousPage : null;
          // Only a temporary failure keeps the requested page for Retry and refresh; any other returns to the page shown.
          paths[key] = { ...paths[key], target: transient(failure) && !job.reset.has(key) && attempted !== paths[key].index
            ? attempted : null };
          // Where the section's own read failed: in a full read (or its continuation) or in a section action.
          updateSection(key, { phase: 'error', error: failure, page: retained, stale: retained !== null,
            failedIn: cycle ? 'full' : 'section' });
        }
        if (disposed || current !== generation) return;
        job.section = null;
      }
      if (!disposed && current === generation) {
        if (base) failedRefresh = false;
        // A full read: the execution and every open section.
        if (cycle && sectionsRead()) loop.complete(cycle);
        emit({ phase: 'ready', operation: 'refresh', sectionBusy: null, refreshing: false });
      }
    } catch (error) {
      if (!disposed && current === generation) {
        const failure = error instanceof ApiError ? error : new ApiError('invalid_response');
        const retained = previous !== null && transient(failure);
        // The step comes from the execution's own rows, so it goes with them.
        if (!retained) updateSection('events', { query: { ...state.events.query, path: null } });
        for (const key of keys) {
          // Rows of a path reset before this read (Latest, a new order) are not that path's page one.
          const page = retained && paths[key].cohort !== null ? state[key].page : null;
          const move = requested(job, key);
          if (!retained) paths[key] = emptyPath();
          else if (job.only === key) paths[key] = { ...paths[key], target: move !== paths[key].index ? move : null };
          // The execution read's own error, which these sections only inherit (failedIn: null).
          updateSection(key, { page, phase: page ? 'error' : 'idle', error: retained ? failure : null, stale: page !== null,
            failedIn: null });
        }
        if (base) failedRefresh = refreshing;
        emit({ phase: 'error', response: retained ? previous : null, error: failure, stale: retained,
          operation: 'refresh', sectionBusy: null, refreshing: false });
      }
    } finally {
      clearTimeout(job.timer);
      if (active === job) active = null;
    }
  }
  function load() { return run(); }
  // The page a read of this section asks for: the run's own page move, else one kept from a failed move.
  const requested = (job, key) => job.only === key && job.move && paths[key] === job.move.path
    ? job.move.index : paths[key].target ?? paths[key].index;
  const sectionsRead = () => keys.every(key => !state[key].open || !(state[key].error ?? state[key].callsError));
  const sectionAction = (key, options = {}) => state.response && state[key].open
    ? run({ ...options, only: key, base: state.phase === 'error' || state.stale }) : undefined;
  function toggleSection(key) {
    if (disposed || !state.response || !allowed(key)) return;
    const open = !state[key].open;
    let pending = [], cycle = null;
    if (!open) {
      active?.queue.delete(key);
      // Closing cancels the section's page move, running or kept from a failure: reopening reads the page shown.
      if (active?.only === key) active.move = null;
      paths[key] = { ...paths[key], target: null };
      if (active?.section === key) {
        pending = [...active.queue];
        cycle = active.cycle;
        cancel();
        state = { ...state, phase: 'ready', sectionBusy: null };
      }
    }
    updateSection(key, { open, page: null, error: null, stale: false, phase: open ? 'loading' : 'idle', notice: '' });
    if (cycle && !pending.length && sectionsRead()) loop.complete(cycle);
    if (!open) loop.reset();
    emit({});
    if (open) {
      if (active) active.queue.add(key);
      else return sectionAction(key, { keep: false });
    } else if (pending.length) return run({ base: false, pending, cycle });
  }
  // Latest and a new order start the path again: its old rows are not page one, even while a base read
  // (after a failed refresh) comes first.
  function restart(key, query = state[key].query) {
    paths[key] = emptyPath();
    updateSection(key, { query, page: null, error: null, stale: false, notice: '', phase: 'loading' });
    return sectionAction(key, { index: 0, keep: false });
  }
  function orderSection(key, changes) {
    if (disposed || active || !state.response || !state[key].open) return;
    return restart(key, definitions[key].query({ ...state[key].query, ...changes }, metadata));
  }
  const next = key => !busy() && canNext(key)
    ? sectionAction(key, { index: paths[key].index + 1, keep: false, keepRows: true }) : undefined;
  const previous = key => !busy() && paths[key].index > 0
    ? sectionAction(key, { index: paths[key].index - 1, keep: false, keepRows: true }) : undefined;
  const latest = key => !busy() && !disposed && state.response && state[key].open ? restart(key) : undefined;
  function applySection(key, changes) {
    if (disposed || !allowed(key) || !state.response || !state[key].open) return;
    const previous = state[key].query, query = definitions[key].query({ ...previous, ...changes }, metadata);
    if (active && (active.section === key || active.queue.has(key)) && paths[key].index === 0 && requested(active, key) === 0
        && Object.keys({ ...previous, ...query }).every(name => query[name] === previous[name])) {
      // The read under way serves this choice too, but the page shows the choice at once, before anything more is typed.
      emit({});
      return;
    }
    const needsBase = state.phase === 'error' || state.stale;
    let pending = [], cycle = null;
    if (active?.section === key) {
      pending = [...active.queue]; cycle = active.cycle; cancel();
      state = { ...state, phase: 'ready', sectionBusy: null };
    }
    paths[key] = emptyPath();
    updateSection(key, { query, page: null, error: null, stale: false, notice: '', phase: 'loading' });
    loop.reset(); emit({});
    if (active) { active.queue.add(key); return; }
    return needsBase ? run() : run({ base: false, only: key, index: 0, keep: false, pending, cycle });
  }
  function selectTab(target) {
    if (disposed || !tabAllowed(target.tab, metadata)) return;
    detailFragment(target, metadata);
    if (target.tab === 'events' && target.kind !== undefined && !metadata.event_kinds.includes(target.kind)) return;
    // Without an execution, not read yet or no longer there, the choice waits for the next one read.
    if (!state.response) { initialTab = target; tabInitialized = false; return; }
    const key = target.tab;
    // A link to a category of events, unlike the tab itself, also takes away a search that was typed but not applied.
    if (key === 'events' && target.kind !== undefined) updateSection('events', { link: target });
    if (state[key].open && state.activeTab === key) {
      return key === 'events' && target.kind !== undefined
        ? applySection(key, { kind: target.kind, q: null, path: target.path ?? null }) : undefined;
    }
    const needsBase = state.phase === 'error' || state.stale;
    let cycle = null;
    if (active?.section) {
      cycle = active.cycle;
      cancel();
      state = { ...state, phase: 'ready', sectionBusy: null };
    }
    // Switching owns the entire visible section set. In-flight base work may finish;
    // obsolete section work is aborted and its generation can never publish again.
    for (const other of keys) {
      // A section switched away from drops any page move kept from a failure, as closing does.
      if (other !== key) paths[other] = { ...paths[other], target: null };
      updateSection(other, { open: other === key, page: null, error: null,
        stale: false, phase: other === key ? 'loading' : 'idle', notice: '' });
    }
    if (key === 'events' && target.kind !== undefined) {
      paths.events = emptyPath();
      updateSection('events', { query: eventQuery({ ...state.events.query, kind: target.kind, q: null,
        path: target.path ?? null }, metadata) });
    }
    tabInitialized = true;
    state = { ...state, activeTab: key };
    loop.reset();
    if (active) { active.queue.clear(); active.queue.add(key); active.move = null; emit({}); return; }
    emit({});
    return needsBase ? run() : sectionAction(key, { keep: false, cycle });
  }
  const retry = key => state.phase === 'error' ? load() : sectionAction(key);
  const sectionActions = Object.fromEntries(keys.map(key => [key, {
    select: () => toggleSection(key), order: changes => orderSection(key, changes),
    next: () => next(key), previous: () => previous(key), latest: () => latest(key),
    retry: () => retry(key),
    ...(key === 'events' ? { applyEvents: changes => applySection(key, changes) }
      : ['parameters', 'executables'].includes(key) ? { applyFilter: changes => applySection(key, changes) } : {}),
  }]));
  return { load, refresh: load, selectTab,
    section(key) {
      if (!keys.includes(key)) throw new TypeError('Unknown detail section.');
      return sectionActions[key];
    },
    select(id) {
      if (id === null) throw new TypeError('Missing execution ID.');
      formatId(id);
      if (disposed) return;
      if (id === state.executionId) return load();
      cancel(); loop.reset(); tabInitialized = false;
      paths = Object.fromEntries(keys.map(key => [key, emptyPath()]));
      failedRefresh = false;
      state = { phase: 'idle', executionId: id, response: null, terminal: false, error: null, stale: false, operation: 'select',
        sectionBusy: null,
        ...Object.fromEntries(keys.map(key => [key, { ...initialSection(key), open: state[key].open }])) };
      return load();
    },
    setVisible: loop.setVisible,
    // A frame from the change stream asks for a refresh when it may concern this execution (docs/API_CONTRACT.md,
    // Change stream). An ended execution is not eligible, so a frame starts nothing for it.
    request(frame) {
      if (frame.type === 'resync' || frame.ids === null || frame.ids.includes(state.executionId)) loop.request(frame);
    },
    streamChanged: () => loop.streamChanged(),
    togglePolling: () => { if (!state.terminal) loop.togglePaused(); },
    dispose() {
      disposed = true; loop.dispose(); cancel();
      paths = Object.fromEntries(keys.map(key => [key, emptyPath()]));
      state = { ...state, response: null, error: null, stale: false,
        ...Object.fromEntries(keys.map(key => [key, initialSection(key)])) };
    },
  };
}

// "25 min 00 s · ends 19:03:37 · avg of 5": the date appears only when the end falls on another day than the start.
// No-break spaces keep each part whole, so a narrow summary cell wraps only between parts.
function estimateText(data, display) {
  if (data.estimate === null) return '—';
  const end = display.timestamp(data.estimate.ended_at);
  const sameDay = end.split(' ')[0] === display.timestamp(data.started_at).split(' ')[0];
  return [display.duration(data.estimate.duration_seconds), `ends ${sameDay ? display.clock(data.estimate.ended_at) : end}`,
    `avg of ${display.count(data.estimate.sample_count)}`].map(part => part.replaceAll(' ', ' ')).join(' · ');
}

export function detailFields(response, display) {
  const data = response.data;
  return {
    folder: formatText(data.folder_name), project: formatText(data.project_name),
    package: formatText(data.package_name), lsn: formatText(data.project_lsn),
    'environment-folder': formatText(data.environment.folder_name), environment: formatText(data.environment.name),
    caller: formatText(data.caller_name),
    status: formatCode(data.status), logging: formatCode(data.logging_level),
    created: display.timestamp(data.created_at), started: display.timestamp(data.started_at),
    ended: display.timestamp(data.ended_at), duration: display.duration(data.duration_seconds),
    elapsed: display.duration(data.elapsed_seconds),
    estimate: estimateText(data, display),
    ...Object.fromEntries(Object.entries(data.event_counts).map(([field, count]) => [field, display.count(count)])),
  };
}
