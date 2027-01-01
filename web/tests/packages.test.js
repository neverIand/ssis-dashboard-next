import assert from 'node:assert/strict';
import test from 'node:test';

import { ApiError } from '../src/api.js';
import { createDisplay } from '../src/display.js';
import { createPackages, readPackageErrors, readPackagePage, readPackageRecent } from '../src/packages.js';
import { parseSelection } from '../src/selection.js';
import { deferred, requestId } from './fixtures.js';
import { firstError, idleRow, lastRun, packageErrors, packagePage, packageRecent, packageRow, packagesApi, packagesFrom, packagesMetadata,
  packagesTo, recentOf, typical } from './packages-fixture.js';

const settings = packagesMetadata(), display = createDisplay({ timeZone: settings.display_timezone, locale: 'en-GB' });
const select = (search = '') => parseSelection(`?view=packages${search}`, settings);
const request = (changes = {}) => ({ ...select(), run: 'period', page: 1, ...changes });
const turn = async () => { for (let i = 0; i < 4; i += 1) await new Promise(resolve => setImmediate(resolve)); };

function setup(t, answers, { metadata = settings, ...options } = {}) {
  const service = packagesApi(answers), states = [];
  const owner = createPackages({ api: service.api, metadata, publish: state => states.push(state), autoRefresh: false, ...options });
  t.after(() => owner.dispose());
  return { ...service, owner, states, last: () => states.at(-1), names: () => service.calls.map(call => call.resource.replace('metrics/', '')) };
}

test('a page of packages is accepted in every order, with missing durations last and ties by the newest run', () => {
  const read = (rows, changes) => readPackagePage(packagePage(rows, changes), request(changes), settings, display);
  const quick = packageRow('3', 7, { last_run: lastRun('3', 7, { ended_at: '2026-10-17T12:00:11.0000000Z', duration_seconds: 10, elapsed_seconds: 10 }) });
  read([packageRow('5', 4), packageRow('4', 6), packageRow('9', 3), packageRow('8', 2), packageRow('7')], {});
  read([packageRow('7'), packageRow('8', 2), packageRow('9', 3), packageRow('5', 6)], { direction: 'desc' });
  for (const direction of ['asc', 'desc']) {
    const ends = [quick, packageRow('5')];
    read([...direction === 'asc' ? ends : ends.toReversed(), packageRow('9', 2), packageRow('8', 2)], { sort: 'duration_seconds', direction });
    read([packageRow('5'), packageRow('9')].toReversed(), { sort: 'run_count', direction });
  }
  read([packageRow('5'), packageRow('9')], { sort: 'last_run', direction: 'asc' });
  // The server's collation orders names; the page does not know it.
  read([packageRow('9'), packageRow('5')], { sort: 'package_name' });
});

