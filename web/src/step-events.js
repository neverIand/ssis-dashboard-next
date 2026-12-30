import { pathFits } from './events.js';

// The events a step leads to: the errors of a failed one, else all of its messages, recorded at its path or beneath it.
// Null without the right to events, or for a path that the server does not take.
export function stepEvents(metadata, path, failed) {
  if (!metadata.capabilities.events || !pathFits(path)) return null;
  const kind = failed ? 'errors' : 'all';
  return metadata.event_kinds.includes(kind) ? { path, kind } : null;
}

// Show errors or Show messages, in the details of a selected step. `show` takes the step's path, or null without a step,
// and whether a failure is recorded there; `leave` finds the focus a place when the button goes.
export function mountStepEventsButton(document, { metadata, open, leave }) {
  const node = document.createElement('button');
  let events = null;
  const press = () => open(events);
  node.className = 'tree-events';
  node.type = 'button';
  node.hidden = true;
  node.addEventListener('click', press);
  return {
    node,
    show(path, failed) {
      events = stepEvents(metadata, path, failed);
      if (!events && document.activeElement === node) leave();
      node.hidden = !events;
      const label = events?.kind === 'errors' ? 'Show errors' : 'Show messages';
      if (node.textContent !== label) node.textContent = label;
      if (events) node.dataset.path = path; else delete node.dataset.path;
    },
    dispose() { node.removeEventListener('click', press); },
  };
}
