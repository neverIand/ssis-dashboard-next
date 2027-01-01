import { createDisplay, errorLabel, formatCode, inProgress, overrun, warningSign } from './display.js';
import { executionHref } from './detail-navigation.js';
import { allHistoryStatuses } from './history.js';
import { historyHref } from './history-navigation.js';
import { createPackages, failedStatus } from './packages.js';
import { changeSelection, packageSorts, SelectionError, selectionSearch } from './selection.js';
import { reserveLoadingSpace } from './loading-space.js';
import { breakableText, messageRow, modified, statusText } from './ui.js';
import { focusBeside, mountTableViewport, onView, takesFocus } from './table-viewport.js';
import { mountTableOrder } from './table-order.js';
import { holdColumnWidths } from './column-widths.js';
import { mountParts, requireNodes } from './mount-parts.js';

// The column of each value, in the order of the template; the status stays last, where the style sheet pins it.
const columns = ['name-cell package-cell', 'error-cell', 'time-cell', 'number-cell', 'runs-cell', 'number-cell count-cell',
  'number-cell count-cell', ''];

// A message in few words: without the step and the code name in front, and without what SSIS puts round a message of the
// database. One of another form, or in another language, stays as it is.
export function errorCore({ message, source_name: source }) {
  let text = message ?? '';
  if (source && text.startsWith(`${source}:Error: `)) text = text.slice(source.length + 8);
  const inner = /failed with the following error: "(.+?)"?(?:\.\s+Possible failure reasons:.*|\.?\s*)$/s.exec(text)?.[1];
  return (inner ?? text).replace(/^SSIS Error Code \w+\.\s+/, '').trim();
}

// The latest runs in words, newest first: "3 failed, 7 succeeded".
export function runsText(runs) {
  const groups = [];
  for (const run of runs.toReversed()) {
    const name = formatCode(run.status).toLowerCase();
    if (groups.at(-1)?.name === name) groups.at(-1).count += 1; else groups.push({ name, count: 1 });
  }
  return `Newest first: ${groups.map(group => `${group.count} ${group.name}`).join(', ')}`;
}

export function mountPackages(root, options) {
  return mountParts((own, disposeParts) => buildPackages(root, options, own, disposeParts));
}

