const keys = new Set(['view', 'run', 'folder', 'project', 'package', 'status', 'created', 'from', 'to', 'sort', 'direction', 'limit']);
export const createdPresets = Object.freeze({ today: 'Today', '24h': 'Last 24 hours',
  '7d': 'Last 7 days', '30d': 'Last 30 days', '180d': 'Last 180 days' });
// Elapsed hours per rolling preset; Today runs from local midnight instead.
export const presetHours = Object.freeze({ '24h': 24, '7d': 168, '30d': 720, '180d': 4320 });
const ticksPerSecond = 10000000n;

// The orders of the Packages view; those of the executions come with the settings.
export const packageSorts = [
  { key: 'package_name', header: true },
  { key: 'last_run', header: true, initialDirection: 'desc' },
  { key: 'duration_seconds', header: true, initialDirection: 'desc' },
  { key: 'run_count', header: true, initialDirection: 'desc' },
  { key: 'failed_count', header: true, initialDirection: 'desc' },
  { key: 'status', header: true },
];

export class SelectionError extends Error {}

function invalid(message) { throw new SelectionError(message); }

// Folder and project names hold up to 128 UTF-16 units; package names up to 260.
export const packageNameUnits = 260;
// Catalog packages are .dtsx files; an exact name typed without the extension gets it.
// The extension goes before trailing spaces, which SQL Server ignores in the comparison.
export const withPackageExtension = name => !name?.trim() || /\.dtsx *$/i.test(name) ? name : name.replace(/ *$/, '.dtsx$&');

export function catalogName(value, units = 128) {
  if (typeof value !== 'string' || !value || value.length > units || value.includes('\0')
      || [...value].some((character) => {
        const code = character.codePointAt(0);
        return code >= 0xd800 && code <= 0xdfff;
      })) invalid(`Names must contain 1–${units} UTF-16 units without invalid characters.`);
  return value;
}

function daysBeforeYear(year) {
  const previous = year - 1;
  return 365 * previous + Math.floor(previous / 4) - Math.floor(previous / 100) + Math.floor(previous / 400);
}

export function timestampTicks(value) {
  const match = typeof value === 'string'
    && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const fail = () => invalid('Enter a valid time with Z or an offset, such as 2026-12-27T22:00:00Z. Up to 7 fractional digits.');
  if (!match || match[8] === '-00:00') fail();
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const months = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > months[month - 1]
      || hour > 23 || minute > 59 || second > 59) fail();
  const zone = match[8];
  const zoneHours = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
  const zoneMinutes = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
  if (zoneHours > 14 || zoneMinutes > 59 || (zoneHours === 14 && zoneMinutes !== 0)) fail();
  const offset = (zoneHours * 60 + zoneMinutes) * (zone.startsWith('-') ? -1 : 1);
  const days = daysBeforeYear(year) + months.slice(0, month - 1).reduce((sum, count) => sum + count, 0) + day - 1;
  const seconds = ((days * 24 + hour) * 60 + minute - offset) * 60 + second;
  const ticks = BigInt(seconds) * ticksPerSecond + BigInt((match[7] ?? '').padEnd(7, '0'));
  if (ticks < 0n || ticks >= BigInt(daysBeforeYear(10000)) * 86400n * ticksPerSecond) fail();
  return ticks;
}

// view: NULL for the executions or 'packages'; run: 'none' for the packages without a run in the period.
export const defaultOrder = ({ view, run }) => view !== 'packages' ? { sort: 'execution_id', direction: 'desc' }
  : run === 'none' ? { sort: 'last_run', direction: 'desc' } : { sort: 'status', direction: 'asc' };

export function defaultSelection(metadata) {
  return { view: null, run: null, folder: null, project: null, package: null, status: [], created: null, from: null, to: null,
    ...defaultOrder({}), limit: metadata.limits.default_limit };
}

// A change and what it takes with it: another folder its project, a status the packages without a run, and another view
// or other packages the order.
export function changeSelection(value, changes) {
  const next = { ...value, ...changes };
  if ('folder' in changes && changes.folder !== value.folder && !('project' in changes)) next.project = null;
  if (next.view !== 'packages' || changes.status?.length) next.run = null;
  if ((next.view !== value.view || next.run !== value.run) && !('sort' in changes)) Object.assign(next, defaultOrder(next));
  return next;
}

