import { createDisplay, errorLabel, formatCode } from './display.js';
import { mountDial } from './iteration-dial.js';
import { reserveLoadingSpace } from './loading-space.js';
import { mountParts } from './mount-parts.js';
import { mountPan } from './pan.js';
import { buildTree, choose, diagram, leafKey, leastDial, recorded, stateKey } from './tree.js';

const pageRows = 10;
const laneWidth = 8, lanesWidth = 320;   // px between two lines side by side, while all of them fit in this width
const uncertain = 'Package start uncertain', failureRecorded = 'Failure recorded';
const colourWidth = 3;   // px between two lines below which one would cover the colour of the other
const leastHeight = 300, belowFrame = 24;   // px: the frame's least height, and what the page keeps below it
const ring = 'M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13';
// Each result has a shape of its own, so that none is told by its colour alone. A missing one is an empty ring.
const marks = { 0: 'M5 8.3l2.2 2.2 4-4.8', 1: 'M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8', 2: 'M8 8h.01', 3: 'M5.7 10.3l4.6-4.6',
  unknown: 'M6.3 6.4a1.75 1.75 0 1 1 2.5 1.6c-.6.3-.8.6-.8 1.1M8 11.4h.01', complete: 'M5 8h6' };

// The Tree tab's diagram: a box for each package, joined by a line to the row that calls it. One row is its focus stop: Up,
// Down and the Page keys go through all rows, Right and Left open and close a row or follow a call. A package on view stands
// beside its caller; it is closed by its own header, never by the step that calls it.
export function mountTree(root, { metadata, actions }) {
  return mountParts((own, disposeParts) => {
    const document = root.ownerDocument, window = document.defaultView, get = key => root.querySelector(`[data-tree-${key}]`);
    const toggle = get('toggle'), panel = get('panel'), status = get('status'), retry = get('retry'), notice = get('notice');
    const partial = get('partial'), scroll = get('scroll'), canvas = get('diagram'), failedOnly = get('failed');
    const details = get('current'), collapse = get('collapse'), expand = get('expand');
    const display = createDisplay({ timeZone: metadata.display_timezone });
    const reserveSpace = reserveLoadingSpace(scroll);
    own(mountPan(scroll));
    const element = (tag, className) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      return node;
    };
    const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), forest = element('div', 'tree-forest');
    lines.setAttribute('class', 'tree-lines');
    lines.setAttribute('aria-hidden', 'true');
    lines.setAttribute('fill', 'none');
    // The user's own opening and closing, by the `stateKey` of a row, kept across refreshes, and whether all was collapsed before it. The
    // failed-only view starts from them with the ways to the failures open, and gives them back as they were (`before`).
    // `chosen` holds the iteration each loop shows, once it was open: a key, or null to follow the newest; `onView`
    // the rows of the last paint.
    const untouched = () => ({ open: new Map(), chosen: new Map(), collapsed: false, onView: [] });
    let view = untouched(), before = null;
    const ways = new Set();   // the places it has opened once or the user has settled there: it opens them no more
    const records = new Map(), frames = new Map(), dials = new Map(), boxes = new Map(), boxOf = new WeakMap();
    const held = new Set();   // the dials the user is turning
    let shown = [], drawn = [], tree = null, page = null, calls = null, execution = null, busy = true;
    // The row that takes the focus on entry, and its ancestors, nearest first: they stand in for it once it is gone. The
    // user has selected it (`selected`) by a press or the keyboard; its details stay above the diagram.
    let current = null, trail = [], selected = false;
    // What gives the rest of the page its focus and presses back, while the panel fills the window.
    let outside = null;
    const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const attribute = (node, name, value) => {
      if (value === null) node.removeAttribute(name);
      else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value);
    };
    const count = (value, one, many) => `${display.count(value)} ${value === 1 ? one : many}`;
    const listen = (node, event, handler) => {
      node.addEventListener(event, handler);
      own(() => node.removeEventListener(event, handler));
    };

    function setOpen(row, value) {
      if (!row.expandable || row.expanded === value) return;
      view.open.set(stateKey(row.key), value);
      if (before) ways.add(stateKey(row.key));
      paint();
    }
    const offered = place => before ? place.failedPasses : place.passes;
    // What stood in one iteration of a loop (`rows` on view then) finds its like in another, by name, and one of several
    // observations by its place among them. A loop inside goes from the iteration that was on view to the one that is. The
    // rows, frames, dials and boxes on view, the selection and the focus stay for their likes.
    function carry(rows, from, to) {
      const like = new Map([[from, to]]), chosen = new Set([current, ...trail]);
      const place = key => tree.places.get(like.get(key));
      for (const row of rows) {
        const { key, node: old, leaf, dial } = row;
        if (leaf) {
          const other = old && place(old.key) && recorded(place(old.key))[recorded(old).indexOf(row.observation)];
          if (other) like.set(key, leafKey(tree, other));
          continue;
        }
        const cut = key.lastIndexOf('\\'), base = like.get(key.slice(0, cut));
        if (old?.kind !== 'step' || base === undefined) continue;
        like.set(key, base + key.slice(cut));
        const passes = place(key) ? offered(place(key)) : [];
        if (!passes.length || !old.passes.length || !row.expanded) continue;
        const listed = dial ? [] : rows.filter(item => item.parent === key && item.node?.kind === 'iteration' && !item.leaf);
        if (listed.length && passes.length < leastDial) {
          for (const item of listed) {
            const other = passes.find(({ name }) => name === item.node.name);
            if (other) like.set(item.key, other.key);
          }
          continue;
        }
        const seen = dial?.passes[dial.index] ?? listed.find(item => chosen.has(item.key)) ?? listed.find(item => item.expanded);
        if (!seen) continue;
        const next = passes[choose(passes, view.chosen.get(like.get(key)), before !== null)];
        like.set(seen.key, next.key);
        if (passes.length < leastDial) view.open.set(stateKey(next.key), true);
      }
      // The view that the failed-only view gives back has other rows than those on view.
      if (rows === shown) for (const map of [records, frames, dials, boxes]) {
        const moved = [...like].filter(([key, other]) => key !== other && map.has(key)).map(([key, other]) => [key, other, map.get(key)]);
        for (const [key] of moved) map.delete(key);
        for (const [, other, value] of moved) map.set(other, value);
      }
      [current, ...trail] = [current, ...trail].map(key => like.get(key) ?? key);
    }
    // Another iteration of a loop takes the place of the one on view.
    function turn(row, index, turning) {
      const { passes, index: old } = row.dial, { key } = passes[index];
      // The dial stays under the pointer: the frame is not scrolled because the diagram gets smaller, and while the user
      // turns, the loop does not get lower for an iteration with fewer steps.
      canvas.style.minHeight = `${scroll.scrollTop + scroll.clientHeight}px`;
      canvas.style.minWidth = `max(100%, ${scroll.scrollLeft + scroll.clientWidth}px)`;
      const record = dials.get(row.key), { style, offsetHeight } = record.dial.node.parentElement;
      style.minHeight = turning ? `${offsetHeight}px` : '';
      if (turning) held.add(record); else held.delete(record);
      view.chosen.set(row.key, index === passes.length - 1 && !before ? null : key);
      carry(shown, passes[old].key, key);
      paint(true);
    }
    // The failed-only view opens the way to each failure, on entry and when a refresh brings a new one.
    function openWays() {
      for (const { key: exact, failed } of tree.nodes) if (failed) {
        const key = stateKey(exact);
        if (!ways.has(key)) { ways.add(key); view.open.set(key, true); }
      }
    }
    function setCurrent(key) {
      const parents = new Map(shown.map(row => [row.key, row.parent]));
      current = key;
      trail = [];
      for (let parent = parents.get(key); parent != null; parent = parents.get(parent)) trail.push(parent);
      for (const row of shown) {
        attribute(records.get(row.key).node, 'tabindex', row.key === current ? 0 : -1);
        attribute(records.get(row.key).node, 'aria-selected', selected && row.key === current);
      }
      describe(selected ? records.get(current).row : null);
    }
    // The selected row in full. The fields keep their places without one, so that a selection does not move the diagram.
    const fields = Object.fromEntries(['Step', 'Result', 'Started', 'Ended', 'Duration', 'ID', 'Path'].map(label => {
      const group = element('div'), term = element('dt'), value = element('dd');
      term.textContent = label;
      group.append(term, value);
      return [label, { group, term, value }];
    }));
    const badge = element('span', 'result-badge'), list = element('dl');
    fields.Path.group.className = 'tree-path';
    list.append(...Object.values(fields).map(field => field.group));
    details.replaceChildren(list);
    own(() => details.replaceChildren());
    function describe(row) {
      details.toggleAttribute('data-selected', row !== null);
      const seen = row?.observation ?? null, start = seen !== null && tree.isStart(seen), dash = row ? '—' : '';
      text(fields.Step.value, row ? row.unplaced || row.leaf ? rowName(row) : fullName(row) : '');
      if (seen === null) text(fields.Result.value, dash);
      else {
        badge.dataset.result = resultKey(seen);
        text(badge, resultText(seen));
        fields.Result.value.replaceChildren(badge);
      }
      for (const [label, key] of [['Started', 'started_at'], ['Ended', 'ended_at']]) {
        text(fields[label].value, seen === null ? dash : display.tableTimestamp(seen[key], execution.started_at));
      }
      text(fields.Duration.value, seen === null ? dash : display.duration(seen.duration_seconds));
      text(fields.ID.term, start ? 'Observation ID' : 'Statistics ID');
      text(fields.ID.value, seen === null ? dash : start ? seen.observation_id : seen.statistics_id);
      text(fields.Path.value, row ? (seen === null ? row.node?.key : seen.execution_path) ?? '—' : 'Select a step to see its details.');
    }
    describe(null);
    function forget() {
      selected = false;
      describe(null);
      view = untouched();
      before = null;
      failedOnly.setAttribute('aria-pressed', 'false');
      current = null;
      trail = [];
    }
    function keyDown(event, record) {
      if (event.altKey || event.metaKey || event.shiftKey || (event.ctrlKey && !['Home', 'End'].includes(event.key))) return;
      const index = shown.indexOf(record.row), row = record.row, box = event.ctrlKey ? shown : row.box.rows;
      let target;
      if (event.key === 'ArrowDown') target = shown[index + 1];
      else if (event.key === 'ArrowUp') target = shown[index - 1];
      else if (event.key === 'Home') target = box[0];
      else if (event.key === 'End') target = box.at(-1);
      else if (event.key === 'PageDown') target = shown[Math.min(shown.length - 1, index + pageRows)];
      else if (event.key === 'PageUp') target = shown[Math.max(0, index - pageRows)];
      else if (event.key === 'ArrowRight') {
        // An open row, or one with nothing to open, leads to the package it calls, or else to its first step.
        if (row.expandable && !row.expanded) setOpen(row, true);
        else target = shown.find(item => item.parent === row.key && item.box.from === row.key)
          ?? shown.find(item => item.parent === row.key);
      } else if (event.key === 'ArrowLeft') {
        if (row.expanded) setOpen(row, false);
        else target = shown.find(item => item.key === row.parent);
      } else if (event.key === 'Enter' || event.key === ' ') setOpen(row, !row.expanded);
      else return;
      event.preventDefault();
      if (target && target !== row) records.get(target.key).node.focus();
    }

    function createRecord(key) {
      const node = element('div', 'tree-row'), record = { node, row: null };
      record.name = element('span', 'tree-label');
      record.toggle = element('span', 'tree-toggle');
      record.holds = element('span');
      record.failures = element('span', 'tree-failures');
      record.others = element('span');
      record.toggle.append(record.holds, record.failures, record.others);
      record.duration = element('span', 'tree-duration');
      record.badge = element('span', 'tree-result');
      record.mark = icon('', ring, '');
      record.result = element('span', 'visually-hidden');
      record.badge.append(record.mark, record.result);
      record.detail = element('span', 'cell-detail');
      node.dataset.treeRow = '';
      node.setAttribute('role', 'treeitem');
      node.append(record.name, record.duration, record.badge, record.toggle, record.detail);
      // The pointer opens a row by its button; assistive technology may click the row itself, a click without a count.
      record.toggle.addEventListener('click', () => { setOpen(record.row, !record.row.expanded); });
      node.addEventListener('click', event => { if (event.target === node && !event.detail) setOpen(record.row, !record.row.expanded); });
      node.addEventListener('keydown', event => keyDown(event, record));
      node.addEventListener('focus', () => {
        selected = true;
        setCurrent(record.row.key);
        if (details.getAttribute('tabindex') !== null) details.scrollTop = 0;   // it scrolls
      });
      records.set(key, record);
      return record;
    }
    function icon(className, ...shapes) {
      const [node, ...paths] = ['svg', ...shapes].map((_, index) =>
        document.createElementNS('http://www.w3.org/2000/svg', index ? 'path' : 'svg'));
      for (const [name, value] of [['class', className], ['viewBox', '0 0 16 16'], ['fill', 'none'], ['stroke', 'currentColor'],
        ['stroke-width', '1.3'], ['stroke-linejoin', 'round'], ['stroke-linecap', 'round'], ['aria-hidden', 'true']]) {
        node.setAttribute(name, value);
      }
      paths.forEach((path, index) => path.setAttribute('d', shapes[index]));
      node.append(...paths);
      return node;
    }
    // A parcel, so that a package is not taken for a container.
    const packageIcon = () => icon('tree-icon', 'M8 1.5l6 3v7l-6 3-6-3v-7zM2 4.5l6 3 6-3M8 7.5v7M5 3l6 3');
    function createBox(key) {
      const node = element('div', 'tree-branch'), box = element('div', 'tree-box'), calls = element('div', 'tree-calls');
      box.setAttribute('role', 'tree');
      node.append(box);
      const record = { node, box, calls, line: null, size: null };
      boxes.set(key, record);
      boxOf.set(box, record);
      observer?.observe(box);
      return record;
    }
    function dropBox(key, record) {
      observer?.unobserve(record.box);
      record.node.remove();
      record.line?.remove();
      boxes.delete(key);
    }

    function rowName({ node: place, unplaced, observation, leaf }) {
      if (unplaced) return 'Unplaced observations';
      if (leaf) return (tree.isStart(observation) ? observation.source_name : observation.name) || '(no name)';
      // A package goes by its file, as far as the rows agree on one: its own name is often left at Package1.
      const [file] = place.packages.size === 1 ? place.packages : [];
      return place.kind === 'iteration' ? `Iteration ${place.name}` : file ?? place.name;
    }
    // For assistive technology, with the name in the path as well: several packages may be of one file.
    function fullName(row) {
      const name = rowName(row), own = row.node?.kind === 'step' ? row.node.name : name;
      return name === own || name === `${own}.dtsx` ? name : `${name} (${own})`;
    }
    // What a recorded row says of its end: a result, or for a package start its recording state. Never that it runs.
    const resultKey = seen => tree.isStart(seen) ? seen.state : seen.result === null ? ''
      : seen.result.name === 'unknown' ? 'unknown' : String(seen.result.code);
    // The same for the colours of a line and its box: a recorded result only.
    const resultOf = ({ observation }) => observation && !tree.isStart(observation) ? resultKey(observation) : '';
    const resultText = seen => tree.isStart(seen) ? seen.state === 'complete' ? 'Start/end recorded' : 'End unconfirmed'
      : seen.result === null ? 'No result recorded' : formatCode(seen.result);
    const time = value => value === null ? 'not recorded' : display.tableTimestamp(value, execution.started_at);
    const rowTitle = ({ observation }) => observation
      ? `Started ${time(observation.started_at)}\nEnded ${time(observation.ended_at)}` : '';
    // What a row says about its package, unless its paths prove that it belongs to the package of its box.
    function recordedIn(observation, box) {
      if (!observation) return [];
      const { key, packages } = box.rows[0].node, name = observation.package_name;
      if (name === null) return ['Package not recorded'];
      if (packages.size !== 1 || !packages.has(name)) return [`recorded in ${name}`];
      return tree.owners.get(observation) === key ? [] : [uncertain];
    }
    // What a row holds in its own box, and the packages called from there: the text of the button that opens it. The
    // failed iterations come right after all iterations, so that they are not taken for failed packages.
    function holds({ node: place, observation, leaf, steps }, isHead) {
      if (!place || leaf) return [];
      const seen = observation ? 0 : recorded(place).length;
      return [[place.iterations, 'iteration', 'iterations'], [place.failedIterations, 'failed', 'failed'],
        [seen, 'observation', 'observations'], [isHead ? 0 : steps, 'step', 'steps'], [isHead ? 0 : place.inside, 'package', 'packages']]
        .filter(([value]) => value).map(([value, one, many]) => count(value, one, many));
    }
    function rowDetail(row, held) {
      const { node: place, unplaced, observation, leaf, box } = row;
      if (unplaced) return `${count(unplaced.length, 'observation', 'observations')} without a usable execution path`;
      if (leaf) {
        const id = tree.isStart(observation) ? `Observation ID ${observation.observation_id}`
          : `Statistics ID ${observation.statistics_id}`;
        return [id, ...(place ? recordedIn(observation, box)
          : [observation.execution_path === null ? 'no execution path' : `path ${observation.execution_path}`])].join(' · ');
      }
      return rowNotes(row, held).join(' · ');
    }
    function rowNotes({ node: place, observation, box }, held) {
      const { packages } = place;
      const parts = packages.size > 1 ? [...packages].filter(name => name !== null) : [];
      if (place.uncertain) parts.push(uncertain);
      parts.push(...recordedIn(observation, box).filter(part => !parts.includes(part)));
      parts.push(...held);
      if (place.iterations && page.meta.has_more) parts.push('partial data');
      if (place.kind === 'iteration' && place.failed) parts.push(failureRecorded);
      if (place.unconfirmed && (place.iterations || place.kind === 'iteration')) {
        parts.push(`${count(place.unconfirmed, 'package start', 'package starts')} without a confirmed end`);
      }
      // An ancestor without a recorded row of its own may well have ended.
      if (place.kind === 'step' && !recorded(place).length) parts.push('No observation loaded');
      return parts;
    }
    // Another iteration leaves most rows of a large diagram as they are.
    const same = (row, last) => last !== null && ['node', 'observation', 'level', 'position', 'size', 'expandable', 'expanded', 'steps']
      .every(key => row[key] === last[key]) && (row === row.box.rows[0]) === (last === last.box.rows[0]);
    function paintRow(row, turned) {
      const record = records.get(row.key) ?? createRecord(row.key), { node } = record, { observation } = row, last = record.row;
      record.row = row;
      if (turned && same(row, last)) return node;
      attribute(node, 'aria-level', row.level);
      attribute(node, 'aria-posinset', row.position);
      attribute(node, 'aria-setsize', row.size);
      attribute(node, 'aria-expanded', row.expandable ? row.expanded : null);
      text(record.name, rowName(row));
      const isHead = row === row.box.rows[0], isPackage = isHead && !row.unplaced;
      if (isPackage && !record.icon) node.append(record.icon = packageIcon());
      else if (!isPackage && record.icon) { record.icon.remove(); record.icon = null; }
      const held = holds(row, isHead), button = row.expandable && !isHead, failures = button && row.node?.failedIterations ? 1 : 0;
      record.toggle.hidden = !row.expandable;
      const [first = '', ...others] = button ? held : [];
      text(record.holds, first);
      text(record.failures, others.slice(0, failures).map(part => ` · ${part}`).join(''));
      text(record.others, others.slice(failures).map(part => ` · ${part}`).join(''));
      text(record.detail, rowDetail(row, button ? [] : held));
      record.detail.hidden = record.detail.textContent === '';
      const title = rowTitle(row);
      if (node.title !== title) node.title = title;
      // A row without a result is shown as such: it does not say that the step is still running.
      record.badge.hidden = record.duration.hidden = !observation;
      text(record.duration, observation ? display.duration(observation.duration_seconds) : '');
      const words = observation ? resultText(observation) : '', key = observation ? resultKey(observation) : '';
      text(record.result, words);
      if (record.badge.title !== words) record.badge.title = words;
      if (record.badge.dataset.result !== key) {
        record.badge.dataset.result = key;
        record.mark.children[1].setAttribute('d', marks[key] ?? '');
      }
      return node;
    }

    // Puts the nodes in order, moving only those out of place, so the others keep focus and scroll.
    function arrange(parent, nodes) {
      let anchor = parent.firstChild;
      for (const node of nodes) {
        if (node !== anchor) parent.insertBefore(node, anchor);
        anchor = node.nextSibling;
      }
    }
    // What the dial of an open loop says of the iteration on view. Its time is that between the first start and the last end
    // recorded in it, as an iteration has none of its own.
    function paintDial(row, turned) {
      const { passes, index } = row.dial, pass = passes[index];
      let record = dials.get(row.key);
      if (!record) {
        record = { row };
        record.dial = mountDial(document, { onTurn: (next, turning) => turn(record.row, next, turning), onSettle() {
          held.delete(record);
          const { style } = record.dial.node.parentElement;
          if (!style.minHeight) return;
          style.minHeight = '';
          draw();
        } });
        dials.set(row.key, record);
      }
      const last = record.last;
      record.row = record.last = row;
      if (turned && last?.node === row.node && last.dial.index === index) return record.dial.node;
      record.dial.update({ passes, index, name: rowName(row), of: row.node.passes.at(-1).name,
        time: pass.span === null ? '—' : display.duration(pass.span),
        value: [pass.span === null ? 'time not recorded' : `${display.duration(pass.span)} from first start to last end`,
          ...(pass.failed ? ['failure recorded'] : [])].join(', '),
        notes: rowNotes({ node: pass, observation: null, box: row.box }, []).filter(note => note !== failureRecorded).join(' · ') });
      return record.dial.node;
    }
    // A row that holds others in its box has a frame around it and them, closed or open, so that opening it moves no row
    // that is on view. A closed iteration, one of many, looks like any other row (`data-plain`).
    function arrangeRows(box, { rows: [head, ...rows] }, turned) {
      const top = { level: head.level, depth: 0, node: box, items: [paintRow(head, turned)] }, all = [top], around = [top];
      if (head.dial) top.dial = paintDial(head, turned);
      // The dial of a loop stands above what its iteration holds, below the loop's own rows.
      const put = (outer, { iteration }, node) => { if (iteration) outer.dialAt ??= outer.items.length; outer.items.push(node); };
      for (const row of rows) {
        while (around.at(-1).level >= row.level && around.length > 1) around.pop();
        const outer = around.at(-1), node = paintRow(row, turned);
        if (!row.expandable) { put(outer, row, node); continue; }
        const frame = frames.get(row.key) ?? element('div', 'tree-frame'), depth = outer.depth + 1;
        frames.set(row.key, frame);
        if (frame.dataset.depth !== String(depth)) { frame.dataset.depth = depth; frame.style.setProperty?.('--tree-depth', depth); }
        frame.toggleAttribute('data-plain', row.node?.kind === 'iteration' && !row.expanded);
        put(outer, row, frame);
        around.push({ level: row.level, depth, node: frame, items: [node], dial: row.dial && paintDial(row, turned) });
        all.push(around.at(-1));
      }
      for (const { node, items, dial, dialAt = items.length } of all) {
        if (dial) items.splice(dialAt, 0, dial);
        arrange(node, items);
      }
    }
    const letGo = () => { canvas.style.minHeight = canvas.style.minWidth = ''; };
    // What a new tree, or the view given back, keeps of the rows that were on view last. A loop that follows its newest
    // iteration stays at the one that holds the selected row, or that the user is turning at. One that changes between a
    // list and a dial keeps the iteration that was open, the one with the selected row before others. Outer loops come first.
    function keepOnView() {
      const { onView: rows } = view, chosen = selected ? new Set([current, ...trail]) : new Set();
      for (const row of rows) {
        const place = row.node?.kind === 'step' && !row.leaf && row.expanded ? tree.places.get(row.key) : null;
        if (!place?.passes.length) continue;
        const seen = row.dial?.passes[row.dial.index], many = offered(place).length >= leastDial;
        const inside = rows.filter(item => item.parent === row.key);
        if (!seen) {
          const listed = many ? inside.filter(item => item.node?.kind === 'iteration' && !item.leaf) : [];
          const open = listed.find(item => chosen.has(item.key)) ?? listed.find(item => item.expanded);
          if (open) view.chosen.set(row.key, open.key);
        } else if (!many) view.open.set(stateKey(seen.key), true);
        else if (view.chosen.get(row.key) === null && place.passes.at(-1).key !== seen.key) {
          const stays = dials.get(row.key)?.dial.isTurning() || inside.some(item => item.iteration && chosen.has(item.key));
          if (stays && tree.places.has(seen.key)) view.chosen.set(row.key, seen.key);
          else carry(rows, seen.key, place.passes.at(-1).key);
        }
      }
    }
    // The focused row keeps the focus; if it is gone, its nearest ancestor still on view takes it.
    function paint(turned = false) {
      const active = document.activeElement, focused = canvas.contains(active);
      const place = focused && active.dataset.treeRow === '' ? position(active) : null;
      if (!turned && !held.size) letGo();
      const roots = diagram(tree, { ...view, failedOnly: before !== null });
      shown = [];
      drawn = [];
      const pending = roots.toReversed();
      while (pending.length) {
        const box = pending.pop();
        drawn.push(box);
        for (const row of box.rows) {
          row.box = box;
          shown.push(row);
          // The first one on view is the choice until the user makes one, whatever a refresh brings; so is the one that
          // took the place of a choice that is gone.
          const pass = row.dial?.passes[row.dial.index], choice = view.chosen.get(row.key);
          if (pass && choice !== pass.key && (choice !== null || before)) view.chosen.set(row.key, pass.failed ? pass.key : null);
        }
        pending.push(...box.boxes.toReversed());
      }
      const keys = new Set(shown.map(row => row.key)), boxKeys = new Set(drawn.map(box => box.key));
      view.onView = shown;
      const kept = [current, ...trail].find(key => keys.has(key)) ?? shown[0].key;
      if (forest.parentElement !== canvas) canvas.replaceChildren(lines, forest);
      for (const [key, record] of records) if (!keys.has(key)) { record.node.remove(); records.delete(key); }
      for (const [key, record] of boxes) if (!boxKeys.has(key)) dropBox(key, record);
      const rows = new Map(shown.map(row => [row.key, row])), called = new Map();
      // The calling step with all that holds it, so that the iterations of a loop are told apart. A single first package goes unsaid.
      const callerName = head => {
        const names = [];
        for (let below = head, row = rows.get(head.parent); row; below = row, row = rows.get(row.parent)) {
          if (below.iteration) names.unshift(`Iteration ${below.iteration.name}`);
          if (below === head || row.parent !== null || tree.root.children.length > 1) names.unshift(fullName(row));
        }
        return names.join(', ');
      };
      for (const box of drawn) {
        const record = boxes.get(box.key) ?? createBox(box.key), [head] = box.rows;
        attribute(record.box, 'aria-label', head.unplaced ? 'Unplaced observations'
          : `Package ${fullName(head)}${box.from === null ? '' : `, called by ${callerName(head)}`}`);
        if (box.from !== null) called.set(box.from, [...called.get(box.from) ?? [], fullName(head)]);
        record.box.dataset.result = tree.isStart(head.observation) ? head.observation.state : resultOf(head);
        arrangeRows(record.box, box, turned);
      }
      // The rows of a frame that goes have left it by now.
      const framed = new Set(shown.filter(row => row.expandable && row !== row.box.rows[0]).map(row => row.key));
      for (const [key, frame] of frames) if (!framed.has(key)) { frame.remove(); frames.delete(key); }
      for (const [key, { dial }] of [...dials]) if (!rows.get(key)?.dial) {
        if (dial.node.parentElement) dial.node.parentElement.style.minHeight = '';
        dropDial(key);
      }
      for (const box of drawn) {
        const record = boxes.get(box.key);
        arrange(record.calls, box.boxes.map(called => boxes.get(called.key).node));
        if (box.boxes.length && !record.calls.parentElement) record.node.append(record.calls);
        else if (!box.boxes.length) record.calls.remove();
      }
      arrange(forest, roots.map(box => boxes.get(box.key).node));
      for (const { key } of shown) {
        const record = records.get(key), names = called.get(key);
        attribute(record.node, 'data-calls', names ? '' : null);
        // What the line says to the eye.
        if (names && !record.called) record.node.append(record.called = element('span', 'visually-hidden'));
        else if (!names && record.called) { record.called.remove(); record.called = null; }
        if (names) text(record.called, `calls ${names.join(', ')}`);
      }
      // What there is to do: to close what stands open below the top, else to open again what was closed.
      const open = shown.some(row => row.expanded && row.parent !== null);
      text(collapse, open ? 'Collapse all' : 'Expand packages');
      hide(collapse, !open && !shown.some(row => row.collapsed));
      setCurrent(kept);
      const { node } = records.get(kept);
      // A dial hands on the focus of a button that goes.
      if (focused && !canvas.contains(document.activeElement)) (canvas.contains(active) ? active : node).focus({ preventScroll: true });
      draw();
      // Keep the focused row, or its stand-in, in the frame when it moves; one the reader has panned away from stays there.
      if (!place?.seen) return;
      const now = position(node);
      if (now.left !== place.left || now.top !== place.top) reveal(node);
    }
    // A button that goes leaves its focus to the diagram.
    function hide(button, value) {
      if (value && document.activeElement === button) scroll.focus({ preventScroll: true });
      button.hidden = value;
    }
    function position(node) {
      const frame = scroll.getBoundingClientRect(), row = node.getBoundingClientRect();
      const left = row.left - frame.left, top = row.top - frame.top;
      return { left, top, seen: left < scroll.clientWidth && left + row.width > 0 && top < scroll.clientHeight && top + row.height > 0 };
    }
    function reveal(node) {
      const frame = scroll.getBoundingClientRect(), row = node.getBoundingClientRect();
      const shift = (start, size, room) => start < 0 ? start : Math.min(start, Math.max(0, start + size - room));
      scroll.scrollLeft += shift(row.left - frame.left, row.width, scroll.clientWidth);
      scroll.scrollTop += shift(row.top - frame.top, row.height, scroll.clientHeight);
    }
    // The frame takes what the window has left below its top, so that both ends of it are on view on a page not scrolled.
    // A path too long for the strip above it scrolls there, by the keyboard as well.
    function fit() {
      if (panel.hidden) return;
      const room = window.innerHeight - scroll.getBoundingClientRect().top - window.scrollY - belowFrame;
      const stop = details.scrollHeight > details.clientHeight || document.activeElement === details;
      scroll.style.maxHeight = outside ? '' : `${Math.max(leastHeight, Math.floor(room))}px`;
      attribute(details, 'tabindex', stop ? 0 : null);
    }
    // Lets the panel fill the browser window; the rest of the page takes no focus and no press meanwhile.
    function fill(value) {
      if (value === (outside !== null)) return;
      panel.toggleAttribute('data-expanded', value);
      letGo();
      text(expand, value ? 'Restore view' : 'Expand view');
      if (value) {
        outside = [];
        for (let node = panel; node !== document.body && node.parentElement; node = node.parentElement) {
          const holder = node.parentElement, stop = holder.getAttribute('tabindex');
          for (const other of holder.children) if (other !== node && !other.inert) {
            other.inert = true;
            outside.push(() => { other.inert = false; });
          }
          // The tab panel around it is a focus stop of its own.
          if (stop !== null) { holder.removeAttribute('tabindex'); outside.push(() => holder.setAttribute('tabindex', stop)); }
        }
        if (!panel.contains(document.activeElement)) expand.focus({ preventScroll: true });
      } else {
        for (const giveBack of outside) giveBack();
        outside = null;
      }
      fit();
    }
    // Puts every called box beside its row, or below the one before it, and joins the two with a line. As no line runs
    // upwards, lines that overlap or nearly touch keep apart when the upper one turns further right, each in a lane of its own.
    function draw() {
      if (!drawn.length || panel.hidden) return;
      const style = node => window.getComputedStyle(node), first = boxes.get(drawn[0].key).node;
      const gap = parseFloat(style(forest).rowGap) || 0, room = parseFloat(style(first).columnGap) || 0;
      // Heights inside a box do not depend on where the box is, so one pass reads them all.
      const sizes = new Map(drawn.map(box => {
        const record = boxes.get(box.key), frame = record.size = record.box.getBoundingClientRect(), measure = from => {
          const row = records.get(from).node.getBoundingClientRect();
          return { from, start: row.top - frame.top + Math.min(row.height / 2, 16),
            inset: frame.left + frame.width - row.left - row.width, end: 0, lane: 1, boxes: 0 };
        };
        return [box.key, { height: frame.height, head: measure(box.key).start,
          lines: [...new Set(box.boxes.map(called => called.from))].map(measure) }];
      }));
      // The boxes a box calls come after it, so going backwards knows their extent.
      for (const box of drawn.toReversed()) {
        const size = sizes.get(box.key), callers = new Map(size.lines.map(line => [line.from, line]));
        let bottom = null;
        for (const called of box.boxes) {
          const child = sizes.get(called.key), line = callers.get(called.from), free = bottom === null ? 0 : bottom + gap;
          const top = Math.max(free, line.start - child.head);
          line.boxes += 1;
          child.margin = top - free;
          line.end = top + child.head;
          bottom = top + child.extent;
        }
        size.extent = Math.max(size.height, bottom ?? 0);
        for (let index = size.lines.length - 2; index >= 0; index -= 1) {
          const [line, next] = size.lines.slice(index, index + 2);
          if (next.start <= line.end + laneWidth) line.lane = next.lane + 1;
        }
        const lanes = Math.max(1, ...size.lines.map(line => line.lane));
        size.width = Math.max(room, Math.min(lanesWidth, (lanes + 1) * laneWidth));
        size.step = size.width / (lanes + 1);
      }
      for (const box of drawn) {
        const record = boxes.get(box.key), size = sizes.get(box.key);
        record.node.style.marginTop = size.margin ? `${size.margin}px` : '';
        record.calls.style.marginLeft = size.width > room ? `${size.width - room}px` : '';
      }
      const area = canvas.getBoundingClientRect(), places = new Map(drawn.map(box => {
        const { left, top, width } = boxes.get(box.key).box.getBoundingClientRect();
        return [box.key, { left: left - area.left, right: left + width - area.left, top: top - area.top }];
      }));
      for (const box of drawn) {
        const size = sizes.get(box.key), from = places.get(box.key), callers = new Map(size.lines.map(line => [line.from, line]));
        for (const called of box.boxes) {
          const record = boxes.get(called.key), line = callers.get(called.from), to = places.get(called.key);
          if (!record.line) {
            record.line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            lines.append(record.line);
          }
          attribute(record.line, 'd', `M${from.right} ${from.top + line.start}H${from.right + size.step * line.lane}`
            + `V${to.top + sizes.get(called.key).head}H${to.left}`);
          // Lines that share their way out of one row, or lie too close together, take no result's colour; the boxes show each.
          record.line.dataset.result = line.boxes > 1 || size.step < colourWidth ? '' : resultOf(called.rows[0]);
          const caller = records.get(called.from);
          attribute(caller.node, 'data-calls', record.line.dataset.result);
          // The dot goes to the edge of the box as measured: the zoom of the page rounds the borders of the frames between.
          if (caller.inset !== line.inset) {
            caller.inset = line.inset;
            caller.node.style.setProperty('--tree-inset', `${line.inset}px`);
          }
        }
      }
      markPannable();
    }
    // Something to drag: the diagram is larger than its frame.
    function markPannable() {
      const pannable = drawn.length > 0 && (scroll.scrollWidth > scroll.clientWidth || scroll.scrollHeight > scroll.clientHeight);
      scroll.toggleAttribute('data-pannable', pannable);
    }
    // What stands above the frame moves it without changing its size, so the page around it is watched as well, and the
    // details for a path that outgrows their strip. The lines are drawn again once a box has another size than they were
    // drawn for, as with another size of the text.
    let observer = null;
    if (window.ResizeObserver) {
      let frame = null, stale = false;
      // Even a fraction of a pixel, as from the zoom of the page, adds up over many boxes; less than this is rounding.
      const differ = (a, b) => Math.abs(a - b) > 0.005;
      const resized = ({ target, borderBoxSize: [now] }) => {
        const size = boxOf.get(target)?.size;
        return size && (differ(now.inlineSize, size.width) || differ(now.blockSize, size.height));
      };
      observer = new window.ResizeObserver(entries => {
        stale ||= entries.some(resized);
        frame ??= window.requestAnimationFrame(() => {
          const again = stale;
          frame = null;
          stale = false;
          fit();
          if (again) draw(); else markPannable();
        });
      });
      for (const node of [scroll, root, list]) observer.observe(node);
      own(() => { observer.disconnect(); if (frame !== null) window.cancelAnimationFrame(frame); });
    }
    listen(window, 'resize', fit);
    listen(details, 'blur', fit);
    function dropDial(key) {
      const record = dials.get(key);
      record.dial.dispose();
      dials.delete(key);
      if (held.delete(record) && !held.size) letGo();
    }
    function dropDials() {
      for (const key of [...dials.keys()]) dropDial(key);
      letGo();
    }
    function clearDiagram(message) {
      const focused = canvas.contains(document.activeElement);
      dropDials();
      records.clear();
      frames.clear();
      for (const [key, record] of boxes) dropBox(key, record);
      lines.replaceChildren();
      forest.replaceChildren();
      shown = [];
      drawn = [];
      tree = null;
      describe(null);
      const note = element('p', 'empty-state');
      note.textContent = message;
      canvas.replaceChildren(note);
      scroll.removeAttribute('data-pannable');
      if (focused && execution !== null) toggle.focus({ preventScroll: true });
    }
    const emptyMessage = () => page.meta.availability === 'not-recorded'
      ? 'No executable observations recorded. Logging was disabled.'
      : `No executable observations. Recording coverage is unknown.${metadata.capabilities.events
        ? ' The Events tab may show why.' : ''}`;

    // Offered once a failed iteration is loaded, and until it is off again.
    const offerFailed = () => hide(failedOnly, !tree?.failedIterations && !before);
    listen(retry, 'click', () => { if (!busy) actions.retry(); });
    listen(expand, 'click', () => { if (tree) fill(outside === null); });
    listen(document, 'keydown', event => {
      if (event.key !== 'Escape' || outside === null || event.defaultPrevented) return;
      event.preventDefault();
      fill(false);
    });
    listen(failedOnly, 'click', () => {
      if (before) {
        [view, before] = [before, null];
        if (tree) keepOnView();
      }
      else if (!tree) return;
      else {
        [view, before] = [{ ...view, open: new Map(view.open), chosen: new Map(view.chosen) }, view];
        ways.clear();
        openWays();
      }
      failedOnly.setAttribute('aria-pressed', String(before !== null));
      if (tree) paint();
      offerFailed();
    });
    listen(collapse, 'click', () => {
      if (!tree) return;
      if (shown.some(row => row.expanded && row.parent !== null)) {
        view = { ...view, open: new Map(), collapsed: true };
        if (before) for (const { key } of tree.nodes) ways.add(stateKey(key));
      } else {
        // What the user opened stays open.
        view = { ...view, open: new Map([...view.open].filter(([, open]) => open)), collapsed: false };
        if (before) { ways.clear(); openWays(); }
      }
      paint();
    });

    return {
      render(state, isBusy, nextExecution) {
        busy = isBusy;
        const hidden = panel.hidden, next = hidden ? null : state.page, error = hidden ? null : state.error;
        retry.disabled = failedOnly.disabled = collapse.disabled = expand.disabled = hidden;
        retry.setAttribute('aria-disabled', String(busy));
        // While the calls are read again their last failure says nothing.
        const callsError = hidden || busy ? null : state.callsError, nextCalls = hidden ? null : state.calls;
        hide(retry, !error && !callsError && !(busy && !retry.hidden && !hidden));
        scroll.setAttribute('aria-busy', String(!hidden && busy));
        notice.textContent = hidden ? '' : state.notice;
        reserveSpace(!hidden && state.phase === 'loading' && next === null, page !== null);
        // Times are shorter on the day the execution started, so another start repaints the same rows.
        const changed = next !== page || nextCalls !== calls || nextExecution?.started_at !== execution?.started_at;
        // Choices and the place of the focus belong to one execution, and to data the reader may still see.
        const none = next?.data.length === 0 && !nextCalls?.data.length && !busy;
        if (nextExecution?.execution_id !== execution?.execution_id || (error && !next) || none) forget();
        // The rows of another execution can have the same places: the focus does not pass from one to the other.
        if (execution && nextExecution && nextExecution.execution_id !== execution.execution_id
            && canvas.contains(document.activeElement)) scroll.focus({ preventScroll: true });
        execution = nextExecution;
        page = next;
        calls = nextCalls;
        const problem = errorLabel(error);
        const some = page?.data.length || (page && calls?.data.length);
        if (!some) fill(false);
        if (some) {
          if (changed || !tree) {
            tree = buildTree(page.data, calls?.data);
            keepOnView();
            if (before) openWays();
            paint();
          }
        } else clearDiagram(hidden ? '' : page ? emptyMessage() : problem || 'Loading the tree…');
        offerFailed();
        if (!tree) hide(collapse, true);
        hide(expand, !tree);
        hide(details, !tree);
        const info = page?.data.length ? count(page.data.length, 'observation', 'observations') : '';
        text(partial, page?.meta.has_more ? `Partial data: ${info} loaded in statistics-ID order; more were found during this read.` : '');
        partial.hidden = !page?.meta.has_more;
        // The page starts with those without a confirmed end, so only a page full of them can leave some out.
        const more = calls?.meta.has_more && `More package starts are recorded${calls.data.at(-1).state === 'incomplete'
          ? ', perhaps some without a confirmed end' : ''}`;
        const notes = [info, callsError && `Package starts unavailable${calls ? '. Previous ones shown' : ''}`, more,
          calls?.meta.has_unidentified_starts && 'Some package starts have no ID and are not shown'].filter(Boolean).join(' · ');
        text(status, hidden ? '' : error && page ? `⚠ Request failed. Previous tree shown. ${notes}`
          : problem || (page ? notes : 'Loading the tree…'));
        const observed = page && `First page observed ${display.timestamp(page.meta.generated_at)}`;
        status.title = hidden ? '' : [observed, problem || errorLabel(callsError)].filter(Boolean).join(' · ');
        if (error && !page) status.dataset.error = ''; else delete status.dataset.error;
        fit();
      },
      dispose() {
        reserveSpace(false);
        fill(false);
        disposeParts();
        dropDials();
        records.clear();
        frames.clear();
        boxes.clear();
        shown = drawn = [];
        tree = page = calls = execution = null;
        retry.disabled = failedOnly.disabled = collapse.disabled = expand.disabled = true;
        retry.hidden = failedOnly.hidden = collapse.hidden = expand.hidden = partial.hidden = true;
        partial.textContent = '';
        status.title = '';
      },
    };
  });
}
