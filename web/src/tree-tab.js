import { requireNodes } from './mount-parts.js';

// The Tree tab's own part of the page: it loads the view when the tab first opens and passes the section on to it.
// The import is not retried: after a new build the page itself is old, so only a reload helps.
export function mountTreeTab(root, { metadata, actions, load = () => import('./render-tree.js') }) {
  const get = key => root.querySelector(`[data-tree-${key}]`);
  const toggle = get('toggle'), panel = get('panel'), status = get('status'), retry = get('retry'), canvas = get('diagram');
  const failedOnly = get('failed'), notice = get('notice'), partial = get('partial'), current = get('current'), scroll = get('scroll');
  requireNodes('tree', toggle, panel, status, retry, canvas, failedOnly, notice, partial, current, scroll);
  let view = null, phase = 'idle', disposed = false, last = null;
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  function message(value) {
    const note = root.ownerDocument.createElement('p');
    note.className = 'empty-state';
    note.textContent = value;
    canvas.replaceChildren(note);
  }
  const select = () => actions.toggle();
  toggle.addEventListener('click', select);
  async function start() {
    phase = 'loading';
    try {
      const module = await load();
      if (disposed) return;
      view = module.mountTree(root, { metadata, actions });
      phase = 'ready';
    } catch {
      if (disposed) return;
      phase = 'failed';
    }
    render(...last);
  }
  function render(state, busy, execution) {
    last = [state, busy, execution];
    const hidden = !state.open || execution === null, focused = root.ownerDocument.activeElement;
    const inside = panel.contains(focused);
    if (panel.hidden !== hidden) panel.hidden = hidden;
    if (view) view.render(state, busy, execution);
    else renderEmpty(hidden);
    // Focus in a panel or on a control that is now hidden goes to the tab, as in the other sections.
    if (inside && execution !== null && (hidden || [retry, failedOnly].includes(focused) && focused.hidden)) {
      toggle.focus({ preventScroll: true });
    }
  }
  function renderEmpty(hidden) {
    if (hidden) { status.textContent = ''; return; }
    if (phase === 'idle') { message('Loading the tree…'); void start(); }
    scroll.setAttribute('aria-busy', String(phase !== 'failed'));
    if (phase === 'failed') {
      const failure = 'This part could not load. Reload the page.';
      if (status.textContent !== failure) message(failure);
      status.dataset.error = '';
      text(status, failure);
    } else text(status, 'Loading the tree…');
  }
  return {
    render,
    dispose() {
      disposed = true;
      toggle.removeEventListener('click', select);
      view?.dispose();
      view = last = null;
      canvas.replaceChildren();
      status.textContent = notice.textContent = '';
      panel.hidden = toggle.disabled = true;
    },
  };
}
