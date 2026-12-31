// Where the steps of a package file stand and how the lines between them run, in px.
const leastWidth = 120;
export const mostWidth = 600;
const inset = 12, belowHead = 14;   // around what an open container holds, and below its head
const mostGap = 40, leastGap = 16;   // between a step and the one above it once that one has grown
const turn = 14, arrow = 7;   // the straight end of a line, and the length of its head
const lane = 10;   // between a step and a line that goes around it, enough for half a name
// The cost of a px² that a name covers, and of a place on a stretch that lines to other steps share, against that of a line
// it touches.
const covering = 1000, ambiguous = 5;
const besideName = 24;   // in all, left and right of a name between two steps, with the head of the line
const besideLine = 2 * arrow;   // the least between two steps side by side with a line between them, half of it its head

// The width of a step that shows nothing of what it holds.
export const stepWidth = ({ size }) => Math.max(leastWidth, Math.min(mostWidth, size[0]));

// Each step keeps the place the file gives it. Where a step needs more room than it had there (an open container, a name
// on several lines), what stood to its right moves right by as much and what stood below it moves down; nothing overlaps.
// `open` holds the open containers and `heights` the height of each step on view, for an open one that of its head.
// `names` holds the size of what a line says, by constraint; two steps side by side get room for it, or for the
// line alone. `gaps` holds the least height between two steps, one below the other, by what holds them, and `widths` the
// width of the steps that need more than the file gives them. The widths do not depend on the heights. Returns the `boxes`
// by step, each with its `axis`, and the size of the whole, with a margin around it.
export function placeSteps(root, open, heights, { margin = 0, names = new Map(), gaps = new Map(), widths = new Map() } = {}) {
  const boxes = new Map();
  function place(owner) {
    const items = owner.steps.map(step => {
      const [fileWidth, fileHeight] = step.size, head = heights.get(step) ?? 0;
      const inner = open.has(step) && step.steps.length ? place(step) : null;
      const width = Math.max(stepWidth(step), widths.get(step) ?? 0, inner ? inner.width + 2 * inset : 0);
      const height = inner ? head + belowHead + inner.height + inset : head;
      const [x, y] = step.at;
      return { step, x, y, right: x + Math.max(fileWidth, 2), bottom: y + Math.max(fileHeight, 1), width, height,
        room: 0, left: 0, top: 0, before: new Set() };
    });
    const byStep = new Map(items.map(item => [item.step, item]));
    for (const constraint of owner.constraints ?? []) {
      const from = byStep.get(constraint.from), to = byStep.get(constraint.to), [near, far] = from.x < to.x ? [from, to] : [to, from];
      const beside = far.x >= near.right && (to.y - from.bottom < turn + arrow || open.has(from.step));
      const room = names.has(constraint) ? names.get(constraint)[0] + besideName : besideLine;
      if (beside) near.room = Math.max(near.room, room - (far.x - near.right)); else to.before.add(from);
    }
    const start = Math.min(...items.map(({ x }) => x)), first = Math.min(...items.map(({ y }) => y));
    // From left to right: how far everything beyond a right edge has moved so far.
    const edges = items.toSorted((a, b) => a.right - b.right);
    let next = 0, moved = 0;
    for (const item of items.toSorted((a, b) => a.x - b.x || a.y - b.y)) {
      while (next < edges.length && edges[next].right <= item.x + 1) {
        const edge = edges[next++];
        moved = Math.max(moved, edge.left + start + edge.width + edge.room - edge.right);
      }
      item.left = item.x - start + moved;
    }
    const above = [];
    for (const item of items.toSorted((a, b) => a.y - b.y || a.x - b.x)) {
      item.top = item.y - first;
      for (const other of above) {
        // A line that leaves below has no room beside its step, should that one grow.
        const near = item.before.has(other) ? besideLine : 0;
        if (item.left >= other.left + other.width + near || other.left >= item.left + item.width + near) continue;
        const gap = item.y - other.bottom, least = gaps.get(owner) ?? 0;
        item.top = Math.max(item.top, other.top + other.height + Math.max(least, gap < 0 ? leastGap : Math.min(gap, mostGap)));
      }
      above.push(item);
    }
    for (const { step, left, top, width, height } of items) {
      // Lines meet a step above or below at the middle it has in the file, however wide it is here: what runs straight there
      // does so here.
      boxes.set(step, { left, top, width, height, axis: Math.min(width, Math.max(leastWidth, step.size[0])) / 2 });
    }
    return { width: Math.max(...items.map(({ left, width }) => left + width)),
      height: Math.max(...items.map(({ top, height }) => top + height)) };
  }
  const size = root.steps.length ? place(root) : { width: 0, height: 0 };
  // So far each stands within its container, which comes before it.
  for (const [step, box] of [...boxes].reverse()) {
    const around = boxes.get(step.parent);
    box.left += around ? around.left + inset : margin;
    box.top += around ? around.top + heights.get(step.parent) + belowHead : margin;
  }
  return { boxes, width: size.width + 2 * margin, height: size.height + 2 * margin };
}

