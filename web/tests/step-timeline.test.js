import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTree } from '../src/tree.js';
import { buildTimeline, dayMarks, later, tickStep, ticks, timelineRows } from '../src/step-timeline.js';

const at = seconds => new Date(Date.UTC(2026, 11, 30, 2, 0, 0) + seconds * 1000).toISOString().replace('Z', '0000Z');
let ids = 0;
const row = (path, from, to, { code = 0, package_name = 'Main.dtsx', own = path } = {}) => ({ statistics_id: String(ids += 1),
  execution_path: path, package_path: own.replace(/^\\[^\\]+/, '\\Package').replace(/\[\d+\]/g, ''), package_name, name: path.split('\\').at(-1),
  started_at: from === null ? null : at(from), ended_at: to === null ? null : at(to),
  duration_seconds: from === null || to === null || to < from ? null : to - from, result: code === null ? null : { code, name: 'known' } });
const ended = (from, to) => ({ started_at: at(from), ended_at: to === null ? null : at(to) });
const view = (changes = {}) => ({ open: new Map(), chosen: new Map(), collapsed: false, ...changes });
const names = rows => rows.map(({ node, level }) => `${level} ${node.kind === 'iteration' ? `[${node.name}]` : node.name}`);

test('positions count from the start of the execution, or from an earlier row', () => {
  const tree = buildTree([row('\\Main\\A', 10, 15), row('\\Main', 5, 20)]);
  const line = buildTimeline(tree, ended(0, 30), true), a = line.bars.get(tree.places.get('\\Main\\A'))[0];
  assert.deepEqual([line.origin, line.length, a.from, a.to], [at(0), 30, 10, 15]);
  assert.equal(buildTimeline(tree, ended(8, 30), true).origin, at(5));
  // Without the times of the execution the rows give both ends.
  const own = buildTimeline(tree, { started_at: null, ended_at: null }, true);
  assert.deepEqual([own.origin, own.length], [at(5), 15]);
});

test('a row without a start has no bar, one whose end is missing or comes first has no end', () => {
  const tree = buildTree([row('\\Main\\A', null, 9), row('\\Main\\B', 4, null), row('\\Main\\C', 6, 5)]), line = buildTimeline(tree, ended(0, 10), true);
  const bars = name => line.bars.get(tree.places.get(`\\Main\\${name}`)).map(({ from, to }) => [from, to]);
  assert.deepEqual([bars('A'), bars('B'), bars('C')], [[], [[4, null]], [[6, null]]]);
  assert.equal(buildTimeline(buildTree([row('\\Main\\A', null, null)]), ended(0, 10), true), null);
});

test('a gap is a time without a step, not covered by the container around it', () => {
  const rows = [row('\\Main\\A', 0, 100), row('\\Main\\Group\\B', 150, 200), row('\\Main\\Group', 100, 200), row('\\Main', 0, 200)];
  const gaps = (more = [], whole = true, execution = ended(0, 200)) => buildTimeline(buildTree([...rows, ...more]), execution, whole).gaps;
  assert.deepEqual(gaps(), [[100, 150]]);
  // A step beside it fills it; so does one without a known end, and a row that has no place in the tree.
  assert.deepEqual(gaps([row('\\Main\\C', 90, 160)]), []);
  assert.deepEqual(gaps([row('\\Main\\C', 90, null)]), []);
  assert.deepEqual(gaps([{ ...row('\\Main\\C', 100, 150), execution_path: null }]), []);
  assert.deepEqual(gaps([], true, ended(0, 230)), [[100, 150], [200, 230]], 'up to the end of the execution');
  // Rows can be missing: of a running step, or beyond those that were read.
  assert.deepEqual(gaps([], true, ended(0, null)), []);
  assert.deepEqual(gaps([], false), []);
});

test('a step without a start counts as running until its end, and one without any time at all moments', () => {
  const gaps = extra => buildTimeline(buildTree([row('\\Main\\A', 0, 10), row('\\Main\\C', 95, 100), extra]), ended(0, 100), true).gaps;
  for (const path of ['\\Main\\B', null]) {
    assert.deepEqual(gaps({ ...row('\\Main\\B', null, 90), execution_path: path }), [[90, 95]]);
    assert.deepEqual(gaps({ ...row('\\Main\\B', null, null), execution_path: path }), []);
  }
});

