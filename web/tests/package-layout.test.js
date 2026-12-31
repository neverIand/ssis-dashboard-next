import assert from 'node:assert/strict';
import test from 'node:test';
import { placeNames, placeSteps, route, router, stepWidth } from '../src/package-layout.js';

const head = 42;
// Steps as the reader gives them: [name, x, y, width, height, steps].
function tree(list, parent = { parent: null }) {
  parent.steps = list.map(([name, x, y, width = 160, height = 42, steps]) => {
    const step = { name, parent, at: [x, y], size: [width, height], steps: [], container: steps !== undefined };
    if (steps) tree(steps, step);
    return step;
  });
  return parent;
}
const containers = ({ steps }) => steps.flatMap(step => step.steps.length ? [step, ...containers(step)] : []);
const everything = ({ steps }) => steps.flatMap(step => [step, ...everything(step)]);
const place = (root, open = [], heights = () => head) =>
  placeSteps(root, new Set(open), new Map(everything(root).map(step => [step, heights(step)])));
const named = (root, { boxes }) => Object.fromEntries([...boxes].map(([{ name }, { left, top, width, height }]) => [name, [left, top, width, height]]));
const overlap = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

function check(root, open) {
  const placed = place(root, open, ({ name }) => head + (name.length % 3) * 16);
  for (const owner of [root, ...open.filter(step => placed.boxes.has(step))]) {
    const items = owner.steps.map(step => placed.boxes.get(step));
    items.forEach((box, index) => {
      for (const other of items.slice(index + 1)) assert.equal(overlap(box, other), false);
      const around = owner === root ? { left: 0, top: 0, ...placed } : placed.boxes.get(owner);
      assert.ok(box.left >= around.left && box.top >= around.top && box.left + box.width <= around.left + around.width
        && box.top + box.height <= around.top + around.height, 'a step stands within its container');
    });
  }
  return placed;
}

test('closed steps keep the places of the file, from its first corner, within a margin', () => {
  const root = tree([['A', 50, -20], ['B', 300, 10, 220], ['C', 60, 100]]);
  assert.deepEqual(named(root, place(root)), { A: [0, 0, 160, 42], B: [250, 30, 220, 42], C: [10, 120, 160, 42] });
  const placed = placeSteps(root, new Set(), new Map(root.steps.map(step => [step, head])), { margin: 24 });
  assert.deepEqual([named(root, placed).A, placed.width, placed.height], [[24, 24, 160, 42], 470 + 48, 162 + 48]);
  assert.deepEqual(placeSteps(tree([]), new Set(), new Map(), { margin: 24 }), { boxes: new Map(), width: 48, height: 48 });
});

test('an open container moves only what stands right of it and below it', () => {
  const root = tree([['Box', 0, 0, 160, 42, [['In', 0, 0, 300], ['Low', 0, 100]]], ['Beside', 200, 0], ['Below', 0, 90], ['Other', 200, 90], ['Before', -200, 0]]);
  const closed = named(root, place(root)), open = named(root, place(root, [root.steps[0]]));
  assert.deepEqual(closed, { Box: [200, 0, 160, 42], Beside: [400, 0, 160, 42], Below: [200, 90, 160, 42], Other: [400, 90, 160, 42], Before: [0, 0, 160, 42] });
  assert.deepEqual([open.Box, open.In], [[200, 0, 324, 42 + 14 + 142 + 12], [212, 56, 300, 42]]);
  // As far to the right as the box got wider, and as far below it as before, at most 40 px.
  assert.deepEqual([open.Beside, open.Below, open.Other, open.Before], [[564, 0, 160, 42], [200, 250, 160, 42], [564, 90, 160, 42], [0, 0, 160, 42]]);
});

