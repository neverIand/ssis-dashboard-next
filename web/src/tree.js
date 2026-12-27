import { timestampTicks } from './selection.js';

// The execution tree, from recorded executables. A node is a place in a path: it holds the observations recorded at
// exactly that path, any number of them, and never takes a time or a result from what lies beneath it.

// SSIS object names cannot hold \ [ or ], so a path splits without doubt: \Package\Loop[2]\Task. Names stay exact,
// letter case and spaces included. A path that does not have this form is not guessed at; only a number marks an
// iteration, any other marker stays part of the name.
export function pathSegments(path) {
  if (typeof path !== 'string' || !path.startsWith('\\')) return null;
  const segments = [];
  for (const text of path.slice(1).split('\\')) {
    const match = /^([^[\]]+)(?:\[(?:(\d+)|[^[\]]+)\])?$/.exec(text);
    if (!match) return null;
    segments.push({ name: match[2] === undefined ? text : match[1], iteration: match[2] ?? null });
  }
  return segments;
}

// Where in its execution path a row's package starts. The package path names the same steps from \Package down
// (\Package\Loop\Task), so the paths must agree on every step below the start, and on an iteration where both name one;
// otherwise the row places no package.
function packageStart(row, segments) {
  const own = pathSegments(row.package_path), start = own === null ? -1 : segments.length - own.length;
  return start >= 0 && own[0].name === 'Package' && own.every(({ name, iteration }, index) =>
    (index === 0 || name === segments[start + index].name)
    && (iteration === null || iteration === segments[start + index].iteration)) ? start : -1;
}

const order = (a, b) => a < b ? -1 : Number(a > b);
const canonical = /^(?:0|[1-9]\d{0,14})$/;
// Children in the order they started, as far as recorded; without a start they keep the order they were read in.
const byStart = (a, b) => a.start === null || b.start === null
  ? Number(a.start === null) - Number(b.start === null) : order(a.start, b.start);
function byIteration(a, b) {
  const known = [canonical.test(a.name), canonical.test(b.name)];
  return known[0] && known[1] ? Number(a.name) - Number(b.name)
    : known[0] !== known[1] ? Number(known[1]) - Number(known[0]) : order(a.name, b.name);
}

const node = (key, kind, name, top = false) => ({ key, kind, name, top, places: new Map(), children: [], observations: [], starts: [],
  packages: new Set(), heads: new Set(), named: false, within: false, uncertain: false,
  start: null, end: null, timed: true, span: null, failed: false, passes: [], failedPasses: [],
  iterations: 0, failedIterations: 0, calls: 0, inside: 0, unconfirmed: 0 });

// What is recorded at a place: its executables, or the package starts observed there while no executable is recorded.
export const recorded = ({ observations, starts }) => observations.length ? observations : starts;