// The way from one box to another: down from the axis of the first, by default its middle, where the second lies below, else
// out at its side; and around what stands between them, where it can. `points` are its corners, `end` the direction of its
// head. The function that comes back finds the way between any two boxes among the same `boxes`.
export function router(boxes) {
  const across = bands(boxes, 'top', 'height'), down = bands(boxes, 'left', 'width');
  return (from, to) => {
    // The boxes that a way passes behind, up to `most` of them.
    function behind(points, most) {
      const found = [];
      for (let index = 1; index < points.length; index += 1) {
        const [x, y] = points[index], [fromX, fromY] = points[index - 1];
        const left = Math.min(fromX, x), last = Math.max(fromX, x), top = Math.min(fromY, y), lowest = Math.max(fromY, y);
        for (const box of left === last ? down(x) : across(y)) {
          if (last > box.left && left < box.left + box.width && lowest > box.top && top < box.top + box.height
            && box !== from && box !== to && !found.includes(box) && found.push(box) === most) return found;
        }
      }
      return found;
    }
    // Of several ways the one that passes behind the fewest boxes, with those boxes.
    function fewest(all, best = null) {
      for (const { points, end } of all) {
        if (best && !best.behind.length) break;
        const found = behind(points, best?.behind.length);
        if (!best || found.length < best.behind.length) best = { points, end, behind: found };
      }
      return best;
    }
    let way = fewest(ways(from, to));
    if (way.behind.length) way = fewest(around(from, to, way.behind), way);
    return { points: way.points, end: way.end };
  };
}
export const route = (from, to, others = []) => router(others)(from, to);
// Finds the boxes at one height, or at one distance from the left, among those of the band there: with many lines most of the
// work is to see what each of them meets, and most boxes stand far from it. No box is in more than `most` bands.
function bands(boxes, start, length, most = 200) {
  const first = Math.min(...boxes.map(box => box[start])), end = Math.max(...boxes.map(box => box[start] + box[length]));
  const size = Math.max(40, (end - first) / most), found = new Map(), band = at => Math.floor((at - first) / size);
  for (const box of boxes) {
    for (let index = band(box[start]); index <= band(box[start] + box[length]); index += 1) {
      if (found.has(index)) found.get(index).push(box); else found.set(index, [box]);
    }
  }
  return at => found.get(band(at)) ?? [];
}
const isBelow = (from, to) => to.top - from.top - from.height >= turn + arrow;
const middle = box => box.left + (box.axis ?? box.width / 2);
const right = box => box.left + box.width, bottom = box => box.top + box.height;
const side = box => box.top + Math.min(21, box.height / 2);

function ways(from, to) {
  const x = middle(from), y = bottom(from), end = middle(to);
  if (isBelow(from, to)) {
    if (Math.abs(x - end) < 3) return [{ points: [[end, y], [end, to.top]], end: 'down' }];
    // It can turn at one of three heights.
    return [(y + to.top) / 2, to.top - turn - arrow / 2, y + turn]
      .map(at => ({ points: [[x, y], [x, at], [end, at], [end, to.top]], end: 'down' }));
  }
  if (to.left >= right(from) || from.left >= right(to)) {
    const forward = to.left >= right(from), [out, into] = forward ? [right(from), to.left] : [from.left, right(to)], at = (out + into) / 2;
    return [{ points: [[out, side(from)], [at, side(from)], [at, side(to)], [into, side(to)]], end: forward ? 'right' : 'left' }];
  }
  // The second lies above, in the same column: around the right of both.
  const at = Math.max(right(from), right(to)) + 10;
  return [{ points: [[right(from), side(from)], [at, side(from)], [at, side(to)], [right(to), side(to)]], end: 'left' }];
}

// The ways past the boxes between: left and right of them to a step below, else above and below them.
function around(from, to, between) {
  const x = middle(from), end = middle(to), all = [from, to, ...between];
  if (isBelow(from, to)) {
    const first = Math.min(bottom(from) + turn, (bottom(from) + Math.min(...between.map(({ top }) => top))) / 2);
    const last = Math.min(to.top - arrow - 4, (Math.max(...between.map(bottom)) + to.top) / 2);
    return [Math.min(...between.map(({ left }) => left)) - lane, Math.max(...between.map(right)) + lane]
      .map(at => ({ points: [[x, bottom(from)], [x, first], [at, first], [at, last], [end, last], [end, to.top]], end: 'down' }));
  }
  const over = Math.min(...all.map(({ top }) => top)) - lane, under = Math.max(...all.map(bottom)) + lane;
  return [{ points: [[x, from.top], [x, over], [end, over], [end, to.top]], end: 'down' },
    { points: [[x, bottom(from)], [x, under], [end, under], [end, bottom(to)]], end: 'up' }];
}