test('a name on several lines moves what stands below it, and widths stay within bounds', () => {
  const root = tree([['A', 0, 0], ['B', 0, 50], ['Tiny', 200, 0, 10], ['Next', 220, 0], ['Huge', 0, 500, 9000]]);
  const { A, B, Tiny, Next } = named(root, place(root, [], ({ name }) => name === 'A' ? 80 : head));
  assert.deepEqual([A[1], B[1]], [0, 88]);
  assert.deepEqual([Tiny[2], Next[0]], [120, 330]);
  assert.deepEqual([[10, 1], [300, 1], [9000, 1]].map(size => stepWidth({ size })), [120, 300, 600]);
});

test('a line that is straight in the file stays so where a step is wider than there', () => {
  const root = tree([['Top', 0, 0], ['Loop', 0, 90, 160, 42, [['In', 0, 0, 300]]], ['Low', 0, 180], ['Tiny', 20, 270, 100], ['Wide', -320, 360, 800]]);
  const [top, loop, low, tiny, wide] = root.steps, heights = new Map(everything(root).map(step => [step, head]));
  const { boxes } = placeSteps(root, new Set([loop]), heights, { widths: new Map([[top, 240], [low, 500]]) });
  const across = (from, to) => route(boxes.get(from), boxes.get(to)).points.map(([x]) => x);
  assert.deepEqual([top, loop, low].map(step => boxes.get(step).width), [240, 324, 500]);
  assert.deepEqual([across(top, loop), across(loop, low)], [[400, 400], [400, 400]], 'at the middle of the 160 px in the file');
  // The axis is never outside the step: one narrower than any step here has it in the middle, as one wider than all.
  assert.deepEqual([tiny, wide].map(step => [boxes.get(step).width, boxes.get(step).axis]), [[120, 60], [600, 300]]);
});

test('nothing overlaps, whichever containers are open and however the file has them', () => {
  let seed = 7;
  const random = most => { seed = (seed * 48271) % 2147483647; return seed % most; };
  const some = (depth, prefix) => Array.from({ length: 1 + random(7) }, (_, index) => {
    const inner = depth < 3 && random(3) === 0 ? some(depth + 1, `${prefix}${index}`) : undefined;
    return [`${prefix}${index}${'x'.repeat(random(3))}`, random(700) - 100, random(500), random(300), random(200), inner];
  });
  for (let round = 0; round < 300; round += 1) {
    const root = tree(some(0, 's')), all = containers(root);
    check(root, []);
    check(root, all);
    for (const one of all) check(root, [one]);
  }
});

const box = (left, top, width = 160, height = 42) => ({ left, top, width, height });

test('a line leaves below for a step below, at the side for one beside, and goes around for one above', () => {
  assert.deepEqual(route(box(0, 0), box(0, 100)), { points: [[80, 42], [80, 100]], end: 'down' });
  assert.deepEqual(route(box(0, 0), box(200, 100)), { points: [[80, 42], [80, 71], [280, 71], [280, 100]], end: 'down' });
  assert.deepEqual(route(box(0, 0), box(200, 10)), { points: [[160, 21], [180, 21], [180, 31], [200, 31]], end: 'right' });
  assert.deepEqual(route(box(200, 0), box(0, 0)).points, [[200, 21], [180, 21], [180, 21], [160, 21]]);
  assert.equal(route(box(200, 0), box(0, 0)).end, 'left');
  assert.deepEqual(route(box(0, 100), box(20, 0)), { points: [[160, 121], [190, 121], [190, 21], [180, 21]], end: 'left' });
});

test('a line turns where it passes behind the fewest steps', () => {
  const from = box(0, 0), to = box(300, 400), passes = others => route(from, to, [from, to, ...others]).points[1][1];
  assert.equal(passes([]), 221);
  // One in the middle of the way across, one below the first step, one above the second.
  assert.equal(passes([box(150, 200)]), 382.5);
  assert.equal(passes([box(150, 200), box(0, 300)]), 56);
  assert.equal(passes([box(0, 100), box(200, 100)]), 56);
});