test('a page that contradicts itself or the question is refused with its request ID', () => {
  const broken = [
    [[packageRow('5'), packageRow('4', 4)], {}, 'a failed package after one that succeeded'],
    [[packageRow('5'), packageRow('9')], {}, 'the older of two equals first'],
    [[packageRow('9', 2), packageRow('5')], { sort: 'duration_seconds' }, 'a missing duration first'],
    [[packageRow('5'), packageRow('5')], {}, 'one package twice'],
    [[packageRow('5', 7, { last_run: lastRun('5', 7, { execution_id: null }) })], {}, 'no execution'],
    [[packageRow('5', 7, { package_name: '' })], {}, 'no name'],
    [[packageRow('5', 7, { run_count: 0 })], {}, 'no run in the period'],
    [[packageRow('5', 7, { failed_count: 3, last_failed_run: { execution_id: '4', created_at: packagesFrom } })], {}, 'more failed runs than runs'],
    [[packageRow('5', 4, { failed_count: 0, last_failed_run: null })], {}, 'a failed last run that is not counted'],
    [[packageRow('5', 7, { failed_count: 1, last_failed_run: { execution_id: '6', created_at: packagesFrom } })], {}, 'a failed run after the last'],
    [[packageRow('5', 7, { last_run: lastRun('5', 7, { created_at: packagesTo }) })], {}, 'a last run after the period'],
    [[packageRow('5', 7, { last_run: lastRun('5', 7, { started_at: null }) })], {}, 'a duration without a start'],
    [[packageRow('5', 7, { last_run: lastRun('5', 7, { status: { code: 7, name: 'failed' } }) })], {}, 'a status of another name'],
    [[idleRow('5')], {}, 'a package without a run'],
  ];
  for (const [rows, changes, name] of broken) {
    assert.throws(() => readPackagePage(packagePage(rows, changes), request(changes), settings, display),
      error => error.kind === 'invalid_response' && error.requestId === requestId, name);
  }
  for (const meta of [{ page: 2 }, { limit: 25 }, { sort: 'last_run' }, { direction: 'desc' }, { run: 'none' }, { status_scope: '4' },
    { has_more: null }, { consistency: 'snapshot' }, { to: packagesFrom }]) {
    assert.throws(() => readPackagePage(packagePage([packageRow('5')], meta), request(), settings, display), ApiError, JSON.stringify(meta));
  }
  assert.throws(() => readPackagePage(packagePage([], { has_more: true }), request(), settings, display), ApiError);
  assert.throws(() => readPackagePage(packagePage([], {}, { total: 4 }), request(), settings, display), ApiError, 'a total that is not the sum');
  assert.throws(() => readPackagePage(packagePage([], {}, { no_run_count: 2 }), request(), settings, display), ApiError, 'an answer nobody asked for');
});

test('the packages without a run come with their count and earlier runs', () => {
  const rows = [idleRow('9'), idleRow('5')], none = { run: 'none', sort: 'last_run', direction: 'desc' };
  const answer = (changes = {}) => packagePage(rows, none, { ...packagePage([]).data, packages: rows, no_run_count: 2,
    recent: rows.map(row => recentOf(row)), ...changes });
  readPackagePage(answer(), request(none), settings, display);
  for (const changes of [{ no_run_count: null }, { recent: null }, { recent: [recentOf(packageRow('7'))] }]) {
    assert.throws(() => readPackagePage(answer(changes), request(none), settings, display), ApiError, JSON.stringify(changes));
  }
  assert.throws(() => readPackagePage(packagePage([packageRow('9')], none, { no_run_count: 1, recent: [] }), request(none), settings, display), ApiError,
    'a package that did run');
});

test('latest runs belong to rows of the page, one to ten of them, oldest first', () => {
  const page = packagePage([packageRow('50'), packageRow('40')]), runs = count => Array.from({ length: count }, (_, i) => [String(i + 1), 7]);
  const read = (items, meta) => readPackageRecent(packageRecent(items, 3, meta), page, settings, display);
  read([recentOf(page.data.packages[1], runs(9), typical(1799))]);
  read([]);
  const broken = [[recentOf(packageRow('7'))], [recentOf(page.data.packages[0], runs(10))], [recentOf(page.data.packages[0], [['60', 7]])],
    [{ ...recentOf(page.data.packages[0]), latest_runs: [] }], [recentOf(page.data.packages[0]), recentOf(page.data.packages[0])],
    [recentOf(page.data.packages[0], [], typical(1799, { sample_count: 0 }))]];
  for (const items of broken) assert.throws(() => read(items), ApiError);
  assert.throws(() => read([], { from: '2026-10-16T19:00:00.0000000Z' }), ApiError, 'another period');
  // A run that started after its row was read has a typical duration already.
  const waiting = packageRow('60', 5, { last_run: lastRun('60', 5, { started_at: null, ended_at: null, duration_seconds: null, elapsed_seconds: null }) });
  for (const end of [typical(1799).ended_at, '2026-10-01T00:00:00.0000000Z']) {
    readPackageRecent(packageRecent([recentOf(waiting, [], typical(1799, { ended_at: end }))]), packagePage([waiting]), settings, display);
  }
  assert.throws(() => readPackageRecent(packageRecent([recentOf(waiting, [], typical(1799, { ended_at: null }))]), packagePage([waiting]),
    settings, display), ApiError);
  assert.throws(() => readPackageRecent(packageRecent([], null), page, settings, display), ApiError);
});

