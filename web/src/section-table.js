import { createDisplay, errorLabel, observationTitle, warningSign } from './display.js';
import { mountTableOrder } from './table-order.js';
import { reserveLoadingSpace } from './loading-space.js';
import { focusBeside, mountTableViewport } from './table-viewport.js';
import { holdColumnWidths } from './column-widths.js';
import { mountParts, requireNodes } from './mount-parts.js';
import { messageRow, statusText } from './ui.js';

// Own the DOM lifetime; adapters supply cells, filters and wording, never requests. The adapter's `build` receives
// the shared table and returns its view; a table whose markup lacks a node, or whose adapter throws, leaves nothing
// mounted.
// Queries hold plain values; a refresh may publish an equal copy.
const sameQuery = (a, b) => a === b || (a && b && Object.keys({ ...a, ...b }).every(key => a[key] === b[key]));

// Normal coverage needs no note; only incomplete or unknown recording is called out.
export const coverageNote = ({ meta }) => ({ available: '', 'not-recorded': 'Not recorded' })[meta.availability]
  ?? 'Some may not be recorded';

export function mountSectionTable(root, { metadata, actions }, {
  resource, columns, identity, sorts = [], enabled = true, capability = false,
  controlNames = ['toggle', 'retry', 'previous', 'next', 'latest', 'limit', 'scroll'],
  pagingBusy = false, focusMode = 'hidden', holdWidths = false,
}, build) {
  return mountParts((own, disposeParts) => {
    const document = root.ownerDocument;
    const get = key => root.querySelector(`[data-${resource}-${key}]`);
    const controls = Object.fromEntries(controlNames.map(key => [key, get(key)]));
    const { toggle, retry, previous, next, latest } = controls;
    const panel = get('panel'), status = get('status'), notice = get('notice'), scroll = get('scroll');
    const table = get('table'), body = table?.querySelector('tbody'), rows = new Map(), listeners = [];
    requireNodes(`${resource} table`, toggle, retry, previous, next, latest, ...Object.values(controls), panel, status, notice,
      scroll, body, ...(capability ? [get('unavailable')] : []));
    const display = createDisplay({ timeZone: metadata.display_timezone });
    const reserveSpace = reserveLoadingSpace(scroll);
    own(() => { for (const [node, event, handler] of listeners.splice(0)) node.removeEventListener(event, handler); });
    // Automatic-layout tables keep their first page's columns (holdWidths: true, or a function naming the view's
    // part that the execution decides); mounted before the viewport, so a resize measures the columns again before
    // the sticky header's fit is checked.
    const widths = holdWidths ? own(holdColumnWidths(table)) : null;
    const viewport = own(mountTableViewport(table, scroll, panel.querySelector('.table-toolbar')));
    // A page move reveals its new page; a new page size counts as one and may change the query once. Any other new
    // query (a filter, or a scope chosen while a move loads) drops the pending reveal.
    let expectQuery = false;
    const order = own(mountTableOrder(root, { resource, metadata, onOrder(changes) {
      expectQuery = changes.limit !== undefined && changes.limit !== state.query.limit;
      if (expectQuery) viewport.pageChange();
      else viewport.cancelPageChange();
      actions.order(changes);
    }, sorts }));
    let rendered = null, renderedStart = null, renderedScope = null, state = null, busy = true;
    const element = (tag, value, className) => {
      const node = document.createElement(tag);
      if (value !== undefined) node.textContent = value;
      if (className) node.className = className;
      return node;
    };
    const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const listen = (node, event, handler) => {
      node.addEventListener(event, handler);
      listeners.push([node, event, handler]);
    };
    // A Retry click names its wait in the status line until that read ends.
    let retrying = false, retryQuery = null;
    for (const key of ['toggle', 'retry', 'previous', 'next', 'latest']) listen(controls[key], 'click', event => {
      if (key === 'retry' && !busy && retry.getAttribute('aria-disabled') !== 'true') {
        retrying = true; retryQuery = state?.query ?? null;
      }
      if (['previous', 'next', 'latest'].includes(key) && !busy && !panel.hidden
          && controls[key].getAttribute('aria-disabled') !== 'true') { expectQuery = false; viewport.pageChange(); }
      actions[key](event);
    });
    function empty(message, failed = false) {
      rows.clear();
      body.replaceChildren(messageRow(document, message, columns, failed));
    }
    function paint(page, executionStart, view) {
      if (!page.data.length) { empty(view.emptyMessage(page, state.pageNumber)); return; }
      if (!rows.size) body.replaceChildren();
      const wanted = new Set();
      let anchor = body.firstChild;
      for (const item of page.data) {
        const id = item[identity];
        wanted.add(id);
        const row = view.paintRow(item, rows.get(id), executionStart);
        if (row.node !== anchor) body.insertBefore(row.node, anchor);
        anchor = row.node.nextSibling;
      }
      for (const [id, row] of rows) if (!wanted.has(id)) { row.node.remove(); rows.delete(id); }
    }
    const view = build({
      document, get, controls, panel, notice, status, scroll, rows, display, element, text, listen, own,
      get state() { return state; },
      get busy() { return busy; },
    });
    return {
      // An explicit new read of the same query (Load history, a restored URL) is not the page move either.
      cancelPageChange() { expectQuery = false; viewport.cancelPageChange(); },
      render(nextState, isBusy, authorized, executionStart = null) {
        // The view's scope counts as part of the query: a detail read may move History to another package.
        const scope = typeof holdWidths === 'function' ? JSON.stringify(holdWidths(executionStart)) : null;
        if (state && (!sameQuery(nextState.query, state.query) || scope !== renderedScope)) {
          if (expectQuery) expectQuery = false;
          else viewport.cancelPageChange();
        }
        renderedScope = scope;
        state = nextState;
        busy = isBusy;
        const focused = document.activeElement, rowFocused = body.contains(focused), panelFocused = panel.contains(focused);
        const beside = focusBeside(body, focused, scroll);
        const position = { left: scroll.scrollLeft, top: scroll.scrollTop }, permitted = enabled && authorized;
        if (capability) get('unavailable').hidden = enabled;
        view.availability?.();
        panel.hidden = !state.open || !permitted;
        // A move whose section was hidden, busy or not, no longer reveals anything when it comes back.
        if (panel.hidden) { expectQuery = false; viewport.cancelPageChange(); view.hide?.(); }
        const moves = [retry, previous, next, latest];
        for (const node of [...moves, ...(view.disabled ?? [])]) node.disabled = panel.hidden;
        // A filter works during a read as well, and takes its place.
        if (pagingBusy) for (const node of moves) node.setAttribute('aria-disabled', String(busy));
        if (!pagingBusy) {
          for (const node of [retry, latest, ...(view.busyControls ?? [])]) node.setAttribute('aria-disabled', String(busy));
        }
        previous.setAttribute('aria-disabled', String(busy || !state.hasPrevious));
        next.setAttribute('aria-disabled', String(busy || !state.hasNext));
        const showRetry = () => { retry.hidden = state.phase !== 'error' && !state.error && !(busy && !retry.hidden); };
        if (pagingBusy) showRetry();
        table.setAttribute('aria-busy', String(busy));
        if (!pagingBusy) showRetry();
        // Nothing to order without a scope (standalone History before one loads): no sorted column, no controls.
        order.render(state.query, busy, panel.hidden, state.unscoped === true);
        view.filters?.(state, scope);
        notice.textContent = state.notice;
        const page = panel.hidden ? null : state.page;
        reserveSpace(!panel.hidden && state.phase === 'loading' && page === null, rendered !== null);
        view.beforePaint?.(page, state, busy);
        const error = state.error;
        const errorText = errorLabel(error);
        if (page !== rendered || page === null || executionStart !== renderedStart) {
          if (page) {
            // One view is one query of one execution (or none, standalone); later pages keep the first's columns.
            widths?.before(JSON.stringify([state.query,
              typeof holdWidths === 'function' ? holdWidths(executionStart) : executionStart]));
            paint(page, executionStart, view);
            widths?.after(page.data.length > 0);
          }
          // With nothing to show, a failed read is stated in full where the rows would be.
          else {
            empty(state.phase === 'loading' ? view.loading : errorText || view.notLoaded, state.phase !== 'loading' && errorText !== '');
            widths?.after(false);
          }
          rendered = page;
          renderedStart = executionStart;
        }
        status.title = panel.hidden ? ''
          : [observationTitle(display, page?.meta.generated_at), errorText].filter(Boolean).join(' · ');
        // What the rows leave out. An empty first page says the first of these where its rows would be.
        const notes = page ? view.notes?.(page) ?? [] : [];
        const told = page?.data.length === 0 && state.pageNumber === 1 ? notes.splice(0, 1) : [];
        const info = page ? [view.pageInfo(page, state), ...notes].join(' · ') : '';
        // Above rows a failure is named briefly beside the controls, with its message and request ID in the title. Without a
        // page the table says that the read runs or failed. Only a page without rows says something else there, so then the
        // status states the failure in full.
        const inFull = Boolean(error) && page?.data.length === 0;
        const again = !error && retrying && busy && state.query === retryQuery;
        const line = error && !inFull
          ? `${warningSign} Request failed. ${state.stale ? `${view.previousPage} ` : ''}${info}`.trim()
          : error ? `${errorText} ${info}`.trim()
          : again ? `Retrying… ${state.stale ? `${view.previousPage} ` : ''}${info}`.trim()
          : state.stale ? info : state.phase === 'loading' ? view.loading : info;
        if (panel.hidden) statusText(status, '');
        else if (page || again) statusText(status, line, told.map(note => ` · ${note}`).join(''));
        else statusText(status, '', line);
        if (!busy || state.query !== retryQuery) retrying = false;
        // A full error wraps instead of truncating, so the request ID stays readable and selectable.
        if (inFull && !panel.hidden) status.dataset.error = ''; else delete status.dataset.error;
        // Nothing else on the page says that a refresh failed or that recorded rows are missing, so these wrap too.
        if (error || page?.meta.has_unidentified_events || page?.meta.has_unidentified_starts) status.dataset.whole = '';
        else delete status.dataset.whole;
        view.afterStatus?.();
        if (panel.hidden && panelFocused && permitted) toggle.focus({ preventScroll: true });
        else if (focused === retry && retry.hidden) (toggle.hidden ? scroll : toggle).focus({ preventScroll: true });
        else if (rowFocused && permitted) {
          let place = focused.isConnected ? focused : beside() ?? scroll;
          if (focusMode !== 'moved') {
            for (let node = focused; node && node !== body; node = node.parentElement) if (node.hidden && place === focused) place = scroll;
          }
          if (document.activeElement !== place) place.focus({ preventScroll: true });
        }
        scroll.scrollLeft = position.left;
        scroll.scrollTop = position.top;
        viewport.update(page, { busy, reveal: !panel.hidden && !error && !state.stale });
      },
      dispose() {
        reserveSpace(false);
        // The viewport and the order controls go before the adapter closes its popovers, so a focus returned on
        // closing never lands on a control about to be disabled.
        disposeParts(viewport, order);
        view.beforeDispose?.();
        // The adapter's own parts (the History chart), then every listener.
        disposeParts();
        rows.clear();
        body.replaceChildren();
        view.clear?.();
        if (view.clearStatus) view.clearStatus();
        else status.textContent = notice.textContent = status.title = '';
        for (const node of Object.values(controls)) node.disabled = true;
        panel.hidden = retry.hidden = true;
        state = rendered = null;
        view.dispose?.();
      },
    };
  });
}
