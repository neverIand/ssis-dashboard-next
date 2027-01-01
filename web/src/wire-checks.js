// What the reads of the Overview's two views check in a response. Each throws a TypeError, which the reader turns into an
// invalid response with its request ID.
import { formatCode, formatText } from './display.js';
import { timestampTicks } from './selection.js';

const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/;

export function wireTime(value, display, nullable = true) {
  if (value === null && !nullable) throw new TypeError();
  if (value !== null && (typeof value !== 'string' || !utc.test(value))) throw new TypeError();
  display.timestamp(value);
}

export function requiredCount(value, display) {
  if (value === null) throw new TypeError();
  display.count(value);
}

export function code(value) {
  if (value === null || value.code < -2147483648 || value.code > 2147483647) throw new TypeError();
  formatCode(value);
}

// The name is the code's canonical name; a code the page does not know is named unknown.
export function status(value, metadata) {
  code(value);
  if (value.name !== (metadata.execution_statuses.find(item => item.code === value.code)?.name ?? 'unknown')) throw new TypeError();
}

export function name(value, width) {
  formatText(value);
  if (!value || value.length > width || value.includes('\0')) throw new TypeError();
}

// The period that was read: within the longest allowed, and the one asked for where the selection names its bounds.
export function readPeriod(meta, selection, metadata, display) {
  wireTime(meta.from, display, false);
  wireTime(meta.to, display, false);
  wireTime(meta.generated_at, display, false);
  const span = timestampTicks(meta.to) - timestampTicks(meta.from);
  if (span <= 0n || span > BigInt(metadata.limits.max_range_hours) * 36000000000n) throw new TypeError();
  if ((selection.from !== null && timestampTicks(selection.from) !== timestampTicks(meta.from))
      || (selection.to !== null && timestampTicks(selection.to) !== timestampTicks(meta.to))) throw new TypeError();
}

// Counts by status: each code once, every known one among them, and a total that is their sum.
export function readStatusCounts({ total: all, by_status: items }, metadata, display) {
  if (!Array.isArray(items) || items.length > 65536) throw new TypeError();
  requiredCount(all, display);
  const codes = new Set();
  let total = 0n;
  for (const item of items) {
    code(item);
    requiredCount(item.count, display);
    if (codes.has(item.code)) throw new TypeError();
    codes.add(item.code);
    total += BigInt(item.count);
  }
  if (total !== BigInt(all) || [2, 4, 7].some(value => !codes.has(value))
      || metadata.execution_statuses.some(item => !codes.has(item.code))) throw new TypeError();
}
