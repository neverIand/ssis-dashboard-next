import { positionPopover } from './ui.js';

// The Reset beside a Custom… button, on view only while a custom filter is applied. Its focus goes back to Custom.
export function showReset(reset, custom, shown) {
  if (!shown && reset.ownerDocument.activeElement === reset) custom.focus({ preventScroll: true });
  reset.hidden = !shown;
}

// A Custom… popover of choices beside a section table's filter presets (the Parameters and History tabs). Its inputs hold
// a draft of the applied filter: Done, a click outside or focus moving away sends it; Escape, a preset or a hidden panel
// drops it and the inputs show the applied filter again. Its own tabindex="-1" keeps a press on its text or background
// inside it: the focus would otherwise go to the page around it and close it.
// A primary press on a sort header that closes the popover holds the draft for that header's order, so both go out
// as one request; the draft lives until that press ends and never outlasts a change of query; Escape drops a held
// draft too. A press on a preset closes it as well, before the click: the draft is kept for that press, whose click
// drops it.
// In Parameters a filter sent during a read replaces the read. History waits for the read to end (`waits`): Custom,
// Done and the presets do nothing meanwhile, a draft that a click outside sends is held until then (settled()), and a
// preset that was pressed on the open popover brings it back with its draft.
//
// The adapter supplies draft() (the inputs' changes, or null when they choose nothing valid), restore() (the inputs
// from the applied query), changed(changes), send(changes), refuse() (says why a draft was not sent) and accepted()
// (a valid choice was confirmed, sent or unchanged: clears refuse's note), and routes its table's order through the
// returned order(). `unavailable` says that no filter can apply, besides a hidden panel.
export function mountFilterPicker(view, { popover, trigger, form, presets, sortHeader, filterKeys,
  draft, restore, changed, send, refuse, accepted, waits = () => false, unavailable = () => false }) {
  const { document, panel, listen } = view;
  let pending = null, commitOnClose = true, headerPointer = false, shownQuery = null, shownScope = null;
  let headerHolds = false;   // the draft, until the press on a header ends
  let presetPress = null, reopening = false;   // the press on a preset of the open popover, and whether it kept the draft
  const open = () => popover.matches(':popover-open');
  const blocked = () => panel.hidden || unavailable();
  const dropPresetPress = () => {
    const press = presetPress;
    presetPress = null;
    if (press?.kept) restore();
  };
  function close({ commit = true, focus = false } = {}) {
    if (!open()) return;
    commitOnClose = commit;
    popover.hidePopover();
    if (focus) trigger.focus({ preventScroll: true });
  }
  const position = () => { if (open()) positionPopover(popover, trigger); };
  const commitPending = () => {
    const changes = pending;
    if (changes === null || (waits() && !blocked())) return;
    pending = null;
    if (blocked()) restore();
    else send(changes);
  };
  listen(popover, 'beforetoggle', event => {
    if (event.newState === 'open') {
      if (blocked() || (waits() && !reopening)) event.preventDefault();
      return;
    }
    const commit = commitOnClose, deferred = headerPointer;
    commitOnClose = true; headerPointer = false;
    if (commit && presetPress !== null && !panel.hidden) { presetPress.kept = true; return; }
    const changes = draft();
    if (!commit || blocked()) restore();
    else if (changes === null) { restore(); refuse(); }
    else {
      accepted();
      if (!changed(changes)) return;
      headerHolds = deferred;
      if (deferred || waits()) pending = changes;
      else send(changes);
    }
  });
  listen(popover, 'toggle', position);
  listen(document, 'pointerdown', event => {
    // A draft is held for one press: one left from a press that ended without a click goes out alone first, unless this
    // press is on a preset or Reset, whose click drops it.
    const preset = presets.find(button => button.contains(event.target));
    if (!preset) commitPending();
    dropPresetPress();
    if (preset && open()) presetPress = { button: preset, kept: false };
    headerPointer = (event.button ?? 0) === 0 && open() && sortHeader(event.target);
  });
  // The press ends here: the header's own click handler ran first and took the draft; any other click (a press
  // dragged off the header, or an order the busy table refused) sends it alone. So did a preset's: the press dropped
  // here never became its click.
  const pressEnded = () => { headerPointer = headerHolds = false; dropPresetPress(); commitPending(); };
  for (const type of ['pointercancel', 'click', 'auxclick']) listen(document, type, pressEnded);
  // Escape discards the draft wherever the focus is while the popover is open (focus may move back to Custom and
  // leave it open); the browser's own close request would otherwise close it as a light dismiss, which sends.
  listen(document, 'keydown', event => {
    if (event.key === 'Escape' && (open() || pending !== null)) {
      headerPointer = false; dropPresetPress();
      if (open()) { event.preventDefault(); close({ commit: false, focus: true }); }
      // A draft held for a header press is dropped, and the focus goes back to Custom as for an open popover.
      if (pending !== null) { pending = null; restore(); trigger.focus({ preventScroll: true }); }
      return;
    }
    pressEnded();
  });
  listen(document, 'focusin', event => {
    if (presetPress === null && !headerPointer && !popover.contains(event.target) && !trigger.contains(event.target)) close();
  });
  listen(document.defaultView, 'resize', position);
  listen(document, 'scroll', position);
  listen(trigger, 'click', event => { if (waits() && open()) event.preventDefault(); });
  listen(form, 'submit', event => {
    event.preventDefault();
    if (!waits()) close({ focus: true });
  });
  return {
    // A header's order takes a held draft with it; another order (Rows, or a filter) leaves it to be dropped.
    order(changes, forward) {
      if (pending === null || changes.sort === undefined || filterKeys.some(key => key in changes)) return forward(changes);
      const held = pending;
      pending = null;
      return forward({ ...held, ...changes });
    },
    // A press under way, or the draft it holds, belongs to the query and the scope on view when it began.
    sync(state, scope = null) {
      if ((pending !== null || headerPointer || presetPress !== null)
          && (blocked() || state.query !== shownQuery || scope !== shownScope)) {
        pending = presetPress = null; headerPointer = false; restore();
      }
      shownQuery = state.query; shownScope = scope;
    },
    // A preset's click closes the popover without sending its draft, or drops a held one. False while it may not apply.
    preset(button) {
      const press = presetPress?.button === button ? presetPress : null;
      if (press) presetPress = null;
      if (blocked() || waits()) {
        if (press?.kept && blocked()) restore();
        else if (press?.kept) {
          reopening = true;
          try { popover.showPopover({ source: trigger }); } finally { reopening = false; }
        }
        return false;
      }
      if (pending !== null || press?.kept) { pending = null; restore(); }
      close({ commit: false });
      return true;
    },
    // After each paint: a read that ended lets a waiting draft go, once the loader has published it.
    settled() {
      position();
      if (pending !== null && !waits() && !headerHolds) queueMicrotask(commitPending);
    },
    close,
    dispose() { pending = null; close({ commit: false }); },
  };
}