const crossed = (points, box) => points.slice(1).some(([x, y], index) => {
  const [fromX, fromY] = points[index];
  return overlap({ left: Math.min(x, fromX), top: Math.min(y, fromY), width: Math.abs(x - fromX), height: Math.abs(y - fromY) }, box);
});
const around = ([x, y], [width, height]) => ({ left: x - width / 2 + 1, top: y - height / 2 + 1, width: width - 2, height: height - 2 });

test('a step that two parts of a line meet counts once', () => {
  // The first way turns behind the wide step, the one around it passes behind it once: no better, so the first stays.
  const from = box(20, 340), to = box(360, 20), wide = box(20, 40, 300), low = box(300, 360, 300, 100);
  assert.deepEqual(route(from, to, [from, to, low, wide]).points, [[180, 361], [270, 361], [270, 41], [360, 41]]);
});

test('a line finds what stands in its way in a drawing of any size', () => {
  const from = box(0, 0), to = box(0, 90000), other = box(0, 45000), wall = box(-300, 200, 1000, 80000);
  const xs = others => route(from, to, [from, to, ...others]).points.map(([x]) => x);
  assert.deepEqual(xs([]), [80, 80]);
  assert.ok(xs([other]).some(x => x < 0 || x > 160), 'a small step far down');
  assert.ok(xs([wall]).some(x => x < -300 || x > 700), 'a container over most of the height');
  assert.deepEqual(xs([box(400, 45000), box(-400, 45000)]), [80, 80], 'steps at its sides');
  // One function for all lines between the same steps gives what one for each line does.
  const steps = [from, to, other, wall, box(900, 100), box(900, 60000)], way = router(steps);
  for (const a of steps) for (const b of steps) if (a !== b) assert.deepEqual(way(a, b), route(a, b, steps));
});

test('a line goes around the steps between its two, and its name keeps clear of them and of its head', () => {
  const name = [50, 18];
  const between = [
    [box(24, 24), box(24, 224), box(24, 124)],                         // one straight below the other
    [box(24, 24), box(424, 24), box(224, 24)],                         // side by side
    [box(424, 24), box(24, 24), box(224, 24)],                         // the same backwards
    [box(24, 24), box(424, 224), box(24, 124), box(424, 124)],         // to the side and down
  ];
  for (const [from, to, ...others] of between) {
    const way = route(from, to, [from, to, ...others]), { points } = way, { places: [label] } = placeNames([{ ...way, name }], [from, to, ...others]);
    for (const other of others) {
      assert.equal(crossed(points, other), false);
      assert.equal(overlap(around(label, name), other), false);
    }
    for (const end of [from, to]) assert.equal(overlap(around(label, name), end), false);
  }
  assert.deepEqual(['down', 'down'], [between[0], between[1]].map(([from, to, ...others]) => route(from, to, others).end));
  // From below, where something stands in the way above.
  assert.equal(route(box(24, 124), box(424, 124), [box(224, 124), box(24, 40, 560, 82)]).end, 'up');
  // In a low gap the name stands beside the line, not on its head.
  const low = [box(24, 24), box(24, 88)];
  assert.deepEqual(placeNames([{ ...route(...low), name }], low), { places: [[104 + 31, 77]], crowded: new Set() });
  assert.deepEqual(placeNames([route(...low)], low), { places: [null], crowded: new Set() });
});

