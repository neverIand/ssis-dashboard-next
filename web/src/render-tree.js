import { createDisplay, errorLabel } from './display.js';
import { reserveLoadingSpace } from './loading-space.js';
import { resultBadge } from './render-observations.js';
import { mountParts } from './mount-parts.js';
import { mountPan } from './pan.js';
import { buildTree, diagram, recorded } from './tree.js';

const pageRows = 10;
const laneWidth = 8, lanesWidth = 320;   // px between two lines side by side, while all of them fit in this width
const uncertain = 'Package start uncertain';
const colourWidth = 3;   // px between two lines below which one would cover the colour of the other

// The Tree tab's diagram: a box for each package, joined by a line to the row that calls it. The rows are its only focus
// stops: Up, Down and the Page keys go through all rows, Right and Left open and close a row or follow a call.
export function mountTree(root, { metadata, actions }) {
  return mountParts((own, disposeParts) => {
    const document = root.ownerDocument, window = document.defaultView, get = key => root.querySelector(`[data-tree-${key}]`);
    const toggle = get('toggle'), panel = get('panel'), status = get('status'), retry = get('retry'), notice = get('notice');
    const partial = get('partial'), scroll = get('scroll'), canvas = get('diagram'), failedOnly = get('failed');
    const about = get('current');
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
    // The user's own opening and closing, by row key, kept across refreshes; the failed-only view keeps its own.
    const choices = { all: new Map(), failed: new Map() }, records = new Map(), boxes = new Map();
    let shown = [], drawn = [], tree = null, page = null, calls = null, execution = null, onlyFailed = false, busy = true;
    // The row that takes the focus on entry, and its ancestors, nearest first: they stand in for it once it is gone.
    let current = null, trail = [], ids = 0;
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
      choices[onlyFailed ? 'failed' : 'all'].set(row.key, value);
      paint();
    }
    function setCurrent(key) {
      const parents = new Map(shown.map(row => [row.key, row.parent]));
      current = key;
      trail = [];
      for (let parent = parents.get(key); parent != null; parent = parents.get(parent)) trail.push(parent);
      for (const row of shown) attribute(records.get(row.key).node, 'tabindex', row.key === current ? 0 : -1);
    }
    // What the pointer reads in a row's tooltip, below the diagram for the row that has the focus.
    function describe(row) {
      text(about, row ? [rowName(row), ...rowTitle(row)].join(' · ') : '');
    }
    function forget() {
      describe(null);
      choices.all.clear();
      choices.failed.clear();
      onlyFailed = false;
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
        // An open row leads to the package it calls, or else to its first step.
        if (row.expanded) target = shown.find(item => item.parent === row.key && item.box.from === row.key)
          ?? shown.find(item => item.parent === row.key);
        else setOpen(row, true);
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
      record.toggle = element('span', 'tree-toggle');
      record.name = element('span', 'tree-label');
      record.duration = element('span', 'tree-duration');
      record.badge = element('span', 'result-badge');
      record.detail = element('span', 'cell-detail');
      node.dataset.treeRow = '';
      node.setAttribute('role', 'treeitem');
      node.append(record.toggle, record.name, record.duration, record.badge, record.detail);
      // The pointer opens a row by its arrow; assistive technology may click the row itself, a click without a count.
      record.toggle.addEventListener('click', () => { setOpen(record.row, !record.row.expanded); });
      node.addEventListener('click', event => { if (event.target === node && !event.detail) setOpen(record.row, !record.row.expanded); });
      node.addEventListener('keydown', event => keyDown(event, record));
      node.addEventListener('focus', () => { setCurrent(record.row.key); describe(record.row); });
      records.set(key, record);
      return record;
    }
    // A parcel, so that a package is not taken for a container.
    function packageIcon() {
      const [icon, shape] = ['svg', 'path'].map(tag => document.createElementNS('http://www.w3.org/2000/svg', tag));
      for (const [name, value] of [['class', 'tree-icon'], ['viewBox', '0 0 16 16'], ['fill', 'none'], ['stroke', 'currentColor'],
        ['stroke-width', '1.3'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) icon.setAttribute(name, value);
      shape.setAttribute('d', 'M8 1.5l6 3v7l-6 3-6-3v-7zM2 4.5l6 3 6-3M8 7.5v7M5 3l6 3');
      icon.append(shape);
      return icon;
    }
    function createBox(key) {
      const node = element('div', 'tree-branch'), box = element('div', 'tree-box'), calls = element('div', 'tree-calls');
      box.setAttribute('role', 'tree');
      box.id = `tree-box-${ids += 1}`;
      node.append(box);
      const record = { node, box, calls, line: null };
      boxes.set(key, record);
      return record;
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
    // The code of a recorded result; a package start has a recording state instead.
    const resultOf = ({ observation }) => observation && !tree.isStart(observation) ? observation.result?.code ?? '' : '';
    const time = value => value === null ? 'not recorded' : display.tableTimestamp(value, execution.started_at);
    const rowTitle = ({ node: place, observation }) => observation ? [`Started ${time(observation.started_at)}`,
      `Ended ${time(observation.ended_at)}`, ...(observation.execution_path === null ? [] : [observation.execution_path])]
      : place ? [place.key] : [];
    // What a row says about its package, unless its paths prove that it belongs to the package of its box.
    function recordedIn(observation, box) {
      if (!observation) return [];
      const { key, packages } = box.rows[0].node, name = observation.package_name;
      if (name === null) return ['Package not recorded'];
      if (packages.size !== 1 || !packages.has(name)) return [`recorded in ${name}`];
      return tree.owners.get(observation) === key ? [] : [uncertain];
    }
    function rowDetail({ node: place, unplaced, observation, leaf, box }) {
      if (unplaced) return `${count(unplaced.length, 'observation', 'observations')} without a usable execution path`;
      if (leaf) {
        const id = tree.isStart(observation) ? `Observation ID ${observation.observation_id}`
          : `Statistics ID ${observation.statistics_id}`;
        return [id, ...(place ? recordedIn(observation, box)
          : [observation.execution_path === null ? 'no execution path' : `path ${observation.execution_path}`])].join(' · ');
      }
      const { packages } = place;
      const parts = packages.size > 1 ? [...packages].filter(name => name !== null) : [];
      if (place.uncertain) parts.push(uncertain);
      parts.push(...recordedIn(observation, box).filter(part => !parts.includes(part)));
      if (place.iterations) {
        parts.push(count(place.iterations, 'observed iteration', 'observed iterations'),
          `${display.count(place.failedIterations)} with recorded failures`);
        if (place.calls) parts.push(count(place.calls, 'package', 'packages'));
        if (page.meta.has_more) parts.push('partial data');
      }
      if (place.kind === 'iteration' && place.failed) parts.push('Failure recorded');
      if (place.unconfirmed && (place.iterations || place.kind === 'iteration')) {
        parts.push(`${count(place.unconfirmed, 'package start', 'package starts')} without a confirmed end`);
      }
      if (!observation && recorded(place).length) parts.push(count(recorded(place).length, 'observation', 'observations'));
      // An ancestor without a recorded row of its own may well have ended.
      if (place.kind === 'step' && !recorded(place).length) parts.push('No observation loaded');
      return parts.join(' · ');
    }
    function paintRow(row) {
      const record = records.get(row.key) ?? createRecord(row.key), { node } = record, { observation } = row;
      record.row = row;
      attribute(node, 'aria-level', row.level);
      attribute(node, 'aria-posinset', row.position);
      attribute(node, 'aria-setsize', row.size);
      attribute(node, 'aria-expanded', row.expandable ? row.expanded : null);
      if (record.level !== row.level) { record.level = row.level; node.style.setProperty?.('--tree-level', row.level); }
      text(record.name, rowName(row));
      const isPackage = row === row.box.rows[0] && !row.unplaced;
      if (isPackage && !record.icon) node.append(record.icon = packageIcon());
      else if (!isPackage && record.icon) { record.icon.remove(); record.icon = null; }
      text(record.detail, rowDetail(row));
      record.detail.hidden = record.detail.textContent === '';
      const title = rowTitle(row).join('\n');
      if (node.title !== title) node.title = title;
      // A row without a result is shown as such: it does not say that the step is still running.
      record.badge.hidden = record.duration.hidden = !observation;
      text(record.duration, observation ? display.duration(observation.duration_seconds) : '');
      if (!observation) {
        text(record.badge, '');
        delete record.badge.dataset.result;
      } else if (tree.isStart(observation)) {
        record.badge.dataset.result = 'none';
        text(record.badge, observation.state === 'complete' ? 'Start/end recorded' : 'End unconfirmed');
      } else resultBadge(document, record.badge, observation, false);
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
    // The focused row keeps the focus; if it is gone, its nearest ancestor still on view takes it.
    function paint() {
      const active = document.activeElement, focused = canvas.contains(active);
      const before = focused ? position(active) : null;
      const roots = diagram(tree, { open: choices[onlyFailed ? 'failed' : 'all'], failedOnly: onlyFailed });
      shown = [];
      drawn = [];
      const pending = roots.toReversed();
      while (pending.length) {
        const box = pending.pop();
        drawn.push(box);
        for (const row of box.rows) { row.box = box; shown.push(row); }
        pending.push(...box.boxes.toReversed());
      }
      const keys = new Set(shown.map(row => row.key)), boxKeys = new Set(drawn.map(box => box.key));
      const kept = [current, ...trail].find(key => keys.has(key)) ?? shown[0].key;
      if (forest.parentElement !== canvas) canvas.replaceChildren(lines, forest);
      for (const [key, record] of records) if (!keys.has(key)) { record.node.remove(); records.delete(key); }
      for (const [key, record] of boxes) if (!boxKeys.has(key)) { record.node.remove(); record.line?.remove(); boxes.delete(key); }
      const rows = new Map(shown.map(row => [row.key, row])), controls = new Map();
      // The calling step with all that holds it, so that the iterations of a loop are told apart. A single first package goes unsaid.
      const callerName = key => {
        const names = [fullName(rows.get(key))], said = row => row && (row.parent !== null || tree.root.children.length > 1);
        for (let row = rows.get(rows.get(key).parent); said(row); row = rows.get(row.parent)) names.unshift(fullName(row));
        return names.join(', ');
      };
      for (const box of drawn) {
        const record = boxes.get(box.key) ?? createBox(box.key), [head] = box.rows;
        attribute(record.box, 'aria-label', head.unplaced ? 'Unplaced observations'
          : `Package ${fullName(head)}${box.from === null ? '' : `, called by ${callerName(box.from)}`}`);
        if (box.from !== null) controls.set(box.from, `${controls.has(box.from) ? `${controls.get(box.from)} ` : ''}${record.box.id}`);
        record.box.dataset.result = tree.isStart(head.observation) ? head.observation.state : resultOf(head);
        arrange(record.box, box.rows.map(paintRow));
      }
      for (const box of drawn) {
        const record = boxes.get(box.key);
        arrange(record.calls, box.boxes.map(called => boxes.get(called.key).node));
        if (box.boxes.length && !record.calls.parentElement) record.node.append(record.calls);
        else if (!box.boxes.length) record.calls.remove();
      }
      arrange(forest, roots.map(box => boxes.get(box.key).node));
      for (const row of shown) attribute(records.get(row.key).node, 'aria-controls', controls.get(row.key) ?? null);
      setCurrent(kept);
      const { node, row } = records.get(kept);
      if (focused && document.activeElement !== active) node.focus({ preventScroll: true });
      if (focused) describe(row);
      draw();
      // Keep the focused row, or its stand-in, in the frame when it moves; one the reader has panned away from stays there.
      if (!before?.seen) return;
      const now = position(node);
      if (now.left !== before.left || now.top !== before.top) reveal(node);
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
    // Puts every called box beside its row, or below the one before it, and joins the two with a line. As no line runs
    // upwards, lines that overlap or nearly touch keep apart when the upper one turns further right, each in a lane of its own.
    function draw() {
      if (!drawn.length || panel.hidden) return;
      const style = node => window.getComputedStyle(node), first = boxes.get(drawn[0].key).node;
      const gap = parseFloat(style(forest).rowGap) || 0, room = parseFloat(style(first).columnGap) || 0;
      // Heights inside a box do not depend on where the box is, so one pass reads them all.
      const sizes = new Map(drawn.map(box => {
        const frame = boxes.get(box.key).box.getBoundingClientRect(), measure = from => {
          const row = records.get(from).node.getBoundingClientRect();
          return { from, start: row.top - frame.top + Math.min(row.height / 2, 16), end: 0, lane: 1, boxes: 0 };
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
        }
      }
      // Something to drag: the diagram is larger than its frame.
      scroll.toggleAttribute?.('data-pannable', scroll.scrollWidth > scroll.clientWidth || scroll.scrollHeight > scroll.clientHeight);
    }
    if (window.ResizeObserver) {
      const observer = new window.ResizeObserver(draw);
      observer.observe(scroll);
      own(() => observer.disconnect());
    }
    function clearDiagram(message) {
      const focused = canvas.contains(document.activeElement);
      records.clear();
      boxes.clear();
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

    listen(retry, 'click', () => { if (!busy) actions.retry(); });
    listen(canvas, 'focusout', event => { if (!canvas.contains(event.relatedTarget)) describe(null); });
    listen(failedOnly, 'click', () => {
      onlyFailed = !onlyFailed;
      failedOnly.setAttribute('aria-pressed', String(onlyFailed));
      if (tree) paint();
    });

    return {
      render(state, isBusy, nextExecution) {
        busy = isBusy;
        const hidden = panel.hidden, next = hidden ? null : state.page, error = hidden ? null : state.error;
        retry.disabled = failedOnly.disabled = hidden;
        retry.setAttribute('aria-disabled', String(busy));
        // While the calls are read again their last failure says nothing.
        const callsError = hidden || busy ? null : state.callsError, nextCalls = hidden ? null : state.calls;
        retry.hidden = !error && !callsError && !(busy && !retry.hidden && !hidden);
        scroll.setAttribute('aria-busy', String(!hidden && busy));
        notice.textContent = hidden ? '' : state.notice;
        reserveSpace(!hidden && state.phase === 'loading' && next === null, page !== null);
        // Times are shorter on the day the execution started, so another start repaints the same rows.
        const changed = next !== page || nextCalls !== calls || nextExecution?.started_at !== execution?.started_at;
        // Choices and the place of the focus belong to one execution, and to data the reader may still see.
        const none = next?.data.length === 0 && !nextCalls?.data.length && !busy;
        if (nextExecution?.execution_id !== execution?.execution_id || (error && !next) || none) forget();
        execution = nextExecution;
        page = next;
        calls = nextCalls;
        const problem = errorLabel(error);
        if (page?.data.length || (page && calls?.data.length)) {
          if (changed || !tree) { tree = buildTree(page.data, calls?.data); paint(); }
        } else clearDiagram(hidden ? '' : page ? emptyMessage() : problem || 'Loading the tree…');
        failedOnly.hidden = !tree?.iterations;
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
      },
      dispose() {
        reserveSpace(false);
        disposeParts();
        records.clear();
        boxes.clear();
        shown = drawn = [];
        tree = page = calls = execution = null;
        retry.disabled = failedOnly.disabled = true;
        retry.hidden = failedOnly.hidden = partial.hidden = true;
        partial.textContent = about.textContent = '';
        status.title = '';
      },
    };
  });
}