// Rows in the order read (statistics ID). `packages` holds the file names of the package that starts at a node, `heads`
// the rows recorded for that package itself. Where another row places the node within a package that starts above it
// (`within`), the start is `uncertain` and `packages` is empty; so is a start at a numbered step, as the package would then
// be one of several at that step. `owners` gives for each row the key of the place where its paths say its package starts.
// `start`// places a node among its siblings: the earliest start recorded at it or beneath it. `failed` says that a failure is
// recorded there, `calls` how many packages start beneath it, `inside` how many of them are not called by the node itself,
// and `unconfirmed` how many recorded package starts, there or beneath, have no confirmed end. `passes` are the iterations
// of a loop, `failedPasses` those with a failure. The `span` of an iteration is the time in seconds from the earliest start
// to the latest end recorded in it, or null where one is missing. None of them is shown as the node's own.
// `starts` are rows of the package calls: they have a recording state and never a result, whatever else they hold, and
// `isStart` tells them from executables. `places` finds a node by its key.
export function buildTree(rows, starts = []) {
  const root = node('', 'root', ''), nodes = [], places = new Map(), unplaced = [], owners = new Map();
  // A step's key is its path; an iteration adds [n], a form no name can end in.
  function place(parent, kind, name) {
    const key = kind === 'iteration' ? `${parent.key}[${name}]` : `${parent.key}\\${name}`;
    let child = parent.places.get(key);
    if (!child) {
      child = node(key, kind, name, parent === root);
      parent.places.set(key, child);
      parent.children.push(child);
      nodes.push(child);
      places.set(key, child);
    }
    return child;
  }
  const calls = new Set(starts), isStart = row => calls.has(row);
  for (const row of [...rows, ...starts]) {
    const segments = pathSegments(row.execution_path);
    if (!segments) { unplaced.push(row); continue; }
    const found = packageStart(row, segments), start = segments[found]?.iteration === null ? found : -1;
    let current = root;
    segments.forEach(({ name, iteration }, index) => {
      current = place(current, 'step', name);
      if (index === start) {
        owners.set(row, current.key);
        // Package starts name the file only where no executable does.
        if (!isStart(row)) current.named = true;
        if (!isStart(row) || !current.named) current.packages.add(row.package_name);
      } else if (found >= 0 && index > found) current.within = true;
      if (iteration === null) return;
      current = place(current, 'iteration', iteration);
      if (index === found) current.uncertain = true;
    });
    (isStart(row) ? current.starts : current.observations).push(row);
    if (start === segments.length - 1) current.heads.add(row);
  }
  // A child is always made after its parent, so going backwards finishes every child first, at any depth.
  for (const current of [...nodes.toReversed(), root]) {
    if (current.within && current.packages.size) { current.uncertain = true; current.packages.clear(); }
    // Their page comes by state; the order they were observed in says more.
    current.starts.sort((a, b) => order(BigInt(a.observation_id), BigInt(b.observation_id)));
    for (const row of recorded(current)) {
      if (row.started_at !== null && (current.start === null || row.started_at < current.start)) current.start = row.started_at;
      // An end before its start has no duration either.
      if (row.started_at === null || row.ended_at === null || row.duration_seconds === null) current.timed = false;
      else if (current.end === null || row.ended_at > current.end) current.end = row.ended_at;
      if (!isStart(row) && row.result?.code === 1 && row.result.name !== 'unknown') current.failed = true;
      if (isStart(row) && row.state === 'incomplete') current.unconfirmed += 1;
    }
    const steps = current.children.filter(child => child.kind === 'step').sort(byStart);
    const iterations = current.children.filter(child => child.kind === 'iteration').sort(byIteration);
    current.children = [...steps, ...iterations];
    current.passes = iterations;
    current.failedPasses = iterations.filter(child => child.failed);
    current.iterations = iterations.length;
    current.failedIterations = current.failedPasses.length;
    for (const child of current.children) {
      if (child.start !== null && (current.start === null || child.start < current.start)) current.start = child.start;
      current.unconfirmed += child.unconfirmed;
      current.calls += child.calls + Number(child.packages.size > 0);
      if (!child.packages.size) current.inside += child.calls;
      if (child.failed) current.failed = true;
      if (!child.timed) current.timed = false;
      if (child.end !== null && (current.end === null || child.end > current.end)) current.end = child.end;
    }
    if (current.kind === 'iteration' && current.timed && current.end !== null) {
      current.span = Math.max(0, Number(timestampTicks(current.end) - timestampTicks(current.start)) / 1e7);
    }
  }
  return { root, unplaced, owners, isStart, nodes, places,
    failedIterations: nodes.some(child => child.kind === 'iteration' && child.failed) };
}

// The one observation a node may show as its own, or null. The head of a box shows only a row that its paths prove to be the
// package's own, and none unless the rows agree on one file: its header would give one package's result to another.
export function ownObservation(current) {
  const { kind, top, packages, heads } = current, [row, ...others] = recorded(current);
  if (kind === 'iteration' || !row || others.length) return null;
  if (!top && !packages.size) return row;
  return packages.size === 1 && row.package_name !== null && packages.has(row.package_name) && heads.has(row) ? row : null;
}

// Loops and their iterations start closed, and once all is collapsed so does everything but the packages at the top.
const startsOpen = (current, collapsed) => current.kind === 'step' && current.iterations === 0 && (current.top || !collapsed);

// What the user opened or closed holds for a step in every iteration of the loops around it, so that it does not change with
// the iteration on view; an iteration has a state of its own.
export const stateKey = key => key.replace(/\[\d+\](?=\\)/g, '');

