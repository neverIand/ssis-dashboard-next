import { timestampTicks } from './selection.js';
import { dayStart, nextDate, projectTime } from './time-range.js';
import { choose, leastDial, ownObservation, recorded, stateKey } from './tree.js';

// The recorded steps against time, from the same tree as the diagram. Positions are seconds after `origin`, the start of the
// execution or the first recorded one. A step has a bar for each of its rows; it takes none from what lies beneath it.

const position = (origin, value) => Number(timestampTicks(value) - timestampTicks(origin)) / 1e7;
const ticksOf = seconds => Math.round(seconds * 1e7);
const least = 1, share = 100;   // a gap lasts a second at least, and this part of the execution

// The wire timestamp a number of seconds after another, to the millisecond.
export function later(origin, seconds) {
  const below = Number(origin.slice(23, 27)) / 1e4;   // the part of the origin below a millisecond
  return new Date(Date.parse(`${origin.slice(0, 23)}Z`) + Math.round(seconds * 1000 + below)).toISOString().replace('Z', '0000Z');
}

// Intervals in order, those that touch or stand closer than `room` joined.
function join(intervals, room = 0) {
  const joined = [];
  for (const [from, to] of intervals.toSorted((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from - last[1] <= room) last[1] = Math.max(last[1], to); else joined.push([from, to]);
  }
  return joined;
}

// The row of a package itself, not of a step in it, with its end.
const isPackage = (place, row) => place.packages.size > 0 && place.heads.has(row) && row.ended_at !== null;

// The rows with a start, those of one `place` or the unplaced ones; `to` is null without an end that follows it. A `group` is
// no step itself: it holds others, or is a package that ended with none recorded in it.
function barsOf(tree, origin, rows, place = null) {
  return rows.filter(row => row.started_at !== null).map(row => {
    const to = row.ended_at === null || row.duration_seconds === null ? null : position(origin, row.ended_at);
    return { row, from: position(origin, row.started_at), to,
      group: place !== null && (place.children.length > 0 || (to !== null && isPackage(place, row))),
      failed: !tree.isStart(row) && row.result?.code === 1 && row.result.name !== 'unknown' };
  });
}

// `bars` and `extents` belong to the places of the tree; an extent runs from the first start to the last end recorded at a
// place or beneath it. `busy` is the time with a step that is no group, `failures` that of a failure with nothing beneath
// it. The `gaps` between the steps are given only for an execution that has ended and whose rows were all read since
// (`complete`): a running step has no row yet. A step without a start may have run at any time up to its end, or at any time at all.
export function buildTimeline(tree, execution, complete) {
  const { root } = tree, starts = [execution.started_at, root.start].filter(value => value !== null);
  if (root.start === null && !tree.unplaced.some(row => row.started_at !== null)) return null;
  const origin = [...starts, ...tree.unplaced.map(row => row.started_at).filter(value => value !== null)]
    .reduce((a, b) => b < a ? b : a);
  const bars = new Map(), extents = new Map(), leaves = barsOf(tree, origin, tree.unplaced);
  let length = execution.ended_at === null ? 0 : position(origin, execution.ended_at);
  const reach = value => { if (value > length) length = value; };
  for (const { from, to } of leaves) reach(to ?? from);
  for (const place of tree.nodes) {
    const own = barsOf(tree, origin, recorded(place), place);
    bars.set(place, own);
    if (!place.children.length) leaves.push(...own);
    if (place.start === null) continue;
    const from = position(origin, place.start), to = Math.max(from, place.end === null ? from : position(origin, place.end));
    extents.set(place, [from, to]);
    reach(to);
  }
  length = Math.max(length, 0.001);
  const span = ({ from, to }) => [from, to ?? length], busy = join(leaves.filter(({ group }) => !group).map(span)), gaps = [];
  const unsure = [...tree.unplaced, ...tree.nodes.filter(place => !place.children.length)
    .flatMap(place => recorded(place).filter(row => !isPackage(place, row)))].filter(row => row.started_at === null)
    .map(row => [0, row.ended_at === null ? length : position(origin, row.ended_at)]);
  if (complete && execution.ended_at !== null) {
    // The axis can be longer than the execution.
    const whole = execution.started_at === null ? length : position(execution.started_at, execution.ended_at);
    let last = 0;
    for (const [from, to] of [...join([...busy, ...unsure]), [length, length]]) {
      if (ticksOf(from - last) >= Math.max(ticksOf(least), ticksOf(whole) / share)) gaps.push([last, from]);
      last = to;
    }
  }
  return { origin, length, bars, extents, gaps, busy: join(busy, length / 1000),
    failures: join(leaves.filter(({ failed }) => failed).map(span), length / 1000) };
}

// The package that a step calls, where one row can stand for both: it is all the step holds, and the two say the same: one
// result, less than a second between their starts and between their ends, and nine tenths of the time of either in common.
function called(tree, place) {
  const [child, ...others] = place.children, outer = ownObservation(place), inner = child && ownObservation(child);
  if (!inner || !outer || others.length || child.kind !== 'step' || child.packages.size !== 1 || child.uncertain || child.passes.length
    || place.packages.size || tree.isStart(outer) || tree.isStart(inner) || !outer.result || outer.result.code !== inner.result?.code
    || [outer, inner].some(row => row.started_at === null || row.ended_at === null || row.duration_seconds === null)) return null;
  const [start, end, from, to] = [outer.started_at, outer.ended_at, inner.started_at, inner.ended_at].map(timestampTicks);
  const near = (a, b) => a - b < 10_000_000n && b - a < 10_000_000n, longer = end - start > to - from ? end - start : to - from;
  const common = (end < to ? end : to) - (start > from ? start : from);
  return near(start, from) && near(end, to) && 10n * common >= 9n * longer ? child : null;
}

// The rows on view, top to bottom. `open` holds the user's choices by `stateKey`, `chosen` the iterations by the key of
// their loop, both as in the diagram. A loop with many iterations shows one at a time (`turn`), with a row for the iteration
// itself only where one is recorded; `iteration` is the innermost one that a row belongs to. `holder` is the place whose steps
// a row holds, the called package where the row stands for it as well.
export function timelineRows(tree, { open, chosen, collapsed }) {
  const rows = [], pending = [];
  const add = (nodes, level, parent, iteration) => pending.push(...nodes.map((node, index) =>
    ({ key: node.key, node, level, parent, iteration, position: index + 1, size: nodes.length })).reverse());
  add(tree.root.children, 1, null, null);
  while (pending.length) {
    const row = pending.pop(), { node, level, iteration } = row, holder = row.holder = called(tree, node) ?? node, { passes } = holder;
    const steps = holder.children.filter(({ kind }) => kind === 'step'), many = passes.length >= leastDial;
    row.expandable = holder.children.length > 0;
    row.expanded = row.expandable
      && (open.get(stateKey(row.key)) ?? (node === iteration || (node.kind === 'step' && !passes.length && (level === 1 || !collapsed))));
    row.turn = many ? { passes, index: choose(passes, chosen.get(row.key), false) } : null;
    rows.push(row);
    if (!row.expanded) continue;
    const turned = many ? passes[row.turn.index] : null;
    add([...steps, ...(!many ? passes : recorded(turned).length ? [turned] : turned.children)], level + 1, row.key,
      turned ?? (node.kind === 'iteration' ? node : iteration));
  }
  return rows;
}

const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
// The seconds between two marks of the axis, for a scale in px a second and the px that a label needs.
export function tickStep(scale, room) {
  const wide = steps.find(step => step * scale >= room);
  return wide ?? steps.at(-1) * Math.ceil(room / scale / steps.at(-1));
}
// The marks at the start of every so many days of the display time zone, whatever the length of a day there.
export function dayMarks(origin, from, to, days, timeZone) {
  const marks = [];
  let { date } = projectTime(later(origin, Math.max(0, from)), timeZone);
  for (let at = 0; at <= to; date = nextDate(date)) {
    // Counted from a fixed date, so that the marks stay while the view scrolls.
    if (Date.parse(`${date}T00:00:00Z`) / 864e5 % days) continue;
    try { at = position(origin, dayStart(date, timeZone)); } catch { continue; }   // a date that the zone skipped
    if (at >= 0 && at <= to) marks.push(at);
  }
  return marks;
}
// The marks between two positions, at whole steps of the clock: `clock` is its reading at the origin, in seconds.
export function ticks(from, to, step, clock) {
  const marks = [];
  for (let at = Math.ceil((from + clock) / step) * step - clock; at <= to; at += step) if (at >= 0) marks.push(at);
  return marks;
}
