import { createDisplay, formatCode } from './display.js';
import { chartAttribute as attribute, durationTick, mountChartInteraction, renderChartAxes } from './chart-view.js';
import { reserveLoadingSpace } from './loading-space.js';
import { mountParts, requireNodes } from './mount-parts.js';

const chartKey = 'sd-history-chart';
// Standalone History opens the chart by default and remembers the reader's last choice in this browser only.
function storedOpen(window) {
  try { const value = window?.localStorage?.getItem(chartKey); return value === 'open' ? true : value === 'closed' ? false : null; }
  catch { return null; }
}

// A mount that throws partway releases what it already holds.
export function mountHistoryChart(root, options) {
  return mountParts(own => buildHistoryChart(root, options, own));
}

function buildHistoryChart(root, { metadata, remember = false, openExecution = null }, own) {
  const document = root.ownerDocument, get = (key) => root.querySelector(`[data-history-chart-${key}]`);
  const toggle = get('toggle'), panel = get('panel'), svg = get('plot'), selectedText = get('selected'), scale = get('scale'),
    empty = get('empty');
  const xAxis = get('x-axis'), yAxis = get('y-axis'), mixed = get('mixed');
  // Checked before anything is mounted, so markup without one of them leaves no listener behind.
  requireNodes('History chart', toggle, panel, svg, selectedText, scale, empty, xAxis, yAxis, mixed);
  const window = document.defaultView;
  const display = createDisplay({ timeZone: metadata.display_timezone }), rows = new Map();
  const reserveSpace = reserveLoadingSpace(panel);
  let open = remember ? storedOpen(window) ?? true : false;
  let selected = null, current = null, rendered = null, order = [];
  const shape = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const duration = (value) => value === null ? 'Unavailable' : display.duration(value);
  function describe(item) {
    const timing = (item.ended_at === null && item.elapsed_seconds !== null ? `${display.duration(item.elapsed_seconds)} elapsed`
      : duration(item.duration_seconds)) + (item.estimate ? ` (estimate ${display.duration(item.estimate.duration_seconds)})` : '');
    return `#${item.execution_id} · ${display.timestamp(item.created_at)} · ${formatCode(item.status)} · ${timing}`;
  }
  function clear() {
    rows.clear();
    order = [];
    svg.replaceChildren();
    xAxis.replaceChildren();
    yAxis.replaceChildren();
    selectedText.textContent = selectedText.title = scale.textContent = '';
    empty.hidden = mixed.hidden = true;
    rendered = null;
  }
  function mark() {
    if (!rows.has(selected)) selected = order.at(-1) ?? null;
    for (const [id, row] of rows) {
      attribute(row.group, 'data-selected', id === selected);
      attribute(row.group, 'aria-selected', id === selected);
      attribute(row.group, 'tabindex', id === selected ? 0 : -1);
    }
    selectedText.textContent = rows.has(selected) ? describe(rows.get(selected).item) : '';
    selectedText.title = selectedText.textContent;
  }
  const select = (id) => {
    if (rows.has(id) && selected !== id) {
      selected = id;
      mark();
    }
  };
  // Selecting stays a single click or arrow key; opening an execution is a separate, explicit Enter or double click.
  const activate = event => {
    if (!openExecution || (event.type === 'keydown' && event.key !== 'Enter')) return;
    let id = null;
    for (let node = event.target; node && node !== svg && id === null; node = node.parentElement) id = node.dataset?.executionId ?? null;
    if (id !== null && rows.has(id)) openExecution(id);
  };
  for (const type of ['keydown', 'dblclick']) {
    svg.addEventListener(type, activate);
    own(() => svg.removeEventListener(type, activate));
  }
  const disposeInteraction = own(mountChartInteraction(svg, {
    field: 'executionId',
    keys: () => order,
    node: (id) => rows.get(id)?.group,
    select
  }));
  function paint(page) {
    // The table keeps its server order; only this loaded-page projection is chronological.
    const data = page.data.toSorted((a,
      b) => a.created_at === b.created_at ? BigInt(a.execution_id) < BigInt(b.execution_id) ? -1 : 1 : a.created_at < b.created_at ? -1
        : 1);
    order = data.map((item) => item.execution_id);
    // The 1000-unit projection scales into at most 48 CSS px per execution.
    svg.style.maxWidth = xAxis.style.maxWidth = `${Math.max(1, data.length) * 48}px`;
    const wanted = new Set(), maximum = Math.max(0, ...data.flatMap((item) => [item.duration_seconds ?? 0,
      item.estimate?.duration_seconds ?? 0]));
    const step = 1e3 / Math.max(1, data.length);
    let groupAnchor = svg.firstChild, index = 0, available = 0, marked = 0;
    for (const item of data) {
      const id = item.execution_id;
      wanted.add(id);
      let row = rows.get(id);
      if (!row) {
        const group = shape('g'), title = shape('title'), actual = shape('rect'), estimate = shape('line'), zero = shape('circle'),
          failed = shape('rect'), hit = shape('rect');
        group.dataset.executionId = id;
        attribute(group, 'role', 'option');
        actual.dataset.series = 'actual';
        estimate.dataset.series = 'estimate';
        zero.dataset.series = 'actual';
        zero.dataset.zero = 'true';
        failed.dataset.failed = 'true';
        hit.dataset.chartHit = 'true';
        group.append(title, actual, estimate, zero, failed, hit);
        row = { group, title, actual, estimate, zero, failed, hit, item: null };
        rows.set(id, row);
      }
      row.item = item;
      row.title.textContent = describe(item);
      attribute(row.group, 'aria-label', row.title.textContent);
      attribute(row.group, 'data-status', item.status.code);
      const actual = item.duration_seconds, estimate = item.estimate?.duration_seconds ?? null;
      const height = actual === null || maximum === 0 ? 0 : actual / maximum * 150;
      for (const [key, value] of Object.entries({
        x: (index + .15) * step,
        y: 160 - height,
        width: step * .7,
        height,
        display: actual === null ? 'none' : 'inline'
      })) attribute(row.actual, key, value);
      const estimateY = 160 - (estimate === null || maximum === 0 ? 0 : estimate / maximum * 150);
      for (const [key, value] of Object.entries({
        x1: (index + .05) * step,
        x2: (index + .95) * step,
        y1: estimateY,
        y2: estimateY,
        display: estimate === null ? 'none' : 'inline'
      })) attribute(row.estimate, key, value);
      for (const [key, value] of Object.entries({
        cx: (index + .5) * step,
        cy: 160,
        r: 2,
        display: actual === 0 ? 'inline' : 'none'
      })) attribute(row.zero, key, value);
      // Failed includes status 6 (ended unexpectedly), as on the Failed card. The mark has one size whatever the duration.
      const failed = [4, 6].includes(item.status.code);
      for (const [key, value] of Object.entries({
        x: (index + .15) * step,
        y: 163.5,
        width: step * .7,
        height: 5,
        display: failed ? 'inline' : 'none'
      })) attribute(row.failed, key, value);
      for (const [key, value] of Object.entries({ x: index * step, y: 0, width: step, height: 170 })) attribute(row.hit, key, value);
      if (actual !== null || estimate !== null) available++;
      if (failed) marked++;
      if (row.group !== groupAnchor) svg.insertBefore(row.group, groupAnchor);
      groupAnchor = row.group.nextSibling;
      index++;
    }
    for (const [id, row] of rows) if (!wanted.has(id)) {
      row.group.remove();
      rows.delete(id);
    }
    scale.textContent = available ? 'Duration' : '';
    // Bars from different packages are not comparable; say so instead of implying one trend.
    const identities = new Set(data.map(item => JSON.stringify([item.folder_name, item.project_name, item.package_name])));
    mixed.hidden = identities.size < 2;
    mixed.textContent = identities.size < 2 ? ''
      : `${display.count(identities.size)} packages on this page; their durations are not comparable.`;
    // Below seven executions the 48 px groups leave no room for dates; the title and readout keep them.
    renderChartAxes(xAxis, yAxis, data.map((item) => ({
      text: data.length < 7 ? `#${item.execution_id}` : `${display.timestamp(item.created_at).slice(0, 10)}\n#${item.execution_id}`,
      title: `${display.timestamp(item.created_at)} · #${item.execution_id}`
    })), maximum, (value) => durationTick(value, display));
    // Without any duration the marks of failed runs still show, but there is no time scale.
    if (!available) yAxis.replaceChildren();
    empty.hidden = available !== 0;
    empty.textContent = 'No durations or estimates on this page.';
    attribute(svg, 'data-empty', !available && !marked);
    mark();
  }
  function render(context) {
    current = context;
    // A page without executions has nothing to draw, and the table says so. The choice to show the chart stays.
    const { page, busy, visible } = context, blank = page?.data.length === 0, active = open && visible && !blank;
    const focused = document.activeElement, plotFocused = svg.contains(focused);
    reserveSpace(active && busy && !page, rendered !== null);
    if (!page && !busy) selected = null;
    toggle.disabled = !visible;
    toggle.textContent = 'Chart';
    toggle.title = blank ? 'No executions on this page' : '';
    attribute(toggle, 'aria-disabled', blank);
    attribute(toggle, 'aria-expanded', active);
    const left = !active && panel.contains(focused);
    panel.hidden = !active;
    attribute(svg, 'aria-busy', busy);
    if (!page || blank) clear();
    else if (active && page !== rendered) {
      paint(page);
      rendered = page;
    }
    // An execution that moves to another place on the page loses the focus as well.
    if (visible && (left || plotFocused && document.activeElement !== focused)) {
      (active && (focused.isConnected ? focused : rows.get(selected)?.group) || toggle).focus({ preventScroll: true });
    }
  }
  const toggled = () => {
    if (!current?.visible || current.page?.data.length === 0) return;
    open = !open;
    if (remember) try { window?.localStorage?.setItem(chartKey, open ? 'open' : 'closed'); } catch { /* preference only */ }
    render(current);
  };
  toggle.addEventListener('click', toggled);
  own(() => toggle.removeEventListener('click', toggled));
  return {
    render,
    dispose() {
      reserveSpace(false);
      toggle.removeEventListener('click', toggled);
      svg.removeEventListener('keydown', activate);
      svg.removeEventListener('dblclick', activate);
      disposeInteraction();
      clear();
      panel.hidden = toggle.disabled = true;
      attribute(toggle, 'aria-expanded', false);
      current = selected = null;
    }
  };
}
