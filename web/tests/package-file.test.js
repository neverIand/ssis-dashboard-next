import assert from 'node:assert/strict';
import test from 'node:test';
import { packageFile, packageText } from './package-fixture.js';
import { decodeText, PackageFileError, readPackage, readPackageFile } from '../src/package-file.js';

const names = ({ steps }) => steps.map(({ name }) => name);
const refuses = (read, message) => assert.throws(read, error => error instanceof PackageFileError && message.test(error.message));
const one = changes => [{ name: 'Load', at: [0, 0], ...changes }];

test('reads the steps, what holds them, and where and how the designer drew them', () => {
  const read = readPackage(packageText([
    { name: 'Prepare', at: [10, 5.5], size: [156, 42], type: 'Microsoft.ExpressionTask' },
    { name: 'Loop', at: [10, 100], size: [300, 200], type: 'STOCK:FOREACHLOOP', after: ['Prepare'], steps: [{ name: 'Load', at: [20, 10] }] },
    { name: 'Closed', at: [400, 100], open: false, steps: [{ name: 'Inside', at: [0, 0] }] }]));
  assert.deepEqual([read.count, read.lost, read.arranged, read.handlers], [5, 0, 0, false]);
  const [prepare, loop, closed] = read.root.steps, [load] = loop.steps;
  assert.deepEqual([prepare.path, prepare.type, prepare.container, prepare.at, prepare.size],
    ['Package\\Prepare', 'Microsoft.ExpressionTask', false, [10, 5.5], [156, 42]]);
  assert.deepEqual([loop.container, loop.open, closed.open, load.path, load.parent === loop], [true, true, false, 'Package\\Loop\\Load', true]);
  assert.deepEqual(loop.after, [{ from: prepare, to: loop, rule: 'outcome', outcome: 'success', any: false }]);
});

test('a constraint tells its outcome, its expression and whether any one of several is enough', () => {
  const [, , last] = readPackage(packageText([{ name: 'A', at: [0, 0] }, { name: 'B', at: [200, 0] }, { name: 'C', at: [0, 90], after: [
    { step: 'A', value: 1, any: true }, { step: 'B', value: 2, op: 3, any: true }] }])).root.steps;
  assert.deepEqual(last.after.map(({ rule, outcome, any }) => [rule, outcome, any]), [['outcome', 'failure', true], ['both', 'completion', true]]);
  const alone = entry => {
    const { rule, outcome, any } = readPackage(packageText([{ name: 'A' }, { name: 'B', after: [{ step: 'A', ...entry }] }])).root.steps[1].after[0];
    return [rule, outcome, any];
  };
  assert.deepEqual(alone({ op: 1, any: true }), ['expression', 'success', false]);
  assert.deepEqual([alone({ op: 4, value: 1 }), alone({ op: 9 }), alone({ value: 7 }), alone({ op: 'toString', value: 'constructor' })],
    [['either', 'failure', false], ['unknown', 'success', false], ['outcome', 'unknown', false], ['unknown', 'unknown', false]]);
});

test('steps are read after those they wait for, else from top to bottom', () => {
  const steps = [{ name: 'Low', at: [0, 300] }, { name: 'Right', at: [200, 0] }, { name: 'Left', at: [0, 0] },
    { name: 'Above', at: [0, -50], after: ['Low'] }];
  assert.deepEqual(names(readPackage(packageText(steps)).root), ['Left', 'Right', 'Low', 'Above']);
});

test('without a position for every step the constraints give all of them one, a row for each step of the longest way', () => {
  const steps = [{ name: 'D', after: ['B', 'C'] }, { name: 'A' }, { name: 'B', after: ['A'] }, { name: 'C', after: ['A', 'B'] }, { name: 'E' }];
  for (const options of [{}, { layout: false }, { layout: '<Objects>' }, { layout: '<!DOCTYPE a><Objects/>' }]) {
    const read = readPackage(packageText(steps, options));
    assert.deepEqual([names(read.root), read.arranged], [['A', 'B', 'C', 'D', 'E'], 5]);
    assert.deepEqual(read.root.steps.map(({ at }) => at), [[0, 0], [0, 90], [0, 180], [0, 270], [260, 0]]);
  }
  const mixed = readPackage(packageText([{ name: 'A', at: [5, 5] }, { name: 'Box', at: [9, 90], steps: [{ name: 'In' }] }]));
  assert.deepEqual([mixed.arranged, mixed.root.steps[0].at], [1, [5, 5]]);
  for (const [at, arranged] of [[['x', 1], 2], [[1e6, 1], 2], [[1, -1e6], 2], [[1e6 - 1, 1 - 1e6], 0]]) {
    assert.equal(readPackage(packageText([{ name: 'A', at }, { name: 'B', at: [1, 1] }])).arranged, arranged, String(at));
  }
});

test('many steps that wait for as much stand in several rows, above those that wait for them', () => {
  const { steps } = readPackage(packageText([...Array.from({ length: 10 }, (_, index) => ({ name: `S${index}` })), { name: 'Last', after: ['S0'] }])).root;
  assert.deepEqual([7, 8, 9].map(index => steps.find(({ name }) => name === `S${index}`).at), [[1820, 0], [0, 90], [260, 90]]);
  assert.deepEqual(steps.find(({ name }) => name === 'Last').at, [0, 180]);
});

test('a disabled container disables what it holds, and only the container is marked as disabled itself', () => {
  const [box] = readPackage(packageText([{ name: 'Box', disabled: true, steps: [{ name: 'In', steps: [{ name: 'Deep' }] }] }])).root.steps;
  const [inside] = box.steps;
  assert.deepEqual([box, inside, inside.steps[0]].map(({ disabled, off }) => [disabled, off]), [[true, true], [false, true], [false, true]]);
});

