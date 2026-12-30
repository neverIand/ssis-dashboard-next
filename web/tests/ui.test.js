import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mountSkipLink, breakableText, mountClearButton, mountHeaderMenu, mountInfoTips, positionPopover } from '../src/ui.js';
import { Node, overviewDOM } from './overview-dom.js';
import { installPopover } from './popover-dom.js';
import { expectStyle, loadStylesheet } from './css-rules.js';

test('the skip link focuses the main region without following its fragment, and stops after dispose', () => {
  const document = { activeElement: null };
  const root = new Node(document, 'root'), link = new Node(document, 'a'), main = new Node(document, 'main');
  root.ownerDocument = document; root.append(link, main);
  root.querySelector = selector => selector === '.skip-link' ? link : null;
  document.getElementById = id => id === 'main-content' ? main : null;
  const dispose = mountSkipLink(root);
  const click = new Event('click', { cancelable: true });
  link.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, 'no fragment navigation');
  assert.equal(document.activeElement, main);
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
    const modified = new Event('click', { cancelable: true }); Object.defineProperty(modified, key, { value: true });
    document.activeElement = null; link.dispatchEvent(modified);
    assert.equal(modified.defaultPrevented, false, key); assert.equal(document.activeElement, null, key);
  }
  dispose(); document.activeElement = null;
  const later = new Event('click', { cancelable: true });
  link.dispatchEvent(later);
  assert.equal(later.defaultPrevented, false);
  assert.equal(document.activeElement, null);
});

test('a clear button shows while its field has text; a click empties it like typing, and dispose detaches it', () => {
  const document = { activeElement: null };
  const input = Object.assign(new EventTarget(), { value: 'Loads', focus() { document.activeElement = this; } });
  const button = Object.assign(new EventTarget(), { hidden: false });
  const removers = [], inputs = [], cleared = [];
  const listen = (target, type, handler) => {
    target.addEventListener(type, handler); removers.push(() => target.removeEventListener(type, handler));
  };
  input.addEventListener('input', event => inputs.push({ value: input.value, bubbles: event.bubbles }));
  const clear = mountClearButton(button, input, listen, () => cleared.push(input.value));
  assert.equal(button.hidden, false, 'shown at mount for a field that already has text');
  clear.set(''); assert.equal(button.hidden, true);
  clear.set('Daily'); assert.equal(button.hidden, false);
  input.value = ''; clear.sync(); assert.equal(button.hidden, true);
  input.value = 'Typed'; input.dispatchEvent(new Event('input')); assert.equal(button.hidden, false, 'typing shows it');

  inputs.length = 0;
  button.dispatchEvent(new Event('click'));
  assert.equal(input.value, ''); assert.equal(button.hidden, true);
  assert.equal(document.activeElement, input, 'the focus stays in the field');
  assert.deepEqual(inputs, [{ value: '', bubbles: true }], 'one bubbling input event, as typing would send');
  assert.deepEqual(cleared, [''], 'onClear runs after the field is empty');

  for (const remove of removers) remove();
  input.value = 'After'; input.dispatchEvent(new Event('input'));
  assert.equal(button.hidden, true, 'input no longer syncs after dispose');
  button.dispatchEvent(new Event('click'));
  assert.equal(input.value, 'After'); assert.equal(cleared.length, 1);
});

test('a page without a skip link or main region mounts nothing', () => {
  const document = { getElementById: () => null };
  const root = new Node(document, 'root');
  root.querySelector = () => null;
  assert.equal(typeof mountSkipLink(root), 'function');
});

test('names get break opportunities after separators while their text stays identical', () => {
  const dom = overviewDOM(), node = dom.document.createElement('a');
  breakableText(node, 'Load_Fact_Sales.dtsx');
  assert.equal(node.textContent, 'Load_Fact_Sales.dtsx');
  assert.deepEqual(node.children.map(child => child.tag), ['#text', 'wbr', '#text', 'wbr', '#text', 'wbr', '#text']);
  const before = [...node.children];
  breakableText(node, 'Load_Fact_Sales.dtsx');
  assert.deepEqual(node.children, before, 'unchanged names keep their nodes');
  breakableText(node, 'Probe');
  assert.equal(node.textContent, 'Probe');
  assert.equal(node.children.length, 1);
});