// Where the names of the lines stand, by their centres; each line is a way with the size of its `name`, if it has one, and the
// `frames` it lies in. A name must not cover one of the `boxes`, the head of a line or another name, and should not touch
// another line or a frame that its line is not in: so it goes to the middle of its own line, or nearer to the step at the
// end, or beside the line there; where lines share a stretch, to the end, which says whose condition it is. Failing that,
// where it covers the least; and once more with those names first. Returns the `places` and the lines whose names still
// cover something, `crowded`. The work grows with the names times the lines and steps: much of it gets one try (`once`),
// and more than that none (`rough`), each name then standing on its line without regard to the rest.
const mostRetried = 2e5, mostTried = 1e6;
export function placeNames(lines, boxes, frames = []) {
  const work = lines.filter(({ name }) => name).length * (lines.length + boxes.length);
  if (work > mostTried) {
    const places = lines.map(line => line.name ? placesOf(line)[0] : null);
    return { places: places.map(place => place && [place.x, place.y]), crowded: new Set(), once: true, rough: true };
  }
  const tried = tryNames(lines, boxes, frames, lines);
  if (work > mostRetried) return { ...tried, once: true };
  if (!tried.crowded.size) return tried;
  const again = tryNames(lines, boxes, frames, lines.toSorted((a, b) => tried.crowded.has(b) - tried.crowded.has(a)));
  return again.crowded.size < tried.crowded.size ? again : tried;
}
function tryNames(lines, boxes, frames, order) {
  const found = new Map(), crowded = new Set();
  const solid = [...boxes, ...lines.map(headOf)], parts = lines.flatMap(line => line.points.slice(1).map((point, index) => {
    const [x, y] = line.points[index];
    return { line, left: Math.min(x, point[0]), top: Math.min(y, point[1]), width: Math.abs(x - point[0]), height: Math.abs(y - point[1]) };
  }));
  for (const line of order) if (line.name) {
    const [width, height] = line.name, places = placesOf(line);
    const xs = places.map(({ x }) => x), ys = places.map(({ y }) => y);
    const left = Math.min(...xs) - width, top = Math.min(...ys) - height;
    const reach = { left, top, width: Math.max(...xs) + width - left, height: Math.max(...ys) + height - top };
    const things = solid.filter(box => meet(box, reach)), others = parts.filter(part => part.line !== line && meet(part, reach));
    const outside = frames.filter(frame => !line.frames?.includes(frame));
    let best = null, least = Infinity;
    for (const { x, y, on, last } of places) {
      const place = { left: x - width / 2, top: y - height / 2, width, height };
      // A name may touch the border of a step.
      let cost = place.left < 0 || place.top < 0 ? 1e9 : 0;
      for (const thing of things) {
        const across = Math.min(right(place), right(thing)) - Math.max(place.left, thing.left) - 1;
        const down = Math.min(bottom(place), bottom(thing)) - Math.max(place.top, thing.top) - 1;
        if (across > 0 && down > 0) cost += covering * across * down;
      }
      if (cost >= least) continue;
      for (const part of others) if (meet(part, place)) cost += 1;
      for (const part of outside) if (meet(part, place)) cost += 1;
      if (!last && others.some(part => meet(part, { left: on[0] - 1, top: on[1] - 1, width: 2, height: 2 }))) cost += ambiguous;
      if (cost < least) [best, least] = [place, cost];
      if (!cost) break;
    }
    solid.push(best);
    if (least >= covering) crowded.add(line);
    found.set(line, [middle(best), best.top + height / 2]);
  }
  return { places: lines.map(line => found.get(line) ?? null), crowded };
}
// A line has no width, or no height.
const meet = (a, b) => a.left < right(b) && right(a) > b.left && a.top < bottom(b) && bottom(a) > b.top;

// The places for a name on its line and beside it, the best first: in the middle of the stretch between its ends.
function placesOf({ points, name: [width, height] }) {
  const parts = points.slice(1).map(([toX, toY], index) => {
    const [fromX, fromY] = points[index], last = index === points.length - 2;
    // Beside the end of a line, on the side it comes from.
    const by = last && index && Math.sign(points[index - 1][fromX === toX ? 0 : 1] - (fromX === toX ? toX : toY)) || 1;
    return { at: part => [fromX + (toX - fromX) * part, fromY + (toY - fromY) * part], by, last, upright: fromX === toX,
      length: Math.abs(toX - fromX) + Math.abs(toY - fromY), inner: index > 0 && !last };
  }).sort((a, b) => b.inner - a.inner || b.length - a.length);
  // `by` is 0 on the line, else the side of it; `on` the point of the line that the place belongs to.
  const place = ({ at, upright, last }, part, by) => {
    const on = at(part), [x, y] = on;
    return { x: upright ? x + by * (width / 2 + 6) : x, y: upright ? y : y + by * (height / 2 + 6), on, last };
  };
  const besides = part => parts.toReversed().flatMap(item => [item.by, -item.by].map(by => place(item, part, by)));
  return [...[0.5, 0.75, 0.25].flatMap(part => parts.map(item => place(item, part, 0))), ...[0.5, 0.75, 0.25].flatMap(besides)];
}
function headOf({ points, end }) {
  const [x, y] = points.at(-1), length = arrow + 3;
  return { left: x - ({ right: length, left: 0 }[end] ?? 5), top: y - ({ down: length, up: 0 }[end] ?? 5),
    width: end === 'left' || end === 'right' ? length : 10, height: end === 'up' || end === 'down' ? length : 10 };
}
