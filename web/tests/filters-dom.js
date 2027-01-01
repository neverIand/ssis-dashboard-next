// Focused event/form double. Real browser checks own focus, native dates and layout.
import { installHistory } from './fixtures.js';
import { installPopover, popoverButton } from './popover-dom.js';
class Control extends EventTarget {
  constructor(document, tag = 'div') {
    super();
    Object.assign(this, { ownerDocument: document, tagName: tag.toUpperCase(), text: '', children: [],
      queries: new Map(), storedValue: '', dataset: {}, style: {}, attributes: new Map(), hidden: false, validity: {} });
  }
  get value() { return this.storedValue; }
  set value(value) { this.storedValue = this.tagName === 'INPUT' ? String(value).replace(/[\r\n]/g, '') : String(value); }
  get textContent() { return this.text + this.children.map(child => child.textContent ?? '').join(''); }
  set textContent(value) { this.children = []; this.text = String(value); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  querySelector(selector) {
    if (this.queries.has(selector)) return this.queries.get(selector);
    if (selector === 'input' || selector === 'option') return this.children[0];
    const match = /^(input|option)\[value="(.*)"\]$/.exec(selector);
    return match ? this.children.find(child => child.value === match[2]) : null;
  }
  querySelectorAll(selector) {
    return this.queries.get(selector) ?? (selector === 'input:checked' ? this.children.filter(node => node.checked) : this.children);
  }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  removeAttribute(key) { this.attributes.delete(key); }
  closest(selector) {
    return selector.split(', ').some(part => {
      const key = { '[data-selection-link]':'selectionLink', '[data-sort]':'sort', '[data-execution-link]':'executionLink',
        '[data-history-link]':'historyLink', '[data-selection-action]':'selectionAction', '[data-timeline-toggle]':'timelineToggle', '[data-reset-filters]':'resetFilters' }[part];
      return key && key in this.dataset;
    }) ? this : null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  getBoundingClientRect() { return { left: 0, top: 0, bottom: 36, width: 800 }; }
  click() { this.dispatchEvent(new Event('click')); }
}

export function filtersDOM(metadata, search = '') {
  const window = Object.assign(new EventTarget(), { ResizeObserver: class { observe() {} disconnect() {} } });
  installHistory(window, `https://example.test/dashboard/app/${search}`);
  const document = Object.assign(new EventTarget(), { defaultView: window,
    documentElement: { clientWidth: 1280, clientHeight: 720 } });
  document.createElement = tag => new Control(document, tag);
  const root = new Control(document), form = new Control(document, 'form');
  root.queries.set('#overview-filters', form); root.ownerDocument = document;
  const add = (selector, tag = 'div', parent = form) => {
    const node = new Control(document, tag); parent.queries.set(selector, node); return node;
  };
  add('fieldset');
  for (const key of ['filter-notice', 'reset-filters', 'apply-filters', 'recover-filters', 'time-notice', 'use-range', 'custom-window', 'time-fields', 'time-help']) add(`[data-${key}]`);
  form.queries.get('[data-reset-filters]').dataset.resetFilters = '';
  add('.exact-times'); add('#include-time', 'input');
  const presets = [];
  for (const value of ['today', '24h', '7d', '30d', '180d', 'custom']) {
    const button = add(`[data-created-preset="${value}"]`, 'button'); button.dataset.createdPreset = value; presets.push(button);
  }
  form.queries.set('[data-created-preset]', presets[0]);
  // querySelectorAll uses a list while querySelector returns the first match.
  const formAll = form.querySelectorAll.bind(form);
  form.querySelectorAll = selector => selector === '[data-created-preset]' ? presets : formAll(selector);
  for (const key of ['from', 'to']) {
    for (const suffix of ['', '-date', '-time']) add(`#${key}${suffix}`, 'input');
    add(`[data-clear-exact="${key}"]`, 'button').hidden = true;
    add(`[data-occurrence-label="${key}"]`);
    const select = add(`#${key}-occurrence`, 'select');
    for (const value of ['', '0', '1']) {
      const option = new Control(document, 'option'); option.value = value; select.children.push(option);
    }
  }
  const triggers = [], panels = new Map();
  for (const key of ['folder', 'project', 'package', 'status', 'created']) {
    const trigger = add(`[data-open-filter="${key}"]`, 'button'); trigger.dataset.openFilter = key; triggers.push(trigger);
    const panel = add(`[data-filter-panel="${key}"]`);
    panels.set(key, panel);
    installPopover(panel, trigger, () => {
      const first = key === 'created' ? presets[0] : key === 'status' ? form.querySelector('#status').children[0]
        : form.querySelector(key === 'package' ? '#package-name' : `#${key}-search`);
      first.autofocus ??= true;
      return first;
    });
    add(`[data-filter-label="${key}"]`);
  }
  form.queries.set('[data-open-filter]', triggers);
  for (const [key, action] of [['status', 'status-done'], ['created', 'cancel-range']]) {
    const panel = panels.get(key), button = add(`[data-${action}]`, 'button');
    panel.children.push(button);
    popoverButton(button, panel, 'hide');
  }
  panels.get('created').children.push(...presets);
  const status = add('#status');
  panels.get('status').children.push(status);
  for (const value of ['', ...metadata.execution_statuses.map(item => String(item.code))]) {
    const checkbox = new Control(document, 'input'); checkbox.value = value; checkbox.checked = checkbox.autofocus = value === ''; status.children.push(checkbox);
  }
  for (const key of ['folder', 'project', 'package']) {
    const input = add(key === 'package' ? '#package-name' : `#${key}-search`, 'input');
    const clear = add(`[data-clear-picker="${key}"]`, 'button'); clear.hidden = true;
    panels.get(key).children.push(input, clear);
  }
  for (const key of ['folder', 'project']) {
    for (const prefix of ['catalog-choices', 'catalog-status', 'catalog-more', 'catalog-retry', 'exact-scope', 'all-scope']) add(`[data-${prefix}="${key}"]`);
  }
  add('[data-package-status]', 'p');
  add('[data-apply-package]', 'button');
  for (const key of ['limit']) add(`[data-order="${key}"]`, 'select', root);
  add('[data-order-notice]', 'p', root);
  add('[data-order-label]', 'p', root);
  const headers = ['execution_id', 'project_name', 'package_name', 'created_at', 'started_at', 'duration_seconds',
    'warning_count', 'error_count', 'status'].map(key => {
    const button = add(`[data-sort="${key}"]`, 'button', root); button.dataset.sort = key;
    button.parentElement = new Control(document, 'th'); return button;
  });
  root.queries.set('[data-sort]', headers);
  return { root, form, document, window, get: selector => form.querySelector(selector),
    submit: () => form.dispatchEvent(new Event('submit', { cancelable: true })),
    click: selector => form.querySelector(selector).click(),
    open: key => form.querySelector(`[data-open-filter="${key}"]`).click(),
    close: () => [...panels.values()].find(panel => panel.matches(':popover-open'))?.hidePopover(),
    edit(selector, value, event = 'input') {
      const node = form.querySelector(selector); node.value = value; node.dispatchEvent(new Event(event));
    },
    restore(search) {
      window.history.replaceState(null, '', `/dashboard/app/${search}`); window.dispatchEvent(new Event('popstate'));
    } };
}
