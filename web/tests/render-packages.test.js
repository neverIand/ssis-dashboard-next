import assert from 'node:assert/strict';
import test from 'node:test';

import { ApiError } from '../src/api.js';
import { errorCore, mountPackages, runsText } from '../src/render-packages.js';
import { mountRefreshControls } from '../src/refresh-controls.js';
import { parseSelection } from '../src/selection.js';
import { expectStyle, loadStylesheet } from './css-rules.js';
import { activeListeners, deferred, wireTime } from './fixtures.js';
import { overviewDOM } from './overview-dom.js';
import { firstError, idleRow, lastRun, packageErrors, packagePage, packageRecent, packageRow, packagesApi, packagesFrom, packagesMetadata,
  recentOf, statusOf, typical } from './packages-fixture.js';

const settings = packagesMetadata();
const select = (search = '') => parseSelection(`?view=packages${search}`, settings);
const click = (node, init = {}) => {
  const event = Object.assign(new Event('click', { cancelable: true }), init);
  node.dispatchEvent(event);
  return event.defaultPrevented;
};

function setup(t, answers, { metadata = settings } = {}) {
  const dom = overviewDOM(), service = packagesApi(answers), chosen = [];
  for (const section of dom.sections) section.hidden = section.dataset.view !== 'packages';
  const controls = mountRefreshControls(dom.root);
  const view = mountPackages(dom.root, { api: service.api, metadata, appBase: '/app/', controls, serverTime: wireTime,
    onSelect: changes => chosen.push(changes) });
  view.resume();
  t.after(() => { view.dispose(); controls.dispose(); });
  const rows = () => dom.packagesBody.children;
  return { ...dom, ...service, view, chosen, rows, cells: index => rows()[index].children, status: () => dom.get('packages-status').textContent,
    card: key => dom.root.querySelector(`[data-package-card="${key}"]`), count: key => dom.root.querySelector(`[data-package-count="${key}"]`) };
}
// An error of the last run has two lines in its own column and beneath the name; the style sheet shows one of them.
const notes = cells => [cells[0].children[2], cells[1].children[0]];

test('the core of a message: without the step, the code name and what SSIS puts round a message of the database', () => {
  const core = (message, source = 'Load') => errorCore({ message, source_name: source });
  for (const [message, expected] of [
    ['Load:Error: The insert failed.', 'The insert failed.'],
    ['Load:Error: SSIS Error Code DTS_E_OLEDBERROR.  An OLE DB error has occurred.', 'An OLE DB error has occurred.'],
    ['Load:Error: Executing the query "EXEC p" failed with the following error: "Violation of \'PK\'. The value is (1).". Possible failure reasons: Problems with the query, "ResultSet" property.',
      'Violation of \'PK\'. The value is (1).'],
    ['Load:Error: Executing the query "EXEC p" failed with the following error: "Line one\nline "two".".', 'Line one\nline "two".'],
    ['failed with the following error: "Cut off in the mid', 'Cut off in the mid'],
    ['Andere:Fehler: Nicht gefunden.', 'Andere:Fehler: Nicht gefunden.'], ['  ', ''], [null, '']]) {
    assert.equal(core(message), expected, String(message));
  }
  assert.equal(core('Load:Error: Gone.', null), 'Load:Error: Gone.');
});

test('the latest runs in words group equal ones, newest first', () => {
  const runs = codes => codes.map(code => ({ status: statusOf(code) }));
  assert.equal(runsText(runs([7, 7, 4, 4, 7])), 'Newest first: 1 succeeded, 2 failed, 2 succeeded');
  assert.equal(runsText(runs([6, 2])), 'Newest first: 1 running, 1 ended unexpectedly');
});