test('a package without a recorded step is no step, but its failure shows', () => {
  const only = (to, code) => { const tree = buildTree([row('\\Main', 0, to, { code })]); return [tree, buildTimeline(tree, ended(0, 100), true)]; };
  const [tree, line] = only(100, 1);
  assert.equal(line.bars.get(tree.places.get('\\Main'))[0].group, true);
  assert.deepEqual([line.gaps, line.busy, line.failures], [[[0, 100]], [], [[0, 100]]]);
  // Without an end it may be a package whose steps have no rows yet.
  const [open, unended] = only(null, 0);
  assert.equal(unended.bars.get(open.places.get('\\Main'))[0].group, false);
  assert.deepEqual(unended.gaps, []);
  // Nor does one without a start take the time before its end, while one without any time may.
  const beside = to => buildTimeline(buildTree([row('\\Main\\A', 0, 10),
    row('\\Main\\Run\\Child', null, to, { package_name: 'Child.dtsx', own: '\\Child' })]), ended(0, 100), true).gaps;
  assert.deepEqual([beside(100), beside(null)], [[[10, 100]], []]);
  // A task alone is a step.
  const task = buildTree([row('\\Main\\A', 0, 100)]);
  assert.equal(buildTimeline(task, ended(0, 100), true).bars.get(task.places.get('\\Main\\A'))[0].group, false);
});

test('a gap lasts a second and a hundredth of the execution', () => {
  const gaps = (length, pause) => buildTimeline(buildTree([row('\\Main\\A', 0, 10), row('\\Main\\B', 10 + pause, length)]), ended(0, length), true).gaps.length;
  assert.deepEqual([gaps(50, 0.9), gaps(50, 1), gaps(1000, 9.9), gaps(1000, 10)], [0, 1, 0, 1]);
  // Exactly one second, which the difference of the two positions misses by a rounding error.
  assert.equal(buildTimeline(buildTree([row('\\Main\\A', 0, 1.3), row('\\Main\\B', 2.3, 10)]), ended(0, 10), true).gaps.length, 1);
  // The axis starts earlier than the execution, which lasts 100 s.
  assert.deepEqual(buildTimeline(buildTree([row('\\Main\\A', 0, 60), row('\\Main\\B', 61, 110)]), ended(10, 110), true).gaps, [[60, 61]]);
  // Just below a hundredth.
  const long = { ...ended(0, 100), ended_at: at(100).replace('0000Z', '0001Z') };
  assert.equal(buildTimeline(buildTree([row('\\Main\\A', 0, 1), row('\\Main\\B', 2, 100)]), long, true).gaps.length, 0);
});

const loop = count => Array.from({ length: count }, (_, index) => row(`\\Main\\Loop[${index + 1}]\\Load`, index * 10, index * 10 + 8, { code: Number(index === 1) }));

test('loops start closed; with three iterations an open one shows the first that failed, with fewer it lists them', () => {
  const tree = buildTree([...loop(4), row('\\Main', 0, 50)]);
  assert.deepEqual(names(timelineRows(tree, view())), ['1 Main', '2 Loop']);
  const open = new Map([['\\Main\\Loop', true]]), rows = timelineRows(tree, view({ open }));
  assert.deepEqual(names(rows), ['1 Main', '2 Loop', '3 Load']);
  assert.deepEqual([rows[1].turn.index, rows[2].key, rows[2].iteration.name], [1, '\\Main\\Loop[2]\\Load', '2']);
  const chosen = new Map([['\\Main\\Loop', '\\Main\\Loop[4]']]);
  assert.equal(timelineRows(tree, view({ open, chosen }))[2].key, '\\Main\\Loop[4]\\Load');
  const pair = timelineRows(buildTree(loop(2)), view({ open }));
  assert.deepEqual(names(pair), ['1 Main', '2 Loop', '3 [1]', '3 [2]']);
  assert.equal(pair[1].turn, null);
});

test('an iteration with a row of its own is a row, open, with its steps beneath it', () => {
  const own = [1, 2, 3].map(n => row(`\\Main\\Loop[${n}]`, n * 10, n * 10 + 8, { code: Number(n === 2) })), open = new Map([['\\Main\\Loop', true]]);
  assert.deepEqual(names(timelineRows(buildTree(own), view({ open }))), ['1 Main', '2 Loop', '3 [2]']);
  const rows = timelineRows(buildTree([...own, row('\\Main\\Loop[2]\\Load\\Copy', 21, 22)]), view({ open }));
  assert.deepEqual(names(rows), ['1 Main', '2 Loop', '3 [2]', '4 Load', '5 Copy']);
  assert.deepEqual(rows.map(({ iteration }) => iteration?.name), [undefined, undefined, '2', '2', '2']);
});

