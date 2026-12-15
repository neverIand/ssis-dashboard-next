import assert from 'node:assert/strict';
import test from 'node:test';
import { specificity, stylesheet } from './css-rules.js';

// The helper the stylesheet tests rely on: cascade order, parsing edge cases and media evaluation.
test('specificity counts :is/:not/:has by their strongest argument and :where as nothing', () => {
  assert.deepEqual(specificity('.a'), [0, 1, 0]);
  assert.deepEqual(specificity('#x .a > td::before'), [1, 1, 2]);
  assert.deepEqual(specificity(':is(.a, #b)[data-x="1"]'), [1, 1, 0]);
  assert.deepEqual(specificity('tr:not(.a, .b .c) td'), [0, 2, 2]);
  assert.deepEqual(specificity(':where(#x) a'), [0, 0, 1]);
  assert.deepEqual(specificity('col:nth-child(2)'), [0, 1, 1]);
  assert.deepEqual(specificity(':nth-child(1 of #a, .b)'), [1, 1, 0]);
  assert.deepEqual(specificity(':is(.x, :is(#y, .z))'), [1, 0, 0]);
});

test('get() picks the cascade winner: importance, then specificity, then source order', async () => {
  const sheet = await stylesheet(`.a { color: red !important } .a { color: blue }
    .b.c, .b { width: 1px } .b { width: 2px } :is(.b, #id) { width: 3px }
    @media (width >= 40rem) { .d { order: 1 } } .d { order: 2 }
    :is(.e, :nth-child(1 of #f)) { order: 1 } .e { order: 2 } :is(.g, :is(.h, #i)) { order: 1 } .h { order: 2 }`);
  assert.equal(await sheet.get('.a', 'color'), 'red !important');
  assert.equal(await sheet.get('.b', 'width'), '3px', 'the :is() rule has #id specificity');
  assert.equal(await sheet.get('.b.c', 'width'), '1px');
  assert.equal(await sheet.get(':is(.b, #id)', 'width'), '3px', 'a selector with :is() is found as written');
  assert.equal(await sheet.get('.d', 'order', { width: 800 }), '2', 'a later top-level rule wins');
  assert.equal(await sheet.get('.d', 'order', { width: 400 }), '2');
  assert.equal(await sheet.get('.e', 'order'), '1', 'an :nth-child(of #id) argument counts');
  assert.equal(await sheet.get('.h', 'order'), '1', 'a nested :is() branch is found, with its #id specificity');
  assert.equal(await sheet.get(['.type', '.type[data-x="1"]'], 'order'), undefined);
  // Inside one rule the later declaration wins, also across a shorthand and its longhand.
  const inner = await stylesheet('.k { background: red; background-color: blue } .m { overflow: auto; overflow-x: clip }');
  assert.equal(await inner.get('.k', 'background'), await inner.value('background-color', 'blue'));
  assert.equal(await inner.get('.m', 'overflow-x'), 'clip');
  assert.equal(await inner.get('.m', 'overflow-y'), 'auto');
});

test('get() resolves a padding or margin side through the box, axis and logical shorthands', async () => {
  const sheet = await stylesheet(`.p { padding: 1px 2px 3px } .p.x, .p { padding-block: 5px 6px }
    .q { margin: 0 clamp(1px, 2vw, 3px) } :is(.q) { margin-inline-start: 4px }
    .r { padding-inline: 7px 8px } .r.y, .r { padding-right: 9px } .s { margin: 1px 2px 3px 4px }`);
  const side = async (selector, property, expected) => assert.equal(await sheet.get(selector, property),
    await sheet.value(property, expected), `${selector} ${property}`);
  await side('.p', 'padding-top', '5px');
  await side('.p', 'padding-bottom', '6px');
  await side('.p', 'padding-left', '2px');
  await side('.p', 'padding-right', '2px');
  await side('.q', 'margin-top', '0');
  await side('.q', 'margin-right', 'clamp(1px, 2vw, 3px)');
  await side('.q', 'margin-left', '4px');
  await side('.r', 'padding-left', '7px');
  await side('.r', 'padding-right', '9px');
  for (const [property, expected] of [['margin-top', '1px'], ['margin-right', '2px'], ['margin-bottom', '3px'], ['margin-left', '4px']]) {
    await side('.s', property, expected);
  }
  assert.equal(await sheet.get('.s', 'padding-top'), undefined);
  // A bracket inside a string does not join parts; !important stays on the side it wins.
  const quoted = await stylesheet('.t { --gap: 1px; margin: var(--gap, "(") 2px !important } .t { margin-right: 5px }');
  assert.equal(await quoted.get('.t', 'margin-right'), `${await quoted.value('margin-right', '2px')} !important`);
  assert.equal(await quoted.get('.t', 'margin-top'), `${await quoted.value('margin-top', 'var(--gap, "(")')} !important`);
});