test('a row names the package, its first error, last run, duration, latest runs, counts and status, each with its way on', async t => {
  const failed = packageRow('9', 4, { run_count: 3, failed_count: 2 });
  const dom = setup(t, { rows: [failed], recent: ({ from, to }) =>
    packageRecent([recentOf(failed, [['7', 7], ['8', 4]], typical(1799, { sample_count: 1 }))], 3, { from, to }) });
  await dom.view.apply(select('&created=7d'));
  const cells = dom.cells(0), [history, where] = cells[0].children;
  assert.equal(history.textContent, 'Load 9.dtsx');
  assert.match(history.href, /^\/app\/history\?match=exact&folder=Folder&project=Project&package=Load\+9\.dtsx&/);
  assert.equal(new URLSearchParams(history.href.split('?').slice(1).join('?')).get('overview'), '?view=packages&created=7d');
  assert.equal(where.textContent, 'Folder / Project');
  assert.deepEqual(where.children.filter(node => node.tag === 'a').map(node => node.href),
    ['/app/?view=packages&folder=Folder&created=7d', '/app/?view=packages&folder=Folder&project=Project&created=7d']);
  for (const note of notes(cells)) {
    const [link, detail] = note.children;
    assert.deepEqual([link.textContent, link.title, detail.textContent, note.hidden, 'earlier' in note.dataset],
      ['The insert failed.', 'Load rows:Error: The insert failed.', 'Load rows › OLE DB Destination [96]', false, false]);
    assert.ok(link.href.startsWith('/app/executions/9?') && link.href.endsWith('#events/errors'), link.href);
  }
  assert.equal(cells[2].textContent, '2026-10-17 13:00:00');
  assert.equal(cells[2].firstChild.title, 'Execution 9');
  assert.deepEqual(cells[3].children.map(node => node.textContent.replaceAll(/\s/g, ' ')), ['1 min 00 s', 'typical 29 min 59 s']);
  assert.equal(cells[3].children[1].title, 'Typical: mean of 1 earlier successful run');
  const strip = cells[4].firstChild, bars = strip.firstChild.children;
  assert.deepEqual(bars.map(bar => [bar.dataset.run ?? bar.getAttribute('data-run'), bar.getAttribute('x')]), [['succeeded', '56'], ['failed', '64'], ['failed', '72']]);
  assert.equal(strip.firstChild.getAttribute('aria-label'), 'Newest first: 2 failed, 1 succeeded');
  const [runs, failures] = [cells[5].firstChild, cells[6].firstChild];
  assert.deepEqual([runs.textContent, runs.href, runs.getAttribute('aria-label')],
    ['3', '/app/?folder=Folder&project=Project&package=Load+9.dtsx&created=7d', '3 runs of Load 9.dtsx']);
  assert.deepEqual([failures.textContent, new URLSearchParams(failures.href.slice(6)).get('status'), cells[6].getAttribute('data-level')], ['2', '4,6', 'error']);
  assert.deepEqual([cells[7].textContent, dom.rows()[0].dataset.status], ['Failed', '4']);
  assert.ok(click(runs) && click(failures) && click(where.children[0]));
  assert.deepEqual(dom.chosen, [{ view: null, folder: 'Folder', project: 'Project', package: 'Load 9.dtsx', status: [] },
    { view: null, folder: 'Folder', project: 'Project', package: 'Load 9.dtsx', status: [4, 6] }, { folder: 'Folder', project: null }]);
  assert.equal(click(runs, { ctrlKey: true }), false, 'a new tab is the browser\'s');
  assert.equal(dom.chosen.length, 3);
});

test('an earlier run\'s error is marked as such; one that is not there says so and leads to all messages; a count of zero leads nowhere', async t => {
  const rows = [packageRow('9', 6), packageRow('8', 2, { failed_count: 1, last_failed_run: { execution_id: '4', created_at: packagesFrom } }), packageRow('7')];
  const dom = setup(t, { rows, errors: () => packageErrors([['9', null], ['4', firstError({ subcomponent_name: null, truncated: true })]]) });
  await dom.view.apply(select());
  const [halted, running, fine] = [0, 1, 2].map(index => notes(dom.cells(index))[1]);
  assert.deepEqual([halted.textContent, 'none' in halted.dataset, halted.firstChild.title], ['No error recorded', true, '']);
  assert.ok(halted.firstChild.href.endsWith('#events'), halted.firstChild.href);
  assert.deepEqual([running.children[1].textContent, 'earlier' in running.dataset, running.firstChild.title],
    ['Failed 2026-10-16 19:00:00 · Load rows', true, 'Load rows:Error: The insert failed.…']);
  assert.ok(running.firstChild.href.startsWith('/app/executions/4?'));
  assert.deepEqual([fine.hidden, fine.textContent], [true, '']);
  assert.deepEqual([dom.cells(2)[6].textContent, dom.cells(2)[6].firstChild.getAttribute('href'), dom.cells(2)[6].getAttribute('data-level')], ['0', null, 'quiet']);
  assert.equal(click(dom.cells(2)[6].firstChild), true);
  assert.deepEqual(dom.chosen, []);
});