test('first errors belong to the runs asked for; one that is not visible has none', () => {
  const read = (items, ids = ['5', '4']) => readPackageErrors(packageErrors(items), ids, display);
  read([['5', firstError()], ['4', null]]);
  read([['5', firstError({ source_name: null, subcomponent_name: null, message: null })]]);
  for (const items of [[['6', null]], [['5', null], ['5', null]], [['5', firstError({ event_id: null })]], [['5', firstError({ message: 7 })]],
    [['5', firstError({ message_time: null })]], [['5', firstError({ truncated: null })]]]) assert.throws(() => read(items), ApiError);
});

test('rows come first; then latest runs and first errors are read at the same time, each drawn as it arrives', async t => {
  const rows = [packageRow('9', 4), packageRow('5', 7, { failed_count: 1, last_failed_run: { execution_id: '3', created_at: packagesFrom } })];
  const gates = { recent: deferred(), errors: deferred() };
  const run = setup(t, { rows, recent: () => gates.recent.promise, errors: () => gates.errors.promise });
  const done = run.owner.apply(select('&folder=Folder'));
  await turn();
  assert.deepEqual(run.names(), ['packages', 'packages/recent', 'packages/errors']);
  const [page, recent, errors] = run.calls.map(call => call.params);
  assert.deepEqual(page, { folder: 'Folder', project: null, package: null, status: null, from: null, to: null, sort: 'status', direction: 'asc',
    limit: 50, run: 'period', page: 1 });
  assert.deepEqual(recent, { folder: 'Folder', project: null, package: null, from: packagesFrom, to: packagesTo, executions: '9,5' });
  assert.deepEqual(errors, { executions: '9,3' });
  assert.equal(run.last().phase, 'completing');
  assert.deepEqual(run.last().rows.map(row => [row.latest_runs, row.error, row.estimate]), [[null, undefined, null], [null, undefined, null]]);
  gates.errors.resolve(packageErrors([['9', firstError()], ['3', null]])); await turn();
  assert.equal(run.last().busy, true, 'the latest runs are still to come');
  assert.deepEqual(run.last().rows.map(row => row.error?.event_id ?? row.error), ['900', null]);
  gates.recent.resolve(packageRecent([recentOf(rows[0], [['8', 7]], typical(1799))], 7)); await done;
  const { phase, busy, noRun, error, rows: [first, second] } = run.last();
  assert.deepEqual([phase, busy, noRun, error], ['ready', false, 7, null]);
  assert.deepEqual([first.latest_runs.length, first.estimate.duration_seconds, second.latest_runs], [2, 1799, null]);
});

test('a found error is not read again, a missing one is; a new last run waits for its own typical duration', async t => {
  let rows = [packageRow('9', 4), packageRow('5', 4)];
  const run = setup(t, { page: params => packagePage(rows, { page: params.page }),
    recent: params => packageRecent(rows.filter(row => params.executions.split(',').includes(row.last_run.execution_id)).map(row => recentOf(row, [], typical(1799)))),
    errors: params => packageErrors(params.executions.split(',').map(id => [id, id === '9' ? firstError() : null])) });
  await run.owner.apply(select());
  // The package of run 9 runs again; its failed run is still the last one that failed.
  rows = [packageRow('5', 4), { ...packageRow('12', 2, { failed_count: 1, last_failed_run: rows[0].last_failed_run }), package_name: 'Load 9.dtsx' }];
  const gate = deferred(), recent = run.api.get;
  run.api.get = async (resource, options) => { if (resource.endsWith('recent')) await gate.promise; return recent(resource, options); };
  const done = run.owner.refresh(); await turn();
  const moved = run.last().rows.find(row => row.last_run.execution_id === '12');
  assert.equal(moved.latest_runs.at(-1).execution_id, '9', 'the runs of the package stay until the new ones are there');
  assert.equal(moved.estimate, null);
  gate.resolve(); await done;
  assert.deepEqual(run.of('metrics/packages/errors').map(call => call.params.executions), ['9,5', '5']);
  assert.equal(run.last().rows.find(row => row.last_run.execution_id === '12').estimate.duration_seconds, 1799);
});

