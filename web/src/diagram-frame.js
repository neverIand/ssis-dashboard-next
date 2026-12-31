import { mountParts } from './mount-parts.js';
import { mountPan } from './pan.js';
import { iconButton } from './ui.js';

const leastHeight = 300, belowFrame = 24;   // px: the frame's least height, and what the page keeps below it

export function drawIcon(document, className, ...shapes) {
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

// What both diagrams of the Tree tab have around them: a region that scrolls, by dragging as well, below the details of the
// selected step, in a panel that can fill the browser window. `onFill` is called before the size of the region changes;
// `chosen` gives the node of the selected step, of an open container its head, or null.
export function mountFrame({ panel, scroll, details, expand, chosen, onFill = () => {} }) {
  return mountParts((own, dispose) => {
    const document = panel.ownerDocument, window = document.defaultView;
    const listen = (node, event, handler, options) => {
      node.addEventListener(event, handler, options);
      own(() => node.removeEventListener(event, handler));
    };
    own(mountPan(scroll));
    // What gives the rest of the page its focus and presses back, while the panel fills the window.
    let outside = null;
    // The region takes what the window has left below its top, so that both ends of it are on view on a page not scrolled.
    // A path too long for the strip above it scrolls there, by the keyboard as well.
    function fit() {
      if (panel.hidden) return;
      const room = window.innerHeight - scroll.getBoundingClientRect().top - window.scrollY - belowFrame;
      const stop = details.scrollHeight > details.clientHeight || document.activeElement === details;
      scroll.style.maxHeight = outside ? '' : `${Math.max(leastHeight, Math.floor(room))}px`;
      if (stop) details.setAttribute('tabindex', 0); else details.removeAttribute('tabindex');
    }
    // Lets the panel fill the browser window; the rest of the page takes no focus and no press meanwhile.
    function fill(value) {
      if (value === (outside !== null)) return;
      panel.toggleAttribute('data-expanded', value);
      onFill();
      iconButton(expand, value ? 'restore' : 'expand', value ? 'Restore view' : 'Expand view');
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
    // Back to the page by the user's own hand. The frame gets smaller, and the page is where it was: the selected step may
    // stand outside of either, also while a control of the toolbar has the focus. A part of the diagram that has it, such as
    // a button of a loop, comes last, so that it is on view where both do not fit.
    function restore() {
      fill(false);
      const step = chosen(), focused = document.activeElement, inside = scroll.contains(focused) && !focused.contains(step);
      for (const node of [step, inside ? focused : null]) node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
    // Whether another view or tab was in its place and the diagram, drawn anew, stands at its start: the view then brings
    // its selected step on view. Asked at each render, and true until a read is over, as what it brings moves the steps. A tab
    // is shown after its views are rendered, so each asks again once it has a size. Whoever moves or uses the diagram
    // meanwhile has seen it: it stays where they put it.
    let away = false;
    for (const name of ['wheel', 'mousedown', 'touchstart', 'keydown']) {
      listen(scroll, name, () => { if (!panel.hidden) away = false; }, { passive: true });
    }
    function comesBack(drawn, busy) {
      if (panel.hidden) away = true;
      if (!away || !drawn || !scroll.clientHeight) return false;
      away = busy;
      return true;
    }
    const toggleFill = () => { if (outside === null) fill(true); else restore(); };
    own(() => fill(false));
    // Something to drag: the diagram is larger than its region.
    function markPannable(drawn) {
      const more = scroll.scrollWidth > scroll.clientWidth || scroll.scrollHeight > scroll.clientHeight;
      scroll.toggleAttribute('data-pannable', drawn && more);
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
    // The details above the diagram change its place, and a press that ended on something else than it began on would be no
    // click. So what changes them waits for the end of a press and its click; of several changes the last one counts.
    let pressed = false, waiting = null, released = null;
    function afterPress(change) {
      if (pressed) waiting = change; else change();
    }
    function release() {
      if (!pressed) return;
      clearTimeout(released);
      released = setTimeout(() => {
        const change = waiting;
        pressed = false;
        waiting = null;
        change?.();
      });
    }
    listen(scroll, 'mousedown', event => {
      if (event.button !== 0) return;
      pressed = true;
      clearTimeout(released);
    });
    // The main button can also come up where the page does not see it, and another one while it is down.
    for (const name of ['mouseup', 'mousemove']) listen(window, name, event => { if (!(event.buttons & 1)) release(); });
    for (const name of ['pointercancel', 'blur']) listen(window, name, release);
    own(() => clearTimeout(released));
    // The details are on view only with a selected step (`node`, of an open container its head). When they appear the
    // diagram stays where it was as far as it can scroll, but does not leave beneath them a step that was on view.
    // Another step starts at the top of a strip that scrolls; a refresh leaves it where it is.
    let described = null;
    function showDetails(node, step) {
      if (described !== step) details.scrollTop = 0;
      described = step;
      if (!node) {
        if (details.contains(document.activeElement)) scroll.focus({ preventScroll: true });
        details.hidden = true;
        return;
      }
      if (!details.hidden) return;
      const { top } = node.getBoundingClientRect(), { seen } = position(node);
      details.hidden = false;
      fit();
      if (!scroll.contains(document.activeElement)) return;
      const now = node.getBoundingClientRect().top;
      scroll.scrollTop += seen ? Math.min(now - top, now - scroll.getBoundingClientRect().top) : now - top;
    }
    listen(window, 'resize', fit);
    listen(details, 'blur', fit);
    listen(document, 'keydown', event => {
      if (event.key !== 'Escape' || outside === null || event.defaultPrevented) return;
      event.preventDefault();
      restore();
    });
    return { fit, fill, toggleFill, comesBack, markPannable, position, reveal, afterPress, showDetails, dispose };
  });
}