test('durations say how long a run is for its package: over the typical one while it runs, half as long again when it succeeded', async t => {
  const rows = [packageRow('9', 4), packageRow('8', 2, { last_run: lastRun('8', 2, { elapsed_seconds: 1800 }) }), packageRow('7', 2), packageRow('6'), packageRow('5')];
  const estimates = { 9: typical(10), 8: typical(1799), 7: typical(1799), 6: typical(40), 5: typical(41) };
  const dom = setup(t, { rows, recent: () => packageRecent(rows.map(row => recentOf(row, [], estimates[row.last_run.execution_id]))) });
  await dom.view.apply(select());
  const marks = dom.rows().map(row => ['overrun', 'slow'].filter(key => key in row.dataset).join());
  assert.deepEqual(marks, ['', 'overrun', '', 'slow', '']);
  const lines = dom.rows().map(row => row.children[3].children[1].textContent.replaceAll(/\s/g, ' '));
  assert.deepEqual(lines, ['typical 10 s', 'elapsed · typical 29 min 59 s', 'elapsed · typical 29 min 59 s', 'typical 40 s · +50%', 'typical 41 s']);
  assert.match(dom.cells(1)[3].children[1].title, /^Typical: mean of 5 earlier successful runs · expected end 2026-10-17 13:30:01$/);
  assert.match(dom.cells(3)[3].children[1].title, /this run took 50% longer$/);
});

test('cards count packages by their last run, lead to them, and Other shows only when it has some', async t => {
  const dom = setup(t, { rows: [packageRow('9', 4), packageRow('8', 6), packageRow('7', 2), packageRow('5'), packageRow('4')] });
  const reading = dom.view.apply(select());
  assert.deepEqual([dom.count('total').textContent, dom.card('total').getAttribute('aria-disabled'), dom.card('total').getAttribute('href')],
    ['Not loaded', 'false', '/app/?view=packages']);
  assert.ok(click(dom.card('failed')));
  assert.deepEqual(dom.chosen.splice(0), [{ run: null, status: [4, 6] }], 'a card leads to its list before its number is there');
  await reading;
  const keys = ['total', 'running', 'succeeded', 'failed', 'other', 'none'];
  assert.deepEqual(keys.map(key => dom.count(key).textContent), ['5', '1', '2', '2', '0', '3']);
  assert.deepEqual(keys.map(key => dom.card(key).hidden), [false, false, false, false, true, false]);
  assert.deepEqual(keys.map(key => dom.card(key).getAttribute('href')), ['/app/?view=packages', '/app/?view=packages&status=2', '/app/?view=packages&status=7',
    '/app/?view=packages&status=4%2C6', '/app/?view=packages&status=1%2C3%2C5%2C8%2C9', '/app/?view=packages&run=none']);
  assert.deepEqual(keys.map(key => dom.card(key).getAttribute('aria-current')), ['true', null, null, null, null, null]);
  assert.equal(dom.count('failed').getAttribute('data-level'), 'error');
  for (const key of ['total', 'failed', 'none']) click(dom.card(key));
  assert.deepEqual(dom.chosen, [select(), { run: null, status: [4, 6] }, { run: 'none', status: [] }], 'the card on view asks for its own list');
  await dom.view.apply(select('&run=none'));
  assert.deepEqual(['total', 'none'].map(key => dom.card(key).getAttribute('aria-current')), [null, 'true']);
  assert.match(dom.packagesBody.textContent, /^Every package found in this scope has a run/);
  const others = setup(t, { rows: [packageRow('9', 3), packageRow('8', 1), packageRow('7', 3)] });
  await others.view.apply(select());
  assert.deepEqual([others.card('other').hidden, others.card('other').title], [false, 'Other: Created 1, Cancelled 2']);
  // A status that the page does not know is counted, and the filter cannot select it.
  const strange = code => packageRow(String(code), 7, { last_run: lastRun(String(code), 7, { status: { code, name: 'unknown' } }) });
  for (const [more, href] of [[[], null], [[packageRow('3', 3)], '/app/?view=packages&status=1%2C3%2C5%2C8%2C9']]) {
    const rows = [strange(42), ...more], dom = setup(t, { page: () => packagePage(rows, {}, { total: rows.length,
      by_status: [...packagePage(rows).data.by_status, { code: 42, name: 'unknown', count: 1 }] }) });
    await dom.view.apply(select());
    const card = dom.card('other');
    assert.deepEqual([dom.count('other').textContent, card.getAttribute('href'), card.getAttribute('aria-disabled')], [String(rows.length), href, String(!href)]);
    assert.match(card.title, /The filter cannot select unknown codes\.$/);
    click(card);
    assert.deepEqual(dom.chosen, href ? [{ run: null, status: [1, 3, 5, 8, 9] }] : []);
  }
  // A focused Other that can lead nowhere any more passes the focus on, and so does one that goes.
  for (const [after, more] of [[[strange(42)], [{ code: 42, name: 'unknown', count: 1 }]], [[packageRow('5')], []]]) {
    let rows = [packageRow('9', 3)];
    const dom = setup(t, { page: () => packagePage(rows, {}, { by_status: [...packagePage(rows).data.by_status, ...rows === after ? more : []] }) });
    await dom.view.apply(select());
    dom.card('other').focus();
    rows = after;
    click(dom.get('overview-refresh'));
    assert.ok(dom.document.activeElement === dom.card('other'), 'kept while it reads');
    for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
    assert.equal(dom.card('other').hidden, !more.length);
    assert.ok(dom.document.activeElement === dom.card('total'));
  }
});