test('two steps side by side get room for the name of the line between them', () => {
  for (const back of [false, true]) {
    const root = tree([['A', 0, 0], ['B', 180, 0], ['C', 360, 0], ['Low', 0, 100]]), [a, b, c] = root.steps;
    const constraint = back ? { from: b, to: a } : { from: a, to: b }, names = new Map([[constraint, [73, 18]]]);
    root.constraints = [constraint, { from: b, to: c }];
    const { boxes } = placeSteps(root, new Set(), new Map(root.steps.map(step => [step, head])), { names });
    assert.deepEqual([a, b, c].map(step => boxes.get(step).left), [0, 160 + 73 + 24, 160 + 73 + 24 + 180]);
    const { places: [label] } = placeNames([{ ...route(boxes.get(constraint.from), boxes.get(constraint.to), [...boxes.values()]), name: [73, 18] }], [...boxes.values()]);
    for (const box of boxes.values()) assert.equal(overlap(around(label, [73, 18]), box), false);
  }
  // A line without a name keeps its head and as much again between steps that touch in the file.
  const near = tree([['A', 0, 0], ['B', 160, 0], ['C', 340, 0]]), [first, second, third] = near.steps;
  near.constraints = [{ from: first, to: second }, { from: second, to: third }];
  const { boxes: apart } = placeSteps(near, new Set(), new Map(near.steps.map(step => [step, head])));
  assert.deepEqual(near.steps.map(step => apart.get(step).left), [0, 174, 354]);
  // A line that leaves below in the file does so as well when its step grows and the other one touches it.
  const grown = tree([['A', 0, 0], ['B', 160, 63], ['C', 330, 63]]), [tall, low, free] = grown.steps;
  grown.constraints = [{ from: tall, to: low }, { from: tall, to: free }];
  const { boxes: at } = placeSteps(grown, new Set(), new Map([[tall, 100], [low, head], [free, head]]));
  assert.deepEqual(grown.steps.map(step => at.get(step).top), [0, 121, 63]);
  assert.equal(route(at.get(tall), at.get(low)).end, 'down');
  // Not where the line leaves below.
  const root = tree([['A', 0, 0], ['B', 180, 100]]), constraint = { from: root.steps[0], to: root.steps[1] };
  root.constraints = [constraint];
  assert.equal(placeSteps(root, new Set(), new Map(), { names: new Map([[constraint, [73, 18]]]) }).boxes.get(root.steps[1]).left, 180);
});

test('of very many lines each name has a place, tried once, and of still more none is tried', () => {
  const boxes = [box(24, 24), box(24, 114)], line = { ...route(...boxes), name: [73, 18] }, sorted = Array.prototype.toSorted;
  let again = 0;
  Array.prototype.toSorted = function (...args) { again += 1; return sorted.apply(this, args); };
  try {
    for (const [count, tries, once] of [[446, 1, undefined], [447, 0, true]]) {
      again = 0;
      const { places, crowded, ...rest } = placeNames(Array.from({ length: count }, () => ({ ...line })), boxes);
      assert.deepEqual([places.every(Boolean), crowded.size > 0, again, rest.once, rest.rough], [true, true, tries, once, undefined]);
    }
    // What counts is the work: many lines with few names are tried again.
    again = 0;
    placeNames(Array.from({ length: 1900 }, (_, index) => ({ ...line, name: index < 100 ? line.name : null })), boxes);
    assert.equal(again, 1);
    const { places, ...rest } = placeNames(Array.from({ length: 1001 }, (_, index) => index ? { ...line } : { ...line, name: null }), boxes);
    assert.deepEqual([places[0], places[1], places.length, rest], [null, [104, 90], 1001, { crowded: new Set(), once: true, rough: true }]);
  } finally { Array.prototype.toSorted = sorted; }
});

test('each name of several lines is seen, and stands by the step its line leads to', () => {
  // Two steps, each of which waits for both of two others: the lines across share a stretch.
  const [a, b, c, d] = [box(24, 24), box(284, 24), box(24, 114), box(284, 114)], boxes = [a, b, c, d], completion = [73, 20], failure = [46, 20];
  const lines = [{ ...route(a, c, boxes) }, { ...route(b, c, boxes), name: failure }, { ...route(a, d, boxes), name: completion }, { ...route(b, d, boxes) }];
  const { places: [, left, right] } = placeNames(lines, boxes);
  assert.equal(overlap(around(left, failure), around(right, completion)), false);
  assert.ok(Math.abs(left[0] - 104) < 60 && Math.abs(right[0] - 364) < 60);
  // Two lines from one step, both past the next ones in a column.
  const column = [24, 114, 204, 294].map(top => box(24, top)), [first, , third, last] = column;
  const { places: names } = placeNames([third, last].map(to => ({ ...route(first, to, column), name: completion })), column);
  assert.equal(overlap(...names.map(place => around(place, completion))), false);
  for (const place of names) for (const step of column) assert.equal(overlap(around(place, completion), step), false);
});

