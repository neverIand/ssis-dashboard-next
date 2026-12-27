import { choose, ownObservation } from './tree.js';

// A step's event handler in a path, \Package\Load.EventHandlers[OnError]\Mail. No name of a step can hold a bracket.
const handler = /\.EventHandlers\[[^[\]]+\](?=\\|$)/;
const unclear = /[\\[\]]/;   // in a name: it could pass for another part of a path
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// The places in an execution's tree where a package of this file name starts, in the order the tree shows them: the package
// that was started, and each call of it. A place whose rows name different files is none.
export function packageCalls(tree, fileName) {
  const calls = [], pending = [tree.root];   // no recursion, as below
  while (pending.length) {
    const place = pending.pop(), [name] = place.packages;
    if (place.packages.size === 1 && name !== null && same(name, fileName)) calls.push(place);
    for (let index = place.children.length - 1; index >= 0; index -= 1) pending.push(place.children[index]);
  }
  return calls;
}

const isFailure = ({ result }) => result?.code === 1 && result.name !== 'unknown';

// Whether a call failed: what is recorded for the package itself, or without that a failure of any step in it.
export function callFailed(call) {
  const row = ownObservation(call);
  return row?.result ? isFailure(row) : call.failed;
}

// The rows that name this file while their paths put them into none of these `calls` of it, so that they cannot be given to a
// step for certain. The diagram leaves event handlers out.
export function unmatched(tree, calls, rows, fileName) {
  const keys = new Set(calls.map(({ key }) => key));
  return new Set(rows.filter(row => row.package_name !== null && same(row.package_name, fileName)
    && !keys.has(tree.owners.get(row)) && !handler.test(row.package_path ?? '')));
}

// The executables recorded at a place for a step of the package that starts at `call`.
const own = (tree, call, place) => place.observations.filter(row => tree.owners.get(row) === call.key);

// Whether a failure is recorded for the step at `place` of the call or for what it holds, packages called from there
// included. A failed row counts where its paths prove that it belongs to this call or to such a package: the start of its
// package is then the call, or lies beneath the step and so has the longer key.
export function failedIn(tree, call, place) {
  const pending = [place];   // no recursion, as below
  const counts = row => isFailure(row) && (key => key === call.key || key?.length > place.key.length)(tree.owners.get(row));
  while (pending.length) {
    const item = pending.pop();
    if (item.observations.some(counts)) return true;
    for (const child of item.children) if (child.failed) pending.push(child);
  }
  return false;
}

// What is recorded for each step of a package file in one `call` of the package, as a map by step. `rows` are its
// executables, `unsure` those at its place that may belong to it or not: the `loose` ones, unmatched above, and any that has
// neither a file name nor a clear path. A loop has its `passes` and the `index` of the iteration on view, chosen as in the
// recorded tree (`chosen` holds the user's choices by the key of the loop); the steps inside stand for that iteration.
// SSIS gives no two steps of a container one name, and none a name that reads as a path; where a file does, nothing says
// which of them a row belongs to.
export function resultsOf(tree, call, root, chosen, loose) {
  const results = new Map(), maybe = row => loose.has(row) || (row.package_name === null && !tree.owners.has(row));
  (function visit(owner, around) {
    const names = Map.groupBy(owner.steps, ({ name }) => name);
    for (const step of owner.steps) {
      const known = names.get(step.name).length === 1 && !unclear.test(step.name);
      const place = known && around?.places.get(`${around.key}\\${step.name}`) || null;
      const passes = place?.passes ?? [];
      const index = passes.length ? choose(passes, chosen.get(place.key), false) : -1;
      results.set(step, { place, rows: place ? own(tree, call, place) : [], unsure: place?.observations.filter(maybe) ?? [],
        passes, index });
      visit(step, passes[index] ?? place);
    }
  })(root, call);
  return results;
}

// How many steps recorded for this call are not in the file, which is then another version of the package. The iterations
// of a loop count once, and the steps of event handlers not at all: the diagram leaves them out.
export function strangers(tree, call, root) {
  const missing = new Set(), pending = [[call, root]];   // no recursion: a recorded path can have thousands of levels
  while (pending.length) {
    const [place, owner] = pending.pop();
    for (const child of place.children) {
      if (child.packages.size || handler.test(child.name)) continue;
      if (child.kind === 'iteration') { pending.push([child, owner]); continue; }
      const step = owner?.steps.find(({ name }) => name === child.name) ?? null;
      if (!step && own(tree, call, child).length) missing.add(child.key.replace(/\[\d+\]/g, ''));
      pending.push([child, step]);
    }
  }
  return missing.size;
}