export function validateSelection(value, metadata) {
  const result = { ...value, view: value.view ?? null, run: value.run ?? null, package: value.package ?? null,
    created: value.created ?? null, status: [...value.status] };
  if (![null, 'packages'].includes(result.view) || (result.run !== null
      && (result.run !== 'none' || result.view === null || result.status.length))) invalid('Choose a supported view.');
  for (const key of ['folder', 'project']) if (result[key] !== null) catalogName(result[key]);
  if (result.package !== null) catalogName(result.package, packageNameUnits);
  const codes = new Set(metadata.execution_statuses.map((item) => item.code));
  if (result.status.some((code) => !codes.has(code)) || new Set(result.status).size !== result.status.length) {
    invalid('Choose valid statuses without duplicates.');
  }
  result.status.sort((a, b) => a - b);
  const sorts = result.view === null ? metadata.execution_sorts : packageSorts.map(item => item.key);
  if (!sorts.includes(result.sort) || !['asc', 'desc'].includes(result.direction)) {
    invalid('Choose a supported sort and direction.');
  }
  if (!Number.isSafeInteger(result.limit) || result.limit < 1 || result.limit > metadata.limits.max_limit) {
    invalid(`Page size must be between 1 and ${metadata.limits.max_limit}.`);
  }
  if (result.created !== null) {
    const hours = presetHours[result.created] ?? 0;
    if (!Object.hasOwn(createdPresets, result.created) || hours > metadata.limits.max_range_hours
        || result.from !== null || result.to !== null) {
      invalid('Choose a supported relative period or explicit times, not both.');
    }
  }
  const from = result.from === null ? null : timestampTicks(result.from);
  const to = result.to === null ? null : timestampTicks(result.to);
  if (from !== null && to !== null) {
    const span = to - from;
    if (span <= 0n) invalid('The end must be after the start.');
    if (span > BigInt(metadata.limits.max_range_hours) * 3600n * ticksPerSecond) {
      invalid(`The period can be at most ${metadata.limits.max_range_hours} ${metadata.limits.max_range_hours === 1 ? 'hour' : 'hours'}.`);
    }
  }
  // Preserve the supplied offset and all fractional digits; ticks are for validation only.
  return Object.freeze({ ...result, status: Object.freeze(result.status) });
}

export function parseSelection(search, metadata) {
  const value = {};
  const seen = new Set();
  const raw = search.startsWith('?') ? search.slice(1) : search;
  for (const part of raw ? raw.split('&') : []) {
    const separator = part.indexOf('=');
    let key, text;
    try {
      if (separator < 1) throw new Error();
      key = decodeURIComponent(part.slice(0, separator).replaceAll('+', ' '));
      text = decodeURIComponent(part.slice(separator + 1).replaceAll('+', ' '));
    } catch { invalid('The filter URL contains invalid encoding.'); }
    if (!keys.has(key) || seen.has(key) || !text || text.includes('\0')) {
      invalid('The filter URL contains unsupported, repeated or empty parameters.');
    }
    seen.add(key);
    if (key === 'status') {
      if (!/^[1-9](?:,[1-9])*$/.test(text)) invalid('Choose valid statuses without duplicates.');
      value.status = text.split(',').map(Number);
    } else if (key === 'limit') {
      if (!/^[0-9]+$/.test(text) || text.length > String(metadata.limits.max_limit).length) {
        invalid('The filter URL contains an invalid page size.');
      }
      value.limit = Number(text);
    } else value[key] = text;
  }
  return validateSelection({ ...defaultSelection(metadata), ...defaultOrder(value), ...value }, metadata);
}

export function selectionParams(value) {
  return { folder: value.folder, project: value.project, package: value.package ?? null,
    status: value.status.length ? value.status.join(',') : null,
    from: value.from, to: value.to, sort: value.sort, direction: value.direction, limit: value.limit };
}

export function selectionSearch(value, metadata) {
  const params = new URLSearchParams(), order = defaultOrder(value);
  // Relative UI tokens never reach the API; each list cycle resolves their bounds.
  for (const [key, text] of Object.entries({ view: value.view ?? null, run: value.run ?? null, ...selectionParams(value),
    created: value.created ?? null })) {
    if (text === null || (key === 'sort' && text === order.sort)
        || (key === 'direction' && text === order.direction)
        || (key === 'limit' && text === metadata.limits.default_limit)) continue;
    params.set(key, String(text));
  }
  const search = params.toString();
  return search ? `?${search}` : '';
}

export function createSelectionSession(metadata) {
  let applied = null;
  let draft = defaultSelection(metadata);
  return {
    get applied() { return applied; },
    get draft() { return { ...draft, status: [...draft.status] }; },
    update(changes) {
      draft = changeSelection(draft, changes);
    },
    // The draft is the applied selection again.
    revert() { draft = { ...applied }; },
    apply() {
      applied = validateSelection(draft, metadata);
      draft = { ...applied };
      return applied;
    },
    restore(search) {
      applied = null;
      const restored = parseSelection(search, metadata);
      applied = restored;
      draft = { ...restored };
      return applied;
    },
  };
}