test('one row stands for a call and its package only where both are recorded with the same result and nearly the same times', () => {
  const called = (codes, extra = [], times = [0.1, 3.9], end = 4) => buildTree([row('\\Main\\Run\\Child\\Step', 1, 2, { package_name: 'Child.dtsx', own: '\\Child\\Step' }),
    row('\\Main\\Run\\Child', times[0], times[1], { package_name: 'Child.dtsx', own: '\\Child', code: codes[1] }), row('\\Main\\Run', 0, end, { code: codes[0] }), ...extra]);
  const rows = timelineRows(called([0, 0]), view());
  assert.deepEqual(names(rows), ['1 Main', '2 Run', '3 Step']);
  assert.equal(rows[1].holder.name, 'Child');
  for (const times of [[1, 3.9], [0.1, 3], [0.1, null], [null, 3.9], [0.3, 3.7], [-0.9, 3.1], [-0.4, 4.4]]) {
    assert.deepEqual(names(timelineRows(called([0, 0], [], times), view())), ['1 Main', '2 Run', '3 Child', '4 Step'], times);
  }
  // Exactly nine tenths, and exactly a second between the ends or the starts.
  assert.equal(timelineRows(called([0, 0], [], [0.05, 0.95], 1), view()).length, 3);
  assert.equal(timelineRows(called([0, 0], [], [0, 16.06], 15.06), view()).length, 4);
  for (const times of [[1, 20], [-1, 20]]) assert.equal(timelineRows(called([0, 0], [], times, 20), view()).length, 4);
  for (const codes of [[0, 1], [null, null], [1, null]]) assert.deepEqual(names(timelineRows(called(codes), view())), ['1 Main', '2 Run', '3 Child', '4 Step'], codes);
  assert.deepEqual(names(timelineRows(called([0, 0], [row('\\Main\\Run\\Child', 3, 4, { package_name: 'Child.dtsx', own: '\\Child' })]), view())),
    ['1 Main', '2 Run', '3 Child', '4 Step'], 'two rows of the package');
});

test('collapsing closes all below the top, and rows know their place among their siblings', () => {
  const tree = buildTree([row('\\Main\\Group\\A', 0, 1), row('\\Main\\Group\\B', 1, 2), row('\\Main\\C', 2, 3)]);
  assert.deepEqual(names(timelineRows(tree, view({ collapsed: true }))), ['1 Main', '2 Group', '2 C']);
  assert.deepEqual(timelineRows(tree, view()).map(({ position, size, parent }) => [position, size, parent]),
    [[1, 1, null], [1, 2, '\\Main'], [1, 2, '\\Main\\Group'], [2, 2, '\\Main\\Group'], [2, 2, '\\Main']]);
});

test('marks of days stand at midnight of the display time zone, also where the clocks change', () => {
  const origin = '2026-10-23T09:00:00.0000000Z', read = (days, from = 0) => dayMarks(origin, from, 5 * 86400, days, 'Europe/London').map(at => later(origin, at).slice(0, 16));
  assert.deepEqual(read(1), ['2026-10-23T23:00', '2026-10-24T23:00', '2026-10-26T00:00', '2026-10-27T00:00', '2026-10-28T00:00']);
  // Every second day: the same ones wherever the part on view starts.
  assert.equal(read(2).length, 2 + Number(read(2)[0] === read(1)[0]));
  assert.deepEqual(read(2, 2 * 86400), read(2).filter(mark => mark >= '2026-10-25'));
});

test('the axis has marks at whole steps of the clock, as far apart as a label needs', () => {
  assert.deepEqual([tickStep(1, 76), tickStep(100, 76), tickStep(0.0001, 76)], [120, 1, 777600]);
  // The clock reads 02:00:04.5 at the origin.
  assert.deepEqual(ticks(0, 130, 60, 7204.5), [55.5, 115.5]);
  assert.deepEqual(ticks(-60, 60, 60, 7200), [0, 60], 'none before the origin');
  assert.equal(later(at(0), 90.25), '2026-12-30T02:01:30.2500000Z');
  // The digits below a millisecond count: a mark at a whole second reads as that second.
  const origin = '2026-12-30T02:00:26.4133333Z', [mark] = ticks(0, 9, 5, 7226.4133333);
  assert.equal(later(origin, mark), '2026-12-30T02:00:30.0000000Z');
});
