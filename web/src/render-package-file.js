import { drawIcon, mountFrame } from './diagram-frame.js';
import { createDisplay } from './display.js';
import { mountDial } from './iteration-dial.js';
import { mountParts } from './mount-parts.js';
import { PackageFileError, readPackageFile } from './package-file.js';
import { placeNames, placeSteps, route } from './package-layout.js';
import { packageCalls, resultsOf, strangers, unmatched } from './package-results.js';
import { typeOf } from './package-types.js';
import { createMark, resultKey, resultText } from './result-mark.js';
import { buildTree, recorded } from './tree.js';

const pageSteps = 10, margin = 24, arrow = 7;   // steps a Page key goes; px around the diagram; the length of a line's head
const nothing = { page: null, calls: null, error: null, callsError: null, reading: false, execution: null };
const dialWidth = 300;   // px: the least width of a loop with a dial
// px between two steps, one below the other, tried in turn where the words of the lines do not fit; not with more than
// `mostRetried` constraints on view, where each try takes long.
const rowGaps = [48, 72, 96], mostRetried = 400;
const intro = 'Open a package file (.dtsx) to see its steps as they are designed. The file is read in this browser and not sent or stored.';
const icons = {
  sql: ['M3 4c0-2.4 10-2.4 10 0v8c0 2.4-10 2.4-10 0zM3 4c0 2.4 10 2.4 10 0M3 8c0 2.4 10 2.4 10 0'],
  flow: ['M2 2.5h5v3.5H2zM9 10h5v3.5H9zM4.5 6v5.75H9'],
  package: ['M8 1.5l6 3v7l-6 3-6-3v-7zM2 4.5l6 3 6-3M8 7.5v7M5 3l6 3'],
  expression: ['M10.5 2.5c-2.5 0-2.5 1.5-3 5.5S7 13.5 4.5 13.5M5 7h5.5'],
  script: ['M5 4.5L1.5 8 5 11.5M11 4.5L14.5 8 11 11.5'],
  loop: ['M12.5 5.5a5.3 5.3 0 1 0 .8 3.5M13.5 2.5v3.5H10'],
  sequence: ['M2.5 2.5h11v11h-11zM5.5 6h5M5.5 9.5h5'],
  task: ['M2.5 3.5h11v9h-11z'],
};
const outcomes = { success: 'Success', failure: 'Failure', completion: 'Completion', unknown: 'Unknown condition' };

// What a line says beside itself; one that waits only for success, the usual case, says nothing.
export function lineLabel({ rule, outcome }) {
  if (rule === 'unknown') return outcomes.unknown;
  if (rule === 'expression') return 'fx';
  if (rule === 'either') return `${outcomes[outcome]} or fx`;
  if (rule === 'both') return `${outcomes[outcome]} · fx`;
  return outcome === 'success' ? '' : outcomes[outcome];
}

// The same in words, for the details and for assistive technology.
export function runsAfter({ after }) {
  const words = ({ from, rule, outcome }) => {
    const on = outcome === 'unknown' ? 'on an unknown outcome' : `on ${outcome}`, when = 'if an expression is true';
    const condition = { outcome: outcome === 'success' ? '' : on, expression: when, both: `${on} and ${when}`, either: `${on} or ${when}` };
    const text = condition[rule] ?? 'on an unknown condition';
    return text ? `${from.name} (${text})` : from.name;
  };
  return `${after[0]?.any ? 'any of ' : ''}${after.map(words).join(', ')}`;
}

