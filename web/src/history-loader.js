import { ApiError, transient as retryable } from './api.js';
import { createDisplay } from './display.js';
import { createRefreshLoop } from './refresh-loop.js';
import { readHistoryPage } from './history.js';
import { historySelection } from './history-navigation.js';

const empty = () => ({ open: true, phase: 'idle', page: null, error: null, stale: false, notice: '' });

export function createHistoryLoader({ api, metadata, selection, publish, paused = false, visible = true, timeoutMs = 30000,
  stream = null, monotonicNow }) {
  const display = createDisplay({ timeZone: metadata.display_timezone });
  // `pending` is a page move that failed temporarily: Retry and refresh read it instead of the page left.
  let query = historySelection(selection, metadata), path = [null], index = 0, cohort = null, pending = null;
  let active = null, generation = 0, disposed = false, valid = true, refreshing = false, failedRefresh = false;
  // The index of the page on view: a page move (First page included) shows it, and its number, until its page arrives.
  let shownIndex = 0;
  let state = empty();
  // `unscoped`: no scope is loaded (cleared), so nothing may be ordered either.
  const notify = () => publish({ ...state, query, unscoped: !valid, busy: active !== null, refreshing: active !== null && refreshing,
    pageNumber: (state.phase === 'loading' && state.page ? shownIndex : index) + 1,
    hasPrevious: index > 0, hasNext: state.page?.meta.has_more === true, poll: loop.snapshot() });
  const loop = createRefreshLoop({ paused, visible, refresh: () => run(), publish: notify, stream, now: monotonicNow });
  const emit = changes => {
    state = { ...state, ...changes };
    loop.update({ busy: active !== null, eligible: valid, failed: state.error !== null,
      retryable: state.error === null || retryable(state.error),
      // A row that has not ended keeps the timed refresh: the stream reports no counts or times inside it.
      active: state.page?.data.some(row => row.ended_at === null) ?? true });
    notify();
  };
  function cancel() {
    generation += 1;
    if (active) { active.controller.abort(); clearTimeout(active.timer); active = null; }
  }
  // keepRows: a page move shows the current rows (not stale, so the status says it loads) until its page arrives;
  // a failed move still drops them, as before.
  async function run(target = pending ?? index, reset = false, keepRows = false) {
    if (disposed || active || !valid) return;
    const current = ++generation, controller = new AbortController(), cycle = loop.begin();
    let timedOut = false, previous = reset ? null : state.page;
    const shown = keepRows ? state.page : previous;
    // Retrying a failed refresh is a refresh, even after a failed expired-cursor fallback cleared the page.
    refreshing = !reset && target === index && (state.page !== null || failedRefresh && state.phase === 'error');
    const job = { controller, timer: setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) };
    active = job;
    emit({ phase: 'loading', page: shown, error: null, stale: previous !== null, notice: '' });
    try {
      let response;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const cursor = path[target], { overview: _, ...params } = query;
        try {
          response = await api.get('history', { params: { ...params, ...(cursor ? { cursor } : {}) }, signal: controller.signal });
          break;
        } catch (error) {
          if (disposed || current !== generation) return;
          if (!cursor || !['invalid_cursor', 'cursor_expired'].includes(error.code) || attempt) throw error;
          target = index = 0; path = [null]; cohort = null; previous = null; pending = null;
          emit({ page: null, stale: false, notice: 'The history page link expired. Reset to page one.' });
        }
      }
      if (disposed || current !== generation) return;
      if (timedOut) throw new ApiError('timeout');
      loop.observe(cycle, response);
      const page = readHistoryPage(response, null, query, metadata, display);
      if (path[target] && (page.meta.as_of !== cohort?.as_of || page.meta.upper_id !== cohort?.upper_id)) {
        throw new ApiError('invalid_response', { requestId: page.meta.request_id });
      }
      index = shownIndex = target; pending = null; path = path.slice(0, index + 1);
      if (page.meta.has_more) path.push(page.meta.next_cursor);
      cohort = { as_of: page.meta.as_of, upper_id: page.meta.upper_id };
      state = { ...state, phase: 'ready', page, error: null, stale: false };
      failedRefresh = false;
      loop.complete(cycle);
    } catch (error) {
      if (disposed || current !== generation) return;
      const failure = timedOut ? new ApiError('timeout') : error instanceof ApiError ? error : new ApiError('invalid_response');
      failedRefresh = refreshing;
      state = { ...state, phase: 'error', error: failure, page: retryable(failure) ? previous : null,
        stale: retryable(failure) && previous !== null };
      pending = retryable(failure) && target !== index ? target : null;
      if (!retryable(failure)) { path = [null]; index = 0; cohort = null; }
    } finally {
      clearTimeout(job.timer);
      if (!disposed && current === generation) { active = null; emit({}); }
    }
  }
  return { load: () => run(), refresh: () => run(), retry: () => run(),
    select(value) {
      query = historySelection(value, metadata);
      valid = true;
      cancel(); loop.reset(); path = [null]; index = 0; cohort = null; pending = null;
      state = empty();
      return run(0, true);
    },
    next: () => !active && state.page?.meta.has_more ? run(index + 1, true, true) : undefined,
    previous: () => !active && index > 0 ? run(index - 1, true, true) : undefined,
    latest() { if (!active) { path = [null]; index = 0; cohort = null; pending = null; return run(0, true, true); } },
    setVisible: loop.setVisible,
    // A frame from the change stream asks for a refresh; any frame it delivers may change this page.
    request: frame => loop.request(frame),
    streamChanged: () => loop.streamChanged(),
    togglePolling: () => loop.togglePaused(),
    clear() {
      cancel(); loop.reset(); path = [null]; index = 0; cohort = null; pending = null; valid = false;
      emit(empty());
    },
    dispose() { disposed = true; cancel(); loop.dispose(); path = []; cohort = null; state = { page: null }; },
  };
}