test('where names do not fit between two rows, more height between them makes room', () => {
  // Two rows close together, each step of the lower one waiting for both above.
  const root = tree([['A', 0, 0], ['B', 180, 0], ['C', 0, 70], ['D', 180, 70]]), [a, b, c, d] = root.steps;
  root.constraints = [[a, c, 110], [b, c, 110], [a, d, 110], [b, d, 110]].map(([from, to, width]) => ({ from, to, width }));
  const names = new Map(root.constraints.map(constraint => [constraint, [constraint.width, 20]]));
  const crowded = gap => {
    const { boxes } = placeSteps(root, new Set(), new Map(root.steps.map(step => [step, head])), { margin: 24, names, gaps: new Map([[root, gap]]) });
    assert.equal(boxes.get(c).top - boxes.get(a).top - head, Math.max(28, gap));
    const all = [...boxes.values()], lines = root.constraints.map(constraint =>
      ({ ...route(boxes.get(constraint.from), boxes.get(constraint.to), all), name: names.get(constraint) }));
    const { places, crowded: { size: count } } = placeNames(lines, all), seen = places.map((place, index) => around(place, lines[index].name));
    const pairs = seen.flatMap((one, index) => seen.slice(index + 1).filter(other => overlap(one, other)));
    if (!count) assert.deepEqual([pairs.length, seen.filter(one => all.some(step => overlap(one, step))).length], [0, 0]);
    return count;
  };
  assert.ok(crowded(0) > 0);
  assert.equal(crowded(72), 0);
});

test('names of lines in two containers side by side keep clear of each other, and out of the other frame where they can', () => {
  const boxes = [box(24, 24), box(24, 184), box(204, 24), box(204, 184)], frames = [box(12, 12, 180, 226), box(192, 12, 184, 226)], name = [200, 20];
  const lines = [0, 2].map(first => ({ ...route(boxes[first], boxes[first + 1]), frames: [frames[first / 2]], name }));
  const { places, crowded } = placeNames(lines, boxes, frames), seen = places.map(place => around(place, name));
  assert.equal(crowded.size, 0);
  assert.equal(overlap(...seen), false);
  // Beside its line it takes the side away from the other frame, unless that is its own.
  const low = [box(100, 24), box(100, 88)], beside = own => placeNames([{ ...route(...low), name: [100, 20], frames: own }], low, [frames[1]]).places[0][0];
  assert.deepEqual([beside([]), beside([frames[1]])], [180 - 56, 180 + 56]);
});

test('where all lines between two rows have names, each name stands nearer to the step its line leads to', () => {
  const boxes = [box(24, 24), box(204, 24), box(24, 114), box(204, 114)], frames = [box(12, 12, 365, 200), box(387, 12, 184, 290)];
  const lines = [[0, 2, 46], [1, 2, 73], [0, 3, 100], [1, 3, 46]].map(([from, to, width]) =>
    ({ ...route(boxes[from], boxes[to], boxes), to, frames: [frames[0]], name: [width, 20] }));
  const { places, crowded } = placeNames(lines, boxes, frames);
  assert.equal(crowded.size, 0);
  // Straight lines share nothing with another before the row below; only the two across are told by their place.
  for (const index of [1, 2]) {
    const far = to => Math.hypot(places[index][0] - (boxes[to].left + 80), places[index][1] - boxes[to].top);
    assert.ok(far(lines[index].to) < far(5 - lines[index].to));
  }
});
