import assert from 'node:assert/strict';
import test from 'node:test';

import { mountRefreshControls } from '../src/refresh-controls.js';
import { activeListeners } from './fixtures.js';
import { overviewDOM } from './overview-dom.js';

const poll = (changes = {}) => ({ mode: 'scheduled', paused: false, visible: true, failures: 0, delayMs: 30000, nextAt: 30000, stream: null, ...changes });
const drawn = (changes = {}) => ({ selected: true, busy: false, refreshing: false, poll: poll(), shown: true, loading: 'Loading', failed: '',
  retryable: true, details: ['Observed now'], times: ' Window.', ...changes });
function view() {
  const calls = [];
  return { calls, refresh: () => calls.push('refresh'), togglePolling: () => calls.push('toggle'), setPaused: value => calls.push(['paused', value]),
    setVisible: value => calls.push(['visible', value]) };
}

test('the view on the page takes the presses and draws; the other one does neither', t => {
  const dom = overviewDOM(), controls = mountRefreshControls(dom.root), first = view(), second = view();
  t.after(controls.dispose);
  const press = key => dom.get(key).dispatchEvent(new Event('click'));
  press('overview-refresh');
  controls.use(first);
  controls.draw(first, drawn());
  assert.deepEqual([dom.get('poll-status').textContent, dom.get('cohort-tip-window').textContent, dom.get('overview-refresh').disabled], ['Polling', ' Window.', false]);
  press('overview-refresh'); press('poll-toggle');
  controls.use(first);
  assert.deepEqual(first.calls, [['paused', false], ['visible', true], 'refresh', 'toggle'], 'the same view again changes nothing');
  controls.use(second);
  controls.draw(first, drawn({ selected: false, times: ' Old.' }));
  assert.deepEqual([dom.get('cohort-tip-window').textContent, dom.get('overview-refresh').disabled], [' Window.', false]);
  press('overview-refresh');
  assert.deepEqual([first.calls.length, second.calls], [4, [['paused', false], ['visible', true], 'refresh']]);
});

test('a pause and a hidden tab hold for the view that follows', t => {
  const dom = overviewDOM(), controls = mountRefreshControls(dom.root), first = view(), second = view();
  t.after(controls.dispose);
  controls.use(first);
  controls.draw(first, drawn({ poll: poll({ mode: 'paused', paused: true, nextAt: null }) }));
  dom.document.visibilityState = 'hidden'; dom.document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(first.calls.at(-1), ['visible', false]);
  controls.use(second);
  assert.deepEqual(second.calls, [['paused', true], ['visible', false]]);
});

test('a failure without a page is named; with one it goes to the title', t => {
  const dom = overviewDOM(), controls = mountRefreshControls(dom.root), first = view(), status = dom.get('poll-status');
  t.after(controls.dispose);
  controls.use(first);
  controls.draw(first, drawn({ shown: false, failed: 'Packages unavailable', details: ['Access is denied.'], retryable: false }));
  assert.match(status.textContent, /Packages unavailable$/);
  assert.equal(status.title, 'Access is denied.');
  controls.draw(first, drawn({ shown: false }));
  assert.deepEqual([status.textContent, /^Loading/.test(status.title)], ['Polling', true]);
  controls.draw(first, drawn({ shown: false, selected: false }));
  assert.deepEqual([status.textContent, dom.get('poll-toggle').disabled], ['', true]);
});

test('markup that lacks a control throws before anything listens; disposal removes every listener', t => {
  const count = activeListeners(t), dom = overviewDOM(), query = dom.root.querySelector, before = count();
  dom.root.querySelector = selector => selector === '[data-poll-status]' ? null : query(selector);
  assert.throws(() => mountRefreshControls(dom.root), /Missing refresh controls markup/);
  assert.equal(count(), before);
  dom.root.querySelector = query;
  const controls = mountRefreshControls(dom.root);
  assert.equal(count(), before + 3);
  controls.dispose();
  assert.equal(count(), before);
});
