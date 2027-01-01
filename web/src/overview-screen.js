import { mountBootstrap } from './bootstrap.js';
import { formatCode } from './display.js';
import { mountFilters } from './filters.js';
import { mountOverview } from './render-overview.js';
import { mountPackages } from './render-packages.js';
import { mountRefreshControls } from './refresh-controls.js';
import { mountParts } from './mount-parts.js';
import { openChangeStream } from './live-updates.js';

// Running, Succeeded and Failed first; the other statuses keep their code order.
export function statusChoiceOrder(statuses) {
  const common = [2, 7, 4], rank = item => common.includes(item.code) ? common.indexOf(item.code) : common.length;
  return statuses.toSorted((a, b) => rank(a) - rank(b));
}

// The two views of the page, of which one is on it and reads: the executions, and the packages that they belong to.
function mountViews(root, options, own) {
  const document = root.ownerDocument;
  const controls = own(mountRefreshControls(root)), views = {};
  views.executions = own(mountOverview(root, { ...options, controls }));
  views.packages = own(mountPackages(root, { ...options, controls }));
  const sections = [...root.querySelectorAll('[data-view]')], switches = [...root.querySelectorAll('[data-overview-view]')];
  // The page comes with the view of its address, which also stands there when that address is refused.
  let shown = sections.some(section => section.dataset.view === 'packages' && !section.hidden) ? 'packages' : 'executions';
  views[shown].resume();
  return {
    apply(selection, options) {
      const next = selection === null ? shown : selection.view ?? 'executions', moved = next !== shown;
      if (moved) {
        const focused = sections.some(section => section.contains(document.activeElement));
        views[shown].suspend();
        shown = next;
        for (const section of sections) section.hidden = section.dataset.view !== shown;
        views[shown].resume();
        // The button of the same name in the other toolbar takes the focus that its view held.
        if (focused) switches.find(button => button.closest('[data-view]').dataset.view === shown
          && button.dataset.overviewView === shown)?.focus({ preventScroll: true });
      }
      void views[shown].apply(selection, { ...options, reveal: moved && !options?.restore });
    },
    effectiveWindow: () => views[shown].effectiveWindow(),
    serverTime: () => views[shown].serverTime(),
    request: frame => views[shown].request(frame),
    streamChanged: () => views[shown].streamChanged(),
    get paused() { return controls.paused; },
  };
}

export function mountOverviewScreen(root) {
  const document = root.ownerDocument;
  root.querySelector('#overview-filters fieldset').disabled = true;
  for (const selector of ['[data-reset-filters]',
    '[data-overview-refresh]', '[data-poll-toggle]']) root.querySelector(selector).disabled = true;
  for (const control of root.querySelectorAll('[data-order]')) control.disabled = true;
  const dispose = mountBootstrap(root, { ready(metadata, api, config, serverTime) {
    const options = [{ code: '', name: 'All statuses' }, ...statusChoiceOrder(metadata.execution_statuses)];
    root.querySelector('[data-status-choices]').replaceChildren(...options.map((item) => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'status';
      checkbox.value = String(item.code);
      checkbox.checked = item.code === '';
      checkbox.autofocus = item.code === '';
      label.append(checkbox, document.createTextNode(item.code === '' ? item.name : formatCode(item)));
      return label;
    }));
    let filters;
    const live = openChangeStream({ config, metadata, window: document.defaultView });
    try {
      // A mount that fails leaves no stream or owner behind.
      return mountParts((own, dispose) => {
        const views = mountViews(root, { metadata, api, appBase: config.app_base, serverTime,
          stream: live?.stream ?? null, onSelect: changes => filters.select(changes) }, own);
        live?.attach(views);
        filters = own(mountFilters(root, { metadata, api, appBase: config.app_base, effectiveWindow: views.effectiveWindow,
          serverTime: views.serverTime, isRefreshPaused: () => views.paused, onApplied: views.apply }));
        return () => { live?.dispose(); dispose(); };
      });
    } catch (error) {
      live?.dispose();
      throw error;
    }
  } });
  return { dispose };
}
