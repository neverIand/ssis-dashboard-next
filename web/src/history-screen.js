import { mountBootstrap } from './bootstrap.js';
import { mountHistory } from './render-history.js';
import { createHistoryLoader } from './history-loader.js';
import { mountSuggestions } from './history-suggestions.js';
import { historyHref, historySelection, parseHistorySelection, scopedHistorySelection } from './history-navigation.js';
import { defaultSelection, withPackageExtension } from './selection.js';
import { dotStatus, inlineStatus, mountClearButton, pollingButton, statusText } from './ui.js';
import { createDisplay, errorLabel, observationTitle, refreshStatus, warningSign } from './display.js';
import { readRefreshPause, refreshPauseState, saveRefreshPause } from './refresh-pause.js';
import { openChangeStream } from './live-updates.js';
// The table below says how to go on; the announcement holds it too.
const invalid = ['Invalid history link.', ' Enter names or patterns and choose Load history.'];
const idleText = 'Enter names or patterns and choose Load history, or open History from an execution.';
const modeNotes = {
  exact: 'Exact names. Wildcards are literal. All creation dates.',
  like: 'LIKE patterns: * or % matches any text, _ matches one character, [abc] matches a set. All creation dates.',
};

export function mountHistoryScreen(root) {
  const window = root.ownerDocument.defaultView, document = root.ownerDocument;
  const dispose = mountBootstrap(root, { ready(metadata, api, config) {
    const display = createDisplay({ timeZone: metadata.display_timezone });
    const form = root.querySelector('[data-history-scope-form]'), fields = root.querySelector('[data-history-scope]');
    const notice = root.querySelector('[data-history-scope-notice]'), refresh = root.querySelector('[data-history-refresh]');
    const toggle = root.querySelector('[data-history-poll-toggle]'), status = root.querySelector('[data-history-poll-status]');
    const results = root.querySelector('[data-history-results]'), modeNote = root.querySelector('[data-history-mode-note]');
    const loadButton = root.querySelector('[data-history-load]'), back = root.querySelector('[data-history-overview]');
    const navigation = { appBase: config.app_base, origin: window.location.origin, metadata,
      selection: defaultSelection(metadata), historySelection: null };
    let selection = parseHistorySelection('', metadata), paused = readRefreshPause(window);
    const controls = Object.fromEntries(['match', 'folder', 'project', 'package'].map(key => [key, form.elements.namedItem(key)]));
    const show = () => { for (const [key, input] of Object.entries(controls)) input.value = selection[key]; };
    let loaded = false, persistent = [''], shown = null;
    // Scope edits stay drafts until Load history; other actions apply to the loaded scope and say so.
    const draftChanged = () => loaded && Object.entries(controls).some(([key, input]) => input.value !== selection[key]);
    const removers = [];
    const listen = (target, type, handler) => {
      target.addEventListener(type, handler);
      removers.push(() => target.removeEventListener(type, handler));
    };
    // Everything mounted below is released by unmount, so a mount that fails at any step leaves nothing behind.
    const suggestions = [];
    let view = null, live = null, owner = null;
    const unmount = () => {
      live?.dispose();
      owner?.dispose(); view?.dispose();
      for (const suggestion of suggestions.splice(0)) suggestion.dispose();
      for (const remove of removers.splice(0)) remove();
    };
    try {
      // Each scope field's clear (×) button shows while the field has text; clearing is an edit like typing.
      const clears = ['folder', 'project', 'package'].map(key =>
        mountClearButton(root.querySelector(`[data-history-clear="${key}"]`), controls[key], listen, () => describeDraft()));
      const describeDraft = () => {
        for (const clear of clears) clear.sync();
        const changed = draftChanged();
        loadButton.className = changed ? 'button-primary' : '';
        const literal = controls.match.value === 'exact'
          && ['folder', 'project', 'package'].some(key => /[*%]/.test(controls[key].value));
        modeNote.textContent = modeNotes[controls.match.value] ?? modeNotes.like;
        statusText(notice, ...changed ? ['Changes not applied.']
          : literal ? ['Exact names treat * and % as literal characters.'] : persistent);
      };
      // Exact mode suggests catalog names; a project needs the folder field and a package both fields.
      // Each widget is recorded as it mounts, so a later one that fails cannot strand it.
      for (const key of ['folder', 'project', 'package']) suggestions.push(mountSuggestions({ api, metadata, key, controls,
        panel: root.querySelector(`[data-history-suggestions="${key}"]`), clear: root.querySelector(`[data-history-clear="${key}"]`),
        changed: describeDraft }));
      // The tab names the loaded package scope; idle and invalid pages use the plain title.
      const showTitle = () => {
        document.title = loaded ? `History · ${selection.package} · SSIS Dashboard` : 'History · SSIS Dashboard';
      };
      // The way back to the list of packages that this History was opened from, for as long as its pages are on view.
      const showBack = () => {
        back.parentElement.hidden = selection.overview === undefined;
        if (selection.overview !== undefined) back.setAttribute('href', config.app_base + selection.overview);
      };
      const showIdle = idle => {
        if (idle) results.setAttribute('data-idle', ''); else results.removeAttribute('data-idle');
        status.hidden = refresh.hidden = toggle.hidden = idle;
      };
      fields.disabled = false; refresh.disabled = toggle.disabled = false;
      // `restart`: Load history reads the scope afresh, so a page move still loading gets no scroll; a scope refused
      // here leaves that move alone.
      const select = (value, push = true, keepDraft = false, restart = false) => {
        try {
          selection = historySelection(value, metadata); navigation.historySelection = selection;
          if (!keepDraft) show();   // writing a draft back would move the caret of a field being edited
          if (restart) view.cancelPageChange();
          persistent = ['']; notice.textContent = '';
          loaded = true; showIdle(false); showTitle(); showBack();
          if (push) window.history.pushState(refreshPauseState(paused), '', historyHref(selection, navigation));
          shown = window.location.search;
          describeDraft();
          void owner.select(selection);
        } catch { notice.textContent = 'Enter valid history names or patterns and choose a supported row limit.'; }
      };
      view = mountHistory(root, { metadata, executionId: null, navigation, showIdentity: true,
        notLoaded: idleText, rememberChart: true,
        // Until a scope is loaded nothing may read: sorting, row limits and status choices wait for Load history.
        actions: { toggle() {}, order: changes => { if (loaded) select({ ...selection, ...changes }, true, true); },
          retry: () => owner.retry(), previous: () => owner.previous(), next: () => owner.next(), latest: () => owner.latest() } });
      const hideSuggestions = () => { for (const suggestion of suggestions) suggestion.hide(); };
      const submit = event => {
        event.preventDefault();
        hideSuggestions();
        const draft = Object.fromEntries(Object.entries(controls).map(([key, input]) => [key, input.value]));
        // Only an edited exact name gets the extension; a name restored from a link is kept as it was.
        const unchanged = selection.match === 'exact' && draft.package === selection.package;
        if (draft.match === 'exact' && !unchanged) draft.package = withPackageExtension(draft.package);
        select({ ...selection, ...draft }, true, false, true);
      };
      // Without a valid scope, offer an empty Exact form and wait for Load history. URLs without match= keep meaning LIKE.
      const pop = event => {
        // The live pause outlasts scope changes; record it on the entry Back or Forward landed on.
        if (event) saveRefreshPause(window, paused);
        hideSuggestions();
        const search = window.location.search;
        // A fragment-only history entry keeps the same query: nothing to reload.
        if (event && search === shown) return;
        shown = search;
        view.cancelPageChange();
        persistent = [''];
        let scoped = null;
        try { scoped = scopedHistorySelection(search, metadata); } catch { persistent = invalid; }
        selection = scoped ?? parseHistorySelection('', metadata);
        navigation.historySelection = selection; show();
        loaded = scoped !== null;
        showTitle(); showBack();
        if (loaded) { showIdle(false); void owner.select(selection); }
        else {
          // An invalid link is not shown as a wildcard draft: an unedited Load history must not search every package.
          showIdle(true); owner.clear();
          controls.match.value = 'exact';
          for (const key of ['folder', 'project', 'package']) controls[key].value = '';
        }
        // The restored Match mode decides whether the fields are comboboxes.
        hideSuggestions();
        describeDraft();
      };
      // Switching to Exact drops pure wildcards so a stray * does not become a literal name.
      const modeChanged = () => {
        hideSuggestions();
        if (controls.match.value === 'exact') {
          for (const key of ['folder', 'project', 'package']) if (['*', '%'].includes(controls[key].value)) controls[key].value = '';
        }
        describeDraft();
      };
      const update = () => owner.refresh();
      const pause = () => {
        owner.togglePolling();
        saveRefreshPause(window, paused);
      };
      const visibility = () => owner.setVisible(document.visibilityState !== 'hidden');
      // The handlers above reach the owner only when called.
      live = openChangeStream({ config, metadata, window });
      owner = createHistoryLoader({ api, metadata, selection, paused, visible: document.visibilityState !== 'hidden',
        stream: live?.stream ?? null, publish(state) {
          view.render(state, state.busy, true);
          const generatedAt = state.page?.meta.generated_at;
          const refreshState = refreshStatus(state.poll);
          // A retained page after a failed refresh keeps the error in the title too. A new scope's first read keeps
          // the label too, so the state does not blink out and back while its rows load.
          if (state.page) {
            dotStatus(status, refreshState, [observationTitle(display, generatedAt), errorLabel(state.error),
              refreshState.detail]);
          } else if (state.phase === 'loading') {
            dotStatus(status, refreshState, ['Loading history', refreshState.detail]);
          } else if (state.error) {
            inlineStatus(status, `${warningSign} History unavailable`, [errorLabel(state.error), refreshState.detail].join(' · '));
          } else inlineStatus(status, '');
          pollingButton(toggle, state.poll.paused);
          paused = state.poll.paused;
          refresh.setAttribute('aria-disabled', String(state.busy));
          refresh.setAttribute('data-refreshing', String(state.refreshing === true));
        } });
      listen(form, 'submit', submit); listen(refresh, 'click', update); listen(toggle, 'click', pause);
      listen(form, 'input', describeDraft); listen(controls.match, 'change', modeChanged);
      listen(window, 'popstate', pop); listen(document, 'visibilitychange', visibility);
      live?.attach(owner);
      pop();
    } catch (error) {
      unmount();                     // a failed mount cleans up as unmounting does
      throw error;
    }
    return unmount;
  } });
  return { dispose };
}