test('latest runs that cannot be read are left out with the No run count, and come back with the next read', async t => {
  let rows = [packageRow('9', 2), packageRow('5')], fail = false;
  const run = setup(t, { page: () => packagePage(rows), recent: () => { if (fail) throw new ApiError('http', { status: 503 });
    return packageRecent(rows.map(row => recentOf(row, [], typical(1799)))); } });
  const shown = () => [run.last().noRun, ...run.last().rows.map(row => [row.latest_runs?.length ?? 0, row.estimate !== null])];
  await run.owner.apply(select());
  assert.deepEqual(shown(), [3, [1, true], [1, true]]);
  fail = true;
  await run.owner.refresh();
  assert.deepEqual([...shown(), run.last().errorPart], [null, [0, false], [0, false], 'Latest runs']);
  fail = false;
  await run.owner.refresh();
  assert.deepEqual(shown(), [3, [1, true], [1, true]]);
});

test('another question, or a denial, takes the latest runs with it: its rows wait for their own', async t => {
  let status = null, gate = null;
  const rows = [packageRow('9')];
  const run = setup(t, { page: () => { if (status) throw new ApiError('http', { status }); return packagePage(rows); },
    recent: async () => { await gate?.promise; return packageRecent([recentOf(rows[0], [], typical(1799))]); } });
  const waiting = async read => {
    gate = deferred();
    const reading = read(); await turn(); await turn();
    const { rows: [row], noRun } = run.last(), seen = [row.latest_runs, row.estimate, noRun];
    gate.resolve(); await reading;
    assert.equal(run.last().rows[0].latest_runs.length, 1);
    return seen;
  };
  await run.owner.apply(select());
  assert.deepEqual((await waiting(() => run.owner.refresh())).map(value => value !== null), [true, true, true], 'the same question keeps them');
  assert.deepEqual(await waiting(() => run.owner.apply(select('&folder=Folder'))), [null, null, null]);
  status = 403; await run.owner.refresh(); status = null;
  assert.deepEqual(await waiting(() => run.owner.retry()), [null, null, null]);
});

test('a part of a question that was left says nothing when it fails', async t => {
  const gate = deferred();
  let first = true;
  const run = setup(t, { rows: [packageRow('9')], recent: () => { if (first) { first = false; return gate.promise; } return packageRecent([recentOf(packageRow('9'))]); } });
  const left = run.owner.apply(select()); await turn();
  const next = run.owner.apply(select('&folder=Folder'));
  gate.reject(new ApiError('http', { status: 503 }));
  await Promise.all([left, next]);
  assert.deepEqual([run.states.filter(state => state.error).length, run.last().rows[0].latest_runs.length], [0, 1]);
});

test('a part that fails says so at once, while the other is still read; both are named', async t => {
  const gate = deferred();
  let rows = [packageRow('9')], fail = false;
  const run = setup(t, { page: () => packagePage(rows), recent: () => { if (fail) throw new ApiError('http', { status: 503 }); return packageRecent([recentOf(rows[0])], 8); },
    errors: () => gate.promise });
  await run.owner.apply(select());
  rows = [{ ...packageRow('10', 4), package_name: 'Load 9.dtsx' }]; fail = true;
  const reading = run.owner.refresh(); await turn();
  assert.deepEqual([run.last().busy, run.last().errorPart, run.last().rows[0].latest_runs, run.last().rows[0].error], [true, 'Latest runs', null, undefined]);
  gate.reject(new ApiError('timeout')); await reading;
  assert.deepEqual([run.last().busy, run.last().errorPart], [false, 'Latest runs and error messages']);
});

