import { mountFrame } from './diagram-frame.js';
import { createDisplay, errorLabel } from './display.js';
import { reserveLoadingSpace } from './loading-space.js';
import { mountParts } from './mount-parts.js';
import { mountRecordedDetails } from './recorded-details.js';
import { emptyRecording, showRecordedStatus } from './recorded-status.js';
import { createMark, resultKey, resultText } from './result-mark.js';
import { buildTimeline, dayMarks, later, tickStep, ticks, timelineRows } from './step-timeline.js';
import { buildTree, ownObservation, recorded, stateKey } from './tree.js';

const pageRows = 10;
const closest = 200, widest = 8e6;   // px a second at the closest zoom; px the time may take in all, which browsers can place
const labelRoom = 76, dateRoom = 150;   // px for a label of the axis, and for one with its date
const day = 86400;

// The Timeline view of the Tree tab: a row for each recorded step in the order of the tree, with bars along one time axis. It
// scrolls sideways once it is zoomed; the names, the axis and the durations stay. One row is the focus stop: Up, Down and
// the Page keys go through the rows, Right and Left open and close one. A loop shows the steps of one iteration at a time; Right
// leads from its open row to the buttons that change it, and Left back.
export function mountStepTimeline(root, { metadata, actions }) {
  return mountParts((own, disposeParts) => {
    const document = root.ownerDocument, window = document.defaultView, get = key => root.querySelector(`[data-time-${key}]`);
    const toggle = root.querySelector('[data-tree-toggle]'), panel = get('panel'), scroll = get('scroll'), canvas = get('diagram');
    const status = get('status'), retry = get('retry'), notice = get('notice'), partial = get('partial'), details = get('current');
    const collapse = get('collapse'), expand = get('expand');
    const whole = get('whole'), fitStep = get('step'), closer = get('in'), wider = get('out');
    const display = createDisplay({ timeZone: metadata.display_timezone }), count = display.quantity;
    const reserveSpace = reserveLoadingSpace(scroll);
    const frame = own(mountFrame({ panel, scroll, details, expand, chosen: () => (selected && records.get(current)?.node) || null }));
    const element = (tag, className, ...children) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      node.append(...children);
      return node;
    };
    const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const attribute = (node, name, value) => {
      if (value === null) node.removeAttribute(name);
      else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value);
    };
    const listen = (node, event, handler, options) => {
      node.addEventListener(event, handler, options);
      own(() => node.removeEventListener(event, handler, options));
    };
    // A button that goes, or can do nothing now, leaves its focus to the timeline.
    const leave = button => { if (document.activeElement === button) scroll.focus({ preventScroll: true }); };
    const hide = (button, value) => { if (value) leave(button); button.hidden = value; };
    const disable = (button, value) => { if (value) leave(button); button.disabled = value; };

    // What stays on view: the axis with the whole execution above it while only a part is, and the lines behind the rows.
    const strip = element('div', 'time-strip'), windowMark = element('div', 'time-window');
    const overview = element('div', 'time-overview', element('div', 'time-name'), strip), labels = element('div', 'time-labels');
    text(overview.children[0], 'Whole execution');
    overview.setAttribute('aria-hidden', 'true');
    strip.dataset.noPan = '';
    const heads = ['Step', 'Time', 'Duration'].map((label, index) => {
      const words = element('span', index === 1 ? 'visually-hidden' : '');
      const node = element('div', ['time-name', 'time-track', 'time-length'][index], words);
      words.textContent = label;
      node.setAttribute('role', 'columnheader');
      return node;
    });
    heads[1].append(labels);
    labels.setAttribute('aria-hidden', 'true');
    const axis = element('div', 'time-axis', ...heads), head = element('div', 'time-head', overview, axis);
    const lines = element('div', 'time-lines');
    axis.setAttribute('role', 'row');
    head.setAttribute('role', 'rowgroup');
    lines.setAttribute('aria-hidden', 'true');
    const list = element('div', 'time-rows'), legend = element('p', 'time-legend'), grid = element('div', 'time-grid', head, lines, list);
    legend.textContent = 'No step recorded';
    list.setAttribute('role', 'rowgroup');
    grid.setAttribute('role', 'treegrid');
    grid.setAttribute('aria-label', 'Timeline of the recorded steps');

    // `view` holds the user's own opening and closing by the `stateKey` of a row, and the iteration that each loop shows: a key,
    // or null to follow the newest. `zoom` is in px a second, or null while the whole execution fits; `left` the time at the
    // left edge, kept while the view is hidden.
    const untouched = () => ({ open: new Map(), chosen: new Map(), collapsed: false });
    let view = untouched(), zoom = null, left = 0;
    let shown = [], tree = null, line = null, page = null, calls = null, execution = null, busy = true;
    let current = null, trail = [], selected = false;   // the row that takes the focus, and those around it, nearest first
    let wanted = null;   // what both were before a read that has not brought the row again yet
    let room = 1, scale = 1, drawn = 0;   // px for the time on view, px a second, and how far it was scrolled when drawn
    let settled = false, complete = false;   // read after the execution had ended, and nothing left out
    const records = new Map();
    const about = own(mountRecordedDetails(document, { details, metadata, display,
      open(chosen) { frame.fill(false); actions.events(chosen); }, leave: () => scroll.focus({ preventScroll: true }) }));

    const time = value => value === null ? 'not recorded' : display.tableTimestamp(value, execution.started_at);
    const rowTimes = row => `Started ${time(row.started_at)}\nEnded ${time(row.ended_at)}`;
    const rowOf = key => shown.find(row => row.key === key);
    // A package goes by its file, as in the diagram.
    const fileOf = place => place.packages.size === 1 ? [...place.packages][0] : null;
    const nameOf = ({ node }) => node.kind === 'iteration' ? `Iteration ${node.name}` : fileOf(node) ?? node.name;
    const seenIn = ({ node }) => recorded(node).length === 1 ? recorded(node)[0] : null;

    function setOpen(row, value) {
      if (!row.expandable || row.expanded === value) return;
      view.open.set(stateKey(row.key), value);
      paint();
    }
    // Another iteration of a loop: a selected step in it passes to its like, by name.
    function turn(row, index) {
      const { passes, index: old } = row.turn;
      if (index < 0 || index >= passes.length) return;
      wanted = null;
      const from = passes[old].key, to = passes[index].key;
      const like = key => key === from || key?.startsWith(`${from}\\`) ? to + key.slice(from.length) : key;
      view.chosen.set(row.key, index === passes.length - 1 ? null : passes[index].key);
      view.open.set(stateKey(row.key), true);
      [current, ...trail] = [current, ...trail].map(like);
      paint();
    }
    // Each loop around the selected step stays at the iteration that holds it, also one that has listed its iterations so far.
    function keepTurns() {
      for (const row of selected ? [current, ...trail].map(rowOf) : []) {
        const pass = row?.expanded && row.turn?.passes[row.turn.index];
        if (row?.node.kind === 'iteration') view.chosen.set(row.parent, row.key);
        else if (pass && current.startsWith(`${pass.key}\\`)) view.chosen.set(row.key, pass.key);
      }
    }
    function describe(row) {
      const seen = row && seenIn(row), rows = row ? recorded(row.node).length : 0;
      about.show(row && { name: nameOf(row), seen, path: row.node.key, failed: row.node.failed,
        ...(rows > 1 && { result: `${count(rows, 'row', 'rows')}, see Recorded` }) }, tree, execution);
      frame.showDetails(row && records.get(row.key).node, row?.key);
    }
    // The row that the user goes to is brought on view; a refresh moves nothing.
    function setCurrent(key, bring = false) {
      current = key;
      trail = [];
      for (let parent = rowOf(key)?.parent; parent != null; parent = rowOf(parent)?.parent) trail.push(parent);
      for (const row of shown) {
        const { node } = records.get(row.key);
        attribute(node, 'tabindex', row.key === key ? 0 : -1);
        attribute(node, 'aria-selected', selected && row.key === key);
      }
      disable(fitStep, !selected || !extentOf(rowOf(key)));
      frame.afterPress(() => {
        const row = (selected && rowOf(current)) || null;
        describe(row);
        if (row && bring) reveal(row);
      });
    }
    function forget() {
      selected = false;
      current = wanted = null;
      trail = [];
      view = untouched();
      zoom = null;
      left = 0;
      describe(null);
    }

    function keyDown(event, record) {
      const { row } = record, buttons = record.turner ? [record.turner.back, record.turner.next] : [];
      const inside = buttons.indexOf(event.target);
      if ((inside < 0 && event.target !== event.currentTarget) || event.altKey || event.metaKey || event.shiftKey || event.ctrlKey) return;
      const index = shown.indexOf(row), { key } = event;
      let target;
      if (inside >= 0 && ['Enter', ' '].includes(key)) return;   // the button's own
      if (key === 'ArrowDown') target = shown[index + 1];
      else if (key === 'ArrowUp') target = shown[index - 1];
      else if (key === 'Home') target = shown[0];
      else if (key === 'End') target = shown.at(-1);
      else if (key === 'PageDown') target = shown[Math.min(shown.length - 1, index + pageRows)];
      else if (key === 'PageUp') target = shown[Math.max(0, index - pageRows)];
      else if (key === 'ArrowRight' && (inside >= 0 || buttons.length)) target = buttons[inside + 1];
      else if (key === 'ArrowLeft' && inside >= 0) target = buttons[inside - 1] ?? row;
      else if (key === 'ArrowRight') {
        if (row.expandable && !row.expanded) setOpen(row, true); else target = shown.find(item => item.parent === row.key);
      } else if (key === 'ArrowLeft') {
        if (row.expanded) setOpen(row, false); else target = rowOf(row.parent);
      } else if (key === 'Enter' || key === ' ') setOpen(row, !row.expanded);
      else return;
      event.preventDefault();
      const node = buttons.includes(target) ? target : target && records.get(target.key).node;
      if (node && node !== event.target) node.focus({ preventScroll: true });
    }

    function createRecord(key) {
      const cell = (className, role, ...children) => {
        const node = element('div', className, ...children);
        node.setAttribute('role', role);
        return node;
      };
      const record = { row: null, bars: [], turner: null, toggle: element('span', 'time-toggle'), mark: createMark(document),
        name: element('span', 'time-label'), note: element('span', 'time-note'), said: element('span', 'visually-hidden'),
        length: cell('time-length', 'gridcell') };
      record.toggle.setAttribute('aria-hidden', 'true');
      record.title = cell('time-name', 'rowheader', record.toggle, record.mark.node, record.name, record.note);
      record.track = cell('time-track', 'gridcell', record.said);
      const node = record.node = element('div', 'time-row', record.title, record.track, record.length);
      node.dataset.timeRow = '';
      node.setAttribute('role', 'row');
      node.addEventListener('keydown', event => keyDown(event, record));
      node.addEventListener('focus', () => { selected = true; wanted = null; setCurrent(record.row.key, true); });
      // The pointer opens a row by its arrow, an iteration by its part of the bar; assistive technology may click the row.
      node.addEventListener('click', event => {
        const pass = event.target.dataset?.pass;
        if (event.target === record.toggle || (event.target === node && !event.detail)) setOpen(record.row, !record.row.expanded);
        else if (pass === undefined) return;
        else if (record.row.turn) turn(record.row, Number(pass));
        else {
          // Those of a loop that lists its iterations: it opens with the one that was pressed.
          for (const { key } of [record.row, record.row.holder.passes[pass]]) view.open.set(stateKey(key), true);
          paint();
        }
      });
      records.set(key, record);
      return record;
    }
    // The buttons that lead from one iteration to the next, in the row of an open loop. The arrow keys reach them, not Tab.
    function turner(record) {
      const button = (label, sign, by) => {
        const node = element('button');
        node.textContent = sign;
        node.type = 'button';
        node.setAttribute('tabindex', '-1');
        node.setAttribute('aria-label', label);
        node.title = label;
        node.addEventListener('click', () => turn(record.row, record.row.turn.index + by));
        return node;
      };
      const back = button('Previous iteration', '‹', -1), next = button('Next iteration', '›', 1), at = element('span');
      at.setAttribute('aria-live', 'polite');
      return { node: element('span', 'time-turn', back, at, next), back, next, at };
    }
    // Places a bar from one time to another, as parts of the whole, so that no zoom touches it.
    function place(node, from, to) {
      node.style.left = `${from / line.length * 100}%`;
      node.style.width = `${(to - from) / line.length * 100}%`;
      return node;
    }
    // The iterations that are the bar of their loop.
    const partsOf = ({ holder }) => holder.passes.filter(pass => line.extents.has(pass));
    // The times of the bars in a row, none without a time.
    function spansOf(row) {
      const parts = partsOf(row).map(pass => line.extents.get(pass));
      const bars = parts.length ? parts : line.bars.get(row.node).map(({ from, to }) => [from, to ?? from]);
      return bars.length ? bars : [line.extents.get(row.node) ?? []].filter(({ length }) => length);
    }
    // From the first bar in a row to its last, or null without a time.
    function extentOf(row) {
      const bars = row ? spansOf(row) : [];
      return bars.length ? [Math.min(...bars.map(([from]) => from)), Math.max(...bars.map(([, to]) => to))] : null;
    }
    // Where a row stands from the part on view, `from` to `to`, if none of its bars is in it: all of them, or the nearest
    // one where they lie on both sides. Null if one is on view, or without a time.
    function awayOf(row, from, to) {
      const extent = extentOf(row), away = ([start, end]) => Math.max(start - to, from - end);
      if (!extent || away(extent) > 0) return extent;
      const nearest = spansOf(row).reduce((a, b) => away(b) < away(a) ? b : a);
      return away(nearest) > 0 ? nearest : null;
    }
    function barsOf(row) {
      const { node, holder } = row, { passes } = holder, own = line.bars.get(node);
      const parts = partsOf(row).length > 0, bars = (parts ? [] : own).map(bar => {
        const mark = place(element('div', 'time-bar'), bar.from, bar.to ?? bar.from);
        mark.dataset.result = resultKey(tree, bar.row);
        if (bar.to === null) mark.dataset.open = '';
        if (bar.group) mark.dataset.group = '';
        // The package that shares the row has times of its own, a little inside those of its call.
        const inner = holder === node ? '' : `\n${fileOf(holder)}\n${rowTimes(ownObservation(holder))}`;
        mark.title = rowTimes(bar.row) + inner;
        return mark;
      });
      // What a step without a row of its own holds, from the first start to the last end: told apart, as it is no time of its own.
      if (!own.length && !parts && line.extents.has(node)) {
        const mark = place(element('div', 'time-bar'), ...line.extents.get(node));
        mark.dataset.group = mark.dataset.none = '';
        mark.title = 'First start to last end recorded in it';
        bars.push(mark);
      }
      passes.forEach((pass, index) => {
        if (!line.extents.has(pass)) return;
        const mark = place(element('div', 'time-pass'), ...line.extents.get(pass));
        mark.dataset.pass = index;
        mark.title = `Iteration ${pass.name}${pass.failed ? ', failure recorded' : ''}`
          + (pass.span === null ? '' : `\n${display.duration(pass.span)}`);
        if (pass.failed) mark.dataset.failed = '';
        if (row.expanded && index === row.turn?.index) mark.dataset.chosen = '';
        bars.push(mark);
      });
      return bars;
    }
    function noteOf(row) {
      const { node, holder, turn: iterations } = row, rows = recorded(node).length;
      const passes = !(iterations && row.expanded) && holder.iterations
        && [count(holder.iterations, 'iteration', 'iterations'),
          holder.failedIterations && count(holder.failedIterations, 'failed', 'failed')];
      return [holder !== node && fileOf(holder), ...(passes || []), rows > 1 && count(rows, 'row', 'rows'),
        node.uncertain && 'package start uncertain', node.kind === 'step' && !rows && 'no row loaded'].filter(Boolean).join(' · ');
    }
    function paintRow(row) {
      const record = records.get(row.key) ?? createRecord(row.key), { node } = record, seen = seenIn(row), rows = recorded(row.node);
      record.row = row;
      for (const [name, value] of [['level', row.level], ['posinset', row.position], ['setsize', row.size],
        ['expanded', row.expandable ? row.expanded : null]]) attribute(node, `aria-${name}`, value);
      if (node.style['--level'] !== row.level) node.style.setProperty('--level', row.level);
      node.toggleAttribute('data-top', row.level === 1);
      const name = nameOf(row), note = noteOf(row);
      text(record.name, name);
      text(record.note, note);
      record.title.title = note ? `${name}\n${note}` : name;
      record.mark.set(tree, seen);
      record.mark.node.toggleAttribute('data-none', !seen);
      if (row.turn && row.expanded) {
        const { passes, index } = row.turn, { node: buttons, back, next, at } = record.turner ??= turner(record);
        const { name: number } = passes[index], words = `${index + 1} of ${passes.length}`;
        const plain = number === String(index + 1);
        // Not every iteration has to be recorded, so the number of one can differ from its place.
        text(at, plain ? words : `[${number}] ${words}`);
        const spoken = plain ? words : `${number}, ${words}`;
        attribute(at, 'aria-label', `Iteration ${spoken}${passes[index].failed ? ', failure recorded' : ''}`);
        attribute(back, 'aria-disabled', index === 0);
        attribute(next, 'aria-disabled', index === passes.length - 1);
        if (!buttons.parentElement) record.title.append(buttons);
      } else if (record.turner) {
        const focused = record.turner.node.contains(document.activeElement);
        record.turner.node.remove();
        record.turner = null;
        if (focused) node.focus({ preventScroll: true });
      }
      for (const bar of record.bars) bar.remove();
      record.bars = barsOf(row);
      record.track.append(...record.bars);
      const within = row.iteration && row.iteration !== row.node ? `Iteration ${row.iteration.name}. ` : '';
      text(record.said, within + rows.map(item => `${time(item.started_at)} to ${time(item.ended_at)}`).slice(0, 3).join(', '));
      text(record.length, seen ? display.duration(seen.duration_seconds) : '');
      return node;
    }
    function paint() {
      const active = document.activeElement, focused = canvas.contains(active);
      shown = timelineRows(tree, view);
      for (const row of shown) {
        // The first one on view is the choice until the user makes one, whatever a refresh brings.
        const pass = row.turn?.passes[row.turn.index], choice = view.chosen.get(row.key);
        if (row.expanded && pass && choice !== pass.key && choice !== null) view.chosen.set(row.key, pass.failed ? pass.key : null);
      }
      // A called package that has recorded no step yet is known from its start alone, which is read after the rows: until then
      // the choice is kept for it, unless the user makes another one.
      const keys = new Set(shown.map(row => row.key)), want = wanted ?? [current, ...trail];
      const kept = want.find(key => keys.has(key)) ?? shown[0]?.key ?? null;
      wanted = selected && busy && calls === null && kept !== want[0] ? want : null;
      for (const [key, record] of records) if (!keys.has(key)) { record.node.remove(); records.delete(key); }
      let anchor = list.firstChild;
      for (const row of shown) {
        const node = paintRow(row);
        if (node !== anchor) list.insertBefore(node, anchor);
        anchor = node.nextSibling;
      }
      if (grid.parentElement !== canvas) canvas.replaceChildren(grid, legend);
      legend.hidden = !line.gaps.length;
      strip.replaceChildren(...[[line.busy, ''], [line.failures, 'failed']].flatMap(([parts, kind]) => parts.map(([from, to]) => {
        const mark = place(element('div', 'time-part'), from, to);
        if (kind) mark.dataset.failed = '';
        return mark;
      })), windowMark);
      const open = shown.some(row => row.expanded && row.parent !== null);
      text(collapse, open ? 'Collapse all' : 'Expand packages');
      hide(collapse, !open && !shown.some(row => row.expandable && row.parent !== null));
      if (kept !== null) setCurrent(kept);
      if (focused && !canvas.contains(document.activeElement)) {
        (canvas.contains(active) ? active : records.get(kept).node).focus({ preventScroll: true });
      }
      draw();
    }

    // The width that the time takes, and what follows from it. `at` is the time to stand `offset` px from the left edge.
    function draw(at = left, offset = 0) {
      if (!line || panel.hidden) return;
      room = Math.max(1, scroll.clientWidth - heads[0].offsetWidth - heads[2].offsetWidth);
      const fitting = room / line.length, most = Math.max(fitting, Math.min(closest, widest / line.length));
      if (zoom !== null) zoom = Math.min(zoom, most);
      if (zoom !== null && zoom <= fitting) zoom = null;
      scale = zoom ?? fitting;
      grid.style.setProperty('--span', `${scale * line.length}px`);
      grid.style.setProperty('--room', `${room}px`);
      overview.hidden = zoom === null;
      whole.setAttribute('aria-pressed', String(zoom === null));
      disable(wider, zoom === null);
      disable(closer, scale >= most);
      scroll.scrollLeft = zoom === null ? 0 : at * scale - offset;
      drawWindow();
      frame.markPannable(true);
    }
    // What depends on the part on view: the marks of the axis, the gaps, the rows whose bars stand outside of it.
    function drawWindow() {
      if (!line || panel.hidden) return;
      drawn = scroll.scrollLeft;
      const from = left = Math.max(0, drawn) / scale, to = from + room / scale;
      const first = display.timestamp(line.origin), [hours, minutes, seconds] = first.slice(11, 19).split(':').map(Number);
      const dated = first.slice(0, 10) !== display.timestamp(later(line.origin, line.length)).slice(0, 10);
      const needed = dated ? dateRoom : labelRoom, step = tickStep(scale, needed);
      const clock = hours * 3600 + minutes * 60 + seconds + Number(line.origin.slice(19, 27));
      const at = (node, value) => { node.style.left = `${value * scale}px`; return node; };
      const last = Math.min(to + step, line.length), marks = step < day ? ticks(from - step, last, step, clock)
        : dayMarks(line.origin, from - step, last, step / day, metadata.display_timezone);
      // A label that the end of the time would cut is left out.
      labels.replaceChildren(...marks.filter(mark => (line.length - mark) * scale >= needed * 0.75).map(mark => {
        const read = display.timestamp(later(line.origin, mark)), label = element('span');
        const reading = step >= day ? '' : read.slice(11, step < 60 ? 19 : 16);
        label.textContent = `${dated ? `${read.slice(0, 10)} ` : ''}${reading}${read.slice(19)}`.trim();
        return at(label, mark);
      }));
      lines.replaceChildren(...line.gaps.filter(([start, end]) => end > from && start < to).map(([start, end]) => {
        const gap = at(element('div', 'time-gap'), start);
        gap.style.width = `${(end - start) * scale}px`;
        return gap;
      }), ...marks.map(mark => at(element('div', 'time-line'), mark)));
      place(windowMark, from, Math.min(to, line.length));
      for (const row of shown) {
        const away = zoom === null ? null : awayOf(row, from, to);
        attribute(records.get(row.key).node, 'data-off', away && (away[1] < from ? 'before' : 'after'));
      }
    }
    // Brings a row on view, clear of the axis.
    function revealRow(row) {
      const box = records.get(row.key).node.getBoundingClientRect(), covered = head.offsetHeight;
      const top = box.top - scroll.getBoundingClientRect().top - covered, below = top + box.height - scroll.clientHeight + covered;
      if (top < 0) scroll.scrollTop += top; else if (below > 0) scroll.scrollTop += Math.min(top, below);
    }
    const bringBack = () => { if (frame.comesBack(tree !== null, busy) && selected) revealRow(rowOf(current)); };
    // And a bar of it where none is in the part on view.
    function reveal(row) {
      revealRow(row);
      const away = zoom === null ? null : awayOf(row, left, left + room / scale);
      if (!away) return;
      const width = (away[1] - away[0]) * scale;
      scroll.scrollLeft = away[0] * scale - (width < room ? (room - width) / 2 : room / 10);
      drawWindow();
    }
    // Zooming keeps the bar of the selected step where it is, as far as it is on view, else the middle.
    function zoomBy(factor) {
      const extent = selected ? extentOf(rowOf(current)) : null, to = left + room / scale;
      const from = extent && Math.max(extent[0], left), end = extent && Math.min(extent[1], to);
      const at = extent && from <= end ? (from + end) / 2 : (left + to) / 2, offset = (at - left) * scale;
      zoom = scale * factor;
      draw(at, offset);
    }
    listen(whole, 'click', () => { zoom = null; draw(); });
    listen(closer, 'click', () => zoomBy(2));
    listen(wider, 'click', () => zoomBy(1 / 2));
    listen(fitStep, 'click', () => {
      const extent = extentOf(rowOf(current));
      if (!extent) return;
      zoom = room * 0.8 / Math.max(extent[1] - extent[0], 0.001);
      draw();
      // The closest zoom may leave room beside a short step.
      draw(extent[0], (room - (extent[1] - extent[0]) * scale) / 2);
    });
    listen(collapse, 'click', () => {
      if (!tree) return;
      view = { ...view, open: new Map(), collapsed: shown.some(row => row.expanded && row.parent !== null) };
      paint();
    });
    listen(expand, 'click', () => { if (tree) frame.toggleFill(); });
    listen(retry, 'click', () => { if (!busy) actions.retry(); });

    // Scrolling and a change of size are drawn once, with the next frame.
    let request = null, resized = false;
    const drawSoon = size => {
      resized ||= size;
      request ??= window.requestAnimationFrame(() => {
        const all = resized;
        request = null;
        resized = false;
        if (all) { frame.fit(); draw(); bringBack(); } else drawWindow();
      });
    };
    own(() => { if (request !== null) window.cancelAnimationFrame(request); });
    listen(scroll, 'scroll', () => { if (zoom !== null && scroll.scrollLeft !== drawn) drawSoon(false); });
    if (window.ResizeObserver) {
      const observer = new window.ResizeObserver(() => drawSoon(true));
      for (const node of [scroll, root, about.list]) observer.observe(node);
      own(() => observer.disconnect());
    }
    // The strip of the whole execution moves the part on view under the pointer.
    let held = null;
    const move = event => {
      const box = strip.getBoundingClientRect();
      scroll.scrollLeft = (event.clientX - box.left) / box.width * line.length * scale - room / 2;
      drawWindow();
    };
    listen(strip, 'pointerdown', event => {
      if (event.button !== 0 || !line) return;
      held = event.pointerId;
      strip.setPointerCapture(held);
      move(event);
    });
    listen(strip, 'pointermove', event => { if (event.pointerId === held) move(event); });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      listen(strip, name, event => { if (event.pointerId === held) held = null; });
    }

    function clear(message, failed = false) {
      const focused = canvas.contains(document.activeElement), note = element('p', 'empty-state');
      keepTurns();   // the rows go, and may be other ones when the view shows again
      records.clear();
      list.replaceChildren();
      shown = [];
      tree = line = null;
      describe(null);
      note.textContent = message;
      if (failed) note.dataset.error = '';
      canvas.replaceChildren(note);
      frame.markPannable(false);
      for (const button of [collapse, expand]) hide(button, true);
      for (const button of [whole, fitStep, closer, wider]) disable(button, true);
      if (focused && execution !== null) toggle.focus({ preventScroll: true });
    }
    own(() => { details.hidden = true; });

    return {
      render(state, isBusy, nextExecution) {
        busy = isBusy;
        const hidden = panel.hidden, next = hidden ? null : state.page, error = hidden ? null : state.error;
        const nextCalls = hidden ? null : state.calls;
        retry.disabled = hidden;
        retry.setAttribute('aria-disabled', String(busy));
        hide(retry, !error && !(hidden || busy ? null : state.callsError) && !(busy && !retry.hidden && !hidden));
        scroll.setAttribute('aria-busy', String(!hidden && busy));
        reserveSpace(!hidden && state.phase === 'loading' && next === null, page !== null);
        const changed = next !== page || nextCalls !== calls
          || ['execution_id', 'started_at', 'ended_at'].some(key => nextExecution?.[key] !== execution?.[key]);
        // Choices and the place of the focus belong to one execution, and to data the reader may still see.
        const another = nextExecution?.execution_id !== execution?.execution_id;
        if (another || (error && !next) || (next?.data.length === 0 && !nextCalls?.data.length && !busy)) forget();
        if (another && execution && nextExecution && canvas.contains(document.activeElement)) scroll.focus({ preventScroll: true });
        // The execution is read before its steps, so until a read is over, and after one that failed, the rows may be those from
        // before its end. Once they are not, a later refresh changes nothing.
        const ended = nextExecution?.ended_at != null, over = !busy && next && !error && !state.stale && !state.callsError;
        settled = ended && (over || (settled && !another));
        const known = settled && next && !next.meta.has_more && !state.callsError
          && (nextCalls ? !nextCalls.meta.has_more && !nextCalls.meta.has_unidentified_starts : nextExecution.status.code === 7);
        const refill = Boolean(known) !== complete;
        complete = Boolean(known);
        execution = nextExecution;
        page = next;
        calls = nextCalls;
        const some = page && (page.data.length || calls?.data.length), problem = errorLabel(error);
        if (some && (changed || refill || !tree)) {
          keepTurns();
          tree = buildTree(page.data, calls?.data);
          line = buildTimeline(tree, execution, complete);
          if (line && tree.nodes.length) {
            whole.disabled = false;
            hide(expand, false);
            paint();
          } else clear('No start time is recorded for a step with a usable path.');
        } else if (!some) {
          frame.fill(false);
          clear(hidden ? '' : page ? emptyRecording(page, metadata) : problem || 'Loading the timeline…', !page && problem !== '');
        }
        const lost = page && tree?.unplaced.length;
        showRecordedStatus({ notice, partial, status }, display, { hidden, busy, state, page, calls, view: 'timeline',
          extra: [lost && `${count(lost, 'row', 'rows')} without a usable path not shown, see Recorded`] });
        // The read is over, for the views that are not on screen too: a later one does not bring an old choice back.
        if (!busy && state.open && state.phase !== 'loading') wanted = null;
        frame.fit();
        bringBack();
      },
      dispose() {
        reserveSpace(false);
        disposeParts();
        records.clear();
        shown = [];
        tree = line = page = calls = execution = null;
        settled = complete = false;
        for (const button of [retry, collapse, expand, whole, fitStep, closer, wider]) button.disabled = true;
        retry.hidden = collapse.hidden = expand.hidden = partial.hidden = true;
        partial.textContent = status.title = '';
      },
    };
  });
}
