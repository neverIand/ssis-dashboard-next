import { formatCode, inProgress, overrun } from './display.js';
import { executionHref } from './detail-navigation.js';
import { mountHistoryChart } from './render-history-chart.js';
import { allHistoryStatuses, historySorts } from './history.js';
import { historyExecutionHref } from './history-navigation.js';
import { mountSectionTable } from './section-table.js';
import { requireNodes } from './mount-parts.js';
import { positionPopover } from './ui.js';
import { showReset } from './filter-picker.js';

// The History tab's view is the execution and the package scope its read uses, not values a refresh changes.
export const historyWidthView = execution => execution
  && ['execution_id', 'folder_name', 'project_name', 'package_name'].map(key => execution[key]);

export function mountHistory(root, { metadata, actions, navigation, executionId, showIdentity = false,
  notLoaded = 'No history loaded.', rememberChart = false }) {
  // A Custom draft dismissed by a primary press on a sort header goes out with that header's order, as one request.
  // Only the header's order takes it; it lives until that press ends and never outlasts a change of query. One dismissed
  // during a read waits here for the end of that read.
  let pendingStatus = null;
  const ordered = { ...actions, order(changes) {
    // Another order (Rows) leaves the draft to be dropped when its query arrives.
    if (pendingStatus === null || changes.sort === undefined || changes.status !== undefined) return actions.order(changes);
    const status = pendingStatus;
    pendingStatus = null;
    actions.order({ status, ...changes });
  } };
  return mountSectionTable(root, { metadata, actions: ordered }, {
    resource: 'history',
    columns: 7,
    holdWidths: historyWidthView,
    identity: 'execution_id',
    focusMode: 'moved',
    controlNames: [
      'toggle',
      'retry',
      'previous',
      'next',
      'latest',
      'limit',
      'apply',
      'custom',
      'reset',
      'scroll'
    ],
    sorts: historySorts
  }, view => {
    const { document, get, controls, rows, panel, notice, display, element, text, listen } = view;
    const { apply, custom, reset } = controls;
    const form = get('filters'), presets = new Map(), choices = new Map(), statusOptions = get('status-options');
    requireNodes('History filter', form, statusOptions, get('choices'), get('presets'));
    const openExecution = id => {
      const href = rows.get(id)?.link.getAttribute('href');
      if (href) document.defaultView.location.assign(href);
    };
    const chart = view.own(mountHistoryChart(root, { metadata, remember: rememberChart, openExecution }));
    let appliedStatus = null, commitOnClose = true, presetPointer = false, headerPointer = false;
    let headerHolds = false;   // the draft, until the press on a header ends
    // A preset press on an open popover dismisses it before the click: the draft is kept for that one press
    // (presetPress). Its click applies the preset, or, refused during a read, reopens the popover with the draft
    // (reopening lets it open during the read). A press that ends without its click, a new press, Escape or a change of
    // query, scope or visibility (filters() below) gives the boxes back the applied statuses.
    let presetPress = null, reopening = false;
    const dropPresetPress = () => {
      const press = presetPress;
      presetPress = null; presetPointer = false;
      if (press?.kept) restoreChoices();
    };
    let shownQuery = null, shownScope = null, shownNames = null, unscoped = false;
    const sortHeader = target => historySorts.some(item => get(`header-${item.key}`)?.contains(target));
    const commitPending = () => {
      const status = pendingStatus;
      if (status === null || (view.busy && !panel.hidden && !unscoped)) return;
      pendingStatus = null;
      if (panel.hidden || unscoped) restoreChoices();
      else actions.order({ status });
    };
    const statusesOpen = () => statusOptions.matches(':popover-open');
    for (const [key, label, status] of [
      ['all', 'All', allHistoryStatuses(metadata)],
      ['succeeded', 'Succeeded', '7'],
      // Failed includes status 6 (ended unexpectedly) when the server lists it.
      ['failed', 'Failed', ['4', '6'].filter(code => metadata.execution_statuses.some(item => String(item.code) === code)).join(',')],
      ['running', 'Running', '2']
    ]) {
      if (!status || status.split(',').some((code) => !metadata.execution_statuses.some((item) => String(item.code) === code))) continue;
      const button = element('button', label);
      button.type = 'button';
      button.dataset.historyPreset = key;
      get('presets').append(button);
      presets.set(key, { button, status });
      controls[`preset-${key}`] = button;
    }
    // Reset is one more preset, for all statuses.
    const presetButtons = [...presets.values(), { button: reset, status: allHistoryStatuses(metadata) }];
    for (const item of metadata.execution_statuses) {
      const label = element('label', undefined, 'check-label'), input = element('input');
      input.type = 'checkbox';
      input.value = String(item.code);
      input.autofocus = choices.size === 0;
      label.append(input, element('span', formatCode(item)));
      get('choices').append(label);
      choices.set(input.value, input);
      controls[`status-${input.value}`] = input;
    }
    function time(node, value, created = null, exactTitle = true) {
      const key = `${value ?? ''}/${created ?? ''}`;
      if (node.getAttribute('data-time') === key) return;
      node.setAttribute('data-time', key);
      if (value === null) node.textContent = '—';
      else {
        const full = display.timestamp(value), sameDay = created !== null && full.slice(0, 10) === display.timestamp(created).slice(0, 10);
        const stamp = element('time', sameDay ? full.slice(11) : full);
        stamp.setAttribute('datetime', value);
        if (exactTitle) stamp.title = value;
        node.replaceChildren(stamp);
      }
    }
    function paintRow(item, row) {
      const id = item.execution_id;
      if (!row) {
        const node = element('tr');
        node.dataset.historyId = id;
        const cells = Array.from({ length: 7 }, () => element('td'));
        const link = element('a', id), badge = element('span', undefined, 'status-badge');
        link.href = navigation.historySelection ? historyExecutionHref(id, navigation.historySelection, navigation)
          : executionHref(id, navigation.selection, navigation);
        node.dataset.current = String(id === executionId);
        if (id === executionId) link.setAttribute('aria-current', 'page');
        cells[0].append(link);
        if (id === executionId) cells[0].append(element('span', ' · current', 'current-execution'));
        if (showIdentity) {
          const identity = element('span', `${item.folder_name} / ${item.project_name} / ${item.package_name}`, 'history-identity');
          identity.title = identity.textContent;
          cells[0].append(identity);
        }
        const times = {};
        for (const key of ['created_at', 'started_at', 'ended_at']) {
          times[key] = cells[{ created_at: 1, started_at: 2, ended_at: 3 }[key]];
        }
        const duration = element('span'), elapsed = element('span');
        cells[4].append(duration, elapsed);
        const estimate = element('span'), end = element('span'), samples = element('span');
        const deviation = element('span', undefined, 'deviation');
        cells[5].append(estimate, end, samples, deviation);
        cells[6].append(badge);
        node.append(...cells);
        row = { node, link, badge, times, duration, elapsed, estimate, end, samples, deviation };
        rows.set(id, row);
      }
      text(row.badge, formatCode(item.status));
      row.node.dataset.status = row.badge.dataset.status = String(item.status.code);
      if (overrun(item)) row.node.dataset.overrun = ''; else delete row.node.dataset.overrun;
      for (const key of ['created_at', 'started_at', 'ended_at']) time(row.times[key], item[key],
        key === 'created_at' ? null : item.created_at);
      // A run in progress shows its elapsed time, named as such.
      // No-break spaces keep each part whole, so a narrow column breaks only between them.
      const active = inProgress(item), whole = part => part.replaceAll(' ', '\u00a0');
      text(row.duration, whole(display.duration(active ? item.elapsed_seconds : item.duration_seconds)));
      row.elapsed.hidden = item.ended_at !== null || item.elapsed_seconds === null;
      text(row.elapsed, row.elapsed.hidden ? '' : active ? ' elapsed' : ` · ${whole(`elapsed ${display.duration(item.elapsed_seconds)}`)}`);
      // Rows in progress need the expected end; the others need how far the actual run was from the estimate.
      const change = !active && item.estimate !== null && item.duration_seconds !== null && item.estimate.duration_seconds > 0
        ? (item.duration_seconds - item.estimate.duration_seconds) / item.estimate.duration_seconds * 100 : null;
      text(row.estimate, item.estimate === null ? 'Unavailable'
        : `${whole(display.duration(item.estimate.duration_seconds))}${active ? ' · ends\u00a0' : ''}`);
      row.samples.hidden = item.estimate === null;
      row.end.hidden = item.estimate === null || !active;
      if (!active) { row.end.replaceChildren(); row.end.removeAttribute('data-time'); }
      else time(row.end, item.estimate?.ended_at ?? null, item.created_at, false);
      text(row.samples, item.estimate === null ? '' : ` · ${whole(`avg of ${display.count(item.estimate.sample_count)}`)}`);
      const rounded = change === null ? null : Math.round(change);
      text(row.deviation, rounded === null ? '' : ` · ${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded)}%`);
      row.deviation.hidden = rounded === null;
      // Only a much slower run is flagged; a short failed run is not "better", so nothing is coloured for faster runs.
      row.deviation.dataset.level = rounded !== null && rounded >= 50 ? 'warning' : 'quiet';
      const estimateCell = row.estimate.parentElement;
      const estimatedEnd = item.estimate && display.timestamp(item.estimate.ended_at);
      if (estimatedEnd && (!active || row.end.textContent !== estimatedEnd)) {
        estimateCell.setAttribute('title', `Estimated end ${estimatedEnd}`);
      } else estimateCell.removeAttribute('title');
      return row;
    }
    const restoreChoices = () => {
      for (const [code, input] of choices) input.checked = appliedStatus?.split(',').includes(code) ?? false;
    };
    function closeStatuses({ commit = true, focus = false } = {}) {
      if (!statusesOpen()) return;
      commitOnClose = commit;
      statusOptions.hidePopover();
      if (focus) custom.focus({ preventScroll: true });
    }
    function positionStatuses() {
      if (statusesOpen()) positionPopover(statusOptions, custom);
    }
    const refusal = 'Choose at least one history status.';
    listen(statusOptions, 'beforetoggle', event => {
      if (event.newState === 'open') {
        if ((view.busy && !reopening) || panel.hidden || unscoped) { event.preventDefault(); return; }
        presetPointer = false;
        return;
      }
      const commit = commitOnClose && !presetPointer, deferred = headerPointer;
      if (presetPointer && presetPress && commitOnClose && !panel.hidden) {
        commitOnClose = true; presetPointer = headerPointer = false; presetPress.kept = true;
        return;
      }
      commitOnClose = true; presetPointer = headerPointer = false;
      const status = [...choices].filter(([, input]) => input.checked).map(([code]) => code).join(',');
      if (!commit || panel.hidden || unscoped) restoreChoices();
      else if (!status) {
        restoreChoices();
        notice.textContent = refusal;
      } else {
        // A valid choice, sent or unchanged, ends a refusal's note.
        if (notice.textContent === refusal) notice.textContent = '';
        if (status === appliedStatus) return;
        headerHolds = deferred;
        if (deferred || view.busy) pendingStatus = status;
        else actions.order({ status });
      }
    });
    listen(statusOptions, 'toggle', positionStatuses);
    listen(document, 'pointerdown', (event) => {
      // A draft is held for one press: one left from a press that ended without a click goes out alone first, unless this
      // press is on a preset or Reset, whose click drops it.
      const preset = presetButtons.find(({ button }) => button.contains(event.target));
      if (!preset) commitPending();
      dropPresetPress();
      presetPress = preset && statusesOpen() ? { button: preset.button, kept: false } : null;
      presetPointer = presetPress !== null;
      headerPointer = (event.button ?? 0) === 0 && statusesOpen() && sortHeader(event.target);
    });
    // The press ends here: the header's own click handler ran first and took the draft; any other click (a press
    // dragged off the header, or an order the busy table refused) sends it alone, and keyboard focus closes the
    // popover again.
    const pressEnded = () => {
      headerPointer = headerHolds = false;
      dropPresetPress();   // the preset's own click handler ran first and took its press; this one never clicked
      commitPending();
    };
    for (const type of ['pointercancel', 'click', 'auxclick']) listen(document, type, pressEnded);
    // Escape discards the draft wherever the focus is while the popover is open (focus may move back to Custom and
    // leave it open); the browser's own close request would otherwise close it as a light dismiss, which sends.
    listen(document, 'keydown', (event) => {
      if (event.key === 'Escape' && (statusesOpen() || pendingStatus !== null)) {
        headerPointer = false; dropPresetPress();
        if (statusesOpen()) { event.preventDefault(); closeStatuses({ commit: false, focus: true }); }
        // A draft held for a header press is dropped, and the focus goes back to Custom as for an open popover.
        if (pendingStatus !== null) { pendingStatus = null; restoreChoices(); custom.focus({ preventScroll: true }); }
        return;
      }
      pressEnded();
    });
    listen(document, 'focusin', (event) => {
      if (!presetPointer && !headerPointer && !statusOptions.contains(event.target) && !custom.contains(event.target)) {
        closeStatuses();
      }
    });
    listen(document.defaultView, 'resize', positionStatuses);
    listen(document, 'scroll', positionStatuses);
    for (const { button, status } of presetButtons) listen(button, 'click', () => {
      const press = presetPress?.button === button ? presetPress : null;
      if (press) presetPress = null;
      if (view.busy || panel.hidden || unscoped) {
        if (press?.kept && !panel.hidden && !unscoped) {
          reopening = true;
          try { statusOptions.showPopover({ source: custom }); } finally { reopening = false; }
        } else if (press?.kept) restoreChoices();
        return;
      }
      pendingStatus = null;
      closeStatuses({ commit: false });
      button.focus({ preventScroll: true });
      for (const [code, input] of choices) input.checked = status.split(',').includes(code);
      notice.textContent = '';
      if (status !== appliedStatus) actions.order({ status });
    });
    // Custom pressed during a read leaves the open popover and its draft as they are (Custom waits, as Apply does).
    listen(custom, 'click', (event) => { if (view.busy && statusesOpen()) event.preventDefault(); });
    listen(form, 'submit', (event) => {
      event.preventDefault();
      // Apply is marked busy during a read: the popover stays open with its draft until the read ends.
      if (!view.busy && !panel.hidden) closeStatuses({ focus: true });
    });
    return {
      paintRow,
      loading: 'Loading package history…',
      notLoaded,
      previousPage: 'Previous history page shown.',
      disabled: [
        apply,
        custom,
        ...choices.values(),
        ...presetButtons.map((item) => item.button)
      ],
      busyControls: [
        apply,
        custom,
        ...presetButtons.map((item) => item.button)
      ],
      emptyMessage: (page, number) => number > 1 ? 'No executions remain on this page. Use Previous or First page.'
        : 'No executions match this package and status scope.',
      hide: () => closeStatuses({ commit: false }),
      filters(state, scope) {
        // A header press under way, or the draft it holds, belongs to the query and package scope on view when it began:
        // another one, none, or a hidden panel ends it and drops the draft.
        if ((pendingStatus !== null || headerPointer || presetPress !== null)
            && (panel.hidden || state.unscoped || state.query !== shownQuery || scope !== shownScope)) {
          pendingStatus = null; headerPointer = false; presetPress = null; presetPointer = false; restoreChoices();
        }
        // An open Custom keeps its draft through a refresh or a new order, but not when Back brings another package.
        const { match, folder, project, package: name } = state.query, named = JSON.stringify([scope, match, folder, project, name]);
        if (named !== shownNames && shownNames !== null) closeStatuses({ commit: false });
        shownNames = named;
        // Without a scope no draft can apply: the boxes show the applied statuses.
        if (state.unscoped) { closeStatuses({ commit: false }); restoreChoices(); }
        shownQuery = state.query; shownScope = scope; unscoped = state.unscoped === true;
        if (appliedStatus !== state.query.status) {
          const chosen = state.query.status.split(',');
          for (const [code, input] of choices) input.checked = chosen.includes(code);
          appliedStatus = state.query.status;
        }
        for (const { button, status } of presets.values()) button.setAttribute('aria-pressed', String(status === state.query.status));
        const other = !presetButtons.some((item) => item.status === state.query.status);
        custom.setAttribute('aria-pressed', String(other));
        showReset(reset, custom, other && !unscoped);
        custom.title = state.query.status.split(',').map(code => formatCode(
          metadata.execution_statuses.find(item => String(item.code) === code) ?? { code: Number(code), name: 'unknown' }
        )).join(', ');
      },
      beforePaint: (page, _state, busy) => chart.render({ page, busy, visible: !panel.hidden }),
      pageInfo: (page, state) => {
        const identities = new Set(page.data.map(item => JSON.stringify([item.folder_name, item.project_name, item.package_name]))).size;
        return `Page ${display.count(state.pageNumber)} · ${display.count(page.data.length)} executions`
          + (identities > 1 ? ` · ${display.count(identities)} packages` : '');
      },
      afterStatus() {
        positionStatuses();
        // The loader takes an order once it has published the read that ends here.
        if (pendingStatus !== null && !view.busy && !headerHolds) queueMicrotask(commitPending);
      },
      beforeDispose: () => { pendingStatus = null; closeStatuses({ commit: false }); },
      clear() {
        pendingStatus = null;
        closeStatuses({ commit: false });
        get('choices').replaceChildren();
        get('presets').replaceChildren();
      }
    };
  });
}
