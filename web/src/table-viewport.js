// A link without an address takes no focus, like one that is hidden.
export const takesFocus = control => control.checkVisibility?.() !== false
  && !(control.localName === 'a' && control.getAttribute?.('href') === null);

// Whether a control of a row stands in the window, clear of what sticks above the rows, and in the part of its table that is
// scrolled to. It is the header's cells that stick; a toolbar or cell that does not ends above every row.
export function onView(control, scroll) {
  const at = control.getBoundingClientRect(), frame = scroll.getBoundingClientRect();
  const above = [scroll.parentElement?.querySelector?.('[data-sticky-toolbar]'), ...scroll.querySelectorAll?.('thead th') ?? []];
  const top = Math.max(0, ...above.map(node => node?.getBoundingClientRect().bottom ?? 0));
  return at.bottom > top && at.top < control.ownerDocument.defaultView.innerHeight
    && at.left + at.width > frame.left && at.left < frame.left + frame.width;
}

// Where the focus goes when a refresh takes its row away: to the same control of the row that has moved up into its place,
// else of the one above. Asked before the rows change; the answer, once they have, is null when none of them is left. A
// control that was on view is followed: many rows can go at once, and the page itself stays where it was.
export function focusBeside(body, focused, scroll) {
  const rows = [...body.children], place = rows.findIndex(row => row.contains(focused));
  if (place < 0) return () => null;
  // Without what is hidden or in a closed disclosure.
  const controls = node => [...node?.querySelectorAll('a, button, summary, [tabindex="0"]') ?? []].filter(takesFocus);
  const alike = node => controls(node).filter(control => control.localName === focused.localName);
  const cell = [...rows[place].children].findIndex(item => item.contains(focused));
  const index = alike(rows[place].children[cell]).indexOf(focused);
  const { ownerDocument: document } = body, seen = onView(focused, scroll);
  return () => {
    const row = [...rows.slice(place + 1), ...rows.slice(0, place).reverse()].find(item => body.contains(item));
    const same = alike(row?.children[cell]), control = same[index] ?? same[0] ?? controls(row)[0] ?? null;
    // The containing detail view restores its refresh position after rendering all sections.
    if (control && seen) queueMicrotask(() => {
      if (document.activeElement === control) control.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    return control;
  };
}

// Fit sticky headers to the viewport, keep a focused control clear of a pinned last column, and reveal a new page only
// after an explicit paging action.
export function mountTableViewport(table, scroll, toolbar) {
  const window = table.ownerDocument.defaultView;
  let page = null, pending = null, revealPage = null;
  scroll.dataset.stickyTable = '';
  if (toolbar) toolbar.dataset.stickyToolbar = '';
  function fit() {
    const hidden = table.getBoundingClientRect().width - scroll.clientWidth, fits = hidden <= 0.5;
    if (fits) scroll.dataset.fits = ''; else delete scroll.dataset.fits;
    // The message of a table without rows wraps in the part on view and stays there (ui.js, messageRow).
    if (fits) scroll.style.removeProperty?.('--sd-hidden-width'); else scroll.style.setProperty?.('--sd-hidden-width', `${hidden}px`);
    if (toolbar) scroll.style.setProperty?.('--sd-list-toolbar-height', `${toolbar.getBoundingClientRect().height}px`);
    // What sticks above the rows, so that a control reached by keyboard is not scrolled beneath it (styles.css).
    const header = fits ? table.querySelector('thead')?.getBoundingClientRect().height ?? 0 : 0;
    scroll.style.setProperty?.('--sd-list-header-height', `${header}px`);
    clearPinned(fits);
  }
  // The stylesheet pins the last column of some tables that do not fit. Its width goes to the scroll padding, with
  // room for a focus outline, so that moving the focus scrolls clear of it. A refresh can widen the column over the
  // control that has the focus: then the region scrolls by what is covered, and otherwise stays where it is.
  function clearPinned(fits) {
    const last = fits ? null : [...(table.tHead?.rows?.[0]?.cells ?? [])].at(-1);
    const pinned = last && window.getComputedStyle(last).position === 'sticky' ? last.getBoundingClientRect() : null;
    if (!pinned) { scroll.style.removeProperty?.('--sd-pinned-width'); return; }
    const gap = 8;
    scroll.style.setProperty?.('--sd-pinned-width', `${pinned.width + gap}px`);
    const focused = table.ownerDocument.activeElement;
    if (!table.contains(focused) || focused.closest('th, td')?.nextElementSibling === null) return;
    const box = focused.getBoundingClientRect(), covered = box.right + gap - pinned.left;
    if (covered > 0 && box.left < pinned.right) scroll.scrollLeft += covered;
  }
  function reveal() {
    const header = table.querySelector('thead')?.getBoundingClientRect();
    if (!toolbar || !header) return;
    const bar = toolbar.getBoundingClientRect();
    const sticky = window.getComputedStyle(toolbar).position === 'sticky';
    const top = sticky ? Math.max(0, bar.bottom) : 0;
    if (header.top >= top && header.bottom <= window.innerHeight) return;
    // A stuck toolbar's current rect is at zero. Its layout anchor still gives its natural document position.
    const position = toolbar.style.position;
    toolbar.style.position = 'static';
    const y = toolbar.getBoundingClientRect().top + window.scrollY;
    toolbar.style.position = position;
    window.scrollTo({ left: window.scrollX, top: y, behavior: 'instant' });
  }
  window.addEventListener?.('resize', fit);
  return {
    pageChange() { pending = { page }; revealPage = null; },
    cancelPageChange() { pending = revealPage = null; },
    update(nextPage, { busy, reveal: allowed = true }) {
      page = nextPage;
      fit();
      if (busy || !allowed) revealPage = null;
      if (busy) return;
      const changed = pending && page && page !== pending.page;
      pending = null;
      if (changed && allowed) {
        const loaded = revealPage = page;
        // The containing detail view restores its refresh position after rendering all sections.
        queueMicrotask(() => {
          if (revealPage !== loaded) return;
          revealPage = null;
          reveal();
        });
      }
    },
    dispose() {
      window.removeEventListener?.('resize', fit);
      delete scroll.dataset.stickyTable;
      delete scroll.dataset.fits;
      if (toolbar) delete toolbar.dataset.stickyToolbar;
      for (const name of ['--sd-list-toolbar-height', '--sd-list-header-height', '--sd-pinned-width', '--sd-hidden-width']) {
        scroll.style.removeProperty?.(name);
      }
      page = pending = revealPage = null;
    },
  };
}