test('a row without a start shows no typical duration yet, and the others of its read stay', async t => {
  const waiting = packageRow('9', 5, { last_run: lastRun('9', 5, { started_at: null, ended_at: null, duration_seconds: null, elapsed_seconds: null }) });
  const rows = [waiting, packageRow('5')];
  const run = setup(t, { rows, recent: () => packageRecent(rows.map(row => recentOf(row, [], typical(1799)))) });
  await run.owner.apply(select());
  assert.deepEqual([run.last().error, run.last().noRun, run.last().rows.map(row => row.estimate !== null)], [null, 3, [false, true]]);
});

test('a failed run that is gone when its error is read has no answer, unlike one without an error', async t => {
  const run = setup(t, { rows: [packageRow('9', 4), packageRow('8', 4)], errors: () => packageErrors([['8', null]]) });
  await run.owner.apply(select());
  assert.deepEqual(run.last().rows.map(row => row.error), [undefined, null]);
  await run.owner.refresh();
  assert.deepEqual(run.of('metrics/packages/errors').map(call => call.params.executions), ['9,8', '9,8']);
});

test('that a run has no error is said only by the latest answer; an error that was found stays', async t => {
  let answer = () => packageErrors([['9', null], ['8', firstError()]]);
  const run = setup(t, { rows: [packageRow('9', 4), packageRow('8', 4)], errors: () => answer() });
  const shown = () => run.last().rows.map(row => row.error && row.error.event_id);
  await run.owner.apply(select());
  const found = shown()[1];
  assert.deepEqual(shown(), [null, found]);
  for (const [next, label] of [[() => { throw new ApiError('http', { status: 503 }); }, 'failed'], [() => packageErrors([]), 'without the run']]) {
    const before = answer; answer = next;
    await run.owner.refresh();
    assert.deepEqual(shown(), [undefined, found], label);
    answer = () => packageErrors([['9', null]]); await run.owner.refresh();
    assert.deepEqual(shown(), [null, found]); answer = before;
  }
});

test('the errors of a long page are read twenty at a time, and only with the capability', async t => {
  const rows = Array.from({ length: 45 }, (_, i) => packageRow(String(100 - i), 4));
  const run = setup(t, { rows });
  await run.owner.apply(select());
  assert.deepEqual(run.of('metrics/packages/errors').map(call => call.params.executions.split(',').length), [20, 20, 5]);
  assert.ok(run.last().rows.every(row => row.error));
  const plain = setup(t, { rows }, { metadata: packagesMetadata(false) });
  await plain.owner.apply(select());
  assert.deepEqual(plain.names(), ['packages', 'packages/recent']);
});

test('the No run list is one read with its runs; an empty period still reads how many had none', async t => {
  const none = setup(t, { page: params => packagePage([idleRow('5')], { run: 'none', sort: params.sort, direction: params.direction },
    { ...packagePage([]).data, packages: [idleRow('5')], no_run_count: 1, recent: [recentOf(idleRow('5'))] }) });
  await none.owner.apply(select('&run=none'));
  assert.deepEqual(none.names(), ['packages']);
  assert.deepEqual([none.calls[0].params.run, none.calls[0].params.sort, none.last().noRun, none.last().rows[0].latest_runs.length], ['none', 'last_run', 1, 1]);
  const empty = setup(t, { rows: [] });
  await empty.owner.apply(select());
  assert.deepEqual(empty.names(), ['packages', 'packages/recent']);
  assert.equal(empty.calls[1].params.executions, null);
  assert.equal(empty.last().noRun, 3);
});