test('a focused card keeps its place while another scope is read and after a refusal', async t => {
  let status = null;
  const dom = setup(t, { page: () => { if (status) throw new ApiError('http', { status }); return packagePage([packageRow('9', 4)]); } });
  await dom.view.apply(select());
  const card = dom.card('failed');
  card.focus();
  const reading = dom.view.apply(select('&folder=Folder'));
  assert.equal(card.getAttribute('href'), '/app/?view=packages&folder=Folder&status=4%2C6');
  assert.ok(dom.document.activeElement === card);
  await reading;
  status = 403;
  click(dom.get('overview-refresh'));
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(dom.count('failed').textContent, 'Not loaded');
  assert.ok(dom.document.activeElement === card);
});

test('a refresh keeps the row of a package, moves it, and marks only what ran or changed its status', async t => {
  let rows = [packageRow('7'), packageRow('6'), packageRow('5')];
  const dom = setup(t, { page: params => packagePage(rows, { page: params.page }) });
  await dom.view.apply(select());
  const [seven, six, five] = [...dom.rows()], link = six.children[0].firstChild;
  assert.deepEqual(dom.rows().map(row => row.dataset.changed), [undefined, undefined, undefined], 'the first load marks none');
  link.focus();
  rows = [{ ...packageRow('9', 4), package_name: 'Load 6.dtsx' }, packageRow('8', 2), packageRow('7')];
  click(dom.get('overview-refresh'));
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.ok(dom.rows()[0] === six && dom.rows()[2] === seven && !five.isConnected);
  assert.deepEqual(dom.rows().map(row => 'changed' in row.dataset), [true, true, false]);
  assert.ok(dom.document.activeElement === link);
  assert.equal(six.children[2].firstChild.title, 'Execution 9');
  // A focus that was on view goes with its row, one that was not leaves the window where it is.
  const moves = [];
  link.scrollIntoView = options => moves.push(options);
  const named = (id, code) => ({ ...packageRow(id, code), package_name: 'Load 6.dtsx' });
  const places = [[packageRow('8'), packageRow('7'), named('6')], [named('9', 4), packageRow('8'), packageRow('7')]];
  for (const [index, [before, after, expected]] of [[-900, 400, 0], [400, -900, 1], [400, 300, 1], [-900, -900, 1]].entries()) {
    const top = () => dom.rows()[index % 2 ? 0 : 2] === six ? after : before;
    link.getBoundingClientRect = () => ({ top: top(), bottom: top() + 20, left: 10, width: 80 });
    rows = places[index % 2];
    click(dom.get('overview-refresh'));
    for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
    assert.ok(dom.document.activeElement === link);
    assert.equal(moves.length, expected, `${before} to ${after}`);
  }
  assert.deepEqual(moves, [{ block: 'nearest', inline: 'nearest' }]);
});

