import { refreshStatus, warningSign } from './display.js';
import { requireNodes } from './mount-parts.js';
import { readRefreshPause, saveRefreshPause } from './refresh-pause.js';
import { dotStatus, inlineStatus, pollingButton } from './ui.js';

// What the two views of the Overview share: Refresh, the pause, the refresh state and the period in the tip of the counts.
// The view on the page draws them and takes their presses; what the other one draws is dropped.
export function mountRefreshControls(root) {
  const document = root.ownerDocument, window = document.defaultView;
  const refresh = root.querySelector('[data-overview-refresh]'), toggle = root.querySelector('[data-poll-toggle]');
  const status = root.querySelector('[data-poll-status]'), period = root.querySelector('[data-cohort-tip-window]');
  requireNodes('refresh controls', refresh, toggle, status, period);
  let view = null, paused = readRefreshPause(window);
  const visible = () => document.visibilityState !== 'hidden';
  const listeners = [[refresh, 'click', () => { void view?.refresh(); }],
    [toggle, 'click', () => { view?.togglePolling(); saveRefreshPause(window, paused); }],
    [document, 'visibilitychange', () => view?.setVisible(visible())]];
  for (const [node, event, handler] of listeners) node.addEventListener(event, handler);
  return {
    refresh,
    get paused() { return paused; },
    get visible() { return visible(); },
    // The pause and a hidden tab hold for whichever view reads.
    use(next) {
      if (next === view) return;
      view = next;
      view.setPaused(paused);
      view.setVisible(visible());
    },
    // `failed` names what could not be read and `retryable` is false when its message names the way out; `details` go to the
    // title; `times` is the period on view, or ''.
    draw(from, { selected, busy, refreshing, poll, shown, loading, failed, retryable, details, times }) {
      if (from !== view) return;
      refresh.disabled = toggle.disabled = !selected;
      refresh.setAttribute('aria-disabled', String(busy));
      refresh.setAttribute('data-refreshing', String(refreshing === true));
      paused = poll.paused;
      pollingButton(toggle, paused);
      const state = refreshStatus(poll);
      // With a page shown, a dot and the refresh state; the times, what failed and the state's detail are in the title.
      // While a new selection's first page loads the state stays too, so the label does not blink out and back.
      if (shown) dotStatus(status, state, [...details, state.detail]);
      else if (selected && !failed) dotStatus(status, state, [loading, state.detail]);
      else {
        inlineStatus(status, failed ? `${warningSign} ${failed}` : '',
          [...details, selected && retryable ? state.detail : ''].filter(Boolean).join(' · '));
      }
      period.textContent = times;
    },
    dispose() { for (const [node, event, handler] of listeners) node.removeEventListener(event, handler); },
  };
}