test('a constraint to a step elsewhere is counted, not drawn; event handlers are noticed and their steps left out', () => {
  const handler = '<DTS:EventHandlers><DTS:EventHandler DTS:EventName="OnError"><DTS:Executables><DTS:Executable DTS:refId="Package.EventHandlers[OnError]\\Mail" /></DTS:Executables></DTS:EventHandler></DTS:EventHandlers>';
  const items = [{ name: 'A' }, { name: 'Box', steps: [{ name: 'In', after: ['Package\\A'] }] }];
  for (const steps of [items, items.toReversed()]) {
    const read = readPackage(packageText(steps, { extra: handler }));
    assert.deepEqual([read.lost, read.count, read.handlers, read.root.steps.find(({ name }) => name === 'Box').steps[0].after], [1, 3, true, []]);
  }
});

test('names stay text, whatever they hold', () => {
  const name = '<img src=x onerror="alert(1)"> & Söhne';
  assert.equal(readPackage(packageText([{ name }])).root.steps[0].name, name);
});

test('files that are not a readable package are refused with the reason', () => {
  refuses(() => readPackage('hello'), /not valid XML/);
  refuses(() => readPackage(''), /not valid XML/);
  refuses(() => readPackage('<html></html>'), /not an SSIS package/);
  refuses(() => readPackage('<EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"></EncryptedData>'), /whole package is encrypted/);
  refuses(() => readPackage(packageText(one(), { format: '6' })), /has format 6\. Only format 8/);
  refuses(() => readPackage(packageText(one(), { format: '' })), /has format unknown/);
  for (const before of ['', '<?xml version="1.0"?>\n<!-- a --><!-- b -->\n']) {
    refuses(() => readPackage(packageText(one(), { before: `${before}<!DOCTYPE x>` })), /document type/);
  }
  refuses(() => readPackage(packageText([...one(), ...one()])), /Two steps in the file have the path Package\\Load/);
  refuses(() => readPackage(packageText([{ name: 'A', after: ['B'] }, { name: 'B', after: ['A'] }])), /circle/);
  refuses(() => readPackage(packageText([{ name: 'A', after: ['A'] }])), /circle/);
  refuses(() => readPackage(packageText(one()).replace('DTS:refId="Package\\Load"', '')), /has no path/);
  for (const end of ['From="Package\\A"', 'To="Package\\B"']) {
    refuses(() => readPackage(packageText([{ name: 'A' }, { name: 'B', after: ['A'] }]).replace(`DTS:${end}`, `DTS:${end.split('=')[0]}="Package\\Gone"`)),
      /refers to a step that the file does not have/);
  }
});

test('a document type within a script is text like any other', () => {
  const data = '<DTS:ObjectData><![CDATA[return "<!DOCTYPE html>";]]></DTS:ObjectData>';
  assert.equal(readPackage(packageText(one({ data }))).count, 1);
});

test('2,000 steps, 50 levels and 50,000 constraints are read, more are refused', () => {
  const many = count => Array.from({ length: count }, (_, index) => ({ name: `S${index}` }));
  assert.equal(readPackage(packageText(many(2000))).count, 2000);
  refuses(() => readPackage(packageText(many(2001))), /more than 2,000 steps/);
  const deep = levels => { let steps = [{ name: 'Last' }]; for (let level = 1; level < levels; level += 1) steps = [{ name: `L${level}`, steps }]; return steps; };
  assert.equal(readPackage(packageText(deep(50))).count, 50);
  refuses(() => readPackage(packageText(deep(51))), /more than 50 levels/);
  const all = many(250), dense = more => packageText([...all, ...many(200).map((_, index) => ({ name: `T${index}`, after: all.map(({ name }) => name) })),
    ...more ? [{ name: 'Last', after: ['S0'] }] : []]);
  assert.equal(readPackage(dense(false)).count, 450);
  refuses(() => readPackage(dense(true)), /more than 50,000 constraints/);
});

test('names that the constraints would repeat to more than 10 million characters are refused', () => {
  const long = length => [{ name: 'x'.repeat(length) }, ...Array.from({ length: 1000 }, (_, index) => ({ name: `S${index}`, after: ['x'.repeat(length)] }))];
  assert.equal(readPackage(packageText(long(10000), { layout: false })).root.constraints.length, 1000);
  refuses(() => readPackage(packageText(long(10001), { layout: false })), /names of the steps are too long/);
});

test('a file is UTF-8, or UTF-16 by its byte order mark, and at most 20 MB', async () => {
  const text = packageText([{ name: 'Größe' }]), wide = new Uint16Array([0xfeff, ...[...text].map(letter => letter.charCodeAt(0))]);
  const name = async content => (await readPackageFile(new File([content], 'a.dtsx'))).root.steps[0].name;
  const swapped = new Uint8Array(wide.buffer).map((_, index, bytes) => bytes[index ^ 1]);
  for (const content of [text, `\ufeff${text}`, wide, swapped]) assert.equal(await name(content), 'Größe');
  refuses(() => decodeText(new Uint8Array([0x50, 0x4b, 3, 4, 0xff, 0xc0]).buffer), /not text/);
  let opened = false;
  await assert.rejects(readPackageFile({ size: 20 * 1024 * 1024 + 1, arrayBuffer() { opened = true; } }), /larger than 20 MB/);
  assert.equal(opened, false);
  assert.equal((await readPackageFile(packageFile(text))).count, 1);
});
