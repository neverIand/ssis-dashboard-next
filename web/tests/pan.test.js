import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPan } from '../src/pan.js';
import { activeListeners } from './fixtures.js';

// A region of 400 x 300 px with more to show, and a pointer that keeps its ID and buttons as a browser does.
function region(t, size = {}) {
  const captured = new Set();
  const node = Object.assign(new EventTarget(), { dataset: {}, scrollLeft: 100, scrollTop: 50, clientWidth: 400, clientHeight: 300,
    scrollWidth: 900, scrollHeight: 300, getBoundingClientRect: () => ({ left: 10, top: 20 }),
    setPointerCapture: id => captured.add(id), hasPointerCapture: id => captured.has(id), releasePointerCapture: id => captured.delete(id), ...size });
  const dispose = mountPan(node);
  t.after(dispose);
  const send = (name, changes = {}) => {
    const event = Object.assign(new Event(name, { cancelable: true }), { button: 0, buttons: name === 'pointerup' ? 0 : 1, pointerId: 1,
      pointerType: 'mouse', clientX: 200, clientY: 200, detail: 1, ...changes });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { node, captured, dispose, send, at: () => [node.scrollLeft, node.scrollTop] };
}

test('dragging with the mouse moves the content with the pointer, and its end is not a click', t => {
  const { node, captured, send, at } = region(t);
  send('pointerdown'); send('pointermove', { clientX: 150, clientY: 230 });
  assert.deepEqual([at(), node.dataset.dragging, [...captured]], [[150, 20], '', [1]]);
  assert.equal(send('selectstart'), true);
  send('pointerup');
  assert.deepEqual(['dragging' in node.dataset, captured.size], [false, 0]);
  assert.equal(send('click'), true); assert.equal(send('click'), false);
  send('pointermove', { clientX: 0 }); assert.equal(node.scrollLeft, 150);
  assert.equal(send('selectstart'), false);
});

test('a press that barely moves stays a click; other buttons, touch and the scrollbar do not drag', t => {
  const { send, at } = region(t);
  send('pointerdown'); send('pointermove', { clientX: 202, clientY: 202 }); send('pointerup');
  assert.equal(send('click'), false);
  for (const changes of [{ button: 1 }, { pointerType: 'touch' }, { clientX: 410 }, { clientY: 320 }]) {
    send('pointerdown', changes); send('pointermove', { ...changes, clientX: 60 }); send('pointerup');
  }
  assert.deepEqual(at(), [100, 50]);
});

test('a press within data-no-pan is left to what stands there', t => {
  const { node, at } = region(t);
  for (const [inside, end] of [[true, [100, 50]], [false, [150, 50]]]) {
    for (const [name, clientX] of [['pointerdown', 200], ['pointermove', 150]]) {
      const event = Object.assign(new Event(name), { button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', clientX, clientY: 200 });
      Object.defineProperty(event, 'target', { value: { closest: selector => inside && selector === '[data-no-pan]' ? {} : null } });
      node.dispatchEvent(event);
    }
    assert.deepEqual(at(), end);
  }
});

test('a button released outside the region ends the drag, before it began or not', t => {
  const { node, captured, send, at } = region(t);
  send('pointerdown'); send('pointermove', { clientX: 100, buttons: 0 }); send('pointermove', { clientX: 50 });
  assert.deepEqual([at(), captured.size], [[100, 50], 0]);
  send('pointerdown'); send('pointermove', { clientX: 150 }); send('pointermove', { clientX: 100, buttons: 0 });
  assert.deepEqual([node.scrollLeft, 'dragging' in node.dataset, captured.size], [150, false, 0]);
});

test('a press that leaves the region before it moves the content is over, even when another press comes back in', t => {
  const { captured, send, at } = region(t);
  send('pointerdown', { clientX: 12 }); send('pointerleave', { clientX: 9 }); send('pointermove', { clientX: 100 });
  assert.deepEqual([at(), captured.size], [[100, 50], 0]);
});

test('only the click of the pointer that dragged is left out', t => {
  const { send } = region(t);
  send('pointerdown'); send('pointermove', { clientX: 150 }); send('pointerup');
  assert.deepEqual([send('click', { pointerId: 2 }), send('click'), send('click')], [false, true, false]);
  // A browser whose click has no pointer ID.
  send('pointerdown'); send('pointermove', { clientX: 100 }); send('pointerup');
  assert.equal(send('click', { pointerId: undefined }), true);
  // Another pointer presses before the click of the drag arrives.
  const touch = { pointerId: 2, pointerType: 'touch' };
  for (const pointerId of [2, undefined]) {
    send('pointerdown'); send('pointermove', { clientX: 150 }); send('pointerup');
    send('pointerdown', touch); send('pointerup', touch);
    assert.deepEqual([send('click', { ...touch, pointerId }), send('click')], [false, true], String(pointerId));
  }
  // Two mice: neither the press of the other nor its click ends the wait.
  send('pointerdown'); send('pointermove', { clientX: 100 }); send('pointerup');
  send('pointerdown', { pointerId: 2 }); send('pointerup', { pointerId: 2 });
  assert.deepEqual([send('click', { pointerId: 2 }), send('click'), send('click')], [false, true, false]);
  // A drag whose click never came does not take the next one.
  send('pointerdown'); send('pointermove', { clientX: 100 }); send('pointerup');
  send('pointerdown', { clientX: 410 }); send('pointerup'); assert.equal(send('click'), false, 'a press on the scrollbar');
});

test('another pointer neither moves nor ends a drag', t => {
  const { send, at } = region(t), touch = { pointerId: 2, pointerType: 'touch' };
  send('pointerdown'); send('pointermove', { ...touch, clientX: 0 }); assert.deepEqual(at(), [100, 50]);
  send('pointerup', touch); send('pointermove', { clientX: 150 }); assert.deepEqual(at(), [150, 50]);
});

test('a cancelled drag, and the end of one, leave a click without a pointer alone', t => {
  const { send } = region(t);
  send('pointerdown'); send('pointermove', { clientX: 150 }); send('pointercancel');
  assert.equal(send('click'), false);
  send('pointerdown'); send('pointermove', { clientX: 150 }); send('pointerup');
  assert.equal(send('click', { detail: 0 }), false);
});

test('a drag over content that fits selects no text either', t => {
  const { node, send, at } = region(t, { scrollWidth: 400, scrollLeft: 0, scrollTop: 0 });
  Object.defineProperties(node, { scrollLeft: { get: () => 0, set() {} }, scrollTop: { get: () => 0, set() {} } });
  send('pointerdown'); assert.equal(send('selectstart'), true);
  send('pointermove', { clientX: 100 }); assert.equal(send('selectstart'), true);
  send('pointerup'); assert.deepEqual([at(), send('selectstart')], [[0, 0], false]);
});

test('disposal ends a drag, releases the pointer and removes every listener', t => {
  const count = activeListeners(t), before = count(), run = region(t);
  run.send('pointerdown'); run.send('pointermove', { clientX: 150 });
  run.dispose();
  assert.deepEqual([count(), run.captured.size, 'dragging' in run.node.dataset], [before, 0, false]);
});
