import { requireNodes } from './mount-parts.js';

// Presentation only: these helpers own no data, requests or timers.
const paths = {
  pause: 'M8 5v14 M16 5v14',
  play: 'M8 5l11 7-11 7Z',
  expand: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  restore: 'M9 4v5H4 M20 9h-5V4 M15 20v-5h5 M4 15h5v5',
};

export function pollingButton(button, paused, ended = false) {
  iconButton(button, paused || ended ? 'play' : 'pause', ended ? 'Automatic refresh is off for an ended execution'
    : paused ? 'Resume auto refresh' : 'Pause auto refresh');
}

// A button that shows an icon only; its words are its name and its tooltip.
export function iconButton(button, name, label) {
  button.setAttribute('aria-label', label);
  button.title = label;
  if (button.dataset.icon === name) return;
  const document = button.ownerDocument;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: 18, height: 18,
    fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': true, focusable: false })) svg.setAttribute(key, value);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', paths[name]); svg.append(path); button.replaceChildren(svg); button.dataset.icon = name;
}

// Long catalog names wrap after separators instead of mid-word; copied text is unchanged.
export function breakableText(node, value) {
  if (node.textContent === value) return;
  const document = node.ownerDocument;
  node.replaceChildren(...value.split(/(?<=[_.\\])/u).flatMap((part, index) =>
    index ? [document.createElement('wbr'), document.createTextNode(part)] : [document.createTextNode(part)]));
}

// A clear (×) button inside a text field (`.picker-field` or `.clear-field`): shown while the field has text. A
// click empties the field, keeps the focus there and reports the change with a bubbling input event, as typing
// would, then calls onClear. `listen` registers listeners with the caller's cleanup. After setting the value from
// code, call sync() or use set().
export function mountClearButton(button, input, listen, onClear = () => {}) {
  const sync = () => { button.hidden = !input.value; };
  listen(input, 'input', sync);
  listen(button, 'click', () => {
    input.value = '';
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    sync();
    onClear();
  });
  sync();
  return { sync, set(value) { input.value = value; sync(); } };
}

// A key or click with Ctrl, Meta, Shift or Alt belongs to the browser (new tab, text selection, caret moves).
export const modified = event => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;

// Move focus to the main region without changing the fragment, which the screens read as navigation state.
export function mountSkipLink(root) {
  const link = root.querySelector('.skip-link'), target = root.ownerDocument.getElementById('main-content');
  if (!link || !target) return () => {};
  const skip = event => {
    if ((event.button ?? 0) !== 0 || modified(event)) return;
    event.preventDefault(); target.focus();
  };
  link.addEventListener('click', skip);
  return () => link.removeEventListener('click', skip);
}

const themeKey = 'sd-theme';
const themes = ['light', 'dark'];

// System is the absence of a stored choice; theme-init.js applies a stored one before paint.
export function mountThemeChoice(root) {
  const select = root.querySelector('[data-theme-choice]');
  if (!select) return () => {};
  const document = root.ownerDocument, window = document.defaultView, html = document.documentElement;
  const storage = () => { try { return window.localStorage; } catch { return null; } };
  const apply = value => {
    if (themes.includes(value)) html.setAttribute('data-theme', value);
    else html.removeAttribute('data-theme');
    select.value = themes.includes(value) ? value : 'system';
  };
  let saved = null;
  try { saved = storage()?.getItem(themeKey) ?? null; } catch { saved = null; }
  apply(saved);
  const change = () => {
    apply(select.value);
    try {
      if (themes.includes(select.value)) storage()?.setItem(themeKey, select.value);
      else storage()?.removeItem(themeKey);
    } catch { /* The choice applies to this page only. */ }
  };
  // Another tab changed the choice: follow it.
  const synced = event => { if (event.key === themeKey) apply(event.newValue); };
  select.addEventListener('change', change);
  window.addEventListener('storage', synced);
  return () => { select.removeEventListener('change', change); window.removeEventListener('storage', synced); };
}