function dispatch(node, type, target, key) {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, 'target', { value: target });
  if (key) Object.defineProperty(event, 'key', { value: key });
  node.dispatchEvent(event); return event;
}

test('a restored popover stays visible after its trigger scrolls beyond either viewport edge', () => {
  const document = { documentElement: { clientWidth: 360, clientHeight: 812 } };
  const panel = { ownerDocument: document, style: {}, getBoundingClientRect: () => ({ width: 340, height: 474 }) };
  for (const [anchor, top] of [
    [{ left: 40, top: -370, bottom: -334 }, '8px'],
    [{ left: 40, top: 1000, bottom: 1036 }, '330px']
  ]) {
    positionPopover(panel, { getBoundingClientRect: () => anchor });
    assert.equal(panel.style.left, '12px');
    assert.equal(panel.style.top, top);
  }
});

test('info tips work on hover/focus, fit beside the viewport scrollbar, dismiss on Escape and remove listeners', () => {
  const document = Object.assign(new EventTarget(), { activeElement: null,
    documentElement: { clientWidth: 360, clientHeight: 900 } });
  const window = Object.assign(new EventTarget(), { innerWidth: 375, innerHeight: 900 });
  document.defaultView = window;
  const root = new Node(document, 'root'), container = new Node(document, 'span');
  const button = new Node(document, 'button'), tip = new Node(document, 'span', 'Definition');
  installPopover(tip);
  button.setAttribute('aria-describedby', 'definition');
  root.append(container); container.append(button, tip);
  button.getBoundingClientRect = () => ({ left: 340, top: 870, bottom: 890 });
  tip.getBoundingClientRect = () => ({ width: 330, height: 80 });
  document.getElementById = id => id === 'definition' ? tip : null;
  root.querySelectorAll = () => [button];
  const add = document.addEventListener.bind(document), captures = [];
  document.addEventListener = (type, action, options) => { if (type === 'keydown') captures.push(options.capture); add(type, action, options); };
  const dispose = mountInfoTips(root);
  assert.deepEqual(captures, [true], 'ahead of the popover, menu or list that Escape would close as well');
  assert.equal(tip.matches(':popover-open'), false);
  container.dispatchEvent(new Event('pointerenter'));
  assert.equal(tip.matches(':popover-open'), true); assert.equal(tip.style.left, '22px'); assert.equal(tip.style.top, '784px');
  container.dispatchEvent(new Event('pointerleave')); assert.equal(tip.matches(':popover-open'), false);
  button.focus(); button.dispatchEvent(new Event('focus')); assert.equal(tip.matches(':popover-open'), true);
  // The Escape is spent on the open tip; the next one is for what lies behind it.
  const consumed = () => { const event = dispatch(document, 'keydown', button, 'Escape'); return [event.defaultPrevented, event.cancelBubble]; };
  assert.deepEqual([consumed(), tip.matches(':popover-open'), consumed()], [[true, true], false, [false, false]]);
  assert.equal(document.activeElement, button);
  dispose(); container.dispatchEvent(new Event('pointerenter')); assert.equal(tip.matches(':popover-open'), false);
  tip.showPopover(); consumed(); assert.equal(tip.matches(':popover-open'), true); tip.hidePopover();

  // A second trigger whose tip is missing: nothing is bound, not even for the first.
  const other = new Node(document, 'span'), orphan = new Node(document, 'button');
  orphan.setAttribute('aria-describedby', 'missing');
  root.append(other); other.append(orphan);
  root.querySelectorAll = () => [button, orphan];
  assert.throws(() => mountInfoTips(root), /Missing info tip markup/);
  container.dispatchEvent(new Event('pointerenter'));
  assert.equal(tip.matches(':popover-open'), false);
});

