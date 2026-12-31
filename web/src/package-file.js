// Reads one package file (.dtsx) that the user opened: its steps, the constraints between them and where the designer drew
// them. Nothing else in the file is kept, and nothing of it leaves the page.
const dts = 'www.microsoft.com/SqlServer/Dts';
const mostBytes = 20 * 1024 * 1024, mostSteps = 2000, mostLevels = 50, mostConstraints = 50000, mostNames = 1e7, farthest = 1e6;
// For steps without a position in the file, in px, and how many of them stand side by side.
const placedWidth = 220, placedHeight = 43, columnGap = 40, rowGap = 47, mostColumns = 8;

// The file cannot be shown; the message says why.
export class PackageFileError extends Error {}
const refuse = message => { throw new PackageFileError(message); };

const attribute = (node, name) => node.getAttributeNS(dts, name);
const below = (node, name) => [...node.children].filter(child => child.localName === name && child.namespaceURI === dts);
const within = (node, name) => below(node, name).flatMap(list => [...list.children]).filter(child => child.namespaceURI === dts);

export async function readPackageFile(file) {
  if (file.size > mostBytes) refuse('The file is larger than 20 MB.');
  return readPackage(decodeText(await file.arrayBuffer()));
}

// UTF-8 as a rule; UTF-16 is known by its byte order mark.
export function decodeText(buffer) {
  const [first, second] = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  const encoding = first === 0xff && second === 0xfe ? 'utf-16le' : first === 0xfe && second === 0xff ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(buffer); } catch {
    return refuse('The file is not text in UTF-8 or UTF-16.');
  }
}

// A document type can only stand before the first element; within a script or a mail text it is text like any other.
function hasDocumentType(text) {
  const skip = /\s+|<\?[^]*?\?>|<!--[^]*?-->/y;
  let start = 0;
  while (skip.test(text)) start = skip.lastIndex;
  return text.startsWith('<!DOCTYPE', start);
}

function parse(text) {
  if (hasDocumentType(text)) return null;
  const found = new DOMParser().parseFromString(text, 'application/xml');
  return found.getElementsByTagNameNS('*', 'parsererror').length ? null : found;
}

const numbers = text => {
  const values = (text ?? '').split(',').map(Number);
  return values.length === 2 && values.every(value => Number.isFinite(value) && Math.abs(value) < farthest) ? values : null;
};

// Without a prototype, as the key comes from the file.
const outcomes = { __proto__: null, 0: 'success', 1: 'failure', 2: 'completion' };
// What a constraint waits for: an outcome, an expression, both or either.
const rules = { __proto__: null, 1: 'expression', 2: 'outcome', 3: 'both', 4: 'either' };