function buildPackages(root, { api, metadata, appBase, serverTime = null, onSelect = () => {}, monotonicNow, stream = null,
  controls }, own, disposeParts) {
  const document = root.ownerDocument, window = document.defaultView, { origin } = window.location;
  const display = createDisplay({ timeZone: metadata.display_timezone });
  const get = key => root.querySelector(`[data-packages-${key}]`);
  const [table, scroll, toolbar, status, retry, previous, next, latest, summary] = ['table', 'scroll', 'toolbar', 'status', 'retry',
    'previous', 'next', 'latest', 'summary'].map(get);
  const body = table?.querySelector('tbody');
  const cardKeys = ['total', 'running', 'succeeded', 'failed', 'other', 'none'];
  const cards = Object.fromEntries(cardKeys.map(key => [key, { link: root.querySelector(`[data-package-card="${key}"]`),
    count: root.querySelector(`[data-package-count="${key}"]`) }]));
  requireNodes('packages', table, body, scroll, toolbar, status, retry, previous, next, latest, summary,
    ...Object.values(cards).flatMap(card => [card.link, card.count]));
  const withErrors = metadata.capabilities.events === true;
  if (withErrors) delete table.dataset.noErrors; else table.dataset.noErrors = '';
  const reserveSpace = reserveLoadingSpace(scroll);
  // Mounted before the viewport, so a resize measures the columns again before the sticky header's fit is checked.
  const widths = own(holdColumnWidths(table));
  const viewport = own(mountTableViewport(table, scroll, toolbar));
  const order = own(mountTableOrder(root, { resource: 'packages', metadata, sorts: packageSorts, onOrder: changes => onSelect(changes) }));
  const known = metadata.execution_statuses.map(item => item.code);
  const carded = [2, 7, 4, 6];
  const sets = { total: [], running: [2], succeeded: [7], failed: [4, 6].filter(code => known.includes(code)),
    other: known.filter(code => !carded.includes(code)).sort((a, b) => a - b), none: [] };
  const rows = new Map();
  let selection = null, renderedPage = null, changeMark = 0;

  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const shape = (tag, attributes, ...children) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  };
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const attribute = (node, key, value) => {
    if (value === null) node.removeAttribute(key); else if (node.getAttribute(key) !== value) node.setAttribute(key, value);
  };
  const navigation = { appBase, origin, metadata };
  const viewHref = changes => appBase + selectionSearch(changeSelection(selection, changes), metadata);
  const onPress = (node, changes) => {
    const press = event => {
      if ((event.button ?? 0) !== 0 || modified(event)) return;
      event.preventDefault();
      const wanted = changes();
      if (selection && wanted) onSelect(wanted);
    };
    node.addEventListener('click', press);
    return () => node.removeEventListener('click', press);
  };

  function strip(runs) {
    const bars = runs.map((run, index) => {
      const { code } = run.status, x = (10 - runs.length + index) * 8;
      if (code === 2) return shape('rect', { 'data-run': 'running', x: x + 1, y: 1, width: 4, height: 14 });
      const kind = failedStatus(code) ? 'failed' : code === 7 ? 'succeeded' : 'other', tall = kind === 'failed';
      return shape('rect', { 'data-run': kind, x, y: tall ? 0 : 9, width: 6, height: tall ? 16 : 7 });
    });
    const words = runsText(runs), node = element('span', undefined, 'run-strip');
    node.title = words;
    node.append(shape('svg', { viewBox: '0 0 80 16', width: 80, height: 16, role: 'img', 'aria-label': words }, ...bars));
    return node;
  }

  // The first error of the last failed run: in its own column and once more beneath the name, where the style sheet shows the
  // one that fits the width. Its room is kept while it is read, so that the rows do not move when it arrives.
  function errorNote() {
    const node = element('div', undefined, 'error-note'), link = element('a'), detail = element('span', undefined, 'cell-detail');
    link.dataset.executionLink = '';
    node.append(link, detail);
    return { node, link, detail };
  }
  function paintError({ node, link, detail }, row) {
    const failed = row.last_failed_run, { error } = row;
    node.hidden = failed === null || !withErrors;
    if (node.hidden) { link.removeAttribute('href'); link.textContent = ''; return; }
    const earlier = failed.execution_id !== row.last_run.execution_id, core = error ? errorCore(error) || 'No message' : '';
    if (earlier) node.dataset.earlier = ''; else delete node.dataset.earlier;
    if (error) delete node.dataset.none; else node.dataset.none = '';
    breakableText(link, error ? core : error === null ? 'No error recorded' : '');
    link.title = error ? `${error.message ?? ''}${error.truncated ? '…' : ''}` : '';
    link.dataset.executionId = failed.execution_id;
    attribute(link, 'href', error === undefined ? null : executionHref(failed.execution_id, selection,
      { ...navigation, section: { tab: 'events', kind: error ? 'errors' : 'all' } }));
    const where = error ? [error.source_name, error.subcomponent_name].filter(Boolean).join(' › ') : '';
    text(detail, [earlier && `Failed ${display.timestamp(failed.created_at)}`, where].filter(Boolean).join(' · '));
    detail.title = detail.textContent;
  }

  function createRow(key) {
    const node = element('tr'), cells = columns.map(className => element('td', undefined, className));
    const [name, error, when, duration, , runs, failures, state] = cells;
    const record = { node, cells, item: null, drawn: {} };
    const history = element('a'), where = element('span', undefined, 'cell-detail'), folder = element('a'), project = element('a');
    history.title = 'History of this package';
    history.dataset.historyLink = '';
    for (const link of [folder, project]) link.dataset.selectionLink = '';
    onPress(folder, () => ({ folder: record.item.folder_name, project: null }));
    onPress(project, () => ({ folder: record.item.folder_name, project: record.item.project_name }));
    where.append(folder, ' / ', project);
    const notes = [errorNote(), errorNote()];
    name.append(history, where, notes[0].node);
    error.append(notes[1].node);
    const run = element('a');
    run.dataset.executionLink = '';
    when.append(run);
    const time = element('span'), detail = element('span', undefined, 'cell-detail');
    duration.append(time, detail);
    // The runs behind a number: the executions of this package, with statuses of their own.
    const counts = [[runs, [], 'run', 'run_count'], [failures, sets.failed, 'failed run', 'failed_count']]
      .map(([cell, codes, kind, field]) => {
      const link = element('a');
      link.dataset.selectionLink = '';
      link.dataset.ownStatus = '';
      const changes = () => record.item[field] === 0 ? null : { view: null, folder: record.item.folder_name,
        project: record.item.project_name, package: record.item.package_name, status: codes };
      onPress(link, changes);
      cell.append(link);
      return { cell, link, kind, field, changes };
    });
    const badge = element('span', undefined, 'status-badge');
    state.append(badge);
    node.dataset.packageKey = key;
    node.append(...cells);
    return Object.assign(record, { history, folder, project, notes, run, time, detail, counts, badge });
  }

  function paintRow(record, item, refreshed) {
    const { node, cells, item: before, drawn } = record, run = item.last_run, { code } = run.status;
    const changed = refreshed && (!before || before.last_run.execution_id !== run.execution_id || before.last_run.status.code !== code);
    if (changed) node.dataset.changed = String(changeMark); else if (refreshed) delete node.dataset.changed;
    record.item = item;
    breakableText(record.history, item.package_name);
    attribute(record.history, 'href', historyHref({ match: 'exact', folder: item.folder_name, project: item.project_name,
      package: item.package_name, status: allHistoryStatuses(metadata), sort: 'execution_id', direction: 'desc',
      limit: metadata.limits.default_limit, overview: selectionSearch(selection, metadata) }, navigation));
    breakableText(record.folder, item.folder_name);
    breakableText(record.project, item.project_name);
    attribute(record.folder, 'href', viewHref({ folder: item.folder_name, project: null }));
    attribute(record.project, 'href', viewHref({ folder: item.folder_name, project: item.project_name }));
    for (const note of record.notes) paintError(note, item);
    record.run.dataset.executionId = run.execution_id;
    record.run.title = `Execution ${run.execution_id}`;
    attribute(record.run, 'href', executionHref(run.execution_id, selection, navigation));
    if (drawn.created !== run.created_at) {
      // Date and time wrap as whole parts in narrow columns, never inside the date.
      const stamp = element('time');
      for (const [index, part] of display.timestamp(run.created_at).split(' ').entries()) {
        if (index) stamp.append(document.createTextNode(' '));
        stamp.append(element('span', part));
      }
      stamp.dateTime = run.created_at;
      record.run.replaceChildren(stamp);
      drawn.created = run.created_at;
    }
    paintDuration(record, { ...run, estimate: item.estimate });
    const runsKey = JSON.stringify(item.latest_runs);
    if (drawn.runs !== runsKey) { cells[4].replaceChildren(...item.latest_runs ? [strip(item.latest_runs)] : []); drawn.runs = runsKey; }
    for (const { cell, link, kind, field, changes } of record.counts) {
      const value = item[field];
      text(link, display.count(value));
      attribute(link, 'href', value ? viewHref(changes()) : null);
      attribute(link, 'aria-label', value ? `${display.quantity(value, kind)} of ${item.package_name}` : null);
      attribute(cell, 'data-level', !value ? 'quiet' : field === 'failed_count' ? 'error' : null);
    }
    text(record.badge, formatCode(run.status));
    node.dataset.status = record.badge.dataset.status = String(code);
  }

  function paintDuration({ node, time, detail }, run) {
    const active = inProgress(run), over = overrun(run), { estimate } = run;
    const whole = part => part.replaceAll(' ', '\u00a0');
    text(time, display.duration(active ? run.elapsed_seconds : run.duration_seconds));
    // Of the runs that succeeded: one that failed early says nothing by its length.
    const change = estimate && run.status.code === 7 && run.duration_seconds !== null
      ? Math.round((run.duration_seconds / estimate.duration_seconds - 1) * 100) : 0;
    const slow = change >= 50;
    if (over) node.dataset.overrun = ''; else delete node.dataset.overrun;
    if (slow) node.dataset.slow = ''; else delete node.dataset.slow;
    const parts = [active ? 'elapsed' : run.ended_at === null && run.elapsed_seconds !== null
      ? `elapsed ${display.duration(run.elapsed_seconds)}` : '', estimate ? `typical ${display.duration(estimate.duration_seconds)}` : ''];
    const line = parts.filter(Boolean).map(whole).join(' · ');
    if (detail.textContent !== line + (slow ? ` · +${change}%` : '')) {
      detail.textContent = line;
      if (slow) {
        const deviation = element('span', ` · +${change}%`, 'deviation');
        deviation.dataset.level = 'warning';
        detail.append(deviation);
      }
    }
    attribute(detail, 'data-estimate', over ? 'over' : null);
    attribute(detail, 'data-active', active ? '' : null);
    detail.title = estimate ? `Typical: mean of ${display.quantity(estimate.sample_count, 'earlier successful run')}`
      + (active ? ` · expected end ${display.timestamp(estimate.ended_at)}` : slow ? ` · this run took ${change}% longer` : '') : '';
  }

  function paintRows(items, refreshed) {
    if (!rows.size) body.replaceChildren();
    if (refreshed) changeMark = 1 - changeMark;
    const wanted = new Set(items.map(item => item.key));
    for (const [key, record] of rows) if (!wanted.has(key)) { record.node.remove(); rows.delete(key); }
    let cursor = body.firstChild;
    for (const item of items) {
      const record = rows.get(item.key) ?? createRow(item.key);
      rows.set(item.key, record);
      paintRow(record, item, refreshed);
      if (record.node !== cursor) body.insertBefore(record.node, cursor);
      cursor = record.node.nextSibling;
    }
  }

  function empty(message, failed = false) {
    rows.clear();
    body.replaceChildren(messageRow(document, message, columns.length, failed));
  }

  function paintCards(state) {
    const counts = state.counts && Object.fromEntries(state.counts.by_status.map(item => [item.code, item.count]));
    const sum = codes => codes.reduce((total, code) => total + (counts[code] ?? 0), 0);
    const values = { ...(counts ? { total: state.counts.total, running: counts[2], succeeded: counts[7], failed: sum([4, 6]),
      other: state.counts.total - sum(carded) } : {}), ...(state.noRun === null ? {} : { none: state.noRun }) };
    const others = state.counts?.by_status.filter(item => !carded.includes(item.code) && item.count) ?? [];
    const unknown = others.filter(item => !known.includes(item.code));
    const focused = document.activeElement;
    summary.setAttribute('aria-busy', String(state.busy));
    for (const [key, { link, count }] of Object.entries(cards)) {
      const value = values[key];
      // An unloaded count has visually hidden text; the stylesheet draws a decorative bar level with the dots.
      if (value !== undefined) text(count, display.count(value));
      else if (count.getAttribute('data-empty') !== 'true') count.replaceChildren(element('span', 'Not loaded', 'visually-hidden'));
      count.setAttribute('data-empty', String(value === undefined));
      attribute(count, 'data-level', key === 'failed' && value > 0 ? 'error' : null);
      // The filter knows the statuses of the settings alone, so a card of others has nothing to lead to.
      const leads = selection !== null && !(key === 'other' && others.length && unknown.length === others.length);
      link.setAttribute('aria-disabled', String(!leads));
      // The list of a card is the same whether its number is there yet or not, so the address, and with it the focus, stays.
      attribute(link, 'href', leads ? viewHref(cardChanges(key)) : null);
      const current = selection && (key === 'none' ? selection.run === 'none'
        : selection.run === null && JSON.stringify(selection.status) === JSON.stringify(sets[key]));
      attribute(link, 'aria-current', current ? 'true' : null);
    }
    const { link } = cards.other;
    if (counts) link.hidden = !values.other; else if (!state.busy) link.hidden = true;
    if (focused === link && !takesFocus(link) && selection) cards.total.link.focus({ preventScroll: true });
    link.title = others.length ? `Other: ${others.map(item => `${formatCode(item)} ${display.count(item.count)}`).join(', ')}`
      + (unknown.length ? '. The filter cannot select unknown codes.' : '') : '';
  }
  const cardChanges = key => key === 'none' ? { run: 'none', status: [] } : { run: null, status: sets[key] };
  for (const key of cardKeys) {
    const { link } = cards[key], is = name => link.getAttribute(name) === 'true';
    // The card of the list on view asks for that list again, whole: a draft in the open Status list is dropped.
    own(onPress(link, () => is('aria-disabled') ? null : is('aria-current') ? selection : cardChanges(key)));
  }

  const owner = own(createPackages({ api, metadata, serverTime, monotonicNow, stream, autoRefresh: !controls.paused,
    visible: controls.visible, publish(state) {
      const { page } = state, loading = state.phase === 'loading', listFailed = state.error !== null && page === null;
      ({ selection } = state);
      reserveSpace(loading && page === null, renderedPage !== null);
      const focused = document.activeElement, rowFocus = body.contains(focused), beside = focusBeside(body, focused, scroll);
      const seen = rowFocus && onView(focused, scroll);
      const place = { left: scroll.scrollLeft, top: scroll.scrollTop };
      table.setAttribute('aria-busy', String(loading));
      const unreadable = state.error instanceof SelectionError;
      retry.hidden = unreadable || (state.error === null && !(state.busy && !retry.hidden));
      retry.disabled = selection === null;
      retry.setAttribute('aria-disabled', String(state.busy));
      for (const control of [previous, next, latest]) control.disabled = selection === null;
      previous.setAttribute('aria-disabled', String(!state.hasPrevious));
      next.setAttribute('aria-disabled', String(!state.hasNext));
      latest.setAttribute('aria-disabled', String(loading || selection === null));
      if (selection) order.render(selection, false, false);
      if (page) {
        const fresh = page !== renderedPage;
        // The columns are held from the first page of a question on, and the errors, which come later, have room of their own.
        if (fresh) widths.before(JSON.stringify(selection));
        if (state.rows.length) paintRows(state.rows, fresh && state.operation === 'refresh' && renderedPage !== null);
        else if (fresh) {
          empty(state.pageNumber > 1 ? 'No packages remain on this page. Use Previous or First page.'
            : selection.run === 'none' ? 'Every package found in this scope has a run in the selected period.'
            : 'No packages match these filters.');
        }
        if (fresh) widths.after(state.rows.length > 0);
      } else {
        empty(listFailed ? errorLabel(state.error) : loading ? 'Loading packages…' : 'No data loaded.', listFailed);
        widths.after(false);
      }
      renderedPage = page;
      paintCards(state);
      paintStatus(state, { listFailed, loading, unreadable });
      if (focused === retry && retry.hidden) controls.refresh.focus({ preventScroll: true });
      // A number that is zero now has no link any more: the focus goes to the package of the same row.
      const row = rowFocus && focused.isConnected ? rows.get(focused.closest('tr')?.dataset.packageKey) : null;
      const holder = row && !takesFocus(focused) ? row.history : row && focused;
      if (rowFocus && (holder !== focused || document.activeElement !== focused)) {
        (holder ?? beside() ?? scroll).focus({ preventScroll: true });
      }
      if (state.operation === 'refresh') Object.assign(scroll, { scrollLeft: place.left, scrollTop: place.top });
      // A package that failed meanwhile moves up: a focus that was on view stays so.
      if (seen && holder && !onView(holder, scroll)) holder.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      viewport.update(page, { busy: loading, reveal: !state.stale && !listFailed });
    } }));

  function paintStatus(state, { listFailed, loading, unreadable }) {
    const { page } = state, message = errorLabel(state.error), failed = state.error ? `${state.errorPart} unavailable` : '';
    const older = state.stale ? `Previous ${state.rows.length ? 'rows' : 'page'} and counts shown.` : '';
    const observed = page ? `Observed ${display.timestamp(page.meta.generated_at)}` : '';
    const pageText = page ? `Page ${display.count(state.pageNumber)} · ${display.quantity(state.rows.length, 'package')}` : '';
    status.title = [observed, message, older].filter(Boolean).join(' · ');
    // As in the executions: above rows a failure is named briefly, without a page the table states it, and with an empty page
    // the status does, in full.
    const inFull = message !== '' && page !== null && !state.rows.length;
    const line = message ? [`${warningSign} ${failed}.`, inFull && message, older, pageText].filter(Boolean).join(' ')
      : loading && !state.stale ? 'Loading packages…' : pageText;
    statusText(status, page ? line : '', page ? '' : line);
    if (message && page) status.dataset.whole = ''; else delete status.dataset.whole;
    if (inFull) status.dataset.error = ''; else delete status.dataset.error;
    controls.draw(presses, { selected: selection !== null, busy: state.busy, refreshing: state.refreshing, poll: state.poll,
      shown: page !== null, loading: 'Loading packages', failed: listFailed ? failed : '', retryable: !unreadable,
      details: [observed, failed, message, older],
      times: page ? ` Window: ${display.timestamp(page.meta.from)} → ${display.timestamp(page.meta.to)} (end exclusive).` : '' });
  }

  // What the shared controls ask of this view.
  const presses = { refresh: () => owner.refresh(), togglePolling: () => owner.togglePolling(), setPaused: value => owner.setPaused(value),
    setVisible: value => owner.setVisible(value) };
  const move = (control, action) => () => {
    if (!control.disabled && control.getAttribute('aria-disabled') !== 'true') viewport.pageChange();
    void action();
  };
  for (const [node, handler] of [[previous, move(previous, owner.previous)], [next, move(next, owner.next)],
    [latest, move(latest, owner.latest)], [retry, () => { if (retry.getAttribute('aria-disabled') !== 'true') void owner.retry(); }]]) {
    node.addEventListener('click', handler);
    own(() => node.removeEventListener('click', handler));
  }
  return {
    apply(value, options) {
      if (options?.reveal || !options?.restore && value && selection && value.limit !== selection.limit) viewport.pageChange();
      else viewport.cancelPageChange();
      return owner.apply(value, options);
    },
    resume() { controls.use(presses); },
    suspend: owner.suspend, request: owner.request, streamChanged: owner.streamChanged,
    effectiveWindow: owner.effectiveWindow, serverTime: owner.serverTime,
    dispose() {
      disposeParts();
      reserveSpace(false);
      rows.clear();
      body.replaceChildren();
    },
  };
}
