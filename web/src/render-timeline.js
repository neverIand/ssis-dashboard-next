import { createDisplay, errorLabel, formatCode, observationTitle } from './display.js';
import { hourBucketsFit, timelineSeries } from './timeline.js';
import { chartAttribute as attribute, mountChartInteraction, renderChartAxes } from './chart-view.js';
import { reserveLoadingSpace } from './loading-space.js';
import { timestampTicks } from './selection.js';
import { mountParts, requireNodes } from './mount-parts.js';

// The least height of a bucket's failed part: about 4 px of the 11rem plot, which is 170 units high.
const minimumFailed = 4.2;

// Every node is checked before anything listens, and a mount that still throws releases what it already holds.
export function mountTimeline(root, options) {
  return mountParts(own => buildTimeline(root, options, own));
}

function buildTimeline(root, { metadata, actions }, own) {
  const document = root.ownerDocument, get = (key) => root.querySelector(`[data-timeline-${key}]`);
  const controls = Object.fromEntries(['toggle', 'day', 'hour', 'choice', 'retry', 'scroll'].map((key) => [key, get(key)]));
  const { toggle, day, hour, choice, retry, scroll } = controls;
  const panel = get('panel'), status = get('status'), scope = get('scope'), svg = get('chart'), values = get('values');
  const xAxis = get('x-axis'), yAxis = get('y-axis'), drill = get('drill'), table = get('table');
  const zero = get('zero');
  requireNodes('timeline', ...Object.values(controls), panel, status, scope, svg, values, xAxis, yAxis, drill, table,
    table?.querySelector('tbody'), get('selected'), get('scale'), zero);
  function hideDrill() {
    if (!drill || drill.hidden) return;
    const focused = document.activeElement === drill;
    drill.hidden = true;
    if (focused) (toggle.disabled ? root.querySelector('[data-execution-scroll]') : toggle)?.focus({ preventScroll: true });
  }
  const body = table.querySelector('tbody'), rows = new Map(), listeners = [];
  const display = createDisplay({ timeZone: metadata.display_timezone });
  const label = (instant) => display.timestamp(instant);
  const reserveSpace = reserveLoadingSpace(panel);
  const reserveTableSpace = reserveLoadingSpace(scroll);
  // Emptying the bucket options would shrink this content-sized control and rewrap the toolbar.
  const reserveChoiceWidth = reserveLoadingSpace(choice.parentElement ?? choice, 'width');
  let grainChanged = false, painted = null;   // the interval of the last chart
  let current = null, listed = null, rendered = null, busy = true, selected = null, order = [];
  const element = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const text = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
  };
  const shape = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);
  // Failed includes status 6 (ended unexpectedly, halted_count), as on the Failed card.
  const failed = (item) => item.failed_count + item.halted_count;
  const other = (item) => item.created_count - item.succeeded_count - failed(item);
  function describe({ label, item }) {
    if (item.created_count === 0) return `${label} · none created`;
    const counts = [[item.succeeded_count, 'succeeded'], [failed(item), 'failed'], [other(item), 'other'],
      [item.created_count - item.started_count, 'not started']]
      .filter(([count]) => count > 0).map(([count, name]) => `${display.count(count)} ${name}`);
    return `${label} · ${display.count(item.created_count)} created: ${counts.join(', ')}`;
  }
  values.open = false;
  function clear() {
    rows.clear();
    order = [];
    body.replaceChildren();
    choice.replaceChildren();
    svg.replaceChildren();
    xAxis.replaceChildren();
    yAxis.replaceChildren();
    get('selected').textContent = get('selected').title = get('scale').textContent = '';
    zero.hidden = true;
    hideDrill();
  }
  function mark() {
    if (!rows.has(selected)) selected = order.findLast((start) => rows.get(start).item.created_count > 0) ?? order.at(-1) ?? null;
    choice.value = selected ?? '';
    for (const [start, row] of rows) {
      attribute(row.node, 'data-selected', start === selected);
      attribute(row.group, 'data-selected', start === selected);
      attribute(row.group, 'aria-selected', start === selected);
      attribute(row.group, 'tabindex', start === selected ? 0 : -1);
    }
    const row = rows.get(selected);
    get('selected').textContent = row ? describe(row) : '';
    if (!row || !actions.drill) hideDrill(); else drill.hidden = false;
    get('selected').title = get('selected').textContent;
  }
  const select = (start) => {
    if (rows.has(start) && selected !== start) {
      selected = start;
      mark();
    }
  };
  const disposeInteraction = own(mountChartInteraction(svg, {
    field: 'bucketStart',
    keys: () => order,
    node: (start) => rows.get(start)?.group,
    select
  }));
  function plot() {
    const maximum = Math.max(0, ...[...rows.values()].map((row) => row.item.created_count));
    // Bars stay at most 60 of 1000 units wide, and zero markers show only up to a month of buckets.
    const step = 1e3 / Math.max(1, rows.size), width = Math.min(step * .85, 60), markZero = rows.size <= 31;
    let index = 0;
    for (const start of order) {
      const row = rows.get(start);
      // Failures stand on the baseline, at least minimumFailed high. What that adds comes off the other parts, so the
      // bar keeps the height of its total, except where the total itself is lower. Every number stays the real one.
      const { created_count: created, succeeded_count: succeeded } = row.item, failures = failed(row.item);
      const total = maximum === 0 ? 0 : created / maximum * 150;
      const failedHeight = failures === 0 ? 0 : Math.max(minimumFailed, failures / maximum * 150);
      const share = value => value === 0 ? 0 : Math.max(0, total - failedHeight) * (value / (created - failures));
      let y = 160;
      for (const [bar, height] of [[row.bars[0], failedHeight], [row.bars[1], share(succeeded)], [row.bars[2], share(other(row.item))]]) {
        y -= height;
        for (const [key, value] of Object.entries({ x: (index + .5) * step - width / 2, y, width, height })) attribute(bar, key, value);
      }
      for (const [key, value] of Object.entries({
        cx: (index + .5) * step,
        cy: 160,
        r: 2,
        display: markZero && row.item.created_count === 0 ? 'inline' : 'none'
      })) attribute(row.zero, key, value);
      for (const [key, value] of Object.entries({ x: index * step, y: 0, width: step, height: 170 })) attribute(row.hit, key, value);
      text(row.title, describe(row));
      attribute(row.group, 'aria-label', row.title.textContent);
      index++;
    }
    renderChartAxes(xAxis, yAxis, order.map((start) => {
      const value = label(start);
      return {
        text: current.bucket === 'day' ? value.slice(0, 10) : `${value.slice(0, 10)}\n${value.slice(11, 16)}${value.slice(19)}`,
        title: value
      };
    }), maximum, (value) => display.count(value), { counts: true });
    get('scale').textContent = 'Created executions';
    zero.hidden = maximum !== 0;
    attribute(svg, 'data-empty', maximum === 0);
    mark();
  }
  function paint(page) {
    // Another interval keeps the bucket that covers the selected start. Only a day whose first hour is empty gives way
    // to an hour with executions; from an hour the day stays, empty or not.
    if (grainChanged && selected !== null) {
      const at = timestampTicks(selected);
      const same = page.data.find((item) => timestampTicks(item.start) <= at && at < timestampTicks(item.end));
      selected = same && (painted === 'hour' || same.start !== selected || same.created_count > 0) ? same.start : null;
    }
    grainChanged = false;
    painted = page.meta.bucket;
    order = page.data.map((item) => item.start);
    const wanted = new Set();
    let rowAnchor = body.firstChild, optionAnchor = choice.firstChild, barAnchor = svg.firstChild;
    for (const item of page.data) {
      wanted.add(item.start);
      let row = rows.get(item.start);
      if (!row) {
        const node = element('tr');
        node.dataset.bucketStart = item.start;
        const cells = Array.from({ length: 7 }, () => element('td'));
        node.append(...cells);
        const option = element('option');
        option.value = item.start;
        const group = shape('g'), title = shape('title'), bars = ['4', '7', 'other'].map((code) => {
          const bar = shape('rect');
          bar.dataset.chartStatus = code;
          return bar;
        }), zero = shape('circle'), hit = shape('rect');
        group.dataset.bucketStart = item.start;
        attribute(group, 'role', 'option');
        zero.dataset.zero = 'true';
        hit.dataset.chartHit = 'true';
        group.append(title, ...bars, zero, hit);
        row = { node, cells, option, group, bars, zero, hit, title, item: null, label: '' };
        rows.set(item.start, row);
      }
      if (!row.item || row.item.end !== item.end) {
        row.label = `${label(item.start)} → ${label(item.end)}`;
        text(row.option, row.label);
        for (const [index, key] of [[0, 'start'], [1, 'end']]) {
          const time = element('time', label(item[key]));
          time.setAttribute('datetime', item[key]);
          time.title = item[key];
          row.cells[index].replaceChildren(time);
        }
      }
      Object.keys(timelineSeries).forEach((key, index) => text(row.cells[index + 2],
        display.count(key === 'failed_count' ? failed(item) : item[key])));
      row.item = item;
      text(row.cells[6], display.count(other(item)));
      for (const [node, parent, anchor] of [
        [row.node, body, rowAnchor],
        [row.option, choice, optionAnchor],
        [row.group, svg, barAnchor]
      ]) if (node !== anchor) parent.insertBefore(node, anchor);
      rowAnchor = row.node.nextSibling;
      optionAnchor = row.option.nextSibling;
      barAnchor = row.group.nextSibling;
    }
    for (const [start, row] of rows) if (!wanted.has(start)) {
      row.node.remove();
      row.option.remove();
      row.group.remove();
      rows.delete(start);
    }
    plot();
  }
  const listen = (node, event, handler) => {
    node.addEventListener(event, handler);
    listeners.push([node, event, handler]);
    own(() => node.removeEventListener(event, handler));
  };
  // Drill-down filters the list to the bucket, clamped to the applied window so edge buckets never widen it. The window is
  // that of the rows: a chart that waits for its successor can still show a bucket which that window has left behind.
  function showBucket(start) {
    const row = rows.get(start), meta = (listed ?? current?.page)?.meta;
    if (!row || !actions.drill) return;
    const bound = (value, edge, pick) => edge === null || edge === undefined ? value
      : pick(timestampTicks(value), timestampTicks(edge)) ? value : edge;
    const from = bound(row.item.start, meta?.from, (a, b) => a >= b), to = bound(row.item.end, meta?.to, (a, b) => a <= b);
    if (timestampTicks(from) < timestampTicks(to)) actions.drill({ from, to });
  }
  const activate = event => {
    if (event.type === 'keydown' && event.key !== 'Enter') return;
    for (let node = event.target; node && node !== svg; node = node.parentElement) {
      if (node.dataset?.bucketStart !== undefined) { showBucket(node.dataset.bucketStart); return; }
    }
  };
  listen(svg, 'keydown', activate);
  listen(svg, 'dblclick', activate);
  listen(drill, 'click', () => showBucket(selected));
  listen(toggle, 'click', actions.toggle);
  // A Retry click keeps the button and names the wait until that read ends.
  let retrying = false, retryScope = null;
  listen(retry, 'click', () => {
    if (retry.getAttribute('aria-disabled') !== 'true') { retrying = true; retryScope = current?.scope ?? null; }
    actions.retry();
  });
  listen(day, 'click', () => actions.bucket('day'));
  listen(hour, 'click', () => actions.bucket('hour'));
  listen(choice, 'change', () => {
    selected = choice.value;
    mark();
  });
  return {
    render(state, isBusy, selection, page) {
      if (current && state.bucket !== current.bucket) grainChanged = true;
      current = state;
      listed = page;
      busy = isBusy;
      reserveSpace(state.open && selection !== null && busy && state.page === null, rendered !== null);
      reserveTableSpace(state.open && selection !== null && busy && state.page === null, rendered !== null);
      reserveChoiceWidth(state.open && selection !== null && busy && state.page === null, rendered !== null);
      const focused = document.activeElement, panelFocused = panel.contains(focused), plotFocused = svg.contains(focused), position = {
        left: scroll.scrollLeft,
        top: scroll.scrollTop
      };
      // While the first rows are read the button keeps its focus and does nothing, as the owner ignores it.
      toggle.disabled = selection === null || page === null && !busy;
      if (!toggle.disabled && page === null) toggle.setAttribute('aria-disabled', 'true'); else toggle.removeAttribute('aria-disabled');
      toggle.textContent = 'Timeline';
      toggle.title = state.open ? 'Hide timeline' : 'Show timeline';
      panel.hidden = !state.open || selection === null || !page && !busy;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      const hourFits = !page || hourBucketsFit(page, metadata);
      // The chart on view names its own interval and window. A range that hours cannot fill is read by day, once its counts
      // are in.
      const byHour = state.page ? state.page.meta.bucket === 'hour' : state.bucket === 'hour' && hourFits;
      day.setAttribute('aria-pressed', String(!byHour));
      hour.setAttribute('aria-pressed', String(byHour));
      hour.disabled = panel.hidden || !hourFits && !byHour;
      if (hour.disabled && !panel.hidden && focused === hour) day.focus({ preventScroll: true });
      hour.title = hourFits ? '' : `Hour needs a period of ${display.quantity(metadata.limits.max_timeline_buckets, 'hour')} or less.`;
      day.disabled = retry.disabled = panel.hidden;
      for (const node of [day, hour]) {
        if (node.disabled) node.removeAttribute('aria-disabled'); else node.setAttribute('aria-disabled', String(busy));
      }
      retry.setAttribute('aria-disabled', String(busy));
      if (!isBusy || state.scope !== retryScope) retrying = false;
      // Without its executions the timeline is not read; Retry reads them first.
      retry.hidden = state.error === null && !retrying && (busy || state.page !== null);
      svg.setAttribute('aria-busy', String(busy));
      // A hidden panel keeps what it painted; it repaints only for new data while shown, and clears with the data.
      const response = state.page;
      choice.disabled = panel.hidden || response === null;
      text(zero, selection && (selection.folder || selection.project || selection.package || selection.status.length)
        ? 'No executions match these filters in this period.' : 'No executions created in this period.');
      if (response !== rendered && (!panel.hidden || response === null)) {
        if (response) paint(response);
        else clear();
        rendered = response;
      }
      const error = state.error;
      const errorText = errorLabel(error) + (error?.status === 400 ? ' Choose Day or a shorter period.' : '');
      status.title = panel.hidden ? ''
        : [observationTitle(display, response?.meta.generated_at), errorText].filter(Boolean).join(' · ');
      status.textContent = panel.hidden ? '' : state.error
        ? errorText + (state.stale ? ' Previous timeline shown.' : '')
        : retrying ? `Retrying…${state.stale ? ' Previous timeline shown.' : ''}`
        : state.stale && !busy ? 'Previous timeline shown.'
          : response ? '' : busy ? 'Loading timeline…' : 'Timeline not loaded, as the executions could not be read.';
      // An error is stated in full, on a line of its own.
      if (!panel.hidden && error) status.dataset.error = ''; else delete status.dataset.error;
      const { from, to } = (response ?? page)?.meta ?? {};
      scope.title = panel.hidden || !from ? '' : `Created ${display.timestamp(from)} → ${display.timestamp(to)} (exclusive)`;
      scope.textContent = panel.hidden ? '' : `Counts by creation time · ${selection.status.length
        ? selection.status.map(code => formatCode(metadata.execution_statuses.find(item => item.code === code))).join(', ')
        : 'All statuses'} · All execution pages.`;
      // A bucket that moves to another place loses the focus, and one that is gone gives it to the selected one.
      if (!panel.hidden && plotFocused && response !== null && document.activeElement !== focused) {
        (focused.isConnected ? focused : rows.get(selected)?.group ?? choice).focus({ preventScroll: true });
      } else if (panel.hidden && panelFocused || focused === retry && retry.hidden
          || response === null && (focused === choice || plotFocused)) {
        if (!toggle.disabled) toggle.focus({ preventScroll: true });
        else document.getElementById?.('main-content')?.focus({ preventScroll: true });
      }
      scroll.scrollLeft = position.left;
      scroll.scrollTop = position.top;
    },
    dispose() {
      reserveSpace(false);
      reserveTableSpace(false);
      reserveChoiceWidth(false);
      disposeInteraction();
      for (const [node, event, handler] of listeners) node.removeEventListener(event, handler);
      clear();
      for (const node of Object.values(controls)) node.disabled = true;
      panel.hidden = true;
      values.open = false;
      scope.textContent = status.textContent = scope.title = status.title = '';
      current = listed = rendered = selected = null;
    }
  };
}
