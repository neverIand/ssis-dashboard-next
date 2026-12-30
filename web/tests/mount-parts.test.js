import assert from 'node:assert/strict';
import test from 'node:test';
import { mountParts } from '../src/mount-parts.js';
import { mountDetail } from '../src/render-detail.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { metadata } from './fixtures.js';
import { executablePage } from './executable-fixture.js';

test('a mount that throws disposes the parts it has in reverse order and reports its own error', () => {
  const order = [], failure = new Error('missing node');
  assert.throws(() => mountParts(own => {
    own(() => order.push('first'));
    own({ dispose: () => { order.push('second'); throw new Error('cleanup'); } });
    own(() => order.push('third'));
    throw failure;
  }), error => error === failure);
  assert.deepEqual(order, ['third', 'second', 'first']);
  const done = [];
  const mounted = mountParts((own, dispose) => {
    own(() => done.push('a')); own(() => done.push('b'));
    return { dispose };
  });
  mounted.dispose();
  mounted.dispose();
  assert.deepEqual(done, ['b', 'a']);
  // Named parts are released now, in the order given, and not again.
  const named = [];
  const a = () => named.push('a'), b = { dispose: () => named.push('b') }, c = () => named.push('c');
  const partial = mountParts((own, dispose) => { own(a); own(b); own(c); return { dispose }; });
  partial.dispose(a, b);
  partial.dispose();
  assert.deepEqual(named, ['a', 'b', 'c']);
  // A part owned twice is still released once.
  const twice = [];
  const once = () => twice.push('once');
  const repeated = mountParts((own, dispose) => { own(once); own(once); return { dispose }; });
  repeated.dispose(once);
  repeated.dispose();
  assert.deepEqual(twice, ['once']);
});

// Every listener added to any EventTarget while the callback runs, and whether it was removed again.
function trackListeners(t) {
  const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype, live = new Set();
  const key = (target, type, listener, options) => [target, type, listener, typeof options === 'boolean' ? options
    : Boolean(options?.capture)];
  const find = parts => [...live].find(item => item.every((value, index) => value === parts[index]));
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (listener && !find(key(this, type, listener, options))) live.add(key(this, type, listener, options));
    return add.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    live.delete(find(key(this, type, listener, options)));
    return remove.call(this, type, listener, options);
  };
  const restore = () => Object.assign(EventTarget.prototype, { addEventListener: add, removeEventListener: remove });
  t.after(restore);
  return { live, restore };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('detail markup without any one node throws while mounting, leaving no listener or request, or works without it', async t => {
  const rejections = [], rejected = reason => rejections.push(reason);
  process.on('unhandledRejection', rejected);
  t.after(() => process.off('unhandledRejection', rejected));
  const reply = resource => resource.endsWith('/executables') ? executablePage() : detailResponse('17');
  // The nodes a complete mount, its first render with data and its disposal read, in the order they are read.
  const seen = [];
  {
    const dom = detailDOM(), query = dom.root.querySelector;
    dom.root.querySelector = selector => { if (!seen.includes(selector)) seen.push(selector); return query(selector); };
    const screen = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/app/', api: { get: reply } });
    await flush();
    screen.dispose();
  }
  assert.ok(seen.includes('[data-history-chart-toggle]') && seen.includes('[data-events-next]'), seen.join(' '));
  const optional = [];
  for (const missing of seen) {
    for (const answered of [false, true]) {
      const dom = detailDOM(), query = dom.root.querySelector, signals = [];
      dom.root.querySelector = selector => selector === missing ? null : query(selector);
      const tracker = trackListeners(t);
      let screen = null;
      try {
        screen = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/app/', api: { get(resource, { signal }) {
          signals.push(signal);
          return answered ? Promise.resolve(reply(resource)) : new Promise(() => {});
        } } });
      } catch (error) { assert.ok(error instanceof TypeError, `${missing}: ${error}`); }
      if (screen) {
        await flush();
        assert.equal(screen.dispose(), undefined);
        if (answered) optional.push(missing);
      }
      tracker.restore();
      // The link in a row goes with the row, listener and all.
      const left = [...tracker.live].filter(([target]) => target.className !== 'cell-link');
      assert.equal(left.length, 0, `${missing}: ${left.length} listeners left`);
      if (!answered) assert.ok(signals.length === 0 || signals.every(signal => signal.aborted), `${missing}: a request was left running`);
    }
  }
  await flush();
  assert.deepEqual(rejections, []);
  assert.deepEqual(optional.sort(), ['[data-first-error]', '[data-history-return]', '[data-legacy-detail-link]',
    '[data-legacy-errors]', '[data-tab-notes]'].sort());
});