test('a part that fails is named and leaves the rows; Retry reads the page again', async t => {
  const rows = [packageRow('9', 4)];
  for (const [part, resource] of [['Latest runs', 'recent'], ['Error messages', 'errors']]) {
    let fail = true;
    const run = setup(t, { rows, [resource]: () => { if (fail) throw new ApiError('http', { status: 503 });
      return resource === 'recent' ? packageRecent([recentOf(rows[0])]) : packageErrors([['9', firstError()]]); } });
    await run.owner.apply(select());
    const { phase, rows: shown, errorPart, error, stale } = run.last();
    assert.deepEqual([phase, shown.length, errorPart, error.status, stale], ['ready', 1, part, 503, false]);
    assert.equal(run.last().noRun, resource === 'recent' ? null : 3);
    fail = false;
    await run.owner.retry();
    assert.deepEqual([run.last().error, run.of('metrics/packages').length], [null, 2]);
  }
  // Both at once: the one that a retry cannot help stops the refresh.
  for (const late of ['recent', 'errors']) {
    const answer = (name, error) => async () => { if (name === late) await turn(); throw error; };
    const both = setup(t, { rows, recent: answer('recent', new ApiError('http', { status: 503 })),
      errors: answer('errors', new ApiError('http', { status: 503, code: 'database_configuration' })) });
    await both.owner.apply(select());
    assert.deepEqual([both.last().errorPart, both.last().error.code], ['Latest runs and error messages', 'database_configuration'], late);
  }
});

test('a denied read of any part clears rows and counts; a failed refresh keeps them when it can pass by itself', async t => {
  const rows = [packageRow('9', 4)];
  for (const resource of ['recent', 'errors']) {
    const run = setup(t, { rows, [resource]: () => { throw new ApiError('http', { status: 403 }); } });
    await run.owner.apply(select());
    assert.deepEqual([run.last().page, run.last().rows, run.last().counts, run.last().noRun, run.last().error.status], [null, null, null, null, 403]);
  }
  // What was read before the denial does not come back with the rows of a later answer.
  let status = null;
  const later = setup(t, { rows, recent: () => { if (status) throw new ApiError('http', { status }); return packageRecent([recentOf(rows[0], [], typical(1799))]); },
    errors: () => { if (status === 503) throw new ApiError('http', { status }); return packageErrors([['9', firstError()]]); } });
  await later.owner.apply(select());
  for (status of [403, 503]) await later.owner.retry();
  assert.deepEqual(later.last().rows.map(row => [row.latest_runs, row.estimate, row.error]), [[null, null, undefined]]);
  for (const [error, kept] of [[new ApiError('network'), true], [new ApiError('http', { status: 503 }), true], [new ApiError('http', { status: 403 }), false],
    [new ApiError('invalid_response'), false]]) {
    let fail = false;
    const run = setup(t, { page: () => { if (fail) throw error; return packagePage(rows); } });
    await run.owner.apply(select());
    fail = true;
    await run.owner.refresh();
    const { rows: shown, counts, stale, errorPart } = run.last();
    assert.deepEqual([shown?.length ?? 0, counts !== null, stale, errorPart], [kept ? 1 : 0, kept, kept, 'Packages'], error.message);
  }
});

test('pages are read by number; a question that comes back opens on its page', async t => {
  const run = setup(t, { page: params => packagePage([packageRow(String(90 - params.page))], { page: params.page, has_more: params.page < 3,
    sort: params.sort, direction: params.direction }) });
  const pages = () => run.of('metrics/packages').map(call => call.params.page);
  await run.owner.apply(select());
  assert.deepEqual([run.last().hasPrevious, run.last().hasNext], [false, true]);
  await run.owner.previous();
  const moving = run.owner.next();
  assert.deepEqual([run.last().rows.length, run.last().pageNumber, run.last().hasNext], [1, 1, false], 'page one stays until page two is there');
  await moving; await run.owner.next(); await run.owner.next();
  assert.deepEqual([pages(), run.last().pageNumber, run.last().hasNext], [[1, 2, 3], 3, false]);
  await run.owner.apply(select('&sort=last_run&direction=desc'));
  await run.owner.apply(select(), { restore: true });
  const refreshing = run.owner.refresh(); void run.owner.refresh(); await refreshing;
  assert.deepEqual(pages(), [1, 2, 3, 1, 3, 3], 'one refresh at a time');
  await run.owner.apply(select('&sort=last_run&direction=desc')); await run.owner.apply(select());
  assert.deepEqual(pages().slice(-2), [1, 1], 'a new choice of it starts at the first');
  await run.owner.next(); await run.owner.latest();
  assert.deepEqual(pages().slice(-2), [2, 1]);
});

