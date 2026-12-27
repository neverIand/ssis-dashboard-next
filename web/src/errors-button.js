import { pathFits } from './events.js';

// Show errors, in the details of a selected step: it opens the errors recorded at the step's path or beneath it. `show`
// takes that path, or null where no failure is recorded there; `leave` finds the focus a place when the button goes.
export function mountErrorsButton(document, { metadata, open, leave }) {
  const node = document.createElement('button'), offered = metadata.capabilities.events && metadata.event_kinds.includes('errors');
  const press = () => open(node.dataset.path);
  node.className = 'tree-errors';
  node.type = 'button';
  node.textContent = 'Show errors';
  node.hidden = true;
  node.addEventListener('click', press);
  return {
    node,
    show(path) {
      const known = offered && pathFits(path);
      if (!known && document.activeElement === node) leave();
      node.hidden = !known;
      if (known) node.dataset.path = path; else delete node.dataset.path;
    },
    dispose() { node.removeEventListener('click', press); },
  };
}
