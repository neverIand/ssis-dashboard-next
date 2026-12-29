import { ApiError } from './api.js';
import { navigationId, readNavigation } from './navigation.js';

// Search the accessible catalog through the existing bounded API. Never call a
// loaded-page-only filter a catalog search, or publish late results after a switch.
// Projects need an exact folder; packages need an exact folder and project.
export function createCatalogSearch({ api, kind, limit, maxLimit = limit, publish, timeoutMs = 15000, pageBudget = 20 }) {
  let generation = 0, active = null, disposed = false;
  let folder = null, project = null, term = '', cursor = null, rows = [], complete = false, failure = null;
  const id = navigationId(kind);
  const unscoped = () => (kind !== 'folders' && folder === null) || (kind === 'packages' && project === null);
  let seenCursors = new Set();
  const emit = phase => publish({ phase, rows: [...rows], complete, error: failure });
  function cancel() {
    generation += 1;
    if (active) { clearTimeout(active.timer); active.controller.abort(); }
    active = null;
  }
  async function more() {
    if (disposed || active || complete || unscoped()) return;
    const current = ++generation, controller = new AbortController();
    const job = { controller, timer: null };
    active = job;
    failure = null;
    emit('loading');
    try {
      const target = rows.length + limit;
      const requestLimit = term ? maxLimit : limit;
      // Keep the same row budget, rounded up to a complete cursor page.
      const pages = Math.ceil(pageBudget * limit / requestLimit);
      for (let page = 0; page < pages; page += 1) {
        let timedOut = false;
        job.timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
        let response;
        try {
          response = await api.get(kind, { signal: controller.signal,
            params: { limit: requestLimit, sort: 'name', direction: 'asc', folder: kind === 'folders' ? null : folder,
              project: kind === 'packages' ? project : null, cursor } });
        } catch (error) { throw timedOut ? new ApiError('timeout') : error; }
        finally { clearTimeout(job.timer); }
        if (disposed || current !== generation) return;
        if (controller.signal.aborted) throw new ApiError('timeout');
        const pageRows = readNavigation(response, kind, requestLimit);
        const next = response.meta.next_cursor;
        if (next !== null && seenCursors.has(next)) throw new ApiError('invalid_response');
        if (next !== null) seenCursors.add(next);
        const ids = new Set(rows.map(row => row[id]));
        rows.push(...pageRows.filter(row => row.name.toLocaleLowerCase().includes(term) && !ids.has(row[id])));
        cursor = next;
        complete = next === null;
        if (complete || !term || rows.length >= target) break;
      }
      emit('ready');
    } catch (error) {
      if (disposed || current !== generation) return;
      failure = error instanceof ApiError ? error : new ApiError('invalid_response');
      // A denial clears the choices, and with them the position: a retry starts again from the first page, so a
      // later page is never taken for the whole catalog. Other failures keep both, and continue from the cursor.
      if (failure.status === 401 || failure.status === 403) {
        rows = []; cursor = null; complete = false; seenCursors = new Set();
      }
      emit('error');
    } finally { if (current === generation) active = null; }
  }
  return {
    search(nextTerm = '', nextFolder = null, nextProject = null) {
      const wanted = nextTerm.toLocaleLowerCase();
      if (active && wanted === term && nextFolder === folder && nextProject === project) return;   // it is being read
      cancel();
      folder = nextFolder; project = nextProject;
      term = wanted;
      cursor = null; rows = []; complete = false; failure = null; seenCursors = new Set();
      if (unscoped()) { emit('idle'); return; }
      return more();
    },
    more,
    retry() {
      if (failure && ['invalid_cursor', 'cursor_expired'].includes(failure.code)) return this.search(term, folder, project);
      return more();
    },
    cancel,
    dispose() { disposed = true; cancel(); rows = []; },
  };
}