test('counts stay while only the status or the order changes, and go with another scope or period', async t => {
  const run = setup(t, {});
  await run.owner.apply(select('&folder=Folder'));
  for (const [search, kept] of [['&folder=Folder&status=7', true], ['&folder=Folder&run=none', true], ['&folder=Folder&sort=run_count&direction=desc', true],
    ['&folder=Other', false], ['&folder=Other&created=7d', false]]) {
    const before = run.states.length, done = run.owner.apply(select(search));
    assert.deepEqual([run.states[before].counts !== null, run.states[before].noRun !== null, run.states[before].rows], [kept, kept, null], search);
    await done;
  }
});

test('a relative period is resolved for each read, and the parts use the bounds of the rows', async t => {
  let now = 0;
  const run = setup(t, {}, { serverTime: '2026-10-17T18:00:00.0000000Z', monotonicNow: () => now });
  const reading = run.owner.apply(select('&created=24h'));
  assert.deepEqual(run.owner.effectiveWindow(), { from: '2026-10-16T18:00:00.0000000Z', to: '2026-10-17T18:00:00.0000000Z' }, 'known before the page is there');
  await reading;
  now = 60000;
  await run.owner.refresh();
  assert.deepEqual(run.of('metrics/packages').map(call => call.params.to), ['2026-10-17T18:00:00.0000000Z', '2026-10-17T16:01:00.1234567Z'],
    'the second from the time of the first answer');
  const [page, recent] = run.calls.slice(-2).map(call => call.params);
  assert.deepEqual([recent.from, recent.to], [page.from, page.to]);
  now = 180000;
  const moving = run.owner.latest();
  assert.equal(run.owner.effectiveWindow().to, '2026-10-17T16:02:00.1234567Z', 'that of the page on its way');
  await moving;
});

test('suspended it reads nothing and drops what is under way; the same question then returns with its rows', async t => {
  const gate = deferred();
  let hold = false;
  const run = setup(t, { page: async params => { if (hold) await gate.promise; return packagePage(undefined, { sort: params.sort, direction: params.direction }); } });
  await run.owner.apply(select());
  hold = true;
  void run.owner.refresh(); run.owner.suspend();
  assert.equal(run.calls.at(-1).signal.aborted, true);
  const states = run.states.length, calls = run.calls.length;
  hold = false; gate.resolve(); await turn();
  run.owner.suspend(); void run.owner.refresh(); await turn();
  assert.deepEqual([run.states.length, run.calls.length], [states, calls]);
  const before = run.states.length, back = run.owner.apply(select());
  assert.deepEqual([run.states[before].phase, run.states[before].rows.length], ['loading', 1]);
  await back;
  run.owner.suspend();
  const other = run.states.length, done = run.owner.apply(select('&status=4'));
  assert.equal(run.states[other].rows, null, 'rows of another question do not');
  await done;
});

test('a slow read times out as such; one that is replaced says nothing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = [];
  const run = setup(t, { page: () => new Promise((_, reject) => waiting.push(reject)) }, { timeoutMs: 1000 });
  const first = run.owner.apply(select());
  t.mock.timers.tick(1000); waiting[0](new DOMException('Aborted', 'AbortError')); await first;
  assert.equal(run.last().error.kind, 'timeout');
  const second = run.owner.apply(select('&status=4')), third = run.owner.apply(select('&status=7'));
  waiting[1](new ApiError('network')); await second;
  assert.deepEqual([run.last().phase, run.last().error, run.last().selection.status], ['loading', null, [7]]);
  waiting[2](new ApiError('network')); await third;
  assert.equal(run.last().error.kind, 'network');
});

test('a selection that is refused clears the view and reads nothing', async t => {
  const run = setup(t, {});
  await run.owner.apply(select());
  const calls = run.calls.length;
  run.owner.apply(null); void run.owner.refresh(); void run.owner.retry();
  assert.deepEqual([run.last().phase, run.last().rows, run.last().counts, run.calls.length, run.owner.effectiveWindow()], ['idle', null, null, calls, null]);
});
