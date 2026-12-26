import { choose } from './tree.js';

// A step's event handler in a path, \Package\Load.EventHandlers[OnError]\Mail. No name of a step can hold a bracket.
const handler = /\.EventHandlers\[[^[\]]+\](?=\\|$)/;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// The places in an execution's tree where a package of this file name starts, in the order of the tree: the package that
// was started, and each call of it. A place whose rows name different files is none.
export const packageCalls = (tree, fileName) => tree.nodes.filter(({ packages }) => {
  const [name] = packages;
  return packages.size === 1 && name !== null && same(name, fileName);
});

// The rows that name this file while their paths put them into none of these `calls` of it, so that they cannot be given to a
// step for certain. The diagram leaves event handlers out.
export function unmatched(tree, calls, rows, fileName) {
  const keys = new Set(calls.map(({ key }) => key));
  return new Set(rows.filter(row => row.package_name !== null && same(row.package_name, fileName)
    && !keys.has(tree.owners.get(row)) && !handler.test(row.package_path ?? '')));
}

// The executables recorded at a place for a step of the package that starts at `call`.
const own = (tree, call, place) => place.observations.filter(row => tree.owners.get(row) === call.key);

// What is recorded for each step of a package file in one `call` of the package, as a map by step. `rows` are its
// executables, `unsure` those at its place that may belong to it or not: the `loose` ones, unmatched above, and any that has
// neither a file name nor a clear path. A loop has its `passes` and the `index` of the iteration on view, chosen as in the
// recorded tree (`chosen` holds the user's choices by the key of the loop); the steps inside stand for that iteration.
export function resultsOf(tree, call, root, chosen, loose) {
  const results = new Map(), maybe = row => loose.has(row) || (row.package_name === null && !tree.owners.has(row));
  (function visit(owner, around) {
    for (const step of owner.steps) {
      const place = around && tree.places.get(`${around.key}\\${step.name}`) || null, passes = place?.passes ?? [];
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
  const missing = new Set();
  (function visit(place, owner) {
    for (const child of place.children) {
      if (child.packages.size || handler.test(child.name)) continue;
      if (child.kind === 'iteration') { visit(child, owner); continue; }
      const step = owner?.steps.find(({ name }) => name === child.name) ?? null;
      if (!step && own(tree, call, child).length) missing.add(child.key.replace(/\[\d+\]/g, ''));
      visit(child, step);
    }
  })(call, root);
  return missing.size;
}
