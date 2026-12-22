import { positionPopover } from './ui.js';

// The Reset beside a Custom… button, on view only while a custom filter is applied. Its focus goes back to Custom.
export function showReset(reset, custom, shown) {
  if (!shown && reset.ownerDocument.activeElement === reset) custom.focus({ preventScroll: true });
  reset.hidden = !shown;
}

// A Custom… popover of choices beside a section table's filter presets (the Parameters tab). Its inputs hold a draft
// of the applied filter: Done, a click outside or focus moving away sends it, during a read too (the new filter
// replaces the read, as a preset's does); Escape, a preset or a hidden panel drops it and the inputs show the applied
// filter again. Its own tabindex="-1" keeps a press on its text or background inside it: the focus would otherwise go to
// the page around it and close it.
// A primary press on a sort header that closes the popover holds the draft for that header's order, so both go out
// as one request; the draft lives until that press ends and never outlasts a change of query; Escape drops a held
// draft too. History's status popover follows the same rules in its own code, except that History waits for a
// read to end: its presets, Custom and Apply do nothing during one.
//
// The adapter supplies draft() (the inputs' changes, or null when they choose nothing valid), restore() (the inputs
// from the applied query), changed(changes), send(changes), refuse() (says why a draft was not sent) and accepted()
// (a valid choice was confirmed, sent or unchanged: clears refuse's note), and routes its table's order through the
// returned order().
export function mountFilterPicker(view, { popover, trigger, form, presets, sortHeader, filterKeys,
  draft, restore, changed, send, refuse, accepted }) {
  const { document, panel, listen } = view;
  let pending = null, commitOnClose = true, presetPointer = false, headerPointer = false, shownQuery = null;
  const open = () => popover.matches(':popover-open');
  const blocked = () => panel.hidden;
  function close({ commit = true, focus = false } = {}) {
    if (!open()) return;
    commitOnClose = commit;
    popover.hidePopover();
    if (focus) trigger.focus({ preventScroll: true });
  }
  const position = () => { if (open()) positionPopover(popover, trigger); };
  const commitPending = () => {
    const changes = pending;
    if (changes === null) return;
    pending = null;
    if (blocked()) restore();
    else send(changes);
  };
  listen(popover, 'beforetoggle', event => {
    if (event.newState === 'open') {
      if (blocked()) { event.preventDefault(); return; }
      presetPointer = false;
      return;
    }
    const commit = commitOnClose && !presetPointer, deferred = headerPointer;
    commitOnClose = true; presetPointer = headerPointer = false;
    const changes = draft();
    if (!commit || blocked()) restore();
    else if (changes === null) { restore(); refuse(); }
    else {
      accepted();
      if (!changed(changes)) return;
      if (deferred) pending = changes;
      else send(changes);
    }
  });
  listen(popover, 'toggle', position);
  listen(document, 'pointerdown', event => {
    // A draft is held for one press: one left from a press that ended without a click goes out alone first, unless this
    // press is on a preset or Reset, whose click drops it.
    const preset = presets.some(button => button.contains(event.target));
    if (!preset) commitPending();
    presetPointer = open() && preset;
    headerPointer = (event.button ?? 0) === 0 && open() && sortHeader(event.target);
  });
  // The press ends here: the header's own click handler ran first and took the draft; any other click (a press
  // dragged off the header, or an order the busy table refused) sends it alone.
  const pressEnded = () => { headerPointer = presetPointer = false; commitPending(); };
  for (const type of ['pointercancel', 'click', 'auxclick']) listen(document, type, pressEnded);
  // Escape discards the draft wherever the focus is while the popover is open (focus may move back to Custom and
  // leave it open); the browser's own close request would otherwise close it as a light dismiss, which sends.
  listen(document, 'keydown', event => {
    if (event.key === 'Escape' && (open() || pending !== null)) {
      headerPointer = presetPointer = false;
      if (open()) { event.preventDefault(); close({ commit: false, focus: true }); }
      // A draft held for a header press is dropped, and the focus goes back to Custom as for an open popover.
      if (pending !== null) { pending = null; restore(); trigger.focus({ preventScroll: true }); }
      return;
    }
    pressEnded();
  });
  listen(document, 'focusin', event => {
    if (!presetPointer && !headerPointer && !popover.contains(event.target) && !trigger.contains(event.target)) close();
  });
  listen(document.defaultView, 'resize', position);
  listen(document, 'scroll', position);
  listen(form, 'submit', event => {
    event.preventDefault();
    close({ focus: true });
  });
  return {
    // A header's order takes a held draft with it; another order (Rows, or a filter) leaves it to be dropped.
    order(changes, forward) {
      if (pending === null || changes.sort === undefined || filterKeys.some(key => key in changes)) return forward(changes);
      const held = pending;
      pending = null;
      return forward({ ...held, ...changes });
    },
    // A header press under way, or the draft it holds, belongs to the query on view when it began.
    sync(state) {
      if ((pending !== null || headerPointer) && (panel.hidden || state.query !== shownQuery)) {
        pending = null; headerPointer = false; restore();
      }
      shownQuery = state.query;
    },
    // A preset closes the popover without sending its draft, or drops the one held for a header press.
    dismiss() {
      if (pending !== null) { pending = null; restore(); }
      close({ commit: false });
    },
    close,
    position,
    dispose() { pending = null; close({ commit: false }); },
  };
}
