import { errorLabel, formatCode, plural } from './display.js';
import { createCatalogSearch } from './catalog-search.js';
import { executionHref, readDetailFragment } from './detail-navigation.js';
import { mountRangeEditor } from './range-editor.js';
import { readRefreshPause, refreshPauseState, saveRefreshPause } from './refresh-pause.js';
import { catalogName, changeSelection, createSelectionSession, packageNameUnits, parseSelection, SelectionError, selectionSearch,
  validateSelection, withPackageExtension } from './selection.js';
import { rangeLabel } from './time-range.js';
import { mountClearButton, positionPopover, statusText } from './ui.js';
import { mountParts, requireNodes } from './mount-parts.js';

// Enter that confirms an input-method candidate (isComposing, or keyCode 229) is not a submit.
const submitKey = event => event.key === 'Enter' && !event.isComposing && event.keyCode !== 229;

// The main nodes are checked before anything listens; a mount that still throws removes what it added.
export function mountFilters(root, options) {
  return mountParts(own => buildFilters(root, options, own));
}

function buildFilters(root, { metadata, api, appBase, onApplied = () => {}, effectiveWindow = () => null,
  serverTime = () => null,
  isRefreshPaused }, own) {
  const document = root.ownerDocument, window = document.defaultView;
  const form = root.querySelector('#overview-filters');
  requireNodes('filter form', form);
  const get = selector => form.querySelector(selector);
  const fieldset = get('fieldset'), notice = get('[data-filter-notice]');
  const reset = get('[data-reset-filters]');
  const recover = get('[data-recover-filters]'), status = get('#status');
  const order = { limit: root.querySelector('[data-order="limit"]') };
  const orderNotice = root.querySelector('[data-order-notice]');
  requireNodes('filter', fieldset, notice, reset, recover, status, order.limit, orderNotice,
    ...['folder', 'project', 'package', 'status', 'created'].flatMap(key => [get(`[data-filter-label="${key}"]`),
      get(`[data-open-filter="${key}"]`), get(`[data-filter-panel="${key}"]`)]),
    // Panel controls used only once a panel opens are checked now too, so a page never fails on first use.
    get('#package-name'), get('[data-package-status]'), get('[data-apply-package]'), get('[data-status-done]'),
    ...['folder', 'project', 'package'].map(key => get(`[data-clear-picker="${key}"]`)),
    ...['folder', 'project'].flatMap(key => [get(`#${key}-search`), ...['catalog-choices', 'catalog-status', 'catalog-more',
      'catalog-retry', 'exact-scope', 'all-scope'].map(name => get(`[data-${name}="${key}"]`))]));
  const headers = [...root.querySelectorAll('[data-sort]')];
  const session = createSelectionSession(metadata), removers = [];
  const pickers = new Map();
  const geometry = new window.ResizeObserver(position);
  own(() => geometry.disconnect());
  let opened = null, searchTimer = null;
  function listen(element, event, handler) {
    element.addEventListener(event, handler);
    const remove = () => element.removeEventListener(event, handler);
    removers.push(remove); own(remove);
  }
  function close({ focus = false, commitStatus = true, hide = true } = {}) {
    if (!opened) return;
    clearTimeout(searchTimer);
    const { panel, trigger, key } = opened;
    opened = null;
    if (hide) panel.hidePopover();
    pickers.get(key)?.cancel();
    if (key === 'created') range.cancel();
    if (key === 'status' && commitStatus) commit();
    if (focus) trigger.focus();
  }
  function position() {
    if (opened?.panel.matches(':popover-open')) positionPopover(opened.panel, opened.trigger);
  }
  function label(key, value) {
    get(`[data-filter-label="${key}"]`).textContent = value;
    const trigger = get(`[data-open-filter="${key}"]`);
    trigger.setAttribute('aria-label', `${key === 'created' ? 'Created' : key[0].toUpperCase() + key.slice(1)}: ${value}`);
    trigger.title = value;
  }
  function showDraft() {
    const draft = session.draft;
    label('folder', draft.folder ?? 'All folders');
    label('project', draft.project ?? 'All projects');
    label('package', draft.package ?? 'All packages');
    for (const checkbox of status.querySelectorAll('input')) {
      checkbox.checked = checkbox.value === '' ? !draft.status.length : draft.status.includes(Number(checkbox.value));
    }
    const names = metadata.execution_statuses.filter(item => draft.status.includes(item.code)).map(formatCode);
    label('status', names.length ? names.join(', ') : 'All statuses');
    label('created', rangeLabel(draft, metadata.display_timezone, metadata.limits.default_range_hours));
    const changed = JSON.stringify(draft) !== JSON.stringify(session.applied);
    notice.textContent = changed ? 'Close Status to apply; Escape cancels.' : '';
  }
  function showApplied(selection, options) {
    const sizes = [...new Set([25, 50, 100, 200, metadata.limits.default_limit, selection.limit])]
      .filter(value => value <= metadata.limits.max_limit).sort((a,b) => a-b);
    order.limit.replaceChildren(...sizes.map(value => {
      const option = document.createElement('option'); option.value = String(value); option.textContent = String(value); return option;
    }));
    order.limit.value = String(selection.limit);
    for (const button of selection.view === null ? headers : []) {
      const supported = metadata.execution_sorts.includes(button.dataset.sort);
      button.disabled = !supported;
      // Only the sorted column carries aria-sort (WAI-ARIA sortable table pattern).
      if (supported && button.dataset.sort === selection.sort) {
        button.parentElement.setAttribute('aria-sort', selection.direction === 'asc' ? 'ascending' : 'descending');
      } else button.parentElement.removeAttribute('aria-sort');
    }
    orderNotice.textContent = '';
    onApplied(selection, options);
  }
  function commit(options) {
    if (session.applied === null) return;
    try {
      const before = selectionSearch(session.applied, metadata);
      const selection = session.apply();
      writeUrl(selection); showDraft();
      // A Today chosen again reads again, at the time it was checked: a Today that was too long, or empty at
      // midnight, recovers without waiting for Refresh.
      if (selectionSearch(selection, metadata) !== before || options?.serverTime) showApplied(selection, options);
    } catch (error) { notice.textContent = error instanceof SelectionError ? error.message : 'Filters could not be applied.'; }
  }
  // options.serverTime: the server time a Today choice was checked at, for its first read.
  function select(changes, options) {
    const value = validateSelection(changeSelection(session.draft, changes), metadata);
    close({ commitStatus: false });
    session.update(value);
    commit(options);
  }
  function writeUrl(selection, replace = false) {
    const url = appBase + selectionSearch(selection, metadata) + window.location.hash;
    if (replace) window.history.replaceState(window.history.state, '', url);
    else if (url !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.pushState(refreshPauseState(isRefreshPaused?.() ?? readRefreshPause(window)), '', url);
    }
  }
  function chooseScope(key, name) {
    try {
      if (name !== null) catalogName(name, key === 'package' ? packageNameUnits : undefined);
      const trigger = opened?.trigger;
      select({ [key]: name });
      trigger?.focus();
    } catch (error) {
      const message = error instanceof SelectionError ? error.message : 'Scope could not be changed.';
      if (key === 'package') packageStatus.textContent = message; else notice.textContent = message;
    }
  }
  const clearButton = (key, input) => mountClearButton(get(`[data-clear-picker="${key}"]`), input, listen).set;

  // Package has no catalog list operation, so its panel takes an exact name only.
  // Folder and project changes keep it: the same name may need narrowing to one project.
  const packageName = get('#package-name'), packageStatus = get('[data-package-status]');
  const setPackageName = clearButton('package', packageName);
  // A single-line box drops CR/LF. Keep the exact name on an unedited, nonempty Apply.
  let packageEdited = false;
  function applyPackage() {
    const name = packageEdited ? withPackageExtension(packageName.value) : session.applied.package;
    chooseScope('package', packageName.value ? name : null);
  }
  listen(get('[data-apply-package]'), 'click', applyPackage);
  listen(packageName, 'keydown', event => { if (submitKey(event)) { event.preventDefault(); applyPackage(); } });
  listen(packageName, 'input', () => { packageEdited = true; packageStatus.textContent = ''; });

  for (const key of ['folder', 'project']) {
    const search = get(`#${key}-search`), choices = get(`[data-catalog-choices="${key}"]`);
    const message = get(`[data-catalog-status="${key}"]`), more = get(`[data-catalog-more="${key}"]`);
    const retry = get(`[data-catalog-retry="${key}"]`), exact = get(`[data-exact-scope="${key}"]`);
    const all = get(`[data-all-scope="${key}"]`), setSearch = clearButton(key, search);
    const owner = createCatalogSearch({ api, kind: `${key}s`, limit: metadata.limits.default_limit,
      maxLimit: metadata.limits.max_limit,
      publish(state) {
        const focused = document.activeElement;
        const focusId = choices.contains(focused) ? focused?.dataset?.catalogId : undefined;
        const previousCount = choices.children.length;
        choices.replaceChildren(...state.rows.map(row => {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'catalog-choice'; button.textContent = row.name;
          button.dataset.catalogId = row[`${key}_id`];
          button.setAttribute('aria-pressed', String(session.applied?.[key] === row.name));
          button.addEventListener('click', () => chooseScope(key, row.name));
          return button;
        }));
        more.hidden = state.complete || state.phase === 'idle' || state.phase === 'error';
        // Keep the request control focusable while its owner ignores duplicates.
        more.setAttribute('aria-disabled', String(state.phase === 'loading'));
        more.textContent = search.value ? 'Search more' : 'Load more';
        retry.hidden = state.phase !== 'error';
        const { length } = state.rows, matches = `${length} ${plural(length, 'match', 'matches')}`;
        message.textContent = state.phase === 'idle'
          ? 'Choose a folder to browse projects, or enter an exact project name across all folders.'
          : state.phase === 'loading' ? (search.value ? 'Searching the catalog…' : 'Loading…')
          : state.phase === 'error' ? errorLabel(state.error)
          : state.complete ? (!length ? 'No matches.' : search.value ? matches : `${length} ${plural(length, key)}`)
          : search.value ? `${matches} so far.` : '';
        if (state.phase === 'error' && ['invalid_cursor', 'cursor_expired'].includes(state.error.code)) {
          message.textContent = 'Choices expired. Retry restarts the search.';
        }
        if (focusId !== undefined) {
          ([...choices.children].find(button => button.dataset.catalogId === focusId)
            ?? (state.phase === 'error' ? retry : search)).focus();
        } else if (focused === more && state.phase !== 'loading') {
          (state.phase === 'error' ? retry : choices.children[previousCount] ?? (more.hidden ? search : more)).focus();
        }
      } });
    const searchNow = () => { void owner.search(search.value, key === 'project' ? session.applied.folder : null); };
    own(owner);
    pickers.set(key, {
      cancel: owner.cancel, dispose: owner.dispose,
      open() {
        setSearch(''); exact.hidden = true;
        all.setAttribute('aria-pressed', String(session.applied[key] === null));
        searchNow();
      }
    });
    listen(search, 'input', () => {
      owner.cancel(); clearTimeout(searchTimer);
      choices.replaceChildren(); more.hidden = true; retry.hidden = true;
      message.textContent = 'Searching…';
      exact.hidden = !search.value;
      searchTimer = setTimeout(searchNow, 250);
    });
    listen(search, 'keydown', event => {
      if (submitKey(event)) { event.preventDefault(); clearTimeout(searchTimer); searchNow(); }
      else if (event.key === 'ArrowDown' && choices.children.length) { event.preventDefault(); choices.children[0].focus(); }
    });
    // ArrowDown/ArrowUp move through the choices; ArrowUp from the first returns to the search box.
    listen(choices, 'keydown', event => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const items = [...choices.children], index = items.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      (event.key === 'ArrowDown' ? items[index + 1] : items[index - 1] ?? search)?.focus();
    });
    listen(more, 'click', () => { void owner.more(); });
    // Retry hides itself while it reads: keep keyboard focus on the search box.
    listen(retry, 'click', () => { if (document.activeElement === retry) search.focus(); void owner.retry(); });
    listen(exact, 'click', () => chooseScope(key, search.value));
    listen(all, 'click', () => chooseScope(key, null));
  }

  const range = mountRangeEditor(form, { metadata, listen, onChoose(bounds, options) {
    const trigger = opened?.trigger;
    select(bounds, options); trigger?.focus();
  } });
  for (const trigger of form.querySelectorAll('[data-open-filter]')) {
    const key = trigger.dataset.openFilter;
    const panel = get(`[data-filter-panel="${key}"]`);
    const picker = pickers.get(key);
    geometry.observe(panel);
    listen(panel, 'beforetoggle', event => {
      if (event.newState === 'closed') {
        // Native light dismiss runs before click. Selection actions must consume the draft first.
        if (opened?.panel === panel && !opened.activation) close({ hide: false });
        return;
      }
      if (session.applied === null) { event.preventDefault(); return; }
      if (opened?.panel === panel) return;
      close();
      opened = { key, trigger, panel, activation: null };
      if (picker) picker.open();
      else if (key === 'package') {
        setPackageName(session.applied.package ?? ''); packageStatus.textContent = ''; packageEdited = false;
      } else if (key === 'created') range.open(session.draft, effectiveWindow(), serverTime);
    });
    listen(panel, 'toggle', position);
  }
  // Done hides Status declaratively after this handler. A picker restored after a chart click would otherwise
  // return focus to the chart point, or leave it there when Done itself never took focus (F003).
  listen(get('[data-status-done]'), 'click', () => {
    if (opened?.key === 'status') opened.trigger.focus({ preventScroll: true });
  });
  listen(packageName, 'focus', () => packageName.select?.());
  listen(document, 'pointerdown', event => {
    if (opened?.key === 'status') {
      opened.activation = event.target.closest?.(
        '[data-selection-link], [data-selection-action], [data-sort], [data-execution-link], [data-timeline-toggle], [data-reset-filters], '
        + '[data-history-link], [data-packages-table] button, [data-overview-view]');
    }
  });
  listen(document, 'pointercancel', () => { if (opened) opened.activation = null; });
  function outsideClick(event) {
    if (!opened || opened.panel.contains(event.target) || opened.trigger.contains(event.target)) return;
    // Keep a first chart click's draft visible without taking focus from the double-click target.
    if (opened.key === 'status' && event.target.closest?.('[data-selection-action]')) {
      opened.activation = null;
      const first = status.querySelector('input');
      first.autofocus = false;
      opened.panel.showPopover();
      first.autofocus = true;
      return;
    }
    const link = event.target.closest?.('[data-execution-link]');
    if (opened.key === 'status' && link) {
      // Update the activated anchor before committing clears rows.
      link.setAttribute('href', executionHref(link.dataset.executionId,
        validateSelection(session.draft, metadata), { metadata, appBase, origin: window.location.origin,
          section: readDetailFragment(new URL(link.href, window.location.origin).hash, metadata) }));
    }
    // A folder or project opened in another tab takes the draft with it too; a card and a number of runs have statuses of their own.
    const scope = event.target.closest?.('[data-selection-link]');
    if (opened.key === 'status' && scope && scope.dataset.statusCard === undefined
        && scope.dataset.ownStatus === undefined) {
      const { search } = new URL(scope.href, window.location.origin);
      scope.setAttribute('href', appBase
        + selectionSearch(changeSelection(parseSelection(search, metadata), { status: session.draft.status }), metadata));
    }
    // A History opened from the packages leads back to the list that it leaves.
    const history = event.target.closest?.('[data-history-link]');
    if (opened.key === 'status' && history) {
      const url = new URL(history.href, window.location.origin);
      url.searchParams.set('overview', selectionSearch(validateSelection(session.draft, metadata), metadata));
      history.setAttribute('href', url.pathname + url.search);
    }
    close();
  }
  listen(document, 'click', outsideClick);
  listen(document, 'auxclick', outsideClick);
  listen(document, 'keydown', event => {
    if (event.key === 'Escape' && opened?.key === 'status') {
      event.preventDefault();
      session.revert(); showDraft();
      close({ focus: true, commitStatus: false });
    }
  });
  listen(form, 'keydown', event => {
    if (submitKey(event) && opened && event.target.tagName === 'INPUT') event.preventDefault();
  });
  listen(document, 'focusin', event => {
    if (opened && !opened.activation && !opened.panel.contains(event.target) && !opened.trigger.contains(event.target)) {
      close();
    }
  });
  listen(window, 'resize', position);
  listen(document, 'scroll', position);
  listen(status, 'change', event => {
    const all = status.querySelector('input[value=""]');
    const codes = [...status.querySelectorAll('input')].filter(checkbox => checkbox.value !== '');
    if (event.target === all && all.checked) for (const checkbox of codes) checkbox.checked = false;
    session.revert();
    session.update({ status: codes.filter(checkbox => checkbox.checked).map(checkbox => Number(checkbox.value)).sort((a,b) => a-b) });
    showDraft();
  });
  listen(form, 'submit', event => {
    event.preventDefault();
  });
  listen(reset, 'click', () => {
    select({ run: null, status: [], created: null, from: null, to: null });
  });
  listen(order.limit, 'change', () => {
    try {
      select({ limit: Number(order.limit.value) });
    } catch (error) {
      order.limit.value = String(session.applied.limit);
      orderNotice.textContent = error instanceof SelectionError ? error.message : 'The table could not be updated.';
    }
  });
  for (const button of root.querySelectorAll('[data-overview-view]')) listen(button, 'click', () => {
    if (session.applied !== null) select({ view: button.dataset.overviewView === 'packages' ? 'packages' : null });
  });
  for (const button of headers) listen(button, 'click', () => {
    const sort = button.dataset.sort;
    const descendingFirst = ['execution_id', 'created_at', 'started_at', 'duration_seconds', 'warning_count',
      'error_count'].includes(sort);
    if (session.applied && metadata.execution_sorts.includes(sort)) select({ sort,
      direction: session.applied.sort === sort ? (session.applied.direction === 'asc' ? 'desc' : 'asc')
        : descendingFirst ? 'desc' : 'asc' });
  });
  function restore({ reusePage = true } = {}) {
    close({ commitStatus: false });
    // Only reading the URL can fail as an invalid filter; a rendering error is not reported as one.
    let selection;
    try { selection = session.restore(window.location.search); } catch (error) {
      fieldset.disabled = true; recover.hidden = false;
      for (const control of Object.values(order)) control.disabled = true;
      for (const button of headers) { button.disabled = true; button.parentElement.removeAttribute('aria-sort'); }
      orderNotice.textContent = '';
      // The button beside it says what to do; the announcement does too.
      statusText(notice, error instanceof SelectionError ? error.message : 'Filters could not be restored.',
        ' Reset invalid filters to start again.');
      onApplied(null);
      return;
    }
    fieldset.disabled = false; reset.disabled = false; recover.hidden = true;
    for (const control of Object.values(order)) control.disabled = false;
    showDraft(); writeUrl(selection, true); showApplied(selection, { restore: reusePage });
  }
  listen(recover, 'click', () => { window.history.replaceState(window.history.state, '', appBase); restore({ reusePage: false }); });
  // A fragment-only history entry leaves the applied selection in place: nothing to restore or reload.
  listen(window, 'popstate', () => {
    // The live pause outlasts selection changes; record it on the entry Back or Forward landed on.
    if (isRefreshPaused) saveRefreshPause(window, isRefreshPaused());
    if (session.applied === null || window.location.search !== selectionSearch(session.applied, metadata)) restore();
  });
  restore();
  return { select, dispose() {
    geometry.disconnect();
    close({ commitStatus: false }); clearTimeout(searchTimer); range.cancel();
    for (const owner of pickers.values()) owner.dispose();
    for (const control of Object.values(order)) control.disabled = true;
    for (const button of headers) button.disabled = true;
    for (const remove of removers) remove();
  } };
}