// The key of a row that shows one of several observations of its place.
export const leafKey = (tree, observation) => tree.isStart(observation)
  ? `!${observation.observation_id}` : `#${observation.statistics_id}`;

// With this many iterations on offer a loop shows one of them at a time; fewer are listed.
export const leastDial = 3;
// Which one: the choice of the user (a key, or null for the newest, whichever that is), else the first with a failure, else
// the last. Where only the failed ones are on offer there is no newest to follow.
export function choose(passes, choice, failedOnly) {
  const index = choice ? passes.findIndex(({ key }) => key === choice) : -1;
  if (index >= 0) return index;
  const failure = choice === null && !failedOnly ? -1 : passes.findIndex(({ failed }) => failed);
  return failure < 0 ? passes.length - 1 : failure;
}

// The diagram on view: a box for each package (and for the unplaced observations), its rows top to bottom, its first row
// the package itself. A package called from a row is a box of its own in `boxes`, joined to that row and on view whenever
// the row is: a row opens and closes only the rows beneath it in its own box, `steps` of them steps. `open` holds the user's
// own choices by `stateKey` and wins over the initial state; `failedOnly` leaves out the iterations without a failure. Observations
// that a node cannot show as its own are rows beneath it. An open loop with many iterations has a `dial`, the iterations on
// offer and the `index` of the one on view (`chosen` holds the choices by the key of the loop): what that one holds stands
// directly beneath the loop, after the loop's own rows, and names it as its `iteration`.
export function diagram(tree, { open = new Map(), chosen = new Map(), failedOnly = false, collapsed = false } = {}) {
  const branch = current => ({ key: current.key, node: current, observation: ownObservation(current) });
  const leaf = (current, observation) => ({ key: leafKey(tree, observation), node: current, observation, leaf: true });
  const beneath = ({ leaf: last, unplaced, node: current }) => last ? [] : unplaced ? unplaced.map(item => leaf(null, item))
    : [...(ownObservation(current) ? [] : recorded(current).map(item => leaf(current, item))),
      ...current.children.filter(child => child.kind !== 'iteration').map(branch)];
  const box = (head, from) => ({ key: head.key, from, rows: [], boxes: [],
    pending: [Object.assign(head, { level: 1, parent: from, position: 1, size: 1 })] });
  const roots = [...tree.root.children.map(branch), ...(tree.unplaced.length
    ? [{ key: '?', node: null, observation: null, unplaced: tree.unplaced }] : [])].map(head => box(head, null));
  const boxes = [...roots];
  for (const current of boxes) {
    while (current.pending.length) {
      const row = current.pending.pop(), children = beneath(row), place = row.leaf ? null : row.node;
      const inBox = child => child.leaf || !child.node.packages.size;
      const passes = !place ? [] : failedOnly ? place.failedPasses : place.passes;
      row.steps = children.filter(child => inBox(child) && !child.leaf).length;
      row.expandable = passes.length > 0 || children.some(inBox);
      row.expanded = row.expandable && (open.get(stateKey(row.key)) ?? (row.node !== null && startsOpen(row.node, collapsed)));
      // Closed by the user or by collapsing all, not from the start.
      row.collapsed = row.expandable && !row.expanded && row.node !== null
        && (startsOpen(row.node, false) || failedOnly && row.node.failed);
      if (passes.length < leastDial) children.push(...passes.map(branch));
      else if (row.expanded) {
        const index = choose(passes, chosen.get(row.key), failedOnly), iteration = passes[index];
        row.dial = { passes, index };
        children.push(...beneath(branch(iteration)).map(child => Object.assign(child, { iteration })));
      }
      const own = children.filter(inBox);
      current.rows.push(row);
      if (row.expanded) {
        own.forEach((child, index) => {
          Object.assign(child, { level: row.level + 1, parent: row.key, position: index + 1, size: own.length });
        });
        current.pending.push(...own.reverse());
      }
      for (const child of children) if (!child.leaf && child.node.packages.size) {
        const called = box(child, row.key);
        current.boxes.push(called);
        boxes.push(called);
      }
    }
    delete current.pending;
  }
  return roots;
}
