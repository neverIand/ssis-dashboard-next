// A small DOM double for renderer ownership/identity tests, not browser or layout evidence.
import { installHistory } from './fixtures.js';

export class Node extends EventTarget {
  constructor(document, tag, text = '') {
    super();
    Object.assign(this, { ownerDocument: document, tag, text, children: [], parentElement: null,
      dataset: {}, attributes: new Map(), style: Object.create({ setProperty(name, value) { this[name] = value; } }), layoutHeight: 0,
      scrollLeft: 0, scrollTop: 0, hidden: false, disabled: false });
  }
  getBoundingClientRect() { return { height: this.layoutHeight, left: 0, top: 0, bottom: this.layoutHeight, width: 800 }; }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.text = String(value); }
  get firstChild() { return this.children[0] ?? null; }
  get href() { return this.getAttribute('href') ?? ''; }
  set href(value) { this.setAttribute('href', value); }
  get disabled() { return this.isDisabled; }
  set disabled(value) {
    this.isDisabled = value;
    if (value && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  get hidden() { return this.isHidden; }
  set hidden(value) {
    this.isHidden = value;
    if (value && this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = null;
  }
  get nextSibling() {
    return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null;
  }
  get isConnected() { return this.tag === 'root' || Boolean(this.parentElement?.isConnected); }
  // The nearest node (itself included) of a tag, or with a data attribute such as [data-view].
  closest(selector) {
    const key = /^\[data-([\w-]+)\]$/.exec(selector)?.[1].replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
    for (let current = this; current; current = current.parentElement) {
      if (key ? key in current.dataset : current.tag === selector) return current;
    }
    return null;
  }
  get localName() { return this.tag; }
  // Tag selectors, one or several, and [tabindex="0"].
  querySelectorAll(selector) {
    const wanted = selector.split(', ');
    const matches = node => wanted.includes(node.tag)
      || (wanted.includes('[tabindex="0"]') && (node.tabIndex === 0 || node.attributes?.get('tabindex') === '0'));
    return this.children.flatMap(node => [...matches(node) ? [node] : [], ...node.querySelectorAll?.(selector) ?? []]);
  }
  // Neither hidden nor in a closed disclosure, whose summary stays on view.
  checkVisibility() {
    for (let node = this, inner = null; node; inner = node, node = node.parentElement) {
      if (node.hidden || (node.tag === 'details' && !node.open && inner && inner.tag !== 'summary')) return false;
    }
    return true;
  }
  contains(node) {
    for (let current = node; current; current = current.parentElement) if (current === this) return true;
    return false;
  }
  insertBefore(node, anchor) {
    if (node === anchor) return;
    node.remove();
    node.parentElement = this;
    const index = anchor === null ? this.children.length : this.children.indexOf(anchor);
    if (index < 0) throw new Error('Missing insertion anchor');
    this.children.splice(index, 0, node);
    if (this.isConnected) this.ownerDocument.onMutation?.();
  }
  append(...nodes) {
    for (const node of nodes) this.insertBefore(typeof node === 'string' ? new Node(this.ownerDocument, '#text', node) : node, null);
  }
  replaceChildren(...nodes) {
    for (const node of [...this.children]) node.remove();
    this.text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    if (this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = null;
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
    this.ownerDocument.onMutation?.();
  }
  focus() { if (!this.disabled) this.ownerDocument.activeElement = this; }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  toggleAttribute(key, on) { if (on) this.setAttribute(key, ''); else this.removeAttribute(key); }
  removeAttribute(key) {
    if (key === 'href' && this.tag === 'a' && this.attributes.has(key) && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
    this.attributes.delete(key);
  }
}

// The markup of the Packages view: its cards, toolbar and table.
function packagesMarkup(document, root, elements) {
  const add = (parent, selector, tag) => {
    const node = new Node(document, tag);
    elements.set(selector, node); parent.append(node);
    return node;
  };
  const summary = add(root, '[data-packages-summary]', 'section'), section = add(root, '[data-packages]', 'section');
  for (const key of ['total', 'running', 'succeeded', 'failed', 'other', 'none']) {
    add(add(summary, `[data-package-card="${key}"]`, 'a'), `[data-package-count="${key}"]`, 'strong');
  }
  elements.get('[data-package-card="other"]').hidden = true;
  const toolbar = add(section, '[data-packages-toolbar]', 'div'), scroll = add(section, '[data-packages-scroll]', 'div');
  for (const key of ['notice', 'status', 'retry', 'limit', 'latest', 'previous', 'next']) {
    add(toolbar, `[data-packages-${key}]`, key === 'limit' ? 'select' : ['notice', 'status'].includes(key) ? 'p' : 'button');
  }
  elements.get('[data-packages-retry]').hidden = true;
  const table = add(scroll, '[data-packages-table]', 'table'), head = new Node(document, 'thead'), body = new Node(document, 'tbody');
  table.append(head, body);
  table.querySelector = selector => selector === 'tbody' ? body : selector === 'thead' ? head : null;
  for (const key of ['package_name', 'last_run', 'duration_seconds', 'run_count', 'failed_count', 'status']) {
    const cell = new Node(document, 'th');
    head.append(cell);
    add(cell, `[data-packages-header-${key}]`, 'button');
  }
  return { summary, section, toolbar, body };
}

export function overviewDOM() {
  const window = Object.assign(new EventTarget(), { innerHeight: 900,
    getComputedStyle: node => ({ position: node.style.position || 'static' }),
    scrollX: 0, scrollY: 0, scrollTo(x, y) {
      this.scrollX = typeof x === 'object' ? x.left : x;
      this.scrollY = typeof x === 'object' ? x.top : y;
    } });
  installHistory(window, 'https://example.test/app/');
  const document = Object.assign(new EventTarget(), { defaultView: window, activeElement: null, visibilityState: 'visible',
    createElement: tag => new Node(document, tag),
    createElementNS: (_namespace,tag) => new Node(document,tag),
    createTextNode: text => new Node(document, '#text', text) });
  const root = new Node(document, 'root');
  const elements = new Map();
  for (const key of [...['toggle','panel','day','hour','choice','retry','scroll','status','scope','chart','values','selected','scale','zero','table','x-axis','y-axis','drill'].map(key=>`timeline-${key}`), 'executions-status', 'list-retry', 'cohort-tip-window',
    'app-status', 'executions-previous', 'executions-next', 'executions-latest', 'page-notice', 'overview-refresh', 'summary',
    'poll-toggle', 'poll-status', 'summary-other-note']) {
    const node = new Node(document, key.includes('retry') || ['overview-refresh', 'poll-toggle',
      'executions-previous', 'executions-next', 'executions-latest'].includes(key) ? 'button' : 'p');
    elements.set(`[data-${key}]`, node);
    root.append(node);
  }
  elements.set('[data-summary-status]', elements.get('[data-poll-status]'));
  for (const key of ['total', 'running', 'succeeded', 'failed', 'other']) {
    const node = new Node(document, 'dd');
    elements.set(`[data-count="${key}"]`, node);
    root.append(node);
    const link = new Node(document, 'a');
    elements.set(`[data-status-card="${key}"]`, link);
    root.append(link); link.append(node);
  }
  const scroll = new Node(document, 'div'), table = new Node(document, 'table'), body = new Node(document, 'tbody');
  const toolbar = new Node(document, 'div'), head = new Node(document, 'thead');
  root.append(toolbar, scroll);
  elements.set('[data-executions-toolbar]', toolbar);
  toolbar.append(...['executions-status', 'list-retry', 'executions-previous', 'executions-next', 'executions-latest']
    .map(key => elements.get(`[data-${key}]`)));
  scroll.append(table);
  table.append(head, body);
  table.querySelector = selector => selector === 'tbody' ? body : selector === 'thead' ? head : null;
  elements.set('[data-execution-table]', table);
  const timelineBody=new Node(document,'tbody');
  const timelineTable=elements.get('[data-timeline-table]');timelineTable.append(timelineBody);
  timelineTable.querySelector=selector=>selector==='tbody'?timelineBody:null;
  elements.get('[data-timeline-scroll]').append(timelineTable);
  const timelinePanel=elements.get('[data-timeline-panel]');
  timelinePanel.append(...['day','hour','choice','retry','scroll','status','scope','chart','values','selected','scale','zero','x-axis','y-axis','drill'].map(key=>elements.get(`[data-timeline-${key}]`)));
  const packages = packagesMarkup(document, root, elements);
  // The sections of each view and the buttons that switch between them, one pair in either toolbar.
  const lists = { '[data-view]': [toolbar, scroll, packages.summary, packages.section], '[data-overview-view]': [] };
  for (const [index, section] of lists['[data-view]'].entries()) {
    section.dataset.view = index < 2 ? 'executions' : 'packages';
    section.hidden = index >= 2;
  }
  for (const bar of [toolbar, packages.toolbar]) for (const view of ['executions', 'packages']) {
    const button = new Node(document, 'button');
    button.dataset.overviewView = view;
    bar.append(button); lists['[data-overview-view]'].push(button);
  }
  root.querySelector = selector => elements.get(selector) ?? null;
  root.querySelectorAll = selector => lists[selector] ?? [];
  return { root, document, window, scroll, body, timelineBody, packagesBody: packages.body, sections: lists['[data-view]'],
    switches: lists['[data-overview-view]'], get: key => elements.get(`[data-${key}]`) };
}