// The Package file view of the Tree tab: the steps of a file the user opens, where the designer put them, with what the
// execution on view recorded for them. An execution can call one package several times: the steps then stand for one call.
// One step is the focus stop, as in the recorded tree: Up, Down and the Page keys go through the steps on view in reading
// order, Right and Left open and close a container.
export function mountPackageFile(root, { metadata }) {
  return mountParts((own, disposeParts) => {
    const document = root.ownerDocument, window = document.defaultView, get = key => root.querySelector(`[data-file-${key}]`);
    const panel = get('panel'), scroll = get('scroll'), canvas = get('diagram'), details = get('current'), status = get('status');
    const pick = get('open'), input = get('input'), collapse = get('collapse'), expand = get('expand'), callChoice = get('call');
    const display = createDisplay({ timeZone: metadata.display_timezone });
    const frame = own(mountFrame({ panel, scroll, details, expand }));
    const element = (tag, className, text = '') => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      node.textContent = text;
      return node;
    };
    const listen = (node, event, handler) => {
      node.addEventListener(event, handler);
      own(() => node.removeEventListener(event, handler));
    };
    const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const sizeOfText = () => window.getComputedStyle(scroll).fontSize;
    const count = (value, one, many) => `${display.count(value)} ${value === 1 ? one : many}`;
    const records = new Map(), levels = new Map();   // the nodes of each step, and of the lines within each open container
    // The recorded side: the execution's data, its tree, the call of this package on view (`callKey` once there was one), the
    // iteration each loop shows (`chosen`, as in the recorded tree) and what that gives each step.
    let data = nothing, tree = null, call = null, callKey = null;
    let results = new Map(), loose = new Set();   // `loose` rows name the package and belong to none of its calls for certain
    const chosen = new Map(), dials = new Map();
    let model = null, fileName = '', open = new Set(), shown = [], current = null, selected = false;
    let problem = '', crowded = 0;   // why the last file could not be shown; how many conditions are covered
    let reading = 0, hidden = true, disposed = false, textSize = '';   // that the diagram was drawn for

    const fields = Object.fromEntries(['Step', 'Type', 'Result', 'Started', 'Ended', 'Duration', 'Runs after', 'Path'].map(label => {
      const group = element('div'), value = element('dd');
      group.append(element('dt', '', label), value);
      return [label, { group, value }];
    }));
    fields.Path.group.className = 'tree-path';
    const list = element('dl', 'package-fields'), badge = element('span', 'result-badge');
    list.append(...Object.values(fields).map(({ group }) => group));
    details.replaceChildren(list);
    own(() => details.replaceChildren());

    const typeText = ({ type, disabled, off }) =>
      `${typeOf(type).name}${disabled ? ' · Disabled' : off ? ' · In a disabled container' : ''}`;
    // The one row that a step may show as its own, or null, and how many there are at its place.
    function recordedFor(step) {
      const { rows = [], unsure = [] } = results.get(step) ?? {}, total = rows.length + unsure.length;
      return { seen: total === 1 ? rows[0] ?? null : null, total };
    }
    function describe(step) {
      details.toggleAttribute('data-selected', step !== null);
      text(fields.Step.value, step ? step.name : '');
      text(fields.Type.value, step ? typeText(step) : '');
      text(fields['Runs after'].value, step ? runsAfter(step) || '—' : '');
      const { seen, total } = recordedFor(step), dash = step ? '—' : '';
      for (const label of ['Result', 'Started', 'Ended', 'Duration']) fields[label].group.hidden = !call;
      if (seen) {
        badge.dataset.result = resultKey(tree, seen);
        text(badge, resultText(tree, seen));
        fields.Result.value.replaceChildren(badge);
      } else {
        text(fields.Result.value, !step || !call ? ''
          : total ? `${count(total, 'observation', 'observations')}, see Recorded` : missing());
      }
      text(fields.Started.value, seen ? display.tableTimestamp(seen.started_at, data.execution.started_at) : dash);
      text(fields.Ended.value, seen ? display.tableTimestamp(seen.ended_at, data.execution.started_at) : dash);
      text(fields.Duration.value, seen ? display.duration(seen.duration_seconds) : dash);
      text(fields.Path.value, step ? seen?.execution_path ?? step.path : 'Select a step to see its details.');
    }
    // Nothing for a step, in all of the recorded rows or in the part of them that was read.
    const missing = () => data.page?.meta.has_more ? 'Not loaded' : 'Not recorded';
    function noteOf(step) {
      const { place } = results.get(step), { seen, total } = recordedFor(step);
      const own = seen ? display.duration(seen.duration_seconds)
        : total ? count(total, 'observation', 'observations') : place?.iterations ? '' : missing();
      return [own, place?.iterations && count(place.iterations, 'iteration', 'iterations'),
        place?.failedIterations && `${display.count(place.failedIterations)} failed`].filter(Boolean).join(' · ');
    }
    function paintStep(step) {
      const { node, note, result } = records.get(step), { seen } = recordedFor(step);
      text(note, call ? noteOf(step) : '');
      if (note.title !== note.textContent) note.title = note.textContent;   // which the step may cut off
      note.hidden = note.textContent === '';
      // An empty place for the icon, so that the name wraps alike in every iteration.
      result.node.hidden = !call;
      result.node.style.visibility = seen ? '' : 'hidden';
      result.set(tree, seen);
      node.dataset.result = seen ? resultKey(tree, seen) : '';
    }
    // The call on view, and what it recorded for the steps of the file.
    function compare() {
      const calls = model && tree ? packageCalls(tree, fileName) : [];
      call = calls.find(({ key }) => key === callKey) ?? calls.find(({ failed }) => failed) ?? calls[0] ?? null;
      if (call) callKey = call.key;
      loose = model && tree ? unmatched(tree, calls, [...data.page.data, ...call ? [] : data.calls?.data ?? []], fileName) : new Set();
      results = call ? resultsOf(tree, call, model.root, chosen, loose) : new Map();
      // The first iteration on view is the choice until the user makes one, as in the recorded tree.
      for (const { place, passes, index } of results.values()) if (index >= 0) {
        const pass = passes[index], choice = chosen.get(place.key);
        if (choice !== pass.key && choice !== null) chosen.set(place.key, pass.failed ? pass.key : null);
      }
      const options = calls.map(({ key, failed }) =>
        [key, `${key.slice(0, key.lastIndexOf('\\')) || 'This execution'}${failed ? ' · failed' : ''}`]);
      if (options.join('\n') !== [...callChoice.children].map(option => [option.value, option.textContent]).join('\n')) {
        callChoice.replaceChildren(...options.map(([value, words]) => Object.assign(element('option', '', words), { value })));
      }
      callChoice.value = call?.key ?? '';
      callChoice.parentElement.hidden = calls.length < 2;
    }
    // A loop that follows its newest iteration stays at the one on view when a newer one comes while the user turns the dial or
    // has a step inside selected, also where there was one iteration and no dial yet. `before` is what was on view.
    function hold(before) {
      const around = new Set();
      for (let item = selected ? current.parent : null; item; item = item.parent) around.add(item);
      for (const [step, { place, passes, index }] of before) {
        if (index < 0 || chosen.get(place.key) !== null || !(around.has(step) || dials.get(step)?.dial.isTurning())) continue;
        const { key } = passes[index];
        if (tree.places.has(key) && tree.places.get(place.key).passes.at(-1).key !== key) chosen.set(place.key, key);
      }
    }
    const hasDial = step => open.has(step) && results.get(step)?.passes.length > 1;
    // Another iteration changes what the steps say, and the diagram only where a loop inside gets or loses its dial, or where
    // that dial gets another height, as a loop with few iterations has a lower one.
    function turn(step, index) {
      const { passes, place } = results.get(step), before = shown.filter(hasDial);
      chosen.set(place.key, index === passes.length - 1 ? null : passes[index].key);
      compare();
      const after = shown.filter(hasDial);
      if (before.length !== after.length || before.some((item, at) => item !== after[at])) { paint(); return; }
      shown.forEach(paintStep);
      after.forEach(paintDial);
      if (after.some(item => dials.get(item).node.offsetHeight !== dials.get(item).height)) draw();
      describe(selected ? current : null);
    }
    function paintDial(step) {
      const { passes, index, place } = results.get(step), pass = passes[index];
      let record = dials.get(step);
      if (!record) {
        record = { node: element('div', 'package-dial'), dial: mountDial(document, { onTurn: next => turn(step, next), onSettle() {} }) };
        record.node.append(record.dial.node);
        dials.set(step, record);
      }
      record.dial.update({ passes, index, name: step.name, of: place.passes.at(-1).name,
        time: pass.span === null ? '—' : display.duration(pass.span),
        value: [pass.span === null ? 'time not recorded' : `${display.duration(pass.span)} from first start to last end`,
          ...(pass.failed ? ['failure recorded'] : [])].join(', '), notes: '' });
      return record.node;
    }
    function dropDials(keep = () => false) {
      for (const [step, { dial }] of [...dials]) if (!keep(step)) { dial.dispose(); dials.delete(step); }
    }
    function setCurrent(step) {
      if (current && records.has(current)) mark(current, false);
      current = step;
      mark(step, true);
      describe(selected ? step : null);
    }
    function mark(step, value) {
      const { node } = records.get(step);
      node.setAttribute('tabindex', value ? 0 : -1);
      node.setAttribute('aria-selected', String(value && selected));
    }
    function setOpen(step, value) {
      if (!step.steps.length || open.has(step) === value) return;
      if (value) open.add(step); else open.delete(step);
      paint();
    }
    function keyDown(event, step) {
      if (event.altKey || event.metaKey || event.shiftKey || event.ctrlKey) return;
      const index = shown.indexOf(step);
      let target;
      if (event.key === 'ArrowDown') target = shown[index + 1];
      else if (event.key === 'ArrowUp') target = shown[index - 1];
      else if (event.key === 'Home') target = shown[0];
      else if (event.key === 'End') target = shown.at(-1);
      else if (event.key === 'PageDown') target = shown[Math.min(shown.length - 1, index + pageSteps)];
      else if (event.key === 'PageUp') target = shown[Math.max(0, index - pageSteps)];
      else if (event.key === 'ArrowRight') {
        if (open.has(step)) target = step.steps[0]; else setOpen(step, true);
      } else if (event.key === 'ArrowLeft') {
        if (open.has(step)) setOpen(step, false); else if (step.parent !== model.root) target = step.parent;
      } else if (event.key === 'Enter' || event.key === ' ') setOpen(step, !open.has(step));
      else return;
      event.preventDefault();
      if (!target || target === step) return;
      records.get(target).node.focus({ preventScroll: true });
      reveal(target);
    }
    // Of an open container its head, as the whole may be larger than the frame.
    const reveal = step => frame.reveal(open.has(step) ? records.get(step).head : records.get(step).node);

    function createRecord(step) {
      const node = element('div', 'package-step'), head = element('div', 'package-head');
      const more = `, ${typeText(step)}${step.after.length ? `, after ${runsAfter(step)}` : ''}`;
      node.setAttribute('role', 'treeitem');
      node.title = typeText(step);
      node.toggleAttribute('data-off', step.off);
      node.toggleAttribute('data-container', step.container);
      const icon = drawIcon(document, 'tree-icon', ...icons[typeOf(step.type).kind]);
      const words = element('span', 'package-text'), note = element('span', 'package-note'), result = createMark(document);
      words.append(element('span', 'package-name', step.name), element('span', 'visually-hidden', more), note);
      head.append(icon, words, result.node);
      if (step.steps.length) {
        const toggle = element('span', 'package-toggle');
        // The pointer opens a container by its button; assistive technology may click the step itself, a click without a count.
        toggle.addEventListener('click', () => setOpen(step, !open.has(step)));
        node.addEventListener('click', event => { if (event.target === node && !event.detail) setOpen(step, !open.has(step)); });
        head.append(toggle);
      }
      node.append(head);
      if (step.disabled) node.append(element('span', 'package-tag', 'Disabled'));
      node.addEventListener('keydown', event => keyDown(event, step));
      node.addEventListener('focus', () => {
        selected = true;
        setCurrent(step);
        details.scrollTop = 0;
      });
      const record = { node, head, note, result };
      records.set(step, record);
      mark(step, false);
      return record;
    }
    function createLevel(owner) {
      const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), paths = ['', 'any', 'heads'].map(name => {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        if (name) path.dataset[name] = '';
        return path;
      });
      node.setAttribute('class', 'tree-lines');
      node.setAttribute('aria-hidden', 'true');
      node.setAttribute('fill', 'none');
      node.append(...paths);
      const labels = owner.constraints.map(constraint => {
        const words = lineLabel(constraint), label = words ? element('span', 'package-label', words) : null;
        label?.setAttribute('aria-hidden', 'true');
        return label;
      });
      const level = { node, paths, labels };
      levels.set(owner, level);
      return level;
    }

    // Puts the nodes in order, moving only those out of place, so the others keep the focus.
    function arrange(nodes) {
      const keep = new Set(nodes);
      for (const node of [...canvas.children]) if (!keep.has(node)) node.remove();
      let anchor = canvas.firstChild;
      for (const node of nodes) {
        if (node !== anchor) canvas.insertBefore(node, anchor);
        anchor = node.nextSibling;
      }
    }
    // The nodes stand flat, each container before what it holds, so that its frame lies under it; the lines of a level
    // lie under the steps of that level.
    function paint() {
      const active = document.activeElement, focused = canvas.contains(active), nodes = [];
      const before = focused && active.className === 'package-step' ? frame.position(active) : null;
      shown = [];
      (function visit(owner, depth) {
        const level = levels.get(owner) ?? createLevel(owner);
        nodes.push(level.node, ...level.labels.filter(Boolean));
        owner.steps.forEach((step, index) => {
          const { node } = records.get(step) ?? createRecord(step), isOpen = open.has(step);
          node.setAttribute('aria-level', depth);
          node.setAttribute('aria-posinset', index + 1);
          node.setAttribute('aria-setsize', owner.steps.length);
          if (step.steps.length) node.setAttribute('aria-expanded', String(isOpen));
          paintStep(step);
          shown.push(step);
          nodes.push(node);
          if (hasDial(step)) nodes.push(paintDial(step));
          if (isOpen) visit(step, depth + 1);
        });
      })(model.root, 1);
      dropDials(step => shown.includes(step) && hasDial(step));
      let kept = current ?? shown[0];
      while (!shown.includes(kept)) kept = kept.parent;
      arrange(nodes);
      canvas.setAttribute('role', 'tree');
      canvas.setAttribute('aria-label', `Steps of ${fileName}`);
      setCurrent(kept);
      const { node } = records.get(kept);
      // A step that goes, or a dial, leaves the focus to the step that stands in for it.
      if (focused && !canvas.contains(document.activeElement)) (canvas.contains(active) ? active : node).focus({ preventScroll: true });
      const closed = shown.find(step => step.steps.length && !open.has(step));
      text(collapse, closed ? 'Expand all' : 'Collapse all');
      collapse.hidden = !shown.some(step => step.steps.length);
      draw();
      // Keep the focused step, or its stand-in, in the frame when it moves; one the reader has panned away from stays there.
      if (!before?.seen) return;
      const now = frame.position(node);
      if (now.left !== before.left || now.top !== before.top) reveal(kept);
    }
    // The heights come from the page, as the names take one line or several at the width that each step will have; one pass
    // reads them all, with the sizes of what the lines say.
    function draw() {
      if (panel.hidden) return;
      textSize = sizeOfText();
      const names = new Map(), owners = [model.root, ...shown.filter(step => open.has(step))];
      for (const owner of owners) {
        levels.get(owner).labels.forEach((label, index) => {
          if (label) names.set(owner.constraints[index], [label.offsetWidth, label.offsetHeight]);
        });
      }
      const widths = new Map([...dials.keys()].map(step => [step, dialWidth]));
      const { boxes: wide } = placeSteps(model.root, open, new Map(), { names, widths });
      for (const step of shown) {
        const { node, head } = records.get(step);
        node.style.width = `${wide.get(step).width}px`;
        head.style.height = '';
        node.toggleAttribute('data-open', open.has(step));
        if (dials.has(step)) dials.get(step).node.style.width = `${wide.get(step).width - 2}px`;
      }
      const heads = new Map(shown.map(step => [step, records.get(step).head.offsetHeight]));
      for (const dial of dials.values()) dial.height = dial.node.offsetHeight;
      const heights = new Map(shown.map(step => [step, heads.get(step) + (dials.get(step)?.height ?? 0) + 2]));
      const gaps = new Map();
      let placed, lines, named;
      for (let turn = 0; turn <= rowGaps.length; turn += 1) {
        placed = placeSteps(model.root, open, heights, { margin, names, gaps, widths });
        lines = linesOf(owners, placed.boxes, names);
        // What a name must not cover: a step, or of an open container its head and its dial.
        named = placeNames(lines, shown.map(step => open.has(step) ? { ...placed.boxes.get(step), height: heights.get(step) }
          : placed.boxes.get(step)), owners.slice(1).map(owner => placed.boxes.get(owner)));
        if (!named.crowded.size || turn === rowGaps.length || lines.length > mostRetried) break;
        for (const { owner } of named.crowded) gaps.set(owner, rowGaps[turn]);
      }
      for (const step of shown) {
        const { left, top, width, height } = placed.boxes.get(step), { node, head } = records.get(step);
        Object.assign(node.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
        head.style.height = `${heads.get(step)}px`;
        const dial = dials.get(step)?.node;
        if (dial) Object.assign(dial.style, { left: `${left + 1}px`, top: `${top + 1 + heads.get(step)}px` });
      }
      canvas.style.width = `${placed.width}px`;
      canvas.style.height = `${placed.height}px`;
      drawLines(owners, lines, named.places);
      frame.markPannable(true);
      if (named.crowded.size !== crowded) { crowded = named.crowded.size; show(); }
    }
    // The lines of all containers on view, one owner after the other.
    function linesOf(owners, at, names) {
      return owners.flatMap(owner => {
        const boxes = owner.steps.map(step => at.get(step)), frames = [];
        for (let around = owner; at.has(around); around = around.parent) frames.push(at.get(around));
        return owner.constraints.map(constraint =>
          ({ ...route(at.get(constraint.from), at.get(constraint.to), boxes), owner, constraint, frames, name: names.get(constraint) }));
      });
    }
    function drawLines(owners, lines, places) {
      let next = 0;
      for (const owner of owners) {
        const { paths, labels } = levels.get(owner), all = ['', '', ''];
        for (const label of labels) {
          const { points, end, constraint } = lines[next], place = places[next];
          const [x, y] = points.at(-1), [stepX, stepY] = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] }[end];
          const base = [x - stepX * arrow, y - stepY * arrow];
          all[constraint.any ? 1 : 0] += `M${[...points.slice(0, -1), base].map(point => point.join(' ')).join('L')}`;
          all[2] += `M${x} ${y}L${base[0] - stepY * 4.5} ${base[1] - stepX * 4.5}L${base[0] + stepY * 4.5} ${base[1] + stepX * 4.5}Z`;
          if (label) Object.assign(label.style, { left: `${place[0]}px`, top: `${place[1]}px` });
          next += 1;
        }
        paths.forEach((path, index) => path.setAttribute('d', all[index]));
      }
    }

    // The containers that hold something, outer ones first.
    const containers = (owner = model.root) => owner.steps.filter(({ steps }) => steps.length).flatMap(step => [step, ...containers(step)]);

    function clear(message) {
      dropDials();
      records.clear();
      levels.clear();
      crowded = 0;
      shown = [];
      current = null;
      selected = false;
      describe(null);
      for (const name of ['role', 'aria-label']) canvas.removeAttribute(name);
      canvas.replaceChildren(...(message ? [element('p', 'empty-state', message)] : []));
      canvas.style.width = canvas.style.height = '';
      collapse.hidden = expand.hidden = details.hidden = true;
      frame.markPannable(false);
    }
    function show() {
      const { count: steps, arranged, lost, handlers } = model ?? {};
      const notes = model ? [fileName, count(steps, 'step', 'steps'), ...comparison(),
        arranged && `${count(arranged, 'step', 'steps')} without a position in the file arranged here`,
        lost && `${count(lost, 'constraint', 'constraints')} between steps of different containers not shown`,
        handlers && 'event handlers not shown',
        crowded && `${count(crowded, 'condition', 'conditions')} partly covered, select the step it leads to`]
        .filter(Boolean).join(' · ') : '';
      text(status, problem && model ? `⚠ ${problem} Previous file shown. ${notes}` : problem || notes);
      status.title = status.textContent;
      if (problem) status.dataset.error = ''; else delete status.dataset.error;
    }
    // What the execution says of the package as a whole, and what is missing for the comparison.
    function comparison() {
      const { page, calls, error, callsError, reading: unread } = data, more = page?.meta.has_more;
      // Package starts that were not read, and what came since a refresh failed, can hide a call of this package.
      const starts = [callsError && `package starts ${calls ? 'not refreshed' : 'unavailable'}`,
        calls?.meta.has_more && 'more package starts are recorded',
        calls?.meta.has_unidentified_starts && 'some package starts have no ID'].filter(Boolean), gaps = more || error || starts.length > 0;
      if (!page) return [error ? 'results unavailable, see Recorded' : 'reading the results…'];
      if (!call && unread) return ['reading the results…'];
      const limits = [more && `partial data: ${count(page.data.length, 'observation', 'observations')} loaded`, ...starts,
        gaps && 'other calls of this package may be missing'];
      if (!call && loose.size) {
        return ['recorded where its paths do not tell its steps apart, see Recorded; shown as designed', ...limits,
          error && 'the last refresh failed'];
      }
      if (!call) return [`not recorded in ${gaps ? 'the loaded part of ' : ''}this execution, shown as designed`, ...starts,
        error && 'the last refresh failed'];
      const missed = strangers(tree, call, model.root), rows = recorded(call).filter(row => tree.owners.get(row) === call.key);
      const row = rows.length === 1 ? rows[0] : null, time = row?.duration_seconds ?? null;
      return [row && `${resultText(tree, row)}${time === null ? '' : `, ${display.duration(time)}`}`,
        missed && `${count(missed, 'recorded step is', 'recorded steps are')} not in this file, which may be another version`,
        loose.size && `${count(loose.size, 'observation', 'observations')} of this package not matched to its steps, see Recorded`,
        ...limits, error && 'previous results shown'];
    }
    async function read(file) {
      const turn = reading += 1;
      scroll.setAttribute('aria-busy', 'true');
      text(status, `Reading ${file.name}…`);
      let next = null, failure = '';
      try { next = await readPackageFile(file); } catch (error) {
        // A file can also go, or be locked, between choosing and reading it.
        failure = `${file.name}: ${error instanceof PackageFileError ? error.message : 'The file could not be read.'}`;
      }
      if (disposed || turn !== reading) return;
      scroll.setAttribute('aria-busy', 'false');
      problem = failure;
      if (next) {
        clear(next.count ? '' : 'The package has no steps.');
        model = next;
        fileName = file.name;
        open = new Set();
        for (const step of containers()) if (step.open) open.add(step);
        chosen.clear();
        callKey = null;
        compare();
        scroll.scrollLeft = scroll.scrollTop = 0;
        expand.hidden = details.hidden = model.count === 0;
        if (!model.count) frame.fill(false);
      }
      show();
      if (next?.count) { frame.fit(); paint(); }
    }
    listen(pick, 'click', () => { input.value = ''; input.click(); });
    listen(input, 'change', () => { if (input.files[0]) void read(input.files[0]); });
    listen(callChoice, 'change', () => { callKey = callChoice.value; compare(); if (model.count) paint(); show(); });
    listen(expand, 'click', () => frame.toggleFill());
    listen(collapse, 'click', () => {
      const closed = shown.some(step => step.steps.length && !open.has(step));
      open = new Set(closed ? containers() : []);
      paint();
    });
    if (window.ResizeObserver) {
      let request = null;
      const observer = new window.ResizeObserver(() => {
        request ??= window.requestAnimationFrame(() => {
          request = null;
          frame.fit();
          if (shown.length && textSize !== sizeOfText()) draw(); else frame.markPannable(shown.length > 0);
        });
      });
      for (const node of [scroll, root, list]) observer.observe(node);
      own(() => { observer.disconnect(); if (request !== null) window.cancelAnimationFrame(request); });
    }
    clear(intro);
    text(status, '');
    return {
      // The diagram needs its sizes from the page, so it is drawn again when it comes on view. What is recorded is compared
      // only while the view is on.
      render(state, busy, execution) {
        const shows = !panel.hidden && hidden;
        hidden = panel.hidden;
        if (hidden) { frame.fill(false); return; }
        const { page, calls = null, callsError = null } = state, another = data.execution?.execution_id !== execution?.execution_id;
        // A failed refresh counts until a read brings another page, also while the next one is under way.
        const error = state.error ?? (page && page === data.page && !another ? data.error : null);
        // The package starts are read after the rows, and not at all once the execution has succeeded.
        const unread = busy && calls === null && callsError === null && execution?.status.code !== 7;
        const next = { page, calls, error, callsError, reading: unread, execution };
        const fresh = another || next.page !== data.page || next.calls !== data.calls;
        if (another) { chosen.clear(); callKey = null; }
        data = next;
        if (fresh) {
          tree = page ? buildTree(page.data, calls?.data) : null;
          if (tree && !another) hold(results);
          compare();
        }
        if (shows) frame.fit();
        if (model?.count && (shows || fresh)) paint();
        if (model) show();
      },
      dispose() {
        disposed = true;
        disposeParts();
        clear('');
        model = tree = call = null;
        data = nothing;
        results = new Map();
        loose = new Set();
        status.textContent = status.title = '';
      },
    };
  });
}
