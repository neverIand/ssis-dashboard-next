import { requireNodes } from './mount-parts.js';

// Detail-table controls share view operations; the detail owner still owns requests.
// A table whose every order has a header may go without the Sort select (sortSelect: false).
export function mountTableOrder(root, { resource, metadata, onOrder, sorts = [], sortSelect = sorts.length > 1 }) {
  const document = root.ownerDocument, get = key => root.querySelector(`[data-${resource}-${key}]`);
  if (!sortSelect && sorts.some(item => !item.header)) throw new TypeError(`${resource} order needs a Sort select.`);
  const limit = get('limit'), notice = get('notice');
  const sort = sortSelect ? get('sort') : null;
  const headers = Object.fromEntries(sorts.filter(item => item.header)
    .map(item => [`header-${item.key}`, get(`header-${item.key}`)]));
  // Checked before anything is mounted, so markup without one of them leaves no listener behind.
  requireNodes(`${resource} order`, limit, notice, ...(sortSelect ? [sort] : []), ...Object.values(headers));
  const listeners = [];
  let current = null, shown = null, blocked = true, sizesKey = null;
  function listen(node, event, handler) {
    node.addEventListener(event, handler); listeners.push([node, event, handler]);
  }
  function option(value, name = value) {
    const node = document.createElement('option'); node.value = String(value); node.textContent = String(name); return node;
  }
  if (sort) sort.replaceChildren(...sorts.flatMap(item => ['asc', 'desc'].map(direction =>
    option(`${item.key}:${direction}`, `${item.label} ${direction === 'asc' ? '↑' : '↓'}`))));
  function sync(query) {
    const sizes = [...new Set([25, 50, 100, 200, metadata.limits.default_limit, query.limit])]
      .filter(value => value >= 1 && value <= metadata.limits.max_limit).sort((a, b) => a - b);
    const key = sizes.join(',');
    if (key !== sizesKey) { limit.replaceChildren(...sizes.map(value => option(value))); sizesKey = key; }
    limit.value = String(query.limit);
    if (sort) sort.value = query.sort ? `${query.sort}:${query.direction}` : '';
    for (const item of sorts.filter(item => item.header)) {
      // Only the sorted column carries aria-sort (WAI-ARIA sortable table pattern).
      const cell = headers[`header-${item.key}`].closest('th'); // a button with a tip sits in a label span
      if (query.sort === item.key) cell.setAttribute('aria-sort', query.direction === 'asc' ? 'ascending' : 'descending');
      else cell.removeAttribute('aria-sort');
    }
  }
  function change(changes) {
    if (blocked || !current) { if (shown) sync(shown); return; }
    const size = changes.limit ?? current.limit;
    if (!Number.isSafeInteger(size) || size < 1 || size > metadata.limits.max_limit) {
      notice.textContent = `Rows per page must be between 1 and ${metadata.limits.max_limit}.`; return;
    }
    if (sorts.length && (!sorts.some(item => item.key === (changes.sort ?? current.sort))
        || !['asc', 'desc'].includes(changes.direction ?? current.direction))) return;
    onOrder(changes);
  }
  listen(limit, 'change', () => change({ limit: Number(limit.value) }));
  if (sort) listen(sort, 'change', () => {
    const [key, direction] = sort.value.split(':');
    change({ sort: key, direction });
  });
  for (const item of sorts.filter(item => item.header)) listen(headers[`header-${item.key}`], 'click', () => {
    if (!current) return;
    change({ sort: item.key, direction: current.sort === item.key
      ? current.direction === 'asc' ? 'desc' : 'asc' : item.initialDirection ?? 'asc' });
  });
  return {
    render(query, busy, hidden, inactive = false) {
      current = query; blocked = busy || hidden || inactive; shown = inactive ? { ...query, sort: null } : query; sync(shown);
      for (const node of [limit, sort, ...Object.values(headers)].filter(Boolean)) {
        node.disabled = hidden || inactive; node.setAttribute('aria-disabled', String(blocked));
      }
    },
    dispose() {
      for (const [node, event, handler] of listeners) node.removeEventListener(event, handler);
      for (const node of [limit, sort, ...Object.values(headers)].filter(Boolean)) node.disabled = true;
      current = shown = null; blocked = true;
    },
  };
}