test('a focused package that is gone passes the focus to the next one, and to the table when none is left', async t => {
  let rows = [packageRow('7'), packageRow('6'), packageRow('5')];
  const dom = setup(t, { page: () => packagePage(rows) });
  await dom.view.apply(select());
  const refresh = async () => {
    click(dom.get('overview-refresh'));
    for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const five = dom.cells(2)[0].firstChild;
  dom.cells(1)[0].firstChild.focus();
  rows = [rows[0], rows[2]];
  await refresh();
  assert.ok(dom.document.activeElement === five);
  rows = [];
  await refresh();
  assert.ok(dom.document.activeElement === dom.get('packages-scroll'));
});

// A browser may take the focus from a link without an address at once or only with the next frame.
for (const later of [false, true]) {
  test(`a focused number that becomes zero passes the focus to the package of its row${later ? ', still focused itself' : ''}`, async t => {
    let rows = [packageRow('9', 7, { failed_count: 1, last_failed_run: { execution_id: '4', created_at: packagesFrom } }), packageRow('5')];
    const dom = setup(t, { page: () => packagePage(rows) });
    await dom.view.apply(select());
    const failures = dom.cells(0)[6].firstChild;
    if (later) failures.removeAttribute = key => failures.attributes.delete(key);
    const name = dom.cells(0)[0].firstChild;
    let moves = 0;
    failures.getBoundingClientRect = () => ({ top: 400, bottom: 420, left: 10, width: 80 });
    name.getBoundingClientRect = () => ({ top: -300, bottom: -280, left: 10, width: 80 });
    name.scrollIntoView = () => { moves += 1; };
    failures.focus();
    assert.ok(dom.document.activeElement === failures);
    rows = [packageRow('9'), packageRow('5')];
    click(dom.get('overview-refresh'));
    for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
    assert.equal(failures.getAttribute('href'), null);
    assert.ok(dom.document.activeElement === name);
    assert.equal(moves, 1, 'the package was scrolled to, as its number was on view');
  });
}

test('without the events capability there is no error column and none is read', async t => {
  const dom = setup(t, { rows: [packageRow('9', 4)] }, { metadata: packagesMetadata(false) });
  await dom.view.apply(select());
  assert.ok('noErrors' in dom.get('packages-table').dataset);
  assert.ok(notes(dom.cells(0)).every(note => note.hidden && note.textContent === ''));
  assert.equal(dom.of('metrics/packages/errors').length, 0);
});

test('a failure is named where it happened: above rows that stay, in the table without them', async t => {
  let fail = null;
  const answer = value => params => { if (fail) throw fail; return value(params); };
  const dom = setup(t, { page: answer(params => packagePage([packageRow('9', 4)], { page: params.page })), recent: () => { throw new ApiError('http', { status: 503 }); } });
  await dom.view.apply(select());
  assert.match(dom.status(), /Latest runs unavailable\. Page 1 · 1 package$/);
  assert.deepEqual([dom.get('packages-retry').hidden, dom.get('poll-status').textContent, dom.rows().length], [false, 'Retrying', 1]);
  fail = new ApiError('http', { status: 503 });
  click(dom.get('packages-retry'));
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.match(dom.status(), /Packages unavailable\. Previous rows and counts shown\. Page 1 · 1 package$/);
  assert.equal(dom.count('total').textContent, '1');
  await dom.view.apply(select('&status=7'));
  assert.equal(dom.packagesBody.textContent, 'The service is unavailable. Try again.');
  assert.match(dom.get('poll-status').textContent, /Packages unavailable$/);
  assert.equal(dom.count('total').textContent, 'Not loaded');
  fail = new ApiError('http', { status: 403 });
  await dom.view.apply(select());
  assert.equal(dom.packagesBody.textContent, 'Access is denied.');
});

test('an empty list says why; the packages without a run stand in the same columns', async t => {
  const dom = setup(t, { rows: [] });
  await dom.view.apply(select());
  assert.deepEqual([dom.packagesBody.textContent, dom.status(), dom.count('none').textContent], ['No packages match these filters.', 'Page 1 · 0 packages', '3']);
  const idle = idleRow('5'), none = setup(t, { page: params => packagePage([idle], { run: 'none', sort: params.sort, direction: params.direction },
    { ...packagePage([]).data, packages: [idle], no_run_count: 1, recent: [recentOf(idle)] }) });
  await none.view.apply(select('&run=none'));
  assert.deepEqual([none.cells(0)[2].textContent, none.cells(0)[5].textContent, none.cells(0)[5].firstChild.getAttribute('href')], ['2026-10-10 13:00:00', '0', null]);
  assert.equal(none.get('packages-header-last_run').closest('th').getAttribute('aria-sort'), 'descending');
});

test('headers and Rows ask for an order or size; the pager moves by pages and waits while one loads', async t => {
  const gate = deferred();
  let hold = false;
  const dom = setup(t, { page: async params => { if (hold) await gate.promise; return packagePage([packageRow('5')], { page: params.page, has_more: true }); } });
  await dom.view.apply(select());
  click(dom.get('packages-header-status')); click(dom.get('packages-header-failed_count')); click(dom.get('packages-header-package_name'));
  dom.get('packages-limit').value = '25'; dom.get('packages-limit').dispatchEvent(new Event('change'));
  assert.deepEqual(dom.chosen, [{ sort: 'status', direction: 'desc' }, { sort: 'failed_count', direction: 'desc' }, { sort: 'package_name', direction: 'asc' }, { limit: 25 }]);
  hold = true;
  click(dom.get('packages-next')); click(dom.get('packages-next'));
  assert.deepEqual(['previous', 'next', 'latest'].map(key => dom.get(`packages-${key}`).getAttribute('aria-disabled')), ['true', 'true', 'true']);
  gate.resolve();
  for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(dom.of('metrics/packages').map(call => call.params.page), [1, 2]);
  assert.match(dom.status(), /^Page 2/);
  assert.equal(dom.get('packages-previous').getAttribute('aria-disabled'), 'false');
});

test('another page starts at the top of the table and marks no row; a refresh leaves the window where it is', async t => {
  const dom = setup(t, { page: params => packagePage([packageRow(String(9 - params.page))], { page: params.page, has_more: true }) });
  await dom.view.apply(select());
  const scrolls = [];
  dom.get('packages-table').querySelector('thead').getBoundingClientRect = () => ({ top: -120, bottom: -90 });
  dom.window.scrollTo = request => scrolls.push(request);
  const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  click(dom.get('overview-refresh')); await settle();
  assert.equal(scrolls.length, 0);
  click(dom.get('packages-next')); await settle();
  assert.equal(scrolls.length, 1);
  assert.deepEqual([dom.cells(0)[0].firstChild.textContent, 'changed' in dom.rows()[0].dataset], ['Load 7.dtsx', false]);
});

test('a Packages mount missing a node throws and leaves no listener behind; disposal removes them all', t => {
  const count = activeListeners(t);
  for (const missing of ['[data-packages-retry]', '[data-packages-summary]', '[data-package-card="none"]', '[data-package-count="other"]', '[data-packages-header-status]']) {
    const dom = overviewDOM(), query = dom.root.querySelector, controls = mountRefreshControls(dom.root), before = count();
    dom.root.querySelector = selector => selector === missing ? null : query(selector);
    assert.throws(() => mountPackages(dom.root, { api: packagesApi().api, metadata: settings, appBase: '/app/', controls }), /Missing packages( order)? markup/, missing);
    assert.equal(count(), before, missing);
    controls.dispose();
  }
  const dom = overviewDOM(), before = count(), controls = mountRefreshControls(dom.root);
  const view = mountPackages(dom.root, { api: packagesApi().api, metadata: settings, appBase: '/app/', controls });
  assert.ok(count() > before);
  view.dispose(); controls.dispose();
  assert.equal(count(), before);
});

test('the error of a package stands in its own column on a wide page and beneath the name on a narrower one, in room that is kept for it', async () => {
  const sheet = await loadStylesheet(), table = '[data-packages-table][data-execution-table]', beneath = '.name-cell > .error-note';
  const wide = { container: 72 * 15 }, narrow = { container: 72 * 15 - 1 };
  await expectStyle(assert, sheet, beneath, 'display', 'none', wide);
  assert.equal(await sheet.get(`${table} .error-cell`, 'display', wide), undefined);
  assert.equal(await sheet.get(beneath, 'display', narrow), undefined);
  await expectStyle(assert, sheet, `${table} .error-cell`, 'display', 'none', narrow);
  await expectStyle(assert, sheet, `${table}[data-no-errors] .error-cell`, 'display', 'none');
  // Two lines and the step, for an earlier run one line and its time; beneath a name the last run has its two lines alone.
  for (const [selector, lines] of [['.error-note', 3], ['.error-note[data-earlier]', 2], [`${beneath}:not([data-earlier])`, 2]]) {
    await expectStyle(assert, sheet, selector, 'min-height', `calc(${lines} * 1.2rem)`);
  }
});
