import { mountParts } from './mount-parts.js';
import { mountPan } from './pan.js';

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
// selected step, in a panel that can fill the browser window. `onFill` is called before the size of the region changes.
export function mountFrame({ panel, scroll, details, expand, onFill = () => {} }) {
  return mountParts((own, dispose) => {
    const document = panel.ownerDocument, window = document.defaultView;
    const listen = (node, event, handler) => {
      node.addEventListener(event, handler);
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
      expand.textContent = value ? 'Restore view' : 'Expand view';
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
    listen(window, 'resize', fit);
    listen(details, 'blur', fit);
    listen(document, 'keydown', event => {
      if (event.key !== 'Escape' || outside === null || event.defaultPrevented) return;
      event.preventDefault();
      fill(false);
    });
    return { fit, fill, toggleFill: () => fill(outside === null), markPannable, position, reveal, dispose };
  });
}