// A header double: in the row measure mode the links and tools measure `needed` px; in the space mode they span the
// header's content box, its width less 16 px padding on each side. Size observers run their callback through a queued
// animation frame, as ui.js asks; ui.js reads no computed padding.
function headerMenu({ width = 600, needed = 500 } = {}) {
  const document = Object.assign(new EventTarget(), { activeElement: null }), observers = [], frames = new Map();
  let nextFrame = 0;
  const observer = kind => class {
    constructor(callback) { this.kind = kind; this.callback = callback; this.targets = []; observers.push(this); }
    observe(target, options) { this.targets.push(target); this.options = options; }
    disconnect() { this.targets = []; }
  };
  const window = Object.assign(new EventTarget(), {
    MutationObserver: observer('mutation'), ResizeObserver: observer('resize'),
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  const runFrames = () => { const due = [...frames.values()]; frames.clear(); due.forEach(callback => callback()); };
  document.defaultView = window;
  const element = extra => Object.assign(new EventTarget(), { dataset: {}, attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    focus(options) { document.activeElement = this; this.focusOptions = options; }, ...extra });
  const layout = { width, needed };
  const link = element(), retry = element();
  const nav = element({ contains: node => node === link, querySelector: selector => selector === 'a' ? link : null,
    getBoundingClientRect: () => ({ width: header.dataset.measure === 'row' ? layout.needed : layout.width - 32 }) });
  const header = element({ querySelector: selector => selector === ':scope > nav' ? nav : null,
    getBoundingClientRect: () => ({ width: layout.width }) });
  const button = element({ hidden: true, contains: node => node === button });
  button.setAttribute('aria-expanded', 'false');
  const root = { ownerDocument: document,
    querySelector: selector => ({ '.header-content': header, '[data-header-menu]': button })[selector] ?? null };
  const notify = kind => observers.filter(item => item.kind === kind && item.targets.length).forEach(item => item.callback([]));
  const resize = value => { layout.width = value; window.dispatchEvent(new Event('resize')); };
  // A key pressed with the focus on a header element; the keydown bubbles to the header.
  const key = (name, target = document.activeElement) => {
    const event = Object.assign(new Event('keydown'), { key: name });
    Object.defineProperty(event, 'target', { value: target });
    header.dispatchEvent(event);
  };
  // A press on the page at a node; the focus leaving a header element for another one.
  const press = target => {
    const event = new Event('pointerdown');
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  };
  const blur = relatedTarget => header.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget }));
  const state = () => [button.hidden, header.dataset.menu, button.getAttribute('aria-expanded')];
  return { document, window, header, nav, button, link, retry, layout, observers, frames, runFrames, notify, resize,
    key, press, blur, state, root };
}

test('the header menu shows when its links and tools would wrap onto a third row, and opens and closes', () => {
  const dom = headerMenu(), { state } = dom;
  const dispose = mountHeaderMenu(dom.root);
  assert.deepEqual(state(), [true, undefined, 'false'], 'one row of 500 px fits a 568 px content box');
  assert.equal('measure' in dom.header.dataset, false, 'measure mode ends after each measurement');
  const [mutations, sizes] = dom.observers;
  assert.deepEqual([mutations.targets, mutations.options],
    [[dom.nav], { subtree: true, childList: true, characterData: true, attributeFilter: ['hidden'] }]);
  assert.deepEqual(sizes.targets, [dom.nav], 'the navigation box is watched for text size changes');

  dom.resize(532);
  assert.deepEqual(state(), [true, undefined, 'false'], 'exactly 500 px of content fits');
  // A size change (larger text, no resize event) measures one frame later; a second change in that frame measures once.
  dom.layout.needed = 500.25; dom.notify('resize'); dom.notify('resize');
  assert.deepEqual(state(), [true, undefined, 'false'], 'nothing changes during the observer delivery');
  assert.equal(dom.frames.size, 1);
  dom.runFrames();
  assert.deepEqual(state(), [false, 'closed', 'false'], 'a quarter pixel more wraps, so the links collapse');
  // Smaller text again: the closed navigation's invisible box shrinks, and the links return without a resize.
  dom.layout.needed = 500; dom.notify('resize'); dom.runFrames();
  assert.deepEqual(state(), [true, undefined, 'false'], 'a closed menu restores the links when they fit again');
  dom.layout.needed = 1 / 64 + 500; dom.notify('resize'); dom.runFrames();
  assert.deepEqual(state(), [false, 'closed', 'false'], 'one layout unit more collapses them');
  dom.layout.needed = 500; dom.resize(531);
  assert.deepEqual(state(), [false, 'closed', 'false'], 'a narrower header keeps them collapsed');
  dom.document.activeElement = null;
  dom.button.dispatchEvent(new Event('click'));
  assert.deepEqual(state(), [false, 'open', 'true']);
  assert.equal(dom.document.activeElement, dom.button, 'a click focuses Menu, as Safari does not');
  assert.deepEqual(dom.button.focusOptions, { preventScroll: true });
  dom.resize(531);
  assert.deepEqual(state(), [false, 'open', 'true'], 'an open menu measures the same and stays open');
  dom.button.dispatchEvent(new Event('click'));
  assert.deepEqual(state(), [false, 'closed', 'false']);
  dom.notify('resize');
  dispose();
  assert.deepEqual(state(), [true, undefined, 'false'], 'dispose leaves the links shown and the button hidden');
  assert.deepEqual(dom.observers.map(item => item.targets), [[], []], 'both observers disconnect');
  assert.equal(dom.frames.size, 0, 'a queued measurement is cancelled');
  dom.resize(300); dom.button.dispatchEvent(new Event('click'));
  assert.deepEqual(state(), [true, undefined, 'false'], 'no listener runs after dispose');
});

