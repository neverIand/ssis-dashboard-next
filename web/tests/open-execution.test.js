import assert from 'node:assert/strict';
import test from 'node:test';
import { mountOpenExecution } from '../src/open-execution.js';
import { Node } from './overview-dom.js';

function mount(form = true) {
  const document = { activeElement: null }, root = new Node(document, 'body'), opened = [], went = [];
  root.ownerDocument = document;
  document.defaultView = { location: { assign: href => went.push(href) } };
  const node = new Node(document, 'form'), field = new Node(document, 'input'), refused = [];
  node.append(field); node.dataset.openExecution = '/ops/app/executions/';
  field.setCustomValidity = text => { field.refusal = text; }; field.reportValidity = () => refused.push(field.refusal);
  node.querySelector = selector => selector === 'input' ? field : null;
  root.querySelector = selector => form && selector === '[data-open-execution]' ? node : null;
  const submit = text => { field.value = text; const event = new Event('submit', { cancelable: true }); node.dispatchEvent(event); return event.defaultPrevented; };
  return { document, root, field, opened, went, refused, submit };
}

test('an execution ID opens its page beneath the prefix, exactly as typed, with or without spaces and a #', () => {
  const run = mount(), dispose = mountOpenExecution(run.root, { open: href => run.opened.push(href) });
  for (const text of ['47999', ' 47999 ', '#47999', '\t#1\n', '9223372036854775807', '9007199254740993']) assert.equal(run.submit(text), true, text);
  assert.deepEqual(run.opened, ['47999', '47999', '47999', '1', '9223372036854775807', '9007199254740993'].map(id => `/ops/app/executions/${id}`));
  assert.deepEqual(run.refused, []);
  dispose(); assert.equal(run.submit('5'), false); assert.equal(run.opened.length, 6);
});

test('anything else is refused in place until it is changed, and an empty field only takes the focus', () => {
  const run = mount(); mountOpenExecution(run.root, { open: href => run.opened.push(href) });
  for (const text of ['0', '007', '-1', '1.5', '1e3', '12 34', '##1', '../history', '9223372036854775808', '１２', 'abc']) {
    run.submit(text); assert.match(run.refused.pop() ?? '', /^Enter an execution ID/, text);
    run.field.dispatchEvent(new Event('input')); assert.equal(run.field.refusal, '', 'typing again lifts it');
  }
  assert.equal(run.document.activeElement, null);
  for (const text of ['', '  ', '#']) { run.document.activeElement = null; run.submit(text); assert.ok(run.document.activeElement === run.field); }
  assert.deepEqual([run.opened, run.refused], [[], []]);
});

test('the page opens by a normal navigation, so Back returns, and a header without the field mounts nothing', () => {
  const run = mount(); mountOpenExecution(run.root); run.submit('8'); assert.deepEqual(run.went, ['/ops/app/executions/8']);
  assert.doesNotThrow(() => mountOpenExecution(mount(false).root)());
});
