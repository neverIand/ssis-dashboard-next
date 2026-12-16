import assert from 'node:assert/strict';
import test from 'node:test';
import { holdColumnWidths } from '../src/column-widths.js';

const names = { width: 'width', 'box-sizing': 'boxSizing' };
class Style {
  removeProperty(name) { delete this[names[name]]; }
}
// A cell's width is its natural width, or, held, the larger of the held one and that (it cannot be narrower).
const node = (localName, width = 0) => ({ localName, style: new Style(), width,
  getBoundingClientRect() { return { width: Math.max(parseFloat(this.style.width) || 0, this.width) }; } });
// A body row is a data row, or an empty, loading or error row (one .empty-state cell).
const bodyRow = (empty = false) => ({ querySelector: selector => selector === '.empty-state' && empty ? {} : null });
function table({ widths = [50, 200, 120], colgroup = false, region = Infinity } = {}) {
  const listeners = new Map();
  const headers = widths.map(width => node('th', width));
  const columns = colgroup ? widths.map(() => node('col')) : null;
  const result = { localName: 'table', hidden: false, headers, columns, listeners,
    getBoundingClientRect() { return { width: this.hidden ? 0 : headers.reduce((sum, cell) => sum + cell.getBoundingClientRect().width, 0) }; },
    tHead: { rows: [{ cells: headers }] }, tBodies: [{ rows: [bodyRow()] }], parentElement: { clientWidth: region },
    querySelector: selector => selector === ':scope > colgroup' && columns ? { children: columns } : null,
    ownerDocument: { defaultView: {
      addEventListener: (event, handler) => listeners.set(event, handler),
      removeEventListener: (event, handler) => { if (listeners.get(event) === handler) listeners.delete(event); },
    } },
    // The page's rows decide each header's natural width; a held inline width stands in for them.
    natural(next) { headers.forEach((cell, index) => { cell.width = next[index]; }); },
  };
  return result;
}
const held = nodes => nodes.map(cell => cell.style.width ?? '');

test('the first page with rows of a view holds its header widths; a new view measures again', () => {
  const t = table(), widths = holdColumnWidths(t);
  widths.before('view-a');
  widths.after(true);
  assert.deepEqual(held(t.headers), ['50px', '200px', '120px']);
  assert.deepEqual(t.headers.map(cell => cell.style.boxSizing), ['border-box', 'border-box', 'border-box'],
    'a header width includes its padding');
  // A later page of the same view keeps them, whatever its own rows would ask for.
  t.natural([60, 150, 160]);
  widths.before('view-a');
  widths.after(true);
  assert.deepEqual(held(t.headers), ['50px', '200px', '120px']);
  // Another selection, order or page size lets its own first page size the columns.
  widths.before('view-b');
  assert.deepEqual(held(t.headers), ['', '', ''], 'released before the new rows paint');
  widths.after(true);
  assert.deepEqual(held(t.headers), ['60px', '150px', '160px']);
});

test('an empty or hidden page holds nothing until a visible page with rows paints', () => {
  const t = table(), widths = holdColumnWidths(t);
  widths.before('view');
  widths.after(false);
  assert.deepEqual(held(t.headers), ['', '', ''], 'no rows: the stylesheet sizes the empty table');
  t.hidden = true;
  widths.after(true);
  assert.deepEqual(held(t.headers), ['', '', ''], 'a hidden table has no widths to hold');
  t.hidden = false;
  widths.after(true);
  assert.deepEqual(held(t.headers), ['50px', '200px', '120px']);
});

test('a colgroup holds the widths on its columns; a column count that differs holds none', () => {
  const t = table({ colgroup: true }), widths = holdColumnWidths(t);
  widths.before('view');
  widths.after(true);
  assert.deepEqual(held(t.columns), ['50px', '200px', '120px']);
  assert.deepEqual(held(t.headers), ['', '', '']);
  assert.deepEqual(t.columns.map(column => column.style.boxSizing), [undefined, undefined, undefined]);
  const odd = table({ colgroup: true });
  odd.columns.pop();
  const other = holdColumnWidths(odd);
  other.before('view');
  other.after(true);
  assert.deepEqual(held(odd.columns), ['', '']);
});

test('a window resize measures the rows on view again; dispose removes the listener and the widths', () => {
  const t = table(), widths = holdColumnWidths(t), resize = () => t.listeners.get('resize')();
  resize();
  assert.deepEqual(held(t.headers), ['', '', ''], 'nothing held, nothing measured');
  widths.before('view');
  widths.after(true);
  // The stand-in widths a narrower window gives the same rows once released.
  t.natural([40, 120, 90]);
  resize();
  assert.deepEqual(held(t.headers), ['40px', '120px', '90px']);
  // A resize while an empty, loading or error row is on view releases the widths and measures nothing.
  t.tBodies[0].rows = [bodyRow(true)];
  t.natural([30, 30, 30]);
  resize();
  assert.deepEqual(held(t.headers), ['', '', ''], 'the empty-table widths are not held');
  t.tBodies[0].rows = [bodyRow()];
  widths.after(true);
  assert.deepEqual(held(t.headers), ['30px', '30px', '30px'], 'the next page with rows measures again');
  widths.dispose();
  assert.equal(t.listeners.has('resize'), false);
  assert.deepEqual(held(t.headers), ['', '', '']);
  assert.deepEqual(t.headers.map(cell => cell.style.boxSizing), [undefined, undefined, undefined]);
});

test('a held table that overflows its region is measured again only when the hold adds to the scroll', () => {
  const t = table({ region: 370 }), widths = holdColumnWidths(t);
  widths.before('view');
  widths.after(true);
  assert.deepEqual(held(t.headers), ['50px', '200px', '120px']);
  // A later cell widens one column past the region; without the hold the page is as wide, so the hold stays.
  t.natural([50, 200, 170]);
  widths.after(true);
  assert.deepEqual(held(t.headers), ['50px', '200px', '120px']);
  // A page that the held columns make wider than its own rows would: measured again from those rows.
  t.natural([30, 150, 220]);
  widths.after(true);
  assert.deepEqual(held(t.headers), ['30px', '150px', '220px']);
  // A wide page held, then a page that fits without it: its own rows decide, so the scroll goes away.
  t.natural([30, 150, 100]);
  widths.after(true);
  assert.deepEqual(held(t.headers), ['30px', '150px', '100px']);
  assert.ok(t.getBoundingClientRect().width <= 370);
});

test('a held table that an empty, loading or error row makes overflow is released, not measured from that row', () => {
  const t = table({ region: 400 }), widths = holdColumnWidths(t);
  widths.before('view');
  widths.after(true);
  // The placeholder row's natural widths, which the held ones keep from fitting.
  t.natural([300, 200, 100]);
  widths.after(false);
  assert.deepEqual(held(t.headers), ['', '', ''], 'released, and the placeholder row not held');
  // The next page with rows of the view measures again.
  t.natural([60, 200, 120]);
  widths.after(true);
  assert.deepEqual(held(t.headers), ['60px', '200px', '120px']);
  // A placeholder row that fits leaves the hold in place.
  t.natural([10, 10, 10]);
  widths.after(false);
  assert.deepEqual(held(t.headers), ['60px', '200px', '120px']);
});
