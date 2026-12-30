import { mountParts } from './mount-parts.js';

const few = 12;   // up to so many iterations stand far apart on a lower dial, without the strip of the whole loop
const slack = 3;   // px: a press may wander this far and is still no drag
const wheelStep = 10;   // px to turn the wheel by one iteration
const tall = { base: 50, bar: 34, text: 72, height: 78 }, low = { base: 34, bar: 18, text: 56, height: 62 };
const strip = { base: 21, bar: 17, slot: 3, edge: 4 };
const arrows = { back: 'M8.5 2l-5 5 5 5', on: 'M3.5 2l5 5-5 5' };
const seeks = { back: ['M6 2.5L1.5 7 6 11.5M12 2.5L7.5 7l4.5 4.5', 'M23 2.5l5 9h-10z'],
  on: ['M18 2.5L22.5 7 18 11.5M24 2.5L28.5 7 24 11.5', 'M7 2.5l5 9h-10z'] };

// The radio dial that picks one iteration of a loop: a scale slides beneath a fixed needle, with a bar for the time of each
// iteration and a triangle under each failure. The strip below it is the whole loop; the wheel and its buttons go step by
// step, or from failure to failure. `onTurn(index, turning)` asks for another iteration, and the owner answers by `update`;
// while the user is `turning` more will follow, until `onSettle`. A range input carries the keyboard and the name.
export function mountDial(document, { onTurn, onSettle }) {
  return mountParts((own, disposeParts) => {
    const window = document.defaultView;
    const element = (tag, className, ...children) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      node.append(...children);
      return node;
    };
    const shape = (tag, className, attributes = {}, ...children) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      if (className) node.setAttribute('class', className);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
      node.append(...children);
      return node;
    };
    const path = className => shape('path', className);
    const listen = (node, name, handler) => {
      node.addEventListener(name, handler);
      own(() => node.removeEventListener(name, handler));
    };

    const parts = { slots: path('dial-slots'), bars: path('dial-bars'), failed: path('dial-failed'), axis: path('dial-axis'),
      numbers: shape('g') };
    const scale = shape('g', '', {}, ...Object.values(parts)), needle = element('span', 'dial-needle');
    const clock = element('span', 'dial-time');
    const picture = shape('svg', 'dial-scale', { 'aria-hidden': 'true' }, scale), input = element('input');
    clock.setAttribute('aria-hidden', 'true');
    const face = element('div', 'dial-face', picture, clock, needle, input);
    const whole = { bars: path('dial-strip-bars'), failed: path('dial-strip-failed'),
      view: shape('rect', 'dial-strip-view', { y: 0.75, height: 22.5, rx: 3 }) };
    const overview = shape('svg', 'dial-strip', { 'aria-hidden': 'true' }, ...Object.values(whole));
    const number = element('b'), total = element('small'), readout = element('span', 'dial-readout', number, total);
    readout.setAttribute('aria-hidden', 'true');
    const button = (className, label, icon, press) => {
      const node = element('button', className, icon);
      node.type = 'button';
      node.title = label;
      node.setAttribute('aria-label', label);
      listen(node, 'click', press);
      return node;
    };
    const step = (by, label, shapeOf) => {
      const icon = shape('svg', '', { width: 12, height: 14, 'aria-hidden': 'true' }, shape('path', '', { d: shapeOf }));
      const node = button('', label, element('span', '', icon), event => {
        if (!turned || !event.detail) go(index + by);
        if (event.detail) input.focus({ preventScroll: true });   // so that the arrow keys go on from here
      });
      // The input beneath has the same steps for the keyboard.
      node.setAttribute('tabindex', -1);
      node.dataset.by = by;
      return node;
    };
    const seek = (by, label, [chevrons, mark]) => button('dial-seek', label,
      shape('svg', '', { width: 30, height: 14, 'aria-hidden': 'true' }, shape('path', '', { d: chevrons }),
        shape('path', 'dial-mark', { d: mark })),
      () => {
        const failures = passes.flatMap((pass, at) => pass.failed ? [at] : []);
        const next = by > 0 ? failures.find(at => at > index) ?? failures[0] : failures.findLast(at => at < index) ?? failures.at(-1);
        if (next === undefined) return;
        go(next, Math.min(900, 350 + Math.abs(next - index) * 2));
        // The focus stays on the button, so the place it led to is said here.
        said.textContent = `Iteration ${input.getAttribute('aria-valuetext')}`;
      });
    const wheel = element('div', 'dial-wheel', step(-1, 'Previous iteration', arrows.back), readout, step(1, 'Next iteration', arrows.on));
    const seekers = [seek(-1, 'Previous failed iteration', seeks.back), seek(1, 'Next failed iteration', seeks.on)];
    const controls = element('div', 'dial-controls', seekers[0], wheel, seekers[1]), note = element('p', 'cell-detail');
    const said = element('span', 'visually-hidden');
    const node = element('div', 'tree-dial', face, overview, controls, note, said);
    said.setAttribute('role', 'status');
    node.setAttribute('role', 'group');
    node.dataset.noPan = '';
    input.type = 'range';
    input.min = 1;
    input.setAttribute('aria-label', 'Iteration');

    let passes = [], index = 0, width = 0, gap = 16, look = low, long = false, longest = 0;
    // Where the needle stands on the scale, between two iterations while it moves, and the part of the scale that is drawn.
    let position = 0, drawn = null;
    // The press that is under way, whether the user is turning, and whether the last press did turn: its click is no step.
    let drag = null, turning = false, turned = false, frame = null, hold = null;
    const clamp = value => Math.min(passes.length - 1, Math.max(0, value));

    function rest() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      clearTimeout(hold);
      frame = hold = null;
    }
    function pick(next, isTurning) {
      if (isTurning) turning = true;
      if (next !== index) onTurn(next, isTurning);
    }
    function settle() {
      if (!turning) return;
      turning = false;
      onSettle();
    }
    // The needle follows the pointer, a little beyond the ends.
    function follow(value) {
      position = Math.min(passes.length - 0.6, Math.max(-0.4, value));
      pick(clamp(Math.round(position)), true);
      move();
    }
    function go(value, time = 170, isTurning = false) {
      const next = clamp(Math.round(value));
      rest();
      pick(next, isTurning);
      const from = position, still = document.visibilityState === 'hidden'
        || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== false;
      if (still || from === next) { position = next; move(); return; }
      let start = null;
      const run = now => {
        start ??= now;
        const part = Math.min(1, (now - start) / time);
        position = from + (next - from) * (1 - (1 - part) ** 3);
        frame = part < 1 ? window.requestAnimationFrame(run) : null;
        move();
      };
      frame = window.requestAnimationFrame(run);
    }

    const at = place => place * gap;
    const across = place => strip.edge + place / Math.max(1, passes.length - 1) * (width - 2 * strip.edge);
    function draw() {
      const reach = Math.ceil(width / 2 / gap) + 1, first = Math.max(0, Math.floor(position) - 3 * reach);
      const last = Math.min(passes.length - 1, Math.ceil(position) + 3 * reach), half = gap > 30 ? 9 : 5, { base, bar, text } = look;
      // Numbers without gaps are marked at every fifth number, others at every fifth place.
      const end = passes.length - 1, even = Number(passes[end].name) - Number(passes[0].name) === end;
      let slots = '', bars = '', failed = '', axis = `M${at(first) - 8} ${base}H${at(last) + 8}`;
      const numbers = [];
      for (let place = first; place <= last; place += 1) {
        const { name, failed: bad, span } = passes[place], x = at(place), edge = place === 0 || place === end;
        const major = edge || gap > 30 || (even ? Number(name) : place + 1) % 5 === 0;
        slots += `M${x - half} ${base - bar - 2}h${2 * half}v${bar + 2}h${-2 * half}z`;
        axis += `M${x} ${base}v${major ? 9 : 5}`;
        if (bad) failed += `M${x} ${base}l4.5 8h-9z`;
        if (span !== null) {
          const height = Math.max(1, longest ? span / longest * bar : 0).toFixed(1);
          const rect = `M${x - half} ${base}v-${height}h${2 * half}v${height}z`;
          if (bad) failed += rect; else bars += rect;
        }
        // Not so close to the first or the last number that the two would touch.
        if (edge || (major && (gap > 30 || (place > 2 && end - place > 2)))) {
          const label = shape('text', '', { x, y: text });
          label.textContent = name;
          numbers.push(label);
        }
      }
      for (const [key, value] of Object.entries({ slots, bars, failed, axis })) parts[key].setAttribute('d', value);
      parts.numbers.replaceChildren(...numbers);
      drawn = { from: first === 0 ? -Infinity : first + reach, to: last === end ? Infinity : last - reach };
    }
    function drawWhole() {
      const slots = new Map();
      passes.forEach(({ span, failed }, place) => {
        // Several iterations share a slot in a very long loop: the longest success and the longest failure, each with its own bar.
        const key = Math.round(across(place) / strip.slot) * strip.slot, slot = slots.get(key) ?? { good: null, bad: null, failed: false };
        slots.set(key, slot);
        slot.failed ||= failed;
        if (span !== null) slot[failed ? 'bad' : 'good'] = Math.max(span, slot[failed ? 'bad' : 'good'] ?? 0);
      });
      const thick = Math.max(2, Math.min(8, Math.round(width / passes.length) - 4));
      let bars = '', failed = '';
      for (const [x, slot] of slots) {
        const rect = span => {
          if (span === null) return '';
          const height = Math.max(1.5, longest ? span / longest * strip.bar : 0).toFixed(1);
          return `M${x - thick / 2} ${strip.base}v-${height}h${thick}v${height}z`;
        };
        bars += rect(slot.good);
        failed += rect(slot.bad);
        if (slot.failed) failed += `M${x - thick / 2 - 0.5} ${strip.base}h${thick + 1}v3h${-thick - 1}z`;
      }
      whole.bars.setAttribute('d', bars);
      whole.failed.setAttribute('d', failed);
    }
    // Slides what is drawn to where the needle stands; only a long way needs another part of the scale.
    function move() {
      if (!width || !passes.length) return;
      if (!drawn || position < drawn.from || position > drawn.to) draw();
      scale.setAttribute('transform', `translate(${(width / 2 - at(position)).toFixed(2)})`);
      wheel.style.setProperty?.('--dial-turn', `${(position * wheelStep).toFixed(1)}px`);
      if (!long) return;
      const reach = Math.max(4, width / gap / Math.max(1, passes.length - 1) * (width - 2 * strip.edge) / 2);
      const left = Math.max(1, Math.min(width - 9, across(position) - reach)), right = Math.min(width - 1, across(position) + reach);
      whole.view.setAttribute('x', left.toFixed(1));
      whole.view.setAttribute('width', Math.max(8, right - left).toFixed(1));
    }
    function measure(value) {
      if (!value || Math.abs(value - width) < 0.5) return;
      width = value;
      drawn = null;
      if (long) drawWhole();
      move();
      rebase();
    }
    // A drag goes on from where the needle is when the scale changes beneath it.
    function rebase() {
      if (drag) Object.assign(drag, { x: drag.now, from: position, shift: position - along(drag.now) });
    }

    // `during` gets each move, `after` the end; a press that did not move is one as well.
    function draggable(target, during, after) {
      listen(target, 'pointerdown', event => {
        if (event.button || drag) return;
        rest();
        turned = false;
        drag = { target, id: event.pointerId, x: event.clientX, now: event.clientX, from: position, shift: 0, speed: 0,
          last: event.clientX, time: event.timeStamp, moved: false };
      });
      listen(target, 'pointermove', event => {
        if (drag?.target !== target || drag.id !== event.pointerId) return;
        const time = event.timeStamp - drag.time;
        drag.now = event.clientX;
        if (time > 0) {
          drag.speed = 0.6 * drag.speed + 0.4 * (event.clientX - drag.last) / time;
          drag.last = event.clientX;
          drag.time = event.timeStamp;
        }
        if (!drag.moved) {
          if (Math.abs(event.clientX - drag.x) <= slack) return;
          // What the press has set going stops where it is.
          rest();
          drag.moved = turned = true;
          drag.from = position;
          target.setPointerCapture?.(event.pointerId);
        }
        during(event.clientX - drag.x, event);
      });
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) listen(target, name, event => {
        // A drag has the pointer to itself, so leaving ends only a press. A touch loses the capture of the part it is on
        // when the drag takes it over.
        if (drag?.target !== target || drag.id !== event.pointerId || (name === 'pointerleave' && drag.moved)
          || (name === 'lostpointercapture' && event.target !== target)) return;
        const { moved, speed, time } = drag;
        drag = null;
        clearTimeout(hold);
        const thrown = name === 'pointerup' && event.timeStamp - time <= 80;
        if (name === 'pointerup' || moved) after({ event, moved, speed: thrown ? speed : 0 }); else go(index);
        settle();
      });
    }
    const inside = x => x - face.getBoundingClientRect().left;
    draggable(face, by => follow(drag.from - by / gap), ({ event, moved, speed }) => {
      input.focus({ preventScroll: true });
      if (moved) go(position - Math.max(-2.2, Math.min(2.2, speed)) * 140 / gap, 320);
      else go(position + (inside(event.clientX) - width / 2) / gap, 260);
    });
    const along = x => (inside(x) - strip.edge) / Math.max(1, width - 2 * strip.edge) * (passes.length - 1);
    draggable(overview, (_, event) => follow(along(event.clientX) + drag.shift), ({ event, moved }) => {
      if (moved) go(position); else go(along(event.clientX), 380);
      input.focus({ preventScroll: true });
    });
    draggable(wheel, by => follow(drag.from + by / wheelStep), ({ moved }) => {
      go(moved ? position : index);
      if (moved) input.focus({ preventScroll: true });
    });
    // A button held down goes on by itself.
    listen(wheel, 'pointerdown', event => {
      const by = Number(event.target.closest?.('button')?.dataset.by ?? 0);
      if (!by || drag?.target !== wheel || drag.id !== event.pointerId) return;
      const again = () => {
        turned = true;
        go(index + by, 70, true);
        hold = setTimeout(again, 75);
      };
      hold = setTimeout(again, 420);
    });
    listen(input, 'input', () => go(Number(input.value) - 1));

    if (window.ResizeObserver) {
      const observer = new window.ResizeObserver(entries => measure(entries.at(-1).contentRect?.width));
      observer.observe(face);
      own(() => observer.disconnect());
    }
    own(rest);

    return {
      node,
      isTurning: () => turning,
      // `of` is the number of the last iteration, `time` and `value` say what is
      // recorded for the one on view, in short and in full.
      update({ passes: nextPasses, index: nextIndex, name, of, time, value, notes }) {
        const changed = nextPasses !== passes;
        // Iterations that come or go beneath a turning hand leave the needle where it is on the scale, and the drag goes
        // on from there. A button that is held goes on as well.
        if (changed) {
          if (!drag) rest();
          if (frame !== null) window.cancelAnimationFrame(frame);
          frame = null;
          position = drag?.moved ? position + nextIndex - index : nextIndex;
        }
        passes = nextPasses;
        index = nextIndex;
        if (changed) {
          long = passes.length > few;
          look = long ? tall : low;
          gap = long ? 16 : 38;
          longest = passes.reduce((most, { span }) => Math.max(most, span ?? 0), 0);
          drawn = null;
          node.toggleAttribute('data-low', !long);
          overview.toggleAttribute('hidden', !long);
          const failures = passes.filter(pass => pass.failed).length, seekable = long && failures > 0 && failures < passes.length;
          for (const seeker of seekers) {
            if (!seekable && document.activeElement === seeker) input.focus({ preventScroll: true });
            seeker.hidden = !seekable;
          }
          input.max = passes.length;
          if (width && long) drawWhole();
          move();
          rebase();
        }
        node.setAttribute('aria-label', `Iterations of ${name}`);
        input.value = index + 1;
        input.setAttribute('aria-valuetext', `${passes[index].name} of ${of}, ${value}`);
        if (said.textContent !== `Iteration ${input.getAttribute('aria-valuetext')}`) said.textContent = '';   // no longer so
        if (face.title !== value) face.title = value;
        clock.textContent = time;
        number.textContent = passes[index].name;
        number.style.minWidth = `${of.length}ch`;   // the buttons beside it keep their place
        total.textContent = `of ${of}`;
        note.textContent = notes;
        note.hidden = !notes;
        if (!window.ResizeObserver) measure(face.clientWidth);
      },
      dispose() {
        disposeParts();
        node.remove();
      },
    };
  });
}
