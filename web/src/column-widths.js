// Keep a table's columns where the first page of a view put them. Automatic layout sizes columns from the rows on
// view, so without a hold every page of one selection, order and page size would move them. The held widths are
// preferred widths: a cell that cannot fit (a long word, a nowrap time) still widens its column. A new view, or a
// change of window size, measures again from the rows then on view; a hidden table is measured when it next paints.
// Held widths are also lower bounds, so a later cell that widens one column cannot take space from the others: when
// a held table overflows its region and the rows on view would scroll less without the hold, they are measured again.
export function holdColumnWidths(table) {
  const window = table.ownerDocument.defaultView;
  let view, held = false, sizes = [];
  const headers = () => [...(table.tHead?.rows[0]?.cells ?? [])];
  // Columns that a colgroup sizes are held there, where an inline width outranks the stylesheet's percentages.
  const targets = () => {
    const columns = [...(table.querySelector(':scope > colgroup')?.children ?? [])];
    return columns.length ? columns : headers();
  };
  function release() {
    for (const node of targets()) node.style.removeProperty('width');
    held = false;
  }
  const width = () => table.getBoundingClientRect().width;
  const fits = () => width() <= (table.parentElement?.clientWidth ?? Infinity) + 0.5;
  // Data rows, not an empty, loading or error row, which would hold the stylesheet's empty-table widths.
  const hasRows = () => [...(table.tBodies?.[0]?.rows ?? [])].some(row => !row.querySelector('.empty-state'));
  function hold(next) {
    // A header cell's width includes its padding and border, so header cells are held as border boxes.
    targets().forEach((node, index) => {
      if (node.localName !== 'col') node.style.boxSizing = 'border-box';
      node.style.width = `${next[index]}px`;
    });
    held = true; sizes = next;
  }
  function capture() {
    if (width() === 0) return;
    const next = headers().map(cell => cell.getBoundingClientRect().width);
    if (targets().length === next.length) hold(next);
  }
  const resize = () => {
    if (!held) return;
    release();
    if (hasRows()) capture();
  };
  window?.addEventListener?.('resize', resize);
  return {
    // Before painting a page: rows of another view size the columns afresh.
    before(key) {
      if (key !== view) { release(); view = key; }
    },
    // After painting (rows: data rows, not an empty, loading or error row): the first visible page with rows fixes
    // the widths for the rest of the view.
    after(rows) {
      if (held && !fits()) {
        const kept = sizes, before = width();
        release();
        // Without rows the hold has nothing to keep; with them, it stays unless it adds to the scroll.
        if (rows && width() >= before - 0.5) hold(kept);
      }
      if (!held && rows) capture();
    },
    dispose() {
      window?.removeEventListener?.('resize', resize);
      release();
      for (const node of targets()) node.style.removeProperty('box-sizing');
    },
  };
}
