import { createDisplay, errorLabel, inProgress, observationTitle, overrun, refreshStatus, warningSign } from './display.js';
import { transient } from './api.js';
import { createDetailLoader, detailFields } from './detail.js';
import { readOverviewReturn, readDetailFragment, detailFragment, detailTabs } from './detail-navigation.js';
import { mountDetailTabs } from './detail-tabs.js';
import { mountObservationTable } from './render-observations.js';
import { mountTreeTab } from './tree-tab.js';
import { mountEvents } from './render-events.js';
import { eventMessage } from './events.js';
import { mountParameters, mountOverrides } from './render-values.js';
import { mountHistory } from './render-history.js';
import { clippedText } from './observation-page.js';
import { defaultSelection, selectionSearch } from './selection.js';
import { dotStatus, inlineStatus, modified, pollingButton } from './ui.js';
import { readHistoryReturn } from './history-navigation.js';
import { readRefreshPause, saveRefreshPause } from './refresh-pause.js';
import { mountParts, requireNodes } from './mount-parts.js';
import { mountPagePlace } from './page-place.js';

// Each table, the tabs and the loader are parts of the screen: a part whose markup is missing throws after
// disposing what was mounted before it.
export function mountDetail(root, { api, metadata, executionId, appBase, monotonicNow, stream = null }) {
  return mountParts((own, disposeParts) => {
    const document = root.ownerDocument;
    const window = document.defaultView;
    const display = createDisplay({ timeZone: metadata.display_timezone });
    const content = root.querySelector('[data-execution-detail]');
    const elapsed = root.querySelector('[data-active-elapsed]'), estimate = root.querySelector('[data-active-estimate]');
    const refresh = root.querySelector('[data-detail-refresh]');
    const toggle = root.querySelector('[data-detail-poll-toggle]');
    const pollStatus = root.querySelector('[data-detail-poll-status]');
    const unavailable = root.querySelector('[data-detail-unavailable]');
    const main = document.getElementById('main-content');
    const returnLink = root.querySelector('[data-overview-link]');
    const returnNotice = root.querySelector('[data-overview-return-notice]');
    const destination = readOverviewReturn(window.location.search,
      { appBase, origin: window.location.origin, metadata });
    returnLink.href = destination.href;
    returnNotice.textContent = destination.notice;
    returnNotice.hidden = !destination.notice;
    const historyReturn = readHistoryReturn(window.location.search, { appBase, origin: window.location.origin, metadata });
    const historyLink = root.querySelector('[data-history-return]');
    if (historyLink) {
      historyLink.hidden = historyReturn === null;
      if (historyReturn) historyLink.href = historyReturn.href;
    }
    const fields = [...root.querySelectorAll('[data-detail-field]')];
    const title = fields.find(field => field.dataset.detailField === 'package');
    const badge = fields.find(field => field.dataset.detailField === 'status');
    const titleId = root.querySelector('[data-detail-id]');
    const endedNote = root.querySelector('[data-ended-unexpectedly]');
    const position = () => ({ x: window.scrollX, y: window.scrollY });
    const restorePosition = value => {
      if (window.scrollX !== value.x || window.scrollY !== value.y) window.scrollTo(value.x, value.y);
    };
    // Where the page was when each tab was left: a short one in between takes it to the top. Back in a tab, that place is held
    // until its read is over, as the page is short until then.
    const places = new Map(), page = own(mountPagePlace(window));
    let shownTab = null;
    let autoPaused = readRefreshPause(window);
    let rendered = null;
    const tabView = own(mountDetailTabs(root, { metadata, select: target => { void loader.selectTab(target); },
      revealed: () => page.hold(null) }));
    const breadcrumb = Object.fromEntries(['folder', 'project'].map(key =>
      [key, root.querySelector(`[data-detail-breadcrumb="${key}"]`)]));
    const countLinks = [...root.querySelectorAll('[data-event-count-link]')];
    const countLabels = Object.fromEntries(['errors', 'warnings'].map(key =>
      [key, root.querySelector(`[data-event-count-label="${key}"]`)]));
    // Without the events capability, counts open the legacy event lists by an explicit click only.
    const legacyBase = root.querySelector('[data-legacy-detail-link]')?.getAttribute('href') ?? null;
    const legacyErrors = root.querySelector('[data-legacy-errors]');
    const firstError = root.querySelector('[data-first-error]');
    const firstErrorLink = root.querySelector('[data-first-error-link]');
    const firstErrorMessage = root.querySelector('[data-first-error-message]');
    // Keep only the header's label and excerpt; pages are remembered weakly so an inactive Events page can be freed.
    let earliestError = null, inspected = new WeakSet();
    const followErrors = event => {
      if ((event.button ?? 0) !== 0 || modified(event)) return;
      event.preventDefault();
      tabView.follow({ tab: 'events', kind: 'errors' }, { focus: true });
    };
    firstErrorLink?.addEventListener('click', followErrors);
    own(() => firstErrorLink?.removeEventListener('click', followErrors));
    const countActions = countLinks.map(link => {
      const kind = link.dataset.eventCountLink;
      const click = event => {
        if (!metadata.capabilities.events) return;
        if ((event.button ?? 0) !== 0 || modified(event)) return;
        event.preventDefault();
        if (link.getAttribute('href') !== null) tabView.follow({ tab: 'events', kind }, { focus: true });
      };
      link.addEventListener('click', click);
      return [link, click];
    });
    own(() => { for (const [link, click] of countActions) link.removeEventListener('click', click); });
    const actionsFor = key => ({
      toggle: () => { void loader.selectTab({ tab: key }); },
      retry: () => { void loader.section(key).retry(); },
      order: query => { void loader.section(key).order(query); },
      previous: () => { void loader.section(key).previous(); },
      next: () => { void loader.section(key).next(); },
      latest: () => { void loader.section(key).latest(); },
    });
    // The History return link, legacy links, tab notes and the earliest-error summary are optional.
    requireNodes('execution detail', content, elapsed, estimate, refresh, toggle, pollStatus, unavailable, main, returnLink,
      returnNotice, title, badge, titleId, endedNote, ...Object.values(breadcrumb), ...Object.values(countLabels),
      ...(firstError ? [firstErrorLink, firstErrorMessage] : []));
    // The events of one step, from its row in Executables or its details in the Tree tab.
    const events = target => tabView.follow({ tab: 'events', ...target }, { focus: true });
    const executableView = own(mountObservationTable(root, { metadata, actions: { ...actionsFor('executables'), events,
      filter: changes => { void loader.section('executables').applyFilter(changes); } } }));
    const treeView = own(mountTreeTab(root, { metadata, place: page, actions: { ...actionsFor('tree'), events } }));
    const childView = own(mountObservationTable(root, { metadata, resource: 'children',
      actions: actionsFor('children') }));
    const eventView = own(mountEvents(root, { metadata,
      actions: { ...actionsFor('events'), apply: query => { void loader.section('events').applyEvents(query); } } }));
    const parameterView = own(mountParameters(root, { metadata,
      actions: { ...actionsFor('parameters'), filter: changes => { void loader.section('parameters').applyFilter(changes); } } }));
    const overrideView = own(mountOverrides(root, { metadata, actions: actionsFor('overrides') }));
    const historyView = own(mountHistory(root, { metadata, executionId,
      navigation: { appBase, origin: window.location.origin, metadata, selection: destination.selection ?? defaultSelection(metadata) },
      actions: actionsFor('history') }));
    const clear = () => {
      content.hidden = true;
      elapsed.hidden = true; estimate.hidden = true;
      for (const node of Object.values(breadcrumb)) {
        node.textContent = ''; node.removeAttribute('href'); node.parentElement.hidden = true;
      }
      for (const [key, label] of Object.entries(countLabels)) label.textContent = key;
      for (const field of fields) {
        field.textContent = '—';
        field.removeAttribute('datetime');
        field.removeAttribute('title');
        delete field.dataset.status;
        delete field.dataset.level;
      }
      // No placeholder dashes in the title: name the execution until its package is known.
      title.textContent = `Execution ${executionId}`;
      // Denied, missing or disposed data must not linger in the browser tab either.
      document.title = `Execution ${executionId} · SSIS Dashboard`;
      badge.textContent = '';
      badge.hidden = titleId.hidden = endedNote.hidden = true;
      hideEarliestError();
      if (legacyErrors) { legacyErrors.hidden = true; legacyErrors.removeAttribute('href'); }
    };
    // Hidden is not enough after denial or clearing: remove the text and link as well.
    function hideEarliestError() {
      earliestError = null; inspected = new WeakSet();
      clearEarliestError();
    }
    function clearEarliestError() {
      if (!firstError) return;
      firstError.hidden = true;
      firstErrorLink.textContent = firstErrorMessage.textContent = '';
      firstErrorLink.removeAttribute('href');
    }
    // Only a successfully read, unsearched, time-ascending first Errors page of the whole execution names the earliest recorded error,
    // and only when it covers every matching error: unpageable matches may be earlier, so the summary stays hidden.
    // A list of errors of any scope that reports such matches takes the line away until a page like that names it again.
    // A page is judged once, when it arrives, so a stale page under a reset page number never qualifies.
    function showEarliestError(events, counts) {
      const query = events.query, page = events.page;
      const denied = events.phase === 'error' && page === null && events.error !== null && !transient(events.error);
      if (!counts?.errors || denied) { hideEarliestError(); return; }
      if (page && !inspected.has(page) && events.phase === 'ready' && events.error === null) {
        inspected.add(page);
        if (query.kind === 'errors' && page.meta.has_unidentified_events) earliestError = null;
        if (query.kind === 'errors' && query.q === null && query.path === null && query.sort === 'message_time' && query.direction === 'asc'
            && events.pageNumber === 1) {
          const row = page.meta.has_unidentified_events ? null : page.data[0] ?? null, shown = row && eventMessage(row);
          // Array.from copies the clipped text, so the excerpt does not keep the full message string alive.
          earliestError = row && {
            label: [row.source_name, row.subcomponent_name].filter(Boolean).join(' › ') || row.event_name || 'Error',
            excerpt: shown ? Array.from(`— ${clippedText(shown, 200) ?? shown}`).join('') : '' };
        }
      }
      if (!firstError) return;
      if (earliestError === null) { clearEarliestError(); return; }
      firstError.hidden = false;
      firstErrorLink.textContent = earliestError.label;
      firstErrorLink.href = detailFragment({ tab: 'events', kind: 'errors' }, metadata);
      firstErrorMessage.textContent = earliestError.excerpt;
    }
    const loader = own(createDetailLoader({ api, metadata, executionId, monotonicNow, stream, autoRefresh: !autoPaused,
      initialTab: readDetailFragment(window.location.hash, metadata) ?? {},
      visible: document.visibilityState !== 'hidden', publish(state) {
      const currentPosition = rendered !== null ? position() : null;
      let place = currentPosition && page.held();
      // Only the Tree tab has views of different lengths, so only there a place outlives the one that was too short.
      const leaving = currentPosition && ((shownTab === 'tree' ? page.wanted() : place) ?? currentPosition);
      const focused = document.activeElement;
      const protectedFocus = content.contains(focused) || Object.values(breadcrumb).includes(focused);
      content.setAttribute('aria-busy', String(state.busy));
      refresh.disabled = false;
      toggle.disabled = state.terminal;
      toggle.hidden = state.terminal;
      if (state.terminal && focused === toggle) refresh.focus({ preventScroll: true });
      refresh.setAttribute('aria-disabled', String(state.busy));
      refresh.setAttribute('data-refreshing', String(state.busy && state.refreshing === true));
      autoPaused = state.poll.paused;
      pollingButton(toggle, autoPaused, state.terminal);
      const generatedAt = state.response?.meta.generated_at;
      const observed = observationTitle(display, generatedAt);
      const error = errorLabel(state.error, ' · ');
      // Open sections whose own read failed; those a failed execution read left unread hold its error without failedIn.
      const failures = detailTabs.filter(([key]) => state[key]?.open).flatMap(([key, label]) => [
        { label, error: state[key].error, failedIn: state[key].failedIn },
        { label: 'Package starts', error: state.busy ? null : state[key].callsError, failedIn: state[key].callsFailedIn },
      ]).filter(failure => failure.error && failure.failedIn);
      const sectionErrors = failures.map(({ label, error: failure }) => `${label} unavailable · ${errorLabel(failure, ' · ')}`);
      const details = [observed, error, ...sectionErrors, state.stale ? 'Previous data shown.' : ''];
      // An ended execution has no retry to show, so a full read that failed (the execution, or an open section in it)
      // says Refresh failed; a section action that failed on its own keeps Ended and names the section in the title.
      const refreshState = (state.phase === 'error' || failures.some(failure => failure.failedIn === 'full'))
        && state.terminal
        ? { word: 'Refresh failed', tone: 'stopped', detail: 'Execution ended' }
        : refreshStatus(state.poll, state.terminal);
      if (state.response) dotStatus(pollStatus, refreshState, [...details, refreshState.detail]);
      else if (state.phase === 'error') inlineStatus(pollStatus, `${warningSign} Execution unavailable`,
        [...details, refreshState.detail].filter(Boolean).join(' · '), ` · ${state.error.message}`);
      else inlineStatus(pollStatus, 'Loading execution…', details.filter(Boolean).join(' · '));
      unavailable.hidden = Boolean(state.response) || state.phase !== 'error';
      unavailable.textContent = unavailable.hidden ? '' : errorLabel(state.error);
      if (!state.response) clear();
      else if (state.response !== rendered) {
        const values = detailFields(state.response, display);
        const data = state.response.data;
        if (data.environment.folder_name !== null) values.environment = `${data.environment.folder_name} / ${values.environment}`;
        const selection = destination.selection ?? defaultSelection(metadata);
        breadcrumb.folder.textContent = data.folder_name;
        breadcrumb.project.textContent = data.project_name;
        breadcrumb.folder.href = appBase + selectionSearch({ ...selection, folder: data.folder_name, project: null }, metadata);
        breadcrumb.project.href = appBase
          + selectionSearch({ ...selection, folder: data.folder_name, project: data.project_name }, metadata);
        for (const field of fields) {
          const key = field.dataset.detailField;
          if (field.textContent !== values[key]) field.textContent = values[key];
          const time = { created: data.created_at, started: data.started_at, ended: data.ended_at }[key];
          if (time) { field.setAttribute('datetime', time); field.setAttribute('title', time); }
          else { field.removeAttribute('datetime'); field.removeAttribute('title'); }
          if (key === 'estimate') field.title = data.estimate === null ? '' : `Mean of ${display.quantity(
            data.estimate.sample_count, 'earlier successful run')} · expected end ${data.estimate.ended_at}`;
          if (key === 'elapsed') { if (overrun(data)) field.dataset.level = 'warning'; else delete field.dataset.level; }
          if (key === 'status') field.dataset.status = data.status.name === 'unknown' ? 'unknown' : String(data.status.code);
          if (key in data.event_counts) field.dataset.level =
            data.event_counts[key] === 0 ? 'quiet' : key === 'errors' ? 'error' : key === 'all' ? 'normal' : 'warning';
        }
        for (const [key, label] of Object.entries(countLabels)) {
          label.textContent = data.event_counts[key] === 1 ? key.slice(0, -1) : key;
        }
        for (const node of Object.values(breadcrumb)) node.parentElement.hidden = false;
        badge.hidden = titleId.hidden = false;
        // Tabs name the package, run and status, and follow status changes on refresh.
        document.title = `${data.package_name} #${executionId} · ${values.status} · SSIS Dashboard`;
        // The running time, typical duration and expected end of a run in progress; never a completion percentage.
        // Any other run without a recorded end shows Ended and Duration as missing.
        elapsed.hidden = !inProgress(data);
        estimate.hidden = elapsed.hidden || data.estimate === null;
        if (elapsed.hidden) delete content.dataset.running; else content.dataset.running = '';
        content.hidden = false;
      }
      rendered = state.response;
      // SSISDB status 6 records no outcome of its own: say why the run may have no error messages.
      endedNote.hidden = state.response?.data.status.name !== 'halted';
      executableView.setEntryPackage(state.response?.data.package_name);
      executableView.setExecutionRunning(state.response?.data.status.code === 2 && !state.terminal);
      executableView.render(state.executables, state.busy, state.response !== null, state.response?.data.started_at);
      treeView.render(state.tree, state.busy, state.response?.data ?? null);
      childView.render(state.children, state.busy, state.response !== null, state.response?.data.started_at);
      eventView.render(state.events, state.busy, state.response !== null, state.response?.data.started_at);
      parameterView.render(state.parameters, state.busy, state.response !== null);
      overrideView.render(state.overrides, state.busy, state.response !== null);
      historyView.render(state.history, state.busy, state.response !== null, state.response?.data);
      const legacy = !metadata.capabilities.events && legacyBase !== null;
      for (const link of countLinks) {
        if (metadata.capabilities.events && state.response) link.href = detailFragment({ tab: 'events',
          kind: link.dataset.eventCountLink }, metadata);
        else if (legacy && state.response) link.href = `${legacyBase}/events/${link.dataset.eventCountLink}`;
        else link.removeAttribute('href');
        const kind = link.dataset.eventCountLink === 'all' ? 'events' : link.dataset.eventCountLink.replaceAll('-', ' ');
        const label = state.response?.data.event_counts[link.dataset.detailField] === 1 ? kind.slice(0, -1) : kind;
        link.setAttribute('aria-label', `${link.textContent} ${label} for this execution${legacy ? ', legacy view' : ''}`);
        link.title = legacy && state.response ? 'Opens the legacy event list' : '';
      }
      if (legacyErrors) {
        legacyErrors.hidden = !legacy || !state.response?.data.event_counts.errors;
        if (legacyErrors.hidden) legacyErrors.removeAttribute('href');
        else legacyErrors.href = `${legacyBase}/events/errors`;
      }
      if (metadata.capabilities.events && state.response) showEarliestError(state.events, state.response.data.event_counts);
      else hideEarliestError();
      if (focused === firstErrorLink && firstError.hidden && !content.hidden) {
        countLinks.find(link => link.dataset.eventCountLink === 'errors')?.focus({ preventScroll: true });
      }
      tabView.render(state);
      if (content.hidden && protectedFocus) main.focus({ preventScroll: true });
      if (currentPosition) restorePosition(currentPosition);
      const moved = shownTab !== state.activeTab;
      if (currentPosition && moved) {
        if (shownTab !== null) places.set(shownTab, leaving);
        place = places.get(state.activeTab) ?? null;
      }
      shownTab = state.activeTab;
      // A link or a key that leads to a tab decides for itself, and without the execution there is no place to go back to.
      const revealed = tabView.reveal(currentPosition ?? undefined);
      if (content.hidden) { page.hold(null); places.clear(); }
      else if (!revealed && (place || moved)) page.hold(place);
      // The package starts of the tree are read after its section is ready.
      if (!state.busy && state[shownTab]?.phase !== 'loading' && !treeView.loading()) page.release();
    } }));
    const load = () => { void loader.load(); };
    const togglePolling = () => {
      if (toggle.disabled) return;
      loader.togglePolling();
      saveRefreshPause(window, autoPaused);
    };
    const visibilityChanged = () => loader.setVisible(document.visibilityState !== 'hidden');
    refresh.addEventListener('click', load);
    toggle.addEventListener('click', togglePolling);
    document.addEventListener('visibilitychange', visibilityChanged);
    own(() => {
      refresh.removeEventListener('click', load);
      toggle.removeEventListener('click', togglePolling);
      document.removeEventListener('visibilitychange', visibilityChanged);
    });
    load();
    return { request: loader.request, streamChanged: loader.streamChanged, dispose() {
      // The listeners, the loader, every table (the last mounted first), the tabs and the header links.
      disposeParts();
      refresh.disabled = toggle.disabled = true;
      pollStatus.textContent = '';
      pollStatus.title = unavailable.textContent = '';
      unavailable.hidden = true;
      rendered = null;
      clear();
    } };
  });
}