test('get() resolves row-gap and column-gap through the gap shorthand', async () => {
  const sheet = await stylesheet(`.g { gap: 1px 2px } .g { row-gap: 3px } .h { column-gap: 4px } .h { gap: 5px }
    .k { gap: clamp(1px, 2vw, 3px) 6px }`);
  const gap = async (selector, property, expected) => assert.equal(await sheet.get(selector, property),
    await sheet.value(property, expected), `${selector} ${property}`);
  await gap('.g', 'row-gap', '3px');
  await gap('.g', 'column-gap', '2px');
  await gap('.h', 'row-gap', '5px');
  await gap('.h', 'column-gap', '5px');
  await gap('.k', 'row-gap', 'clamp(1px, 2vw, 3px)');
  await gap('.k', 'column-gap', '6px');
});

test('parsing survives braces in strings; range and nested media evaluate; unknown syntax throws', async () => {
  const sheet = await stylesheet(`.q::before { content: "}" } .r { color: red }
    @media (550px < width < 650px) { .s { order: 1 } }
    @media (width >= 30rem) { @media (width < 50rem) { .t { order: 1 } } }
    @media (forced-colors: active) { .u { order: 1 } }`);
  assert.equal(await sheet.get('.r', 'color'), 'red');
  assert.equal(await sheet.get('.s', 'order', { width: 600 }), '1');
  assert.equal(await sheet.get('.s', 'order', { width: 700 }), undefined);
  assert.equal(await sheet.get('.t', 'order', { width: 600 }), '1');
  assert.equal(await sheet.get('.t', 'order', { width: 900 }), undefined);
  assert.equal(await sheet.get('.u', 'order', { width: 600 }), undefined, 'feature conditions are not assumed');
  assert.equal(await sheet.get('.u', 'order', { media: '(forced-colors: active)' }), '1');
  // A feature and a width in one query: both must hold.
  const both = await stylesheet('@media (forced-colors: active) and (width <= 31.3333rem) { .y { order: 1 } }');
  assert.equal(await both.get('.y', 'order', { media: '(forced-colors: active)', width: 420 }), '1');
  assert.equal(await both.get('.y', 'order', { media: '(forced-colors: active)', width: 1400 }), undefined);
  assert.equal(await both.get('.y', 'order', { width: 420 }), undefined);
  assert.equal(await both.get('.y', 'order', { media: '(forced-colors: active)' }), undefined);
  // A container query measures the query container in root rems (15 px), not the viewport in initial rems.
  const contained = await stylesheet(`@container (width < 36rem) { .z { order: 1 } }
    @container (36rem <= width < 45rem) { .z { order: 2 } }`);
  assert.equal(await contained.get('.z', 'order', { container: 539 }), '1');
  assert.equal(await contained.get('.z', 'order', { container: 541 }), '2');
  assert.equal(await contained.get('.z', 'order', { container: 676 }), undefined);
  assert.equal(await contained.get('.z', 'order', { width: 500 }), undefined, 'a viewport width is not a container width');
  const summed = await stylesheet('@container (width < calc(36rem + 2px)) { .z { order: 1 } }');
  assert.equal(await summed.get('.z', 'order', { container: 541 }), '1', 'a calc() sum of lengths evaluates');
  assert.equal(await summed.get('.z', 'order', { container: 542 }), undefined);
  // Lightning CSS prints a zero length without its unit.
  const zero = await stylesheet('@container (width > 0px) { .z { order: 1 } } @media (width > calc(0px + 0px)) { .y { order: 1 } }');
  assert.equal(await zero.get('.z', 'order', { container: 1 }), '1');
  assert.equal(await zero.get('.z', 'order', { container: 0 }), undefined);
  assert.equal(await zero.get('.y', 'order', { width: 1 }), '1');
  const portrait = await stylesheet('@container (orientation: portrait) { .x { order: 1 } }');
  await assert.rejects(portrait.get('.x', 'order', { container: 600 }), /Unsupported/);
  const named = await stylesheet('@container cards (width < 9rem) { .z { order: 3 } }');
  await assert.rejects(named.get('.z', 'order', { container: 100 }), /Unsupported/, 'named containers are not modelled');
  const unknown = await stylesheet('@media (orientation: portrait), (width > 10px) { .v { order: 1 } }');
  await assert.rejects(unknown.get('.v', 'order', { width: 600 }), /Unsupported/);
  // Cascade-changing at-rules are rejected, not dropped; a comment marker inside a string is text.
  await assert.rejects(stylesheet('@layer demo; .x { color: red }'), /Unsupported/);
  await assert.rejects(stylesheet('@supports (display: grid) { .x { color: red } }'), /Unsupported/);
  const quoted = await stylesheet('.w::before { content: "/* test */" }');
  assert.equal(await quoted.get('.w::before', 'content'), '"/* test */"');
});