test('Escape inside the header menu closes it; widening moves the focus from Menu to the first link', () => {
  const dom = headerMenu({ width: 400 }), { state, key } = dom;
  mountHeaderMenu(dom.root);
  // Escape closes an open menu and returns focus to its button, from a link or the button; a key elsewhere in the
  // header (Retry settings), another key and a closed menu are left alone.
  dom.button.dispatchEvent(new Event('click')); dom.link.focus();
  key('Enter'); assert.deepEqual(state(), [false, 'open', 'true']);
  key('Escape', dom.retry); assert.deepEqual(state(), [false, 'open', 'true'], 'outside the menu');
  assert.equal(dom.document.activeElement, dom.link);
  key('Escape', dom.link); assert.deepEqual(state(), [false, 'closed', 'false']);
  assert.equal(dom.document.activeElement, dom.button);
  dom.document.activeElement = null; key('Escape', dom.button); assert.equal(dom.document.activeElement, null);
  dom.button.dispatchEvent(new Event('click')); key('Escape', dom.button);
  assert.deepEqual(state(), [false, 'closed', 'false']);

  // The focused Menu button leaves on widening: the first link takes the focus without scrolling.
  dom.button.focus(); dom.resize(900);
  assert.deepEqual(state(), [true, undefined, 'false']);
  assert.equal(dom.document.activeElement, dom.link);
  assert.deepEqual(dom.link.focusOptions, { preventScroll: true });
  // A longer server label (a change inside the navigation) collapses them again, open if the focus is inside.
  dom.layout.needed = 900; dom.notify('mutation');
  assert.deepEqual(state(), [false, 'open', 'true']);
  // Widening with the focus elsewhere leaves it there.
  dom.document.activeElement = dom.retry; dom.layout.needed = 500; dom.resize(900);
  assert.equal(dom.document.activeElement, dom.retry);
});

test('a press outside the open header menu or the focus moving out closes it, leaving the focus where it went', () => {
  const dom = headerMenu({ width: 400 }), { state } = dom;
  const dispose = mountHeaderMenu(dom.root);
  const open = () => { dom.button.dispatchEvent(new Event('click')); assert.deepEqual(state(), [false, 'open', 'true']); };
  open();
  dom.press(dom.link); dom.press(dom.button);
  assert.deepEqual(state(), [false, 'open', 'true'], 'presses on its links and on Menu are its own');
  dom.press(dom.retry);
  assert.deepEqual(state(), [false, 'closed', 'false'], 'a press elsewhere closes it');
  dom.press(dom.retry);
  assert.deepEqual(state(), [false, 'closed', 'false']);
  open(); dom.link.focus();
  dom.blur(dom.button); dom.blur(null);
  assert.deepEqual(state(), [false, 'open', 'true'], 'focus moving to Menu, or out of the window, keeps it open');
  dom.retry.focus(); dom.blur(dom.retry);
  assert.deepEqual(state(), [false, 'closed', 'false'], 'focus moving to another control closes it');
  assert.equal(dom.document.activeElement, dom.retry, 'the focus stays where it went');
  open(); dispose();
  // An open state set after dispose stays: no press, focus or key listener is left.
  dom.header.dataset.menu = 'open';
  dom.press(dom.retry); dom.blur(dom.retry); dom.key('Escape', dom.link);
  assert.equal(dom.header.dataset.menu, 'open', 'no listener runs after dispose');
});

