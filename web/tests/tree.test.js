import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTree, diagram, pathSegments } from '../src/tree.js';
import { executable } from './executable-fixture.js';
import { child } from './child-fixture.js';

const time = second => `2026-10-17T16:00:${String(second).padStart(2, '0')}.0000000Z`;
let next = 1;
const row = (path, changes = {}) => executable(String(next++), { execution_path: path, started_at: null, ...changes });
const failed = { code: 1, name: 'failure' };
// Every row on view, box by box.
const visibleRows = (tree, options) => {
  const list = [], add = boxes => { for (const box of boxes) { list.push(...box.rows); add(box.boxes); } };
  add(diagram(tree, options));
  return list;
};
const names = (rows, options) => visibleRows(buildTree(rows), options).map(item => `${item.level} ${item.unplaced ? '?'
  : item.leaf ? `#${item.observation.statistics_id}` : item.node.kind === 'iteration' ? `[${item.node.name}]` : item.node.name}`);

test('a path splits on its separators and iteration markers only; any other form is not guessed at', () => {
  assert.deepEqual(pathSegments('\\Package\\Loop[2]\\ Task '), [{ name: 'Package', iteration: null },
    { name: 'Loop', iteration: '2' }, { name: ' Task ', iteration: null }]);
  assert.deepEqual(pathSegments('\\A[01]'), [{ name: 'A', iteration: '01' }]);
  // SSIS event handlers use a named marker; it is part of the name, not an iteration.
  assert.deepEqual(pathSegments('\\A.Handlers[OnError]\\T')[0], { name: 'A.Handlers[OnError]', iteration: null });
  for (const path of [null, '', 'Package', '\\', '\\A\\', '\\\\A', '\\A[]', '\\A[1', '\\A]1[', '\\A[1]b', '\\[1]', '\\A[1][2]', '/A']) {
    assert.equal(pathSegments(path), null, String(path));
  }
});

test('names that differ in letter case, spaces or iteration token stay separate places', () => {
  const tree = buildTree([row('\\P\\Task'), row('\\P\\task'), row('\\P\\Task '), row('\\P\\L[1]\\T'), row('\\P\\L[01]\\T'), row('\\Q')]);
  assert.deepEqual(tree.root.children.map(child => child.name), ['P', 'Q']);
  assert.deepEqual(tree.root.children[0].children.map(child => child.name), ['Task', 'task', 'Task ', 'L']);
  assert.deepEqual(tree.root.children[0].children[3].children.map(child => child.name), ['1', '01'], 'canonical numbers first');
});

test('an ancestor without its own row takes no observation from its descendants, and a later row fills it', () => {
  const child = row('\\P\\Box\\Task', { started_at: time(5), ended_at: time(6), result: failed });
  let box = buildTree([child]).root.children[0].children[0];
  assert.deepEqual([box.name, box.observations, box.start, box.failed], ['Box', [], time(5), true]);
  const own = row('\\P\\Box', { started_at: time(4), result: { code: 0, name: 'success' } });
  box = buildTree([child, own]).root.children[0].children[0];
  assert.deepEqual([box.observations, box.children.length], [[own], 1]);
});

test('siblings follow the earliest start beneath them, without one the reading order; iterations follow their number', () => {
  const rows = [row('\\P\\None'), row('\\P\\Late', { started_at: time(9) }), row('\\P\\Box\\T', { started_at: time(3) }),
    row('\\P\\Box\\U', { started_at: time(1) }), row('\\P\\Other'),
    ...['10', '2', '010', '1'].map(n => row(`\\P\\L[${n}]\\T`, { started_at: time(20) }))];
  const [root] = buildTree(rows).root.children;
  assert.deepEqual(root.children.map(child => child.name), ['Box', 'Late', 'L', 'None', 'Other']);
  assert.deepEqual(root.children[0].children.map(child => child.name), ['U', 'T']);
  assert.deepEqual(root.children[2].children.map(child => child.name), ['1', '2', '10', '010']);
});

test('an iteration counts once however many rows or failures it holds; nested loops count their own', () => {
  const [root] = buildTree([row('\\P\\L[1]\\A', { result: failed }), row('\\P\\L[1]\\B', { result: failed }), row('\\P\\L[2]\\A'),
    row('\\P\\L[3]\\M[1]\\A', { result: failed }), row('\\P\\L[3]\\M[2]\\A'),
    row('\\P\\L[4]\\A', { result: { code: 3, name: 'cancelled' } }), row('\\P\\L[4]\\A', { result: { code: 9, name: 'unknown' } })]).root.children;
  const loop = root.children[0], inner = loop.children[2].children[0];
  assert.deepEqual([loop.iterations, loop.failedIterations], [4, 2]);
  assert.deepEqual([inner.iterations, inner.failedIterations], [2, 1]);
  assert.equal(root.iterations, 0);
});

test('loops and iterations start collapsed; the choice of the user wins, by exact place', () => {
  const rows = [row('\\P\\A'), row('\\P\\L[1]\\T'), row('\\P\\L[2]\\T', { result: failed }), row('\\P\\L')];
  assert.deepEqual(names(rows), ['1 P', '2 A', '2 L']);
  assert.deepEqual(names(rows, { open: new Map([['\\P\\L', true], ['\\P\\L[2]', true]]) }),
    ['1 P', '2 A', '2 L', '3 [1]', '3 [2]', '4 T']);
  assert.deepEqual(names(rows, { open: new Map([['\\P', false]]) }), ['1 P']);
  assert.deepEqual(names(rows, { failedOnly: true, open: new Map([['\\P\\L', true], ['\\P\\L[2]', true]]) }), ['1 P', '2 A', '2 L', '3 [2]', '4 T']);
  assert.deepEqual(names(rows, { failedOnly: true }), ['1 P', '2 A', '2 L'], 'it opens nothing by itself');
});

test('several rows of one path stay separate beneath it; rows without a usable path are listed apart', () => {
  const rows = [row('\\P\\T'), row('\\P\\T'), row(null), row('broken')], ids = rows.map(item => item.statistics_id);
  assert.deepEqual(names(rows, { open: new Map([['?', true]]) }),
    ['1 P', '2 T', `3 #${ids[0]}`, `3 #${ids[1]}`, '1 ?', `2 #${ids[2]}`, `2 #${ids[3]}`]);
  assert.deepEqual(names(rows), ['1 P', '2 T', `3 #${ids[0]}`, `3 #${ids[1]}`, '1 ?']);
  const place = visibleRows(buildTree(rows))[1];
  assert.equal(place.observation, null, 'no single row speaks for the path');
});

test('an observation recorded at an iteration is a row beneath it, never the iteration itself', () => {
  const own = row('\\P\\L[1]', { started_at: time(1), result: failed });
  const [root] = buildTree([own]).root.children;
  assert.deepEqual([root.children[0].iterations, root.children[0].failedIterations], [1, 1]);
  const rows = visibleRows(buildTree([own]), { failedOnly: true, open: new Map([['\\P\\L', true], ['\\P\\L[1]', true]]) });
  assert.deepEqual(rows.map(item => [item.key, item.observation]),
    [['\\P', null], ['\\P\\L', null], ['\\P\\L[1]', null], [`#${own.statistics_id}`, own]]);
});

test('each row names its level, position among its siblings and parent; only rows with children can open', () => {
  const rows = visibleRows(buildTree([row('\\P\\A', { started_at: time(1) }), row('\\P\\B', { started_at: time(2) })]));
  assert.deepEqual(rows.map(item => [item.level, item.position, item.size, item.parent, item.expandable, item.expanded]),
    [[1, 1, 1, null, true, true], [2, 1, 2, '\\P', false, false], [2, 2, 2, '\\P', false, false]]);
});

const step = (path, packagePath, name, changes) => row(path, { package_path: packagePath, package_name: `${name}.dtsx`, ...changes });
const shape = boxes => boxes.map(box => ({ [box.key]: box.rows.map(item => item.key), from: box.from, calls: shape(box.boxes) }));

test('each package is a box joined to the row that calls it, known from its steps before its own row is recorded', () => {
  const rows = [step('\\Main\\Run\\Child\\Work', '\\Package\\Work', 'Child'), step('\\Main\\Run', '\\Package\\Run', 'Main')];
  const boxes = [{ '\\Main': ['\\Main', '\\Main\\Run'], from: null, calls: [
    { '\\Main\\Run\\Child': ['\\Main\\Run\\Child', '\\Main\\Run\\Child\\Work'], from: '\\Main\\Run', calls: [] }] }];
  assert.deepEqual(shape(diagram(buildTree(rows))), boxes);
  assert.deepEqual(shape(diagram(buildTree([...rows, step('\\Main\\Run\\Child', '\\Package', 'Child')]))), boxes);
  const [child] = diagram(buildTree(rows))[0].boxes;
  assert.deepEqual([[...child.rows[0].node.packages], child.rows[0].observation, child.rows.map(item => item.level)], [['Child.dtsx'], null, [1, 2]]);
});

test('what a node calls itself, with all that is called from there, does not count as inside it', () => {
  const nested = [step('\\Main\\Box\\Run\\Child', '\\Package', 'Child'), step('\\Main\\Box\\Run\\Child\\Call\\Grand', '\\Package', 'Grand')];
  const box = buildTree(nested).root.children[0].children[0], [run] = box.children;
  assert.deepEqual([box, run].map(({ name, calls, inside }) => [name, calls, inside]), [['Box', 2, 2], ['Run', 2, 0]]);
});

test('a call inside a loop iteration appears with the iteration; a step on view always shows the package it calls', () => {
  const rows = ['1', '2'].map(n => step(`\\Main\\L[${n}]\\Run\\Child`, '\\Package', 'Child'));
  rows.push(step('\\Main\\L[1]\\Run', '\\Package\\L\\Run', 'Main'));
  const tree = buildTree(rows), loop = tree.root.children[0].children[0];
  assert.deepEqual([loop.name, loop.calls, loop.inside], ['L', 2, 2]);
  assert.equal(diagram(tree)[0].boxes.length, 0);
  const open = new Map([['\\Main\\L', true], ['\\Main\\L[2]', true]]);
  assert.deepEqual(diagram(tree, { open })[0].boxes.map(box => box.key), ['\\Main\\L[2]\\Run\\Child']);
  open.set('\\Main\\L[2]\\Run', false);
  assert.equal(diagram(tree, { open })[0].boxes.length, 1);
  open.set('\\Main\\L', false);
  assert.equal(diagram(tree, { open })[0].boxes.length, 0);
});

test('rows that disagree about a package start make no box, so no result passes from one package to another', () => {
  const alias = step('\\Main\\Run\\Alias', '\\Package\\Run\\Alias', 'Main', { result: { code: 0, name: 'success' } });
  const work = step('\\Main\\Run\\Alias\\Work', '\\Package\\Work', 'Child');
  for (const rows of [[alias, work], [work, alias]]) {
    const [box] = diagram(buildTree(rows));
    assert.deepEqual([box.boxes.length, box.rows.length, [...box.rows[0].node.packages]], [0, 4, ['Main.dtsx']]);
    assert.deepEqual(box.rows.map(item => item.node.uncertain), [false, false, true, false]);
  }
});

test('a package shows only a row recorded for it; any other row at its place stands beneath a header without a result', () => {
  const work = step('\\Main\\Run\\Alias\\Work', '\\Package\\Work', 'Child');
  for (const path of [null, '\\Package\\Else', '\\Package\\Run[1]\\Alias']) {
    const alias = step('\\Main\\Run\\Alias', path, 'Main', { result: failed });
    const [box] = diagram(buildTree([alias, work]))[0].boxes;
    assert.deepEqual([box.rows[0].observation, box.rows.map(item => item.key)],
      [null, ['\\Main\\Run\\Alias', `#${alias.statistics_id}`, '\\Main\\Run\\Alias\\Work']], String(path));
  }
  // Neither does a row of the same file whose paths do not prove it.
  const same = step('\\Main\\Run\\Alias', null, 'Child', { result: failed });
  assert.equal(diagram(buildTree([same, work]))[0].boxes[0].rows[0].observation, null);
  // The start is agreed on and the file is not: neither row speaks for the box.
  const [box] = diagram(buildTree([step('\\Main\\Run\\Alias', '\\Package', 'A', { result: failed }),
    step('\\Main\\Run\\Alias\\Work', '\\Package\\Work', 'B')]))[0].boxes;
  assert.deepEqual([box.rows[0].observation, [...box.rows[0].node.packages], box.rows.length], [null, ['A.dtsx', 'B.dtsx'], 3]);
});

test('a row at the top of a tree follows the same rule as one at a called package', () => {
  const child = step('\\Main\\Run\\Child', '\\Package', 'Child');
  const head = rows => diagram(buildTree(rows))[0].rows.slice(0, 2).map(item => item.observation);
  for (const path of [null, '', '\\Package\\Else']) {
    const main = step('\\Main', path, 'Other', { result: failed });
    assert.deepEqual(head([main, child]), [null, main], String(path));
  }
  const main = step('\\Main', '\\Package', 'Main'), nameless = row('\\Main', { package_path: '\\Package', package_name: null });
  assert.equal(head([main, child])[0], main);
  assert.deepEqual(head([nameless, child]), [null, nameless], 'no file is recorded');
});

test('a package start at a numbered step makes no box and gives no result to the box of the step', () => {
  const main = step('\\Main', '\\Package', 'Main'), first = step('\\Main\\Run\\C', '\\Package', 'Child', { result: failed });
  const second = step('\\Main\\Run\\C[2]', '\\Package[2]', 'Child'), work = step('\\Main\\Run\\C[2]\\Work', '\\Package\\Work', 'Child');
  const alone = buildTree([main, second, work]), place = alone.root.children[0].children[0].children[0];
  assert.deepEqual([diagram(alone)[0].boxes.length, place.uncertain, place.children[0].uncertain], [0, false, true]);
  for (const rows of [[main, first, second, work], [work, second, first, main]]) {
    const tree = buildTree(rows), open = new Map(['\\Main\\Run\\C', '\\Main\\Run\\C[2]'].map(key => [key, true]));
    const [box] = diagram(tree, { open })[0].boxes;
    assert.equal(box.rows[0].observation, first);
    assert.deepEqual(box.rows.map(item => item.key), ['\\Main\\Run\\C', '\\Main\\Run\\C[2]', `#${second.statistics_id}`, '\\Main\\Run\\C[2]\\Work']);
    assert.deepEqual([main, first, second, work].map(item => tree.owners.get(item)), ['\\Main', '\\Main\\Run\\C', undefined, undefined]);
  }
});

test('a row within a package that starts at a numbered step still denies the starts of others below it', () => {
  const rows = [step('\\Main', '\\Package', 'Main'), step('\\Main\\Run\\C[2]\\D\\Work', '\\Package[2]\\D\\Work', 'Outer'),
    step('\\Main\\Run\\C[2]\\D', '\\Package', 'Child', { result: failed })];
  for (const order of [rows, rows.toReversed()]) {
    const tree = buildTree(order), open = { get: () => true }, [box] = diagram(tree, { open });
    assert.equal(box.boxes.length, 0);
    const [place] = box.rows.filter(item => item.key === '\\Main\\Run\\C[2]\\D');
    assert.deepEqual([place.node.uncertain, place.node.packages.size, place.observation], [true, 0, rows[2]]);
  }
});

test('an iteration named by both paths must be the same one', () => {
  const place = path => diagram(buildTree([step('\\Main\\Run\\Child\\L[2]\\Work', path, 'Child')]))[0].boxes.length;
  assert.deepEqual(['\\Package\\L\\Work', '\\Package\\L[2]\\Work', '\\Package\\L[1]\\Work'].map(place), [1, 1, 0]);
});

test('a package start speaks for its place until an executable is recorded there; an unconfirmed end is counted', () => {
  const start = child('9', { execution_path: '\\Main\\L[1]\\Run\\Child', started_at: time(3) });
  let [box] = diagram(buildTree([], [start]), { open: new Map([['\\Main\\L', true], ['\\Main\\L[1]', true]]) });
  assert.deepEqual([box.boxes[0].rows[0].observation, box.rows[0].observation, box.rows[0].node.unconfirmed], [start, null, 1]);
  const own = step('\\Main\\L[1]\\Run\\Child', '\\Package', 'Child');
  [box] = diagram(buildTree([own], [start]), { open: new Map([['\\Main\\L', true], ['\\Main\\L[1]', true]]) });
  assert.deepEqual([box.boxes[0].rows[0].observation, box.rows[0].node.unconfirmed], [own, 0]);
});

test('a start whose file differs from that of the steps beneath it does not speak for their box', () => {
  const work = step('\\Main\\Run\\Child\\Work', '\\Package\\Work', 'Child');
  const shown = name => {
    const [box] = diagram(buildTree([work], [child('9', { execution_path: '\\Main\\Run\\Child', package_name: name })]))[0].boxes;
    return [box.rows[0].observation?.observation_id ?? null, [...box.rows[0].node.packages], box.rows.length];
  };
  assert.deepEqual(['Child.dtsx', 'Other.dtsx', null].map(shown), [['9', ['Child.dtsx'], 2], [null, ['Child.dtsx'], 3], [null, ['Child.dtsx'], 3]]);
});

test('starts that name different files name none of them, in any order; an executable decides', () => {
  const starts = names => names.map((name, n) => child(String(100 + n), { execution_path: '\\Main\\Run\\Alias', package_name: name }));
  const packages = (...args) => [...diagram(buildTree(...args))[0].boxes[0].rows[0].node.packages].toSorted();
  for (const names of [['A.dtsx', 'B.dtsx'], ['B.dtsx', 'A.dtsx']]) {
    assert.deepEqual(packages([], starts(names)), ['A.dtsx', 'B.dtsx']);
    assert.deepEqual(packages([step('\\Main\\Run\\Alias\\Work', '\\Package\\Work', 'B')], starts(names)), ['B.dtsx']);
  }
});

test('what a package start holds beside its state is no result, and a state on an executable is no start', () => {
  const start = child('9', { execution_path: '\\Main\\L[1]\\Run\\Child', result: failed, state: 'complete' });
  const work = row('\\Main\\L[2]\\Work', { state: 'incomplete', observation_id: '4' });
  const [main] = buildTree([work], [start]).root.children, [loop] = main.children;
  assert.deepEqual([loop.failedIterations, main.failed, main.unconfirmed], [0, false, 0]);
});

test('several starts of one place stay separate, in the order they were observed', () => {
  const [box] = diagram(buildTree([], ['10', '9'].map(id => child(id, { execution_path: '\\Main\\Run\\Child' }))))[0].boxes;
  assert.deepEqual(box.rows.map(item => item.key), ['\\Main\\Run\\Child', '!9', '!10']);
  assert.equal(box.rows[0].observation, null);
});

test('a package path that does not agree with the execution path makes no box', () => {
  for (const path of [null, '', '\\Package\\Other', '\\Package\\A\\B\\C\\D\\Work', '\\Package.Handlers[OnError]\\Work', '\\Else\\Work']) {
    const [box, ...others] = diagram(buildTree([step('\\Main\\Run\\Child\\Work', path, 'Child')]));
    assert.deepEqual([box.rows.length, box.boxes.length, others.length], [4, 0, 0], String(path));
  }
});

test('a path of thousands of levels neither fails nor slows', () => {
  const tree = buildTree([row('\\A'.repeat(5000), { result: failed, started_at: time(1) })]);
  assert.equal(visibleRows(tree).length, 5000);
  assert.equal(tree.root.failed, true);
});

// The rows of a tree with an open loop of `count` iterations, those in `bad` failed, and what its dial shows.
const looped = (count, bad = [], extra = []) => buildTree([...Array.from({ length: count }, (_, at) =>
  row(`\\P\\L[${at + 1}]\\T`, bad.includes(at + 1) ? { result: failed } : {})), ...extra]);
const dialOf = (tree, options = {}) => {
  const rows = visibleRows(tree, { open: new Map([['\\P\\L', true]]), ...options }), { dial } = rows.find(item => item.key === '\\P\\L');
  return { rows, dial, name: dial?.passes[dial.index].name };
};

test('from three iterations on an open loop shows one of them: the first failure, else the newest', () => {
  assert.equal(dialOf(looped(2)).dial, undefined);
  assert.deepEqual(dialOf(looped(2)).rows.map(item => item.key), ['\\P', '\\P\\L', '\\P\\L[1]', '\\P\\L[2]']);
  assert.deepEqual([dialOf(looped(3)).name, dialOf(looped(5, [2, 4])).name], ['3', '2']);
  assert.equal(visibleRows(looped(3))[1].dial, undefined, 'a closed loop has none');
  const { rows } = dialOf(looped(3));
  assert.deepEqual(rows.map(item => [item.key, item.level, item.parent, item.position, item.size, item.iteration?.name]),
    [['\\P', 1, null, 1, 1, undefined], ['\\P\\L', 2, '\\P', 1, 1, undefined], ['\\P\\L[3]\\T', 3, '\\P\\L', 1, 1, '3']]);
});

test('the choice of an iteration wins while it is there; null follows the newest, but not among failures alone', () => {
  const pick = (tree, choice, options) => dialOf(tree, { chosen: new Map([['\\P\\L', choice]]), ...options }).name;
  assert.equal(pick(looped(5, [2]), '\\P\\L[4]'), '4');
  assert.equal(pick(looped(5, [2]), null), '5');
  assert.equal(pick(looped(3, [2]), '\\P\\L[4]'), '2', 'one that is gone leaves the first failure');
  assert.equal(pick(looped(9, [2, 4, 6]), '\\P\\L[4]', { failedOnly: true }), '4');
  for (const choice of [null, '\\P\\L[3]']) assert.equal(pick(looped(9, [2, 4, 6]), choice, { failedOnly: true }), '2');
  assert.deepEqual(dialOf(looped(9, [2, 4, 6]), { failedOnly: true }).dial.passes.map(pass => pass.name), ['2', '4', '6']);
  assert.equal(dialOf(looped(9, [2, 4]), { failedOnly: true }).dial, undefined, 'two failures are listed');
});

test('the rows of a loop itself stand above those of its iteration and share their count', () => {
  const own = [row('\\P\\L'), row('\\P\\L')], { rows } = dialOf(looped(3, [], [...own, row('\\P\\L[3]')]));
  assert.deepEqual(rows.slice(2).map(item => [item.observation === null ? item.key : item.observation.execution_path, item.position, item.size, item.iteration?.name]),
    [['\\P\\L', 1, 4, undefined], ['\\P\\L', 2, 4, undefined], ['\\P\\L[3]', 3, 4, '3'], ['\\P\\L[3]\\T', 4, 4, '3']]);
  assert.equal(rows[1].steps, 0, 'the steps of an iteration are not those of the loop');
});

test('a package that an iteration calls without a step is joined to the loop, while the loop is open', () => {
  const tree = buildTree([1, 2, 3].map(n => step(`\\P\\L[${n}]\\Child`, '\\Package', 'Child')));
  assert.equal(diagram(tree)[0].boxes.length, 0);
  const [box] = diagram(tree, { open: new Map([['\\P\\L', true]]) })[0].boxes;
  assert.deepEqual([box.key, box.from, box.rows[0].iteration.name], ['\\P\\L[3]\\Child', '\\P\\L', '3']);
});

test('the span of an iteration runs from its first start to its last end, and is unknown where a time is missing or an end comes first', () => {
  const timed = (path, start, end) => row(path, { started_at: time(start), ended_at: end === null ? null : time(end),
    duration_seconds: end === null || end < start ? null : end - start });
  const tree = buildTree([timed('\\P\\L[4]\\A', 8, 7), timed('\\P\\L[4]\\B', 7, 9), timed('\\P\\L[1]\\A', 1, 3), timed('\\P\\L[1]\\Box\\B', 2, 7), timed('\\P\\L[2]\\A', 4, 4),
    timed('\\P\\L[3]\\A', 5, 6), timed('\\P\\L[3]\\B', 5, null)]);
  assert.deepEqual(tree.root.children[0].children[0].passes.map(pass => pass.span), [6, 0, null, null]);
});
