// Moves a scrolling region by dragging it with the mouse, but not from within `data-no-pan`, where a drag means something
// else. Touch, the wheel and the keyboard scroll it as they always do.
export function mountPan(region) {
  const slack = 4;   // a click may wander this far, in px
  const ended = new Set();   // pointers whose drag has just ended, their click still to come
  let start = null, last = null;   // the drag, and the last pointer to press
  function down(event) {
    last = event.pointerId;
    ended.delete(last);
    if (event.button !== 0 || event.pointerType !== 'mouse' || event.target?.closest?.('[data-no-pan]')) return;
    // Nothing to move, or a press on the region's own scrollbar.
    const box = region.getBoundingClientRect(), { clientWidth: width, clientHeight: height } = region;
    if ((region.scrollWidth <= width && region.scrollHeight <= height)
        || event.clientX - box.left >= width || event.clientY - box.top >= height) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, left: region.scrollLeft, top: region.scrollTop, moved: false };
  }
  function move(event) {
    if (start?.id !== event.pointerId) return;
    // The button came up where the region could not see it.
    if (!(event.buttons & 1)) { stop(); return; }
    const x = event.clientX - start.x, y = event.clientY - start.y;
    if (!start.moved) {
      if (Math.hypot(x, y) < slack) return;
      start.moved = true;
      region.dataset.dragging = '';
      region.setPointerCapture(event.pointerId);
    }
    region.scrollLeft = start.left - x;
    region.scrollTop = start.top - y;
  }
  function stop() {
    if (!start) return;
    const { id, moved } = start;
    start = null;
    delete region.dataset.dragging;
    if (moved && region.hasPointerCapture(id)) region.releasePointerCapture(id);
  }
  function up(event) {
    if (start?.id !== event.pointerId) return;
    if (start.moved) ended.add(event.pointerId);
    stop();
  }
  // The pointer left before the drag began, its capture ended, or the browser took it over.
  const cancel = event => { if (start?.id === event.pointerId) stop(); };
  // The end of a drag is not a click on what lies under the pointer; a click without a pointer (detail 0) is one.
  function click(event) {
    if (!event.detail || !ended.delete(event.pointerId ?? last)) return;
    event.stopPropagation();
    event.preventDefault();
  }
  // A drag selects no text.
  const select = event => { if (start) event.preventDefault(); };
  const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', cancel],
    ['pointerleave', cancel], ['lostpointercapture', cancel], ['selectstart', select], ['click', click, true]];
  for (const [name, handler, capture] of listeners) region.addEventListener(name, handler, capture);
  return () => {
    for (const [name, handler, capture] of listeners) region.removeEventListener(name, handler, capture);
    stop();
  };
}