test('the links are compared with the laid-out content box and measure mode ends; dispose moves the focus', () => {
  const dom = headerMenu({ width: 532, needed: 500 }), modes = [];
  const read = dom.nav.getBoundingClientRect;
  dom.nav.getBoundingClientRect = () => { modes.push(dom.header.dataset.measure); return read(); };
  const dispose = mountHeaderMenu(dom.root);
  assert.deepEqual(modes, ['row', 'space'], 'one row, then across the content box');
  assert.deepEqual(dom.state(), [true, undefined, 'false'], '500 px of links fit a 500 px content box');
  assert.equal('measure' in dom.header.dataset, false);
  dom.layout.needed = 500.25; dom.resize(532);
  assert.deepEqual(dom.state(), [false, 'closed', 'false'], 'a quarter pixel wraps');
  dom.button.focus();
  dispose();
  assert.equal(dom.document.activeElement, dom.link, 'a focused Menu button hands the focus to the first link');
  assert.deepEqual(dom.link.focusOptions, { preventScroll: true });
});

test('a header without a Menu button or navigation mounts nothing', () => {
  const dom = headerMenu();
  const root = { ownerDocument: dom.document, querySelector: () => null };
  assert.equal(typeof mountHeaderMenu(root), 'function');
  assert.equal(dom.observers.length, 0);
});

test('on a wide screen the field for an execution ID stands in the middle, whatever the tools hold; not in the menu or its measure', async () => {
  const sheet = await loadStylesheet(), wide = { width: 1100 }, own = '--sd-open-execution-width', row = '.header-content:not([data-menu], [data-measure])';
  const field = ['.open-execution', `${row} .open-execution`], tools = ['.header-tools', `${row} .header-tools`];
  await expectStyle(assert, sheet, field, 'margin-inline-start', 'auto', wide);
  await expectStyle(assert, sheet, tools, 'margin-inline-start', '0', wide);
  await expectStyle(assert, sheet, tools, 'min-width', 'calc((min(100vw, 120rem) - var(--sd-open-execution-width)) / 2 - var(--sd-header-inline) - 0.8rem)', wide);
  await expectStyle(assert, sheet, tools, 'min-width', '0', { width: 1066 });
  // 0.8rem is the gap between the two.
  for (const property of ['row-gap', 'column-gap']) await expectStyle(assert, sheet, '.header-content nav', property, '0.8rem', wide);
  await expectStyle(assert, sheet, '.header-content', own, 'clamp(16rem, 35vw - 9rem, 26rem)', wide);
  await expectStyle(assert, sheet, '.header-content', own, '14rem', { width: 1066 });
  // The form is the field to the eye: it has the border and the focus of the input, and the button the room it needs.
  await expectStyle(assert, sheet, '.open-execution', 'width', `var(${own})`);
  for (const [node, property, value] of [['', 'display', 'flex'], ['', 'border-color', 'var(--sd-field-border)'], [' > button', 'flex', 'none'],
    [' > input', 'flex', '1'], [' > input', 'min-width', '0'], ['', 'min-height', 'var(--sd-control-height)']]) await expectStyle(assert, sheet, `.open-execution${node}`, property, value);
  await expectStyle(assert, sheet, '.open-execution:has(> input:focus-visible)', 'outline', '2px solid var(--sd-action)');
  const listed = ['.open-execution', '.header-content[data-menu="open"]:not([data-measure]) .open-execution'];
  await expectStyle(assert, sheet, listed, 'margin-left', '0.6rem'); await expectStyle(assert, sheet, listed, 'max-width', 'calc(100% - 1.2rem)');
  // In the menu the button goes below the input where larger text would cut the words of the field.
  await expectStyle(assert, sheet, listed, 'flex-wrap', 'wrap');
  await expectStyle(assert, sheet, listed.map(node => `${node} > input`), 'flex-basis', '7rem');
});