// A step has the `steps` it holds and the `constraints` between them, both empty for a task; the package itself (`root`)
// looks the same. `at` and `size` are where the designer drew a step within its container, `open` whether a container was
// open there, `off` that the step or something around it is disabled.
export function readPackage(text) {
  if (hasDocumentType(text)) refuse('The file has a document type, which a package never has.');
  const found = parse(text) ?? refuse('The file is not valid XML.');
  const top = found.documentElement;
  if (top.localName === 'EncryptedData') refuse('The whole package is encrypted, so it cannot be read here.');
  if (top.localName !== 'Executable' || top.namespaceURI !== dts) refuse('The file is not an SSIS package.');
  const format = below(top, 'Property').find(item => attribute(item, 'Name') === 'PackageFormatVersion')?.textContent.trim();
  if (format !== '8') {
    refuse(`The package has format ${format || 'unknown'}. Only format 8 (SQL Server 2014 and later) can be shown.`);
  }
  const places = new Map(), root = { parent: null, off: false, steps: [], constraints: [] };
  const waiting = [];   // the constraints with the container that has them, read once all steps are known
  let lost = 0;
  (function read(owner, node, level) {
    if (level > mostLevels) refuse(`The containers are more than ${mostLevels} levels deep.`);
    for (const item of within(node, 'Executables')) {
      const path = attribute(item, 'refId'), type = attribute(item, 'ExecutableType') ?? '';
      if (!path) refuse('A step in the file has no path.');
      if (places.has(path)) refuse(`Two steps in the file have the path ${path}.`);
      if (places.size === mostSteps) refuse(`The package has more than ${mostSteps.toLocaleString('en-US')} steps.`);
      const disabled = attribute(item, 'Disabled') === 'True', container = type.startsWith('STOCK:');
      const step = { path, name: attribute(item, 'ObjectName') || path, type, container, parent: owner, disabled,
        off: disabled || owner.off, at: null, size: null, open: container, after: [], steps: [], constraints: [] };
      places.set(path, step);
      owner.steps.push(step);
      if (container) read(step, item, level + 1);
    }
    for (const item of within(node, 'PrecedenceConstraints')) waiting.push([owner, item]);
  })(root, top, 1);
  if (waiting.length > mostConstraints) refuse(`The package has more than ${mostConstraints.toLocaleString('en-US')} constraints.`);
  let names = 0;   // each step says after which others it runs, so a name is in the page once for each constraint from it
  for (const [owner, item] of waiting) {
    const from = places.get(attribute(item, 'From')), to = places.get(attribute(item, 'To'));
    const rule = rules[attribute(item, 'EvalOp') ?? 2] ?? 'unknown', outcome = outcomes[attribute(item, 'Value') ?? 0] ?? 'unknown';
    if (!from || !to) refuse('A constraint in the file refers to a step that the file does not have.');
    if (from.parent !== owner || to.parent !== owner) { lost += 1; continue; }
    names += from.name.length;
    if (names > mostNames) refuse('The names of the steps are too long for the number of constraints.');
    const constraint = { from, to, rule, outcome, any: attribute(item, 'LogicalAnd') !== 'True' };
    owner.constraints.push(constraint);
    to.after.push(constraint);
  }
  readLayout(top, places);
  let arranged = 0;
  for (const owner of [root, ...places.values()]) {
    // One constraint alone is met or not: any or all makes no difference.
    for (const { after } of owner.steps) if (after.length === 1) after[0].any = false;
    if (owner.steps.length) arranged += order(owner);
  }
  return { root, count: places.size, lost, arranged,
    handlers: top.getElementsByTagNameNS(dts, 'EventHandler').length > 0 };
}

// The designer keeps its drawing as XML text within the file. Without one that can be read, the steps are arranged here.
function readLayout(top, places) {
  const text = below(top, 'DesignTimeProperties')[0]?.textContent, layout = text?.trim() ? parse(text) : null;
  const own = [...layout?.documentElement.children ?? []].find(({ localName }) => localName === 'Package');
  for (const item of own?.getElementsByTagNameNS('*', 'GraphLayout')[0]?.children ?? []) {
    const step = places.get(item.getAttribute('Id'));
    if (!step) continue;
    step.at = numbers(item.getAttribute('TopLeft'));
    step.size = numbers(item.getAttribute('Size'));
    if (step.container) step.open = item.getAttribute('IsExpanded') !== 'False';
  }
}

// Puts the steps of one container in reading order: each after those it waits for, else from top to bottom. Where not every
// step has a position they get one from the constraints, a row for each step of the longest way there, or several rows
// where many wait for as much; says how many.
function order(owner) {
  const { steps, constraints } = owner, placed = steps.every(({ at, size }) => at && size);
  const out = Map.groupBy(constraints, ({ from }) => from);
  const state = new Map(steps.map((step, index) => [step, { waits: step.after.length, row: 0, index }]));
  const before = (a, b) => (placed ? a.at[1] - b.at[1] || a.at[0] - b.at[0] : 0) || state.get(a).index - state.get(b).index;
  // The next one is at the end.
  const ready = steps.filter(({ after }) => !after.length).sort((a, b) => before(b, a)), done = [];
  while (ready.length) {
    const step = ready.pop(), { row } = state.get(step);
    done.push(step);
    for (const { to } of out.get(step) ?? []) {
      const next = state.get(to);
      next.row = Math.max(next.row, row + 1);
      if (next.waits -= 1) continue;
      let low = 0, high = ready.length;
      while (low < high) { const middle = (low + high) >> 1; if (before(ready[middle], to) > 0) low = middle + 1; else high = middle; }
      ready.splice(low, 0, to);
    }
  }
  if (done.length < steps.length) refuse('The constraints in the file form a circle.');
  owner.steps = done;
  if (placed) return 0;
  const rows = Map.groupBy(done, step => state.get(step).row);
  for (let row = 0, line = 0; rows.has(row); line += Math.ceil(rows.get(row).length / mostColumns), row += 1) {
    rows.get(row).forEach((step, index) => {
      step.at = [index % mostColumns * (placedWidth + columnGap), (line + Math.floor(index / mostColumns)) * (placedHeight + rowGap)];
      step.size = [placedWidth, placedHeight];
    });
  }
  return done.length;
}
