import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { Node } from './overview-dom.js';
import { installPopover } from './popover-dom.js';

// main.js imports the stylesheet, which the build takes out; Node reads it as an empty module.
register(`data:text/javascript,${encodeURIComponent(`export const load = (url, context, next) => url.endsWith('.css')
  ? { format: 'module', source: '', shortCircuit: true } : next(url, context);`)}`);
const { start } = await import('../src/main.js');

// The header and the main region of a page, 600 px wide with 700 px of navigation, and a saved dark theme.
function page(t, screen = 'overview') {
  const document = Object.assign(new EventTarget(), { activeElement: null, documentElement: { clientWidth: 600, clientHeight: 900 } });
  const node = tag => new Node(document, tag), html = node('html'), observer = class { observe() {} disconnect() {} };
  Object.assign(document.documentElement, { setAttribute: html.setAttribute.bind(html), getAttribute: html.getAttribute.bind(html) });
  const window = Object.assign(new EventTarget(), { localStorage: { getItem: key => key === 'sd-theme' ? 'dark' : null },
    MutationObserver: observer, ResizeObserver: observer, requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
  document.defaultView = window;
  const root = node('root'), skip = node('a'), header = node('div'), menu = node('button'), nav = node('nav');
  const opener = node('form'), id = node('input'), went = []; opener.append(id); opener.dataset.openExecution = '/app/executions/';
  const go = node('button'); opener.append(go); opener.querySelector = selector => ({ input: id, button: go })[selector] ?? null; window.location = { assign: href => went.push(href) };
  const theme = node('select'), field = node('span'), trigger = node('button'), tip = node('span'), main = node('main');
  root.append(skip, header, main); header.append(menu, nav); nav.append(theme, field); field.append(trigger, tip);
  menu.hidden = true; installPopover(tip); trigger.setAttribute('aria-describedby', 'tip');
  nav.getBoundingClientRect = () => ({ width: header.dataset.measure === 'row' ? 700 : 568 });
  root.dataset.screen = screen;
  root.querySelector = selector => ({ '.skip-link': skip, '[data-theme-choice]': theme, '.header-content': header, '[data-header-menu]': menu,
    '[data-open-execution]': opener })[selector] ?? null;
  header.querySelector = selector => selector === ':scope > nav' ? nav : null;
  root.querySelectorAll = selector => selector === '.info-trigger' ? [trigger] : [];
  document.getElementById = id => ({ tip, 'main-content': main })[id] ?? null;
  document.querySelector = selector => selector === '[data-dashboard-app]' ? root : null;
  Object.assign(globalThis, { document, window });
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  return { document, window, root, html, skip, main, theme, menu, header, field, tip, opener, id, went };
}

test('start-up applies the saved theme and mounts the skip link, the field for an execution, the header menu, the tips and the screen', t => {
  const dom = page(t), mounted = [];
  start({ overview: root => { mounted.push(root); return { dispose() {} }; } });
  assert.deepEqual([dom.html.getAttribute('data-theme'), dom.theme.value], ['dark', 'dark']);
  const click = new Event('click', { cancelable: true });
  dom.skip.dispatchEvent(click);
  assert.deepEqual([click.defaultPrevented, dom.document.activeElement === dom.main], [true, true]);
  dom.id.value = '7'; dom.opener.dispatchEvent(new Event('submit', { cancelable: true })); assert.deepEqual(dom.went, ['/app/executions/7']);
  assert.equal(dom.menu.hidden, false, 'a navigation wider than the header shows Menu');
  dom.menu.dispatchEvent(new Event('click'));
  assert.equal(dom.header.dataset.menu, 'open');
  dom.field.dispatchEvent(new Event('pointerenter'));
  assert.equal(dom.tip.matches(':popover-open'), true);
  assert.deepEqual(mounted, [dom.root]);
  assert.equal(dom.root.dataset.startup, undefined);
});

test('a page without the dashboard root starts nothing', t => {
  const dom = page(t);
  dom.document.querySelector = () => null;
  start({ overview: () => assert.fail('no screen without its root') });
  assert.equal(dom.html.getAttribute('data-theme'), null);
});
