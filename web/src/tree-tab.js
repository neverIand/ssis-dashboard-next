import { mountParts, requireNodes } from './mount-parts.js';
import { mountPagePlace } from './page-place.js';
import { statusText } from './ui.js';

const common = ['panel', 'status', 'diagram', 'current', 'scroll', 'collapse', 'expand', 'source'];
const recordedNodes = [...common, 'toggle', 'retry', 'notice', 'partial', 'failed', 'to-time', 'to-file'];
const timeNodes = [...common, 'retry', 'notice', 'partial', 'whole', 'step', 'in', 'out', 'to-recorded', 'to-file'];
const fileNodes = [...common, 'open', 'input', 'call', 'to-recorded', 'to-time'];

// The Tree tab's own part of the page: it loads the view of the recorded tree when the tab first opens, the timeline and that
// of a package file when the user first asks for them, and passes the section on to them. One of the three is on view. The
// build gives them their stylesheet, tree.css, which an import waits for (vite.config.js).
// An import is not retried: after a new build the page itself is old, so only a reload helps.
// `place` is the detail page's holder of its place; without one the tab has its own.
export function mountTreeTab(root, { metadata, actions, place: given, load = () => import('./render-tree.js'),
  loadTime = () => import('./render-step-timeline.js'), loadFile = () => import('./render-package-file.js') }) {
  return mountParts((own, disposeParts) => {
    const find = (part, keys) => {
      const nodes = Object.fromEntries(keys.map(key => [key, root.querySelector(`[data-${part}-${key}]`)]));
      requireNodes(part, ...Object.values(nodes));
      return nodes;
    };
    const recorded = find('tree', recordedNodes), timed = find('time', timeNodes), file = find('file', fileNodes);
    const all = [recorded, timed, file];
    const { toggle } = recorded, { defaultView: window } = root.ownerDocument, page = given ?? own(mountPagePlace(window));
    let source = recorded, disposed = false, last = null;
    const listen = (node, handler) => {
      node.addEventListener('click', handler);
      own(() => node.removeEventListener('click', handler));
    };
    // A view and how far its loading is; `waiting` stands in its place meanwhile.
    function part({ panel, status, diagram, scroll }, load, mount, waiting) {
      let phase = 'idle';
      // The message stands where the diagram would be; the status line only announces it.
      const message = (value, failed = false) => {
        if (status.textContent === value) return;
        const note = root.ownerDocument.createElement('p');
        note.className = 'empty-state';
        note.textContent = value;
        if (failed) note.dataset.error = '';
        diagram.replaceChildren(note);
        statusText(status, '', value);
      };
      const own = { view: null, loading: () => phase === 'loading', wait() {
        if (phase === 'idle') void start();
        scroll.setAttribute('aria-busy', String(phase !== 'failed'));
        if (phase === 'failed') message('This part could not load. Reload the page.', true); else message(waiting);
      } };
      async function start() {
        phase = 'loading';
        try {
          const module = await load();
          if (disposed) return;
          own.view = mount(module);
          phase = 'ready';
          scroll.setAttribute('aria-busy', 'false');
        } catch {
          if (disposed) return;
          phase = 'failed';
        }
        // Only the view on screen can make the page longer.
        const place = panel.hidden ? null : page.held();
        render(...last);
        if (place) hold(place);
      }
      return own;
    }
    const tree = part(recorded, load, module => module.mountTree(root, { metadata, actions }), 'Loading the tree…');
    const times = part(timed, loadTime, module => module.mountStepTimeline(root, { metadata, actions }), 'Loading this view…');
    const files = part(file, loadFile, module => module.mountPackageFile(root, { metadata, actions }), 'Loading this view…');
    const parts = new Map([[recorded, tree], [timed, times], [file, files]]);
    const loading = () => !source.panel.hidden && parts.get(source).loading();
    // The place is held until the view on screen has loaded and the read is over, as both make the page longer.
    function hold(place) {
      page.hold(place);
      if (!loading() && !last[1]) page.release();
    }
    function render(state, busy, execution) {
      last = [state, busy, execution];
      const closed = !state.open || execution === null, focused = root.ownerDocument.activeElement;
      const inside = all.some(({ panel }) => panel.contains(focused));
      for (const nodes of all) {
        const hidden = closed || nodes !== source;
        if (nodes.panel.hidden !== hidden) nodes.panel.hidden = hidden;
      }
      if (tree.view) tree.view.render(state, busy, execution);
      else if (recorded.panel.hidden) recorded.status.textContent = '';
      else tree.wait();
      for (const [view, { panel }] of [[times, timed], [files, file]]) {
        if (view.view) view.view.render(state, busy, execution);
        else if (!panel.hidden) view.wait();
      }
      // Focus in a panel that is now hidden goes to the tab, as in the other sections.
      if (inside && execution !== null && closed) toggle.focus({ preventScroll: true });
    }
    // Each view has the three buttons in its own toolbar, so the focus goes to the like of the one pressed.
    // The page stays where it is, though it is short until the next view has drawn its diagram, or has loaded at all.
    // Where a view is too short for it altogether, the view after that one gets it, unless the user scrolls in between.
    function show(next) {
      if (last === null) return;
      const place = page.wanted() ?? { x: window.scrollX, y: window.scrollY };
      source = next;
      render(...last);
      next.source.focus({ preventScroll: true });
      hold(place);
    }
    listen(toggle, () => actions.toggle());
    for (const nodes of all) for (const [key, next] of [['to-recorded', recorded], ['to-time', timed], ['to-file', file]]) {
      if (nodes[key]) listen(nodes[key], () => show(next));
    }
    return {
      render,
      loading,
      dispose() {
        disposed = true;
        disposeParts();
        for (const { view } of [tree, times, files]) view?.dispose();
        tree.view = times.view = files.view = last = null;
        for (const { panel, status, diagram } of all) {
          diagram.replaceChildren();
          status.textContent = '';
          panel.hidden = true;
        }
        recorded.notice.textContent = timed.notice.textContent = '';
        toggle.disabled = true;
      },
    };
  });
}