test('the CSS of the header menu drops open links below Menu, hides closed ones and measures two ways', async () => {
  const sheet = await loadStylesheet();
  const base = '.header-content nav', closed = [base, '.header-content[data-menu="closed"] > nav'];
  // Open: a list below the header at its content edge, over the page; its tools stack under a rule.
  const open = '.header-content[data-menu="open"]:not([data-measure])', dropdown = [base, `${open} > nav`];
  for (const [property, value] of [['position', 'absolute'], ['inset-block-start', '100%'],
    ['inset-inline-end', 'var(--sd-header-inline)'], ['z-index', '5'], ['flex-flow', 'column nowrap'], ['align-items', 'stretch'],
    ['width', 'max-content'], ['max-width', 'calc(100% - 2 * var(--sd-header-inline))'], ['background', 'var(--sd-surface)'],
    ['box-shadow', 'var(--sd-shadow)']]) {
    await expectStyle(assert, sheet, dropdown, property, value);
  }
  await expectStyle(assert, sheet, `${open} > nav > a:hover`, 'background', 'var(--sd-subtle)');
  await expectStyle(assert, sheet, ['.header-tools', `${open} .header-tools`], 'flex-direction', 'column');
  await expectStyle(assert, sheet, ['.header-tools', `${open} .header-tools`], 'border-top', '1px solid var(--sd-border)');
  for (const side of ['left', 'right']) {
    await expectStyle(assert, sheet, '.header-content', `padding-${side}`, 'var(--sd-header-inline)');
    await expectStyle(assert, sheet, '.header-content', `padding-${side}`, 'var(--sd-header-inline)', { width: 740 });
  }
  await expectStyle(assert, sheet, '.header-content', '--sd-header-inline', 'clamp(1.6rem, 2vw, 2.4rem)');
  await expectStyle(assert, sheet, '.header-content', '--sd-header-inline', '1.0667rem', { width: 740 });
  // Closed: out of flow at the right edge, one row wide, no height, invisible (no focus, no accessibility tree).
  for (const [property, value] of [['position', 'absolute'], ['width', 'max-content'], ['max-width', 'none'], ['height', '0'],
    ['overflow', 'hidden'], ['visibility', 'hidden'], ['display', 'flex'], ['inset-inline-end', '0'], ['inset-block-start', '0']]) {
    await expectStyle(assert, sheet, closed, property, value);
  }
  await expectStyle(assert, sheet, '.header-content', 'position', 'relative');
  // Measure modes, from any state: one row, then across the content box.
  const measure = mode => [...closed, '.header-content[data-measure] > nav', `.header-content[data-measure="${mode}"] > nav`];
  for (const mode of ['row', 'space']) {
    await expectStyle(assert, sheet, measure(mode), 'position', 'static');
    await expectStyle(assert, sheet, measure(mode), 'display', 'flex');
  }
  for (const [property, value] of [['flex', 'none'], ['flex-wrap', 'nowrap'], ['width', 'max-content'], ['max-width', 'none']]) {
    await expectStyle(assert, sheet, measure('row'), property, value);
  }
  for (const [property, value] of [['flex', '0 0 100%'], ['width', 'auto'], ['min-width', '0'], ['max-width', 'none']]) {
    await expectStyle(assert, sheet, measure('space'), property, value);
  }
  await expectStyle(assert, sheet, ['.header-tools', '.header-content[data-measure="row"] .header-tools'], 'flex-wrap', 'nowrap');
  await expectStyle(assert, sheet, '.menu-button', 'margin-inline-start', 'auto');
  // The title: an icon beside the name and version on two lines of small text.
  await expectStyle(assert, sheet, '.brand', 'display', 'flex');
  await expectStyle(assert, sheet, '.brand', 'font-size', 'var(--sd-font-xs)');
  await expectStyle(assert, sheet, '.brand > span', 'display', 'grid');
  for (const property of ['width', 'height']) await expectStyle(assert, sheet, '.brand > img', property, '2rem');
  const template = readFileSync(new URL('../../dashboard/templates/app/base.html', import.meta.url), 'utf8');
  assert.match(template, /<p class="brand"><img src="\{\{ assets\.icon \}\}" alt="" width="30" height="30"><span><span>SSIS Dashboard<\/span> <span>v\{\{ app_version \}\}<\/span><\/span><\/p>/);
  await expectStyle(assert, sheet, dropdown, 'min-width', 'min(12rem, calc(100% - 2 * var(--sd-header-inline)))');
  await expectStyle(assert, sheet, ['[data-display-timezone]', `${open} [data-display-timezone]`], 'overflow-wrap', 'anywhere');
});