// Below the brand, the navigation and header tools keep one row while they fit; when they would wrap onto a third
// header row, the Menu button shows and hides them instead. Their one-row width is compared with the header's
// content box, both laid out in measure modes (styles.css), whether or not they are shown, so opening the menu never
// changes the decision. It is measured again on a resize, on a change inside the navigation (the server label and
// timezone arrive after start-up) and, a frame later, when the navigation's box changes size (text-only zoom or a
// minimum font size changes the layout without a resize; a closed menu keeps an invisible one-row box for this).
export function mountHeaderMenu(root) {
  const header = root.querySelector('.header-content'), button = root.querySelector('[data-header-menu]');
  const nav = header?.querySelector(':scope > nav');
  if (!button || !nav) return () => {};
  const document = root.ownerDocument, window = document.defaultView;
  let frame = 0;
  const expand = open => {
    button.setAttribute('aria-expanded', String(open));
    header.dataset.menu = open ? 'open' : 'closed';
  };
  // The links show again; a focused Menu button leaves, so the focus moves to the first link it was showing.
  const restore = () => {
    const focused = document.activeElement === button;
    button.hidden = true;
    delete header.dataset.menu;
    button.setAttribute('aria-expanded', 'false');
    if (focused) nav.querySelector('a')?.focus({ preventScroll: true });
  };
  const width = mode => { header.dataset.measure = mode; return nav.getBoundingClientRect().width; };
  const fits = () => {
    const needed = width('row'), space = width('space');
    delete header.dataset.measure;
    return needed <= space;
  };
  const update = () => {
    const collapsed = !fits();
    if (collapsed === !button.hidden) return;
    if (!collapsed) { restore(); return; }
    button.hidden = false;
    expand(nav.contains(document.activeElement));
  };
  // A size change measures after the observer's delivery, so the layout change it causes is not reported in the
  // same frame.
  const later = () => { window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(update); };
  // Safari does not focus a clicked button; Menu takes the focus so Escape reaches the header.
  const toggle = () => { button.focus({ preventScroll: true }); expand(button.getAttribute('aria-expanded') !== 'true'); };
  const inside = node => button.contains(node) || nav.contains(node);
  const escape = event => {
    if (event.key !== 'Escape' || header.dataset.menu !== 'open' || !inside(event.target)) return;
    expand(false); button.focus();
  };
  // A press elsewhere on the page, or the focus moving to another control, closes an open menu and leaves the focus
  // where it went.
  const outside = event => { if (header.dataset.menu === 'open' && !inside(event.target)) expand(false); };
  const leave = event => {
    if (header.dataset.menu === 'open' && event.relatedTarget && !inside(event.relatedTarget)) expand(false);
  };
  const changes = new window.MutationObserver(update), sizes = new window.ResizeObserver(later);
  changes.observe(nav, { subtree: true, childList: true, characterData: true, attributeFilter: ['hidden'] });
  sizes.observe(nav);
  button.addEventListener('click', toggle);
  header.addEventListener('keydown', escape);
  header.addEventListener('focusout', leave);
  document.addEventListener('pointerdown', outside);
  window.addEventListener('resize', update);
  update();
  return () => {
    changes.disconnect();
    sizes.disconnect();
    window.cancelAnimationFrame(frame);
    button.removeEventListener('click', toggle);
    header.removeEventListener('keydown', escape);
    header.removeEventListener('focusout', leave);
    document.removeEventListener('pointerdown', outside);
    window.removeEventListener('resize', update);
    restore();
  };
}

export function inlineStatus(node, text, detail = '', said = '') {
  delete node.dataset.tone;
  statusText(node, text, said);
  node.title = detail;
}

// A status region: `said` is what stands elsewhere on the page already, so only a screen reader gets it here, as the
// region is what it announces. A region announces each change, so an unchanged text is not written again.
export function statusText(node, shown, said = '') {
  if (node.textContent === shown + said && (node.children[0]?.textContent ?? '') === said) return;
  node.textContent = shown;
  if (!said) return;
  const quiet = node.ownerDocument.createElement('span');
  quiet.className = 'visually-hidden';
  quiet.textContent = said;
  node.append(quiet);
}

// The row of a table without data. A table can be wider than its region: the message is as wide as the part on view and
// stays in it while the table scrolls sideways.
export function messageRow(document, message, columns, failed = false) {
  const row = document.createElement('tr'), cell = document.createElement('td'), text = document.createElement('div');
  cell.className = 'empty-state';
  cell.colSpan = columns;
  if (failed) cell.dataset.error = '';
  text.textContent = message;
  cell.append(text);
  row.append(cell);
  return row;
}

// A refresh state line (P5.3e): a dot in its tone and one word; the details, the observation time included, are in
// its title.
export function dotStatus(node, { word, tone }, details) {
  node.dataset.tone = tone;
  // A status region announces each change of its text, so an unchanged word is not written again.
  if (node.textContent !== word) node.textContent = word;
  node.title = details.filter(Boolean).join(' · ');
}

// Fixed top-layer panels share viewport clamping; CSS anchors are beyond Baseline 2025.
export function positionPopover(panel, trigger) {
  const { clientWidth, clientHeight } = panel.ownerDocument.documentElement;
  const anchor = trigger.getBoundingClientRect(), box = panel.getBoundingClientRect();
  panel.style.left = `${Math.max(8, Math.min(anchor.left, clientWidth - box.width - 8))}px`;
  const top = anchor.bottom + box.height + 8 <= clientHeight ? anchor.bottom + 6 : anchor.top - box.height - 6;
  panel.style.top = `${Math.max(8, Math.min(top, clientHeight - box.height - 8))}px`;
}

export function mountInfoTips(root) {
  const document = root.ownerDocument, window = document.defaultView, removers = [];
  const listen = (node, event, action, capture = false) => {
    node.addEventListener(event, action, { capture }); removers.push(() => node.removeEventListener(event, action, { capture }));
  };
  const pairs = [...root.querySelectorAll('.info-trigger')]
    .map(button => [button, document.getElementById(button.getAttribute('aria-describedby'))]);
  requireNodes('info tip', ...pairs.flatMap(([button, tip]) => [tip, button.parentElement]));
  const tips = pairs.map(([button, tip]) => {
    const container = button.parentElement;
    let hovered = false;
    const hide = () => tip.hidePopover();
    const show = () => {
      tip.showPopover();
      positionPopover(tip, button);
    };
    hide();
    listen(container, 'pointerenter', () => { hovered = true; show(); });
    listen(container, 'pointerleave', () => { hovered = false; if (document.activeElement !== button) hide(); });
    listen(button, 'focus', show);
    listen(button, 'blur', () => { if (!hovered) hide(); });
    return { hide, open: () => tip.matches(':popover-open') };
  });
  const hideAll = () => tips.forEach(tip => tip.hide());
  // Escape closes an open tip and nothing else: caught on its way down, before a popover, a menu or a list can act on it.
  listen(document, 'keydown', event => {
    if (event.key !== 'Escape' || !tips.some(tip => tip.open())) return;
    event.preventDefault();
    event.stopPropagation();
    hideAll();
  }, true);
  listen(window, 'resize', hideAll);
  listen(document, 'scroll', hideAll);
  return () => { hideAll(); removers.forEach(remove => remove()); };
}
