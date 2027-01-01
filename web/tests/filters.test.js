import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { expectStyle, loadStylesheet } from './css-rules.js';
import { mountFilters } from '../src/filters.js';
import { ApiError } from '../src/api.js';
import { activeListeners, deferred, envelope, metadata } from './fixtures.js';
import { filtersDOM } from './filters-dom.js';
import { parseSelection } from '../src/selection.js';
import { readOverviewReturn } from '../src/detail-navigation.js';
import { rangeLabel } from '../src/time-range.js';

const settings = metadata(), folder = 'Fold\r\ner', project = 'Pro\nject';
const search = (folder, project) => '?' + new URLSearchParams({ folder, project });
const settled = () => new Promise(resolve => setImmediate(resolve));
function setup(t, query = '', effectiveWindow = () => null, customSettings = settings) {
  const dom = filtersDOM(customSettings, query), calls = [], applied = [];
  const filters = mountFilters(dom.root, { metadata: customSettings, appBase: '/dashboard/app/', effectiveWindow,
    onApplied: selection => applied.push(selection), api: { get: async (kind, { params }) => {
      calls.push({ kind, ...params });
      if (kind === 'meta') return envelope();
      const data = kind === 'folders' ? [{ folder_id: '1', name: folder, description: null }]
        : [{ project_id: '2', folder_id: '1', folder_name: params.folder, name: project, description: null }];
      return { ...envelope(data), meta: { ...envelope().meta, from: null, to: null, limit: params.limit,
        sort: 'name', direction: 'asc', has_more: false, next_cursor: null } };
    } } });
  t.after(() => filters.dispose());
  return { ...dom, calls, applied, select: filters.select };
}

test('both pickers use metadata max_limit for term searches and retain default_limit and focus for browsing', async t => {
  for (const key of ['folder', 'project']) {
    const dom = setup(t, search(folder, project));
    dom.open(key); await settled();
    const input = dom.get(`#${key}-search`);
    assert.equal(dom.calls.at(-1).limit, settings.limits.default_limit);
    dom.edit(`#${key}-search`, key === 'folder' ? 'Fold' : 'Pro');
    const enter = new Event('keydown'); Object.defineProperty(enter, 'key', { value: 'Enter' });
    input.dispatchEvent(enter); await settled();
    assert.equal(dom.calls.at(-1).limit, settings.limits.max_limit);
    assert.equal(dom.calls.at(-1).kind, `${key}s`);
    assert.equal(dom.calls.at(-1).folder, key === 'project' ? folder : null);
    assert.equal(dom.document.activeElement, input);
    assert.equal(dom.get(`[data-catalog-choices="${key}"]`).children.length, 1);
    dom.close(); dom.open(key); await settled();
    assert.equal(dom.calls.at(-1).limit, settings.limits.default_limit);
  }
});

test('clearing folder and project searches restores the list and leaves the applied scope alone', async t => {
  await Promise.all(['folder', 'project'].map(async key => {
    const dom = setup(t, search(folder, project)), selector = `#${key}-search`, input = dom.get(selector);
    const clear = dom.get(`[data-clear-picker="${key}"]`), exact = dom.get(`[data-exact-scope="${key}"]`);
    const choices = dom.get(`[data-catalog-choices="${key}"]`), all = dom.get(`[data-all-scope="${key}"]`);
    dom.open(key); await settled();
    assert.equal(input.value, ''); assert.equal(clear.hidden, true);
    assert.equal(all.getAttribute('aria-pressed'), 'false');
    dom.edit(selector, 'No match');
    assert.equal(clear.hidden, false); assert.equal(exact.hidden, false);
    input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' })); await settled();
    assert.equal(choices.children.length, 0);
    assert.equal(dom.calls.at(-1).limit, settings.limits.max_limit);

    clear.focus(); clear.click();
    assert.equal(input.value, ''); assert.equal(clear.hidden, true); assert.equal(exact.hidden, true);
    assert.equal(dom.document.activeElement, input);
    await new Promise(resolve => setTimeout(resolve, 275));
    assert.equal(choices.children.length, 1);
    assert.equal(dom.calls.at(-1).limit, settings.limits.default_limit);
    assert.equal(dom.calls.at(-1).folder, key === 'project' ? folder : null);
    assert.equal(dom.applied.length, 1);
    assert.equal(dom.applied.at(-1)[key], key === 'folder' ? folder : project);

    dom.edit(selector, 'Another search'); dom.close(); dom.open(key);
    assert.equal(input.value, ''); assert.equal(clear.hidden, true);
    all.click();
    assert.equal(dom.applied.at(-1)[key], null);
  }));
});

test('max-limit Search more preserves moved focus and otherwise focuses the first new choice', async t => {
  for (const moveFocus of [false, true]) {
    const custom = metadata(); custom.limits.default_limit = 1; custom.limits.max_limit = 4;
    const dom = filtersDOM(custom), late = deferred(), calls = [];
    const response = (id, limit, next = null) => ({ ...envelope([{ folder_id: id, name: `Match ${id}`, description: null }]),
      meta: { ...envelope().meta, from: null, to: null, limit, sort: 'name', direction: 'asc',
        has_more: next !== null, next_cursor: next } });
    const filters = mountFilters(dom.root, { metadata: custom, appBase: '/dashboard/app/', api: { async get(kind, { params }) {
      calls.push(params);
      return params.cursor ? late.promise : response('1', params.limit, 'more');
    } } }); t.after(() => filters.dispose());
    dom.open('folder'); await settled();
    dom.edit('#folder-search', 'Match');
    const input = dom.get('#folder-search'), enter = new Event('keydown'); Object.defineProperty(enter, 'key', { value: 'Enter' });
    input.dispatchEvent(enter); await settled();
    const more = dom.get('[data-catalog-more="folder"]'); more.focus(); more.click();
    assert.equal(more.getAttribute('aria-disabled'), 'true');
    if (moveFocus) input.focus();
    late.resolve(response('2', 4)); await settled();
    assert.equal(calls.at(-1).limit, 4); assert.equal(calls.at(-1).cursor, 'more');
    assert.equal(dom.document.activeElement, moveFocus ? input : dom.get('[data-catalog-choices="folder"]').children[1]);
  }
});

for (const newline of ['\r', '\n', '\r\n']) test(`exact URL names with ${JSON.stringify(newline)} survive browsing and unchanged Apply`, async t => {
  const exactFolder = `Fold${newline}er`, exactProject = `Pro${newline}ject`;
  const dom = setup(t, search(exactFolder, exactProject));
  assert.equal(dom.calls.length, 0, 'Catalog requests are on demand');
  assert.equal(dom.get('[data-filter-label="folder"]').textContent, exactFolder);
  dom.open('project'); await settled();
  assert.equal(dom.calls[0].folder, exactFolder);
  dom.close(); dom.submit();
  assert.equal(dom.applied.at(-1).folder, exactFolder);
  assert.equal(dom.applied.at(-1).project, exactProject);
  assert.equal(dom.window.location.searchParams.get('folder'), exactFolder);
});

test('status closes into one applied selection; range and scope changes preserve it and table order', async t => {
  const dom = setup(t, search('Old', project));
  dom.open('status');
  const status = dom.get('#status'); status.children[1].checked = true; status.dispatchEvent(new Event('change'));
  assert.deepEqual(dom.applied.at(-1).status, []);
  dom.click('[data-status-done]'); assert.deepEqual(dom.applied.at(-1).status, [1]);
  dom.open('created'); dom.click('[data-created-preset="custom"]');
  dom.edit('#from', '2026-10-17T00:00:00.0000001Z'); dom.click('[data-use-range]');
  dom.open('folder'); await settled();
  dom.get('[data-catalog-choices="folder"]').children[0].click();
  assert.equal(dom.applied.at(-1).folder, folder);
  assert.equal(dom.applied.at(-1).project, null);
  assert.deepEqual(dom.applied.at(-1).status, [1]);
  assert.equal(dom.applied.at(-1).from, '2026-10-17T00:00:00.0000001Z');
  dom.root.querySelector('[data-sort="execution_id"]').click();
  dom.submit();
  assert.deepEqual(dom.applied.at(-1).status, [1]);
  assert.equal(dom.applied.at(-1).from, '2026-10-17T00:00:00.0000001Z');
  assert.equal(dom.applied.at(-1).direction, 'asc');
});

test('canonical selected names, same-folder reselection and Reset keep scope', async t => {
  const dom = setup(t);
  dom.open('folder'); await settled(); dom.get('[data-catalog-choices="folder"]').children[0].click();
  dom.open('project'); await settled(); dom.get('[data-catalog-choices="project"]').children[0].click();
  dom.open('folder'); await settled(); dom.get('[data-catalog-choices="folder"]').children[0].click();
  assert.equal(dom.applied.at(-1).project, project);
  dom.click('[data-reset-filters]');
  assert.equal(dom.applied.at(-1).folder, folder); assert.equal(dom.applied.at(-1).project, project);
});

test('exact project name across all folders, URL history and invalid URL recovery', t => {
  const dom = setup(t);
  dom.open('project'); dom.edit('#project-search', ' Project '); dom.click('[data-exact-scope="project"]');
  assert.equal(dom.applied.at(-1).folder, null); assert.equal(dom.applied.at(-1).project, ' Project ');
  dom.restore(search(folder, project)); assert.equal(dom.applied.at(-1).project, project);
  dom.restore('?status=bad'); assert.equal(dom.applied.at(-1), null);
  assert.equal(dom.get('fieldset').disabled, true); assert.equal(dom.get('[data-recover-filters]').hidden, false);
  dom.click('[data-recover-filters]'); assert.equal(dom.get('fieldset').disabled, false);
  assert.equal(dom.applied.at(-1).folder, null); assert.equal(dom.window.location.search, '');
});

test('calendar dates become inclusive days in the configured zone; Cancel and exact values survive', t => {
  const dom = setup(t);
  dom.open('created'); dom.click('[data-created-preset="custom"]');
  dom.edit('#from-date', '2026-10-24'); dom.edit('#to-date', '2026-10-25'); dom.click('[data-use-range]');
  assert.equal(dom.applied.at(-1).from, '2026-10-23T23:00:00Z', 'Use range commits immediately');
  dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-23T23:00:00Z');
  assert.equal(dom.applied.at(-1).to, '2026-10-26T00:00:00Z');
  const exact = '?'+new URLSearchParams({ from: '2026-10-17T00:00:00.0000001+01:00', to: '2026-10-18T00:00:00.0000002+01:00' });
  dom.restore(exact); dom.open('created'); dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-17T00:00:00.0000001+01:00');
  assert.equal(dom.applied.at(-1).to, '2026-10-18T00:00:00.0000002+01:00');
  dom.open('created'); dom.edit('#from-date', '2026-01-01'); dom.click('[data-cancel-range]');
  assert.equal(dom.document.activeElement, dom.get('[data-open-filter="created"]'));
  dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-17T00:00:00.0000001+01:00');
});

test('DST duplicate time requires a choice and nonexistent time does not apply', t => {
  const dom = setup(t); dom.open('created'); dom.click('[data-created-preset="custom"]');
  dom.get('#include-time').checked = true; dom.get('#include-time').dispatchEvent(new Event('change'));
  dom.edit('#from-date', '2026-10-25'); dom.edit('#from-time', '01:30'); dom.click('[data-use-range]');
  assert.match(dom.get('[data-time-notice]').textContent, /occurs twice/);
  assert.equal(dom.get('[data-occurrence-label="from"]').hidden, false);
  dom.edit('#from-occurrence', '1', 'change'); dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-25T01:30:00Z');
  dom.open('created'); dom.edit('#from-date', '2026-03-29'); dom.edit('#from-time', '01:30'); dom.click('[data-use-range]');
  assert.match(dom.get('[data-time-notice]').textContent, /skipped/);
});

test('a whole date at a repeated midnight applies without an occurrence choice; an entered midnight asks', t => {
  const azores = { ...settings, display_timezone: 'Atlantic/Azores' };
  const dom = setup(t, '', () => null, azores); dom.open('created'); dom.click('[data-created-preset="custom"]');
  dom.edit('#from-date', '2026-10-25'); dom.edit('#to-date', '2026-10-25');
  assert.equal(dom.get('[data-occurrence-label="from"]').hidden, true);
  dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], ['2026-10-25T00:00:00Z', '2026-10-26T01:00:00Z']);
  dom.open('created');
  dom.get('#include-time').checked = true; dom.get('#include-time').dispatchEvent(new Event('change'));
  dom.edit('#from-date', '2026-10-25'); dom.edit('#from-time', '00:00'); dom.edit('#to-date', '2026-10-25'); dom.edit('#to-time', '12:00');
  assert.equal(dom.get('[data-occurrence-label="from"]').hidden, false);
  dom.edit('#from-occurrence', '1', 'change'); dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-25T01:00:00Z');
});

test('each relative preset applies in one click without another metadata request', t => {
  const dom = setup(t);
  for (const token of ['24h','7d','30d','today']) {
    const count = dom.applied.length;
    dom.open('created'); dom.click(`[data-created-preset="${token}"]`);
    assert.equal(dom.applied.length, count + 1);
    assert.equal(dom.applied.at(-1).created, token); assert.equal(dom.applied.at(-1).from, null);
    assert.equal(dom.window.location.searchParams.get('created'), token);
    assert.match(dom.get('[data-filter-label="created"]').textContent, /Last|Today/);
  }
  assert.equal(dom.calls.length, 0);
});

test('presets longer than the configured maximum are hidden; Last 180 days applies once allowed', t => {
  const hidden = setup(t);
  for (const [token, off] of [['30d', false], ['180d', true]]) {
    const button = hidden.get(`[data-created-preset="${token}"]`);
    assert.equal(button.hidden, off); assert.equal(button.disabled, off);
  }
  const roomy = { ...settings, limits: { ...settings.limits, max_range_hours: 4320 } };
  const dom = setup(t, '', () => null, roomy);
  assert.equal(dom.get('[data-created-preset="180d"]').hidden, false);
  dom.open('created'); dom.click('[data-created-preset="180d"]');
  assert.equal(dom.applied.at(-1).created, '180d'); assert.equal(dom.window.location.searchParams.get('created'), '180d');
  assert.equal(dom.get('[data-filter-label="created"]').textContent, 'Last 180 days');
});

test('mixing calendar and exact edits preserves each bound independently, including clearing a date', t => {
  const dom = setup(t, '?' + new URLSearchParams({ from: '2026-10-17T00:00:00Z', to: '2026-10-18T00:00:00Z' }));
  dom.open('created');
  dom.edit('#from-date', '');
  dom.edit('#to', '2026-10-19T00:00:00.1234567+01:00');
  dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, null, 'An exact edit of the other bound must not restore a cleared date');
  assert.equal(dom.applied.at(-1).to, '2026-10-19T00:00:00.1234567+01:00');
});

test('each exact timestamp has a clear button; clearing one bound leaves it to the server default', t => {
  const dom = setup(t, '?' + new URLSearchParams({ from: '2026-10-17T00:00:00Z', to: '2026-10-18T00:00:00Z' }));
  const from = dom.get('#from'), clearFrom = dom.get('[data-clear-exact="from"]'), clearTo = dom.get('[data-clear-exact="to"]');
  dom.open('created');
  assert.equal(clearFrom.hidden, false, 'shown for a prefilled bound'); assert.equal(clearTo.hidden, false);
  clearFrom.click();
  assert.equal(from.value, ''); assert.equal(clearFrom.hidden, true); assert.equal(clearTo.hidden, false);
  assert.equal(dom.document.activeElement, from);
  assert.equal(dom.get('#from-date').value, '', 'the calendar date follows the cleared bound');
  dom.edit('#to-date', '');
  assert.equal(dom.get('#to').value, ''); assert.equal(clearTo.hidden, true, 'a calendar edit that empties the bound hides it');
  dom.edit('#to-date', '2026-10-20');
  assert.equal(clearTo.hidden, false, 'a calendar edit that fills the bound shows it');
  dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, null);
  assert.equal(dom.applied.at(-1).to, '2026-10-20T00:00:00Z');
  dom.open('created');
  assert.equal(clearFrom.hidden, true, 'reopening with a blank bound keeps its button hidden');
});

test('reopening an applied one-sided range keeps its blank bound blank, though the page read a full window', t => {
  const read = () => ({ from: '2026-10-19T00:00:00Z', to: '2026-10-20T00:00:00Z' });
  const dom = setup(t, '?' + new URLSearchParams({ to: '2026-10-20T00:00:00Z' }), read);
  dom.open('created');
  assert.equal(dom.get('#from').value, '', 'the server default start is not written into the field');
  assert.equal(dom.get('#to').value, '2026-10-20T00:00:00Z');
  dom.edit('#to', '2026-10-21T00:00:00Z'); dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, null, 'the server default start follows the new end');
  assert.equal(dom.applied.at(-1).to, '2026-10-21T00:00:00Z');
  const preset = setup(t, '?created=24h', read);
  preset.open('created'); preset.click('[data-created-preset="custom"]');
  assert.equal(preset.get('#from').value, '2026-10-19T00:00:00Z', 'a preset still starts from the window it read');
});

test('an applied range of whole dates reopens as those dates; a range with times keeps them', t => {
  const dom = setup(t); dom.open('created'); dom.click('[data-created-preset="custom"]');
  assert.equal(dom.get('#include-time').checked, false);
  assert.equal(dom.get('[data-time-help]').textContent, 'Start and end dates included. A blank start means 360 hours before the end.');
  dom.edit('#from-date', '2026-10-15'); dom.edit('#to-date', '2026-10-16'); dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], ['2026-10-14T23:00:00Z', '2026-10-16T23:00:00Z']);
  assert.equal(dom.get('[data-filter-label="created"]').textContent, '2026-10-15 → 2026-10-16');
  dom.open('created');
  assert.equal(dom.get('#include-time').checked, false);
  assert.equal(dom.get('[data-time-fields]').hidden, true);
  assert.deepEqual([dom.get('#from-date').value, dom.get('#to-date').value], ['2026-10-15', '2026-10-16']);
  assert.deepEqual([dom.get('#from').value, dom.get('#to').value], ['2026-10-14T23:00:00Z', '2026-10-16T23:00:00Z']);
  // Using it unchanged applies the same bounds; a new end date is a whole date again.
  dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], ['2026-10-14T23:00:00Z', '2026-10-16T23:00:00Z']);
  // Include time keeps an untouched bound's instant: the end date 16 shows as 17 at 00:00, and back again.
  const include = () => dom.get('#include-time').dispatchEvent(new Event('change'));
  dom.open('created'); dom.get('#include-time').checked = true; include();
  assert.deepEqual([dom.get('#to-date').value, dom.get('#to-time').value], ['2026-10-17', '00:00:00']);
  dom.get('#include-time').checked = false; include();
  assert.deepEqual([dom.get('#to-date').value, dom.get('#from-date').value], ['2026-10-16', '2026-10-15']);
  dom.get('#include-time').checked = true; include();
  dom.edit('#from-time', '06:00'); dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], ['2026-10-15T05:00:00Z', '2026-10-16T23:00:00Z'],
    'only the edited start changes');
  // An edited bound takes its fields in the new meaning: without times, the end date 17 is inclusive.
  dom.open('created'); dom.edit('#to-date', '2026-10-17'); dom.get('#include-time').checked = false; include();
  dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], ['2026-10-14T23:00:00Z', '2026-10-17T23:00:00Z'],
    'a start with a time of day has no date form, so turning times off reads it from its date');
  // A link with a time of day reopens with Include time and its times.
  const timed = setup(t, '?' + new URLSearchParams({ from: '2026-10-14T23:00:00Z', to: '2026-10-16T23:30:00Z' }));
  timed.open('created');
  assert.equal(timed.get('#include-time').checked, true);
  assert.deepEqual([timed.get('#to-date').value, timed.get('#to-time').value], ['2026-10-17', '00:30:00']);
});

test('switching Include time keeps each bound that the new form can show, exact text included', t => {
  const include = (dom, checked) => {
    dom.get('#include-time').checked = checked; dom.get('#include-time').dispatchEvent(new Event('change'));
  };
  const bounds = dom => [dom.applied.at(-1).from, dom.applied.at(-1).to];
  // A start at 06:00 has no date form, but the end of 16 October does: turning times off keeps that end.
  const mixed = setup(t, '?' + new URLSearchParams({ from: '2026-10-15T05:00:00Z', to: '2026-10-16T23:00:00Z' }));
  mixed.open('created'); include(mixed, false);
  assert.deepEqual([mixed.get('#from-date').value, mixed.get('#to-date').value], ['2026-10-15', '2026-10-16']);
  mixed.click('[data-use-range]'); mixed.submit();
  assert.deepEqual(bounds(mixed), ['2026-10-14T23:00:00Z', '2026-10-16T23:00:00Z']);
  // Exact text that does not parse stays as typed through the switch and is refused, not replaced by the fields.
  const dates = '?' + new URLSearchParams({ from: '2026-10-14T23:00:00Z', to: '2026-10-16T23:00:00Z' });
  const dom = setup(t, dates);
  dom.open('created'); dom.edit('#to', '2026-10-16T23:00:00'); include(dom, true); dom.click('[data-use-range]');
  assert.match(dom.get('[data-time-notice]').textContent, /valid time with Z or an offset/);
  assert.equal(dom.get('#to').value, '2026-10-16T23:00:00');
  // A valid exact timestamp stays as entered, fractional digits included, and shows in each form that has it.
  dom.click('[data-cancel-range]'); dom.open('created');
  dom.edit('#to', '2026-10-17T06:00:00.1234567+01:00'); include(dom, true);
  assert.deepEqual([dom.get('#to-date').value, dom.get('#to-time').value], ['2026-10-17', '06:00:00']);
  dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual(bounds(dom), ['2026-10-14T23:00:00Z', '2026-10-17T06:00:00.1234567+01:00']);
  dom.open('created'); dom.edit('#to', '2026-10-18T00:00:00+01:00'); include(dom, false);
  assert.equal(dom.get('#to-date').value, '2026-10-17');
  dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual(bounds(dom), ['2026-10-14T23:00:00Z', '2026-10-18T00:00:00+01:00']);
  // Typed without times, an end at a day's start shows the inclusive date before it.
  dom.open('created'); dom.edit('#to', '2026-10-17T00:00:00+01:00');
  assert.equal(dom.get('#to-date').value, '2026-10-16');
  // A kept exact bound gives way to a calendar edit on the same bound.
  include(dom, true); dom.edit('#to-time', '06:00'); dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual(bounds(dom), ['2026-10-14T23:00:00Z', '2026-10-17T05:00:00Z']);
  // An exact time of day has no date form: turning times off reads it from its date, the whole day included.
  dom.open('created'); assert.equal(dom.get('#include-time').checked, true);
  dom.edit('#to', '2026-10-17T12:00:00.1234567+01:00'); include(dom, false);
  dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual(bounds(dom), ['2026-10-14T23:00:00Z', '2026-10-17T23:00:00Z']);
});

test('an untouched bound at a repeated time shows its occurrence and can change it', t => {
  const azores = { ...settings, display_timezone: 'Atlantic/Azores' };
  const range = '?' + new URLSearchParams({ from: '2026-10-25T00:00:00Z', to: '2026-10-26T01:00:00Z' });
  const dom = setup(t, range, () => null, azores);
  dom.open('created');
  assert.equal(dom.get('#include-time').checked, false);
  dom.get('#include-time').checked = true; dom.get('#include-time').dispatchEvent(new Event('change'));
  assert.equal(dom.get('[data-occurrence-label="from"]').hidden, false);
  assert.equal(dom.get('#from-occurrence').value, '0');
  dom.edit('#from-occurrence', '1', 'change'); dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], ['2026-10-25T01:00:00Z', '2026-10-26T01:00:00Z']);
  // Reopened, the second occurrence is selected; using it unchanged keeps it.
  dom.open('created');
  assert.equal(dom.get('[data-occurrence-label="from"]').hidden, false);
  assert.equal(dom.get('#from-occurrence').value, '1');
  dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-25T01:00:00Z');
  // Cancel discards a changed occurrence; clearing the date after choosing one leaves the bound blank.
  dom.open('created'); dom.edit('#from-occurrence', '0', 'change'); dom.click('[data-cancel-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-25T01:00:00Z');
  dom.open('created'); assert.equal(dom.get('#from-occurrence').value, '1');
  dom.edit('#from-occurrence', '0', 'change'); dom.edit('#from-date', ''); dom.click('[data-use-range]'); dom.submit();
  assert.deepEqual([dom.applied.at(-1).from, dom.applied.at(-1).to], [null, '2026-10-26T01:00:00Z']);
  // A repeated time with fractional seconds still shows its occurrence.
  const london = setup(t, '?' + new URLSearchParams({ from: '2026-10-25T01:30:00.5Z', to: '2026-10-26T00:00:00Z' }));
  london.open('created');
  assert.equal(london.get('[data-occurrence-label="from"]').hidden, false);
  assert.equal(london.get('#from-occurrence').value, '1');
});

test('an exact edit cannot hide an invalid calendar bound or an unresolved repeated time', t => {
  const dom = setup(t, '?' + new URLSearchParams({ from: '2026-10-24T00:00:00Z', to: '2026-10-26T00:00:00Z' }));
  dom.open('created');
  dom.edit('#from-date', '2026-10-25'); dom.edit('#from-time', '01:30');
  dom.edit('#to', '2026-10-27T00:00:00Z'); dom.click('[data-use-range]');
  assert.match(dom.get('[data-time-notice]').textContent, /occurs twice/);
  dom.edit('#from-occurrence', '1', 'change'); dom.click('[data-use-range]'); dom.submit();
  assert.equal(dom.applied.at(-1).from, '2026-10-25T01:30:00Z');
  assert.equal(dom.applied.at(-1).to, '2026-10-27T00:00:00Z');
});

test('invalid exact text on one bound remains invalid after editing the other calendar bound', t => {
  const dom = setup(t, '?' + new URLSearchParams({ from: '2026-10-17T00:00:00Z', to: '2026-10-18T00:00:00Z' }));
  dom.open('created'); dom.edit('#from', 'invalid'); dom.edit('#to-date', '2026-10-19');
  dom.click('[data-use-range]');
  assert.match(dom.get('[data-time-notice]').textContent, /valid time with Z or an offset/);
  assert.equal(dom.get('#from').value, 'invalid');
});

test('keyboard Load more follows new choices and respects focus moved during the request', async t => {
  const dom = filtersDOM(settings), second = deferred(), third = deferred();
  const page = (id, next) => ({ ...envelope([{ folder_id: id, name: `Folder ${id}`, description: null }]),
    meta: { ...envelope().meta, from: null, to: null, limit: settings.limits.default_limit,
      sort: 'name', direction: 'asc', has_more: next !== null, next_cursor: next } });
  let calls = 0;
  const filters = mountFilters(dom.root, { metadata: settings, appBase: '/dashboard/app/', api: {
    get: () => [Promise.resolve(page('1', 'second')), second.promise, third.promise][calls++],
  } });
  t.after(() => filters.dispose());
  dom.open('folder'); await settled();
  const more = dom.get('[data-catalog-more="folder"]'), input = dom.get('#folder-search');
  more.focus(); more.click();
  assert.equal(more.getAttribute('aria-disabled'), 'true');
  assert.notEqual(more.disabled, true, 'Native disabling would blur the request control');
  input.focus(); second.resolve(page('2', 'third')); await settled();
  assert.equal(dom.document.activeElement, input);
  more.focus(); more.click(); third.resolve(page('3', null)); await settled();
  assert.equal(more.hidden, true);
  assert.equal(dom.document.activeElement.textContent, 'Folder 3');
});

test('after a denied Load more, Retry lists the folders again from the first and can continue', async t => {
  // Full-review R-05: Retry used to show only the later page, as the complete catalog.
  const dom = filtersDOM(settings), cursors = [];
  const page = (id, next) => ({ ...envelope([{ folder_id: id, name: `Folder ${id}`, description: null }]),
    meta: { ...envelope().meta, from: null, to: null, limit: settings.limits.default_limit,
      sort: 'name', direction: 'asc', has_more: next !== null, next_cursor: next } });
  let deny = true;
  const filters = mountFilters(dom.root, { metadata: settings, appBase: '/dashboard/app/', api: { async get(kind, { params }) {
    cursors.push(params.cursor);
    if (params.cursor === 'second' && deny) { deny = false; throw new ApiError('http', { status: 403 }); }
    return params.cursor === 'second' ? page('2', null) : page('1', 'second');
  } } });
  t.after(() => filters.dispose());
  dom.open('folder'); await settled();
  const choices = dom.get('[data-catalog-choices="folder"]'), more = dom.get('[data-catalog-more="folder"]');
  const retry = dom.get('[data-catalog-retry="folder"]');
  more.focus(); more.click(); await settled();
  assert.deepEqual([choices.children.length, retry.hidden, more.hidden], [0, false, true]);
  assert.equal(dom.document.activeElement, retry);
  retry.click();
  assert.equal(dom.document.activeElement, dom.get('#folder-search'), 'Retry hides itself: focus stays visible');
  await settled();
  assert.deepEqual(choices.children.map(button => button.textContent), ['Folder 1']);
  assert.equal(more.hidden, false, 'the rest of the catalog can still be loaded');
  more.click(); await settled();
  assert.deepEqual(choices.children.map(button => button.textContent), ['Folder 1', 'Folder 2']);
  assert.deepEqual(cursors, [null, 'second', null, 'second']);
});

test('Today is hidden while it is longer than the maximum and refused once it grows past it', t => {
  // Full-review R-07: Today uses the server-anchored time and the display zone, as the page does when it reads.
  const short = { ...settings, display_timezone: 'UTC', limits: { ...settings.limits, max_range_hours: 12, default_range_hours: 12 } };
  let now = '2026-10-17T11:00:00Z';
  const mountAt = query => {
    const dom = filtersDOM(short, query), applied = [];
    const filters = mountFilters(dom.root, { metadata: short, appBase: '/dashboard/app/', serverTime: () => now,
      onApplied: (selection, options) => applied.push({ ...selection, options }), api: { get: async () => envelope() } });
    t.after(() => filters.dispose());
    return { dom, applied, today: dom.get('[data-created-preset="today"]'), notice: dom.get('[data-time-notice]') };
  };
  const { dom, applied, today, notice } = mountAt('');
  dom.open('created');
  assert.equal(today.hidden, false);
  assert.equal(today.autofocus, true);
  // At the cap itself Today is accepted, and its first read uses the time it was checked at.
  now = '2026-10-17T12:00:00Z';
  today.click();
  assert.deepEqual([applied.at(-1).created, applied.at(-1).options], ['today', { serverTime: '2026-10-17T12:00:00Z' }]);
  // Choosing the applied Today again reads again (a Today that failed recovers), at the time of that click.
  now = '2026-10-17T11:00:00Z';
  dom.open('created'); today.click();
  assert.deepEqual([applied.at(-1).created, applied.at(-1).options], ['today', { serverTime: '2026-10-17T11:00:00Z' }]);
  dom.open('created');
  const before = applied.length;
  now = '2026-10-17T12:00:01Z';
  today.click();
  assert.equal(notice.textContent, 'Today is now longer than the 12-hour maximum. Choose another period.');
  assert.equal(applied.length, before, 'nothing applied');
  dom.close(); dom.open('created');
  // The applied Today has now grown too long: hidden, and the panel says why.
  assert.deepEqual([today.hidden, notice.textContent], [true, 'Today is now longer than the 12-hour maximum. Choose another period.']);
  // The panel's autofocus moves to the first preset it shows (here Custom: the rolling presets exceed 12 hours).
  const shown = dom.form.querySelectorAll('[data-created-preset]').filter(button => !button.hidden);
  assert.deepEqual(shown.map(button => button.dataset.createdPreset), ['custom']);
  assert.deepEqual([today.autofocus, shown[0].autofocus], [false, true]);

  const restored = mountAt('?created=today');
  restored.dom.open('created');
  assert.equal(restored.today.hidden, true);
  assert.match(restored.notice.textContent, /^Today is now longer than the 12-hour maximum/);
});

test('unchanged closes send nothing; status Done, outside pointer and keyboard focus each commit once', t => {
  const dom = setup(t);
  dom.open('status'); dom.close(); dom.open('created'); dom.close();
  assert.equal(dom.applied.length, 1); assert.equal(dom.calls.length, 0);
  for (const via of ['done','pointer','focus']) {
    dom.open('status');
    const status = dom.get('#status'), box = status.children[1];
    box.checked = !box.checked; status.dispatchEvent(new Event('change'));
    const before = dom.applied.length, outside = dom.document.createElement('button');
    if (via === 'done') dom.click('[data-status-done]');
    else if (via === 'pointer') dom.get('[data-filter-panel="status"]').hidePopover();
    else { outside.focus(); dom.document.dispatchEvent(eventAt('focusin', outside)); }
    assert.equal(dom.applied.length, before + 1, via);
    assert.equal(dom.document.activeElement, via === 'focus' ? outside : dom.get('[data-open-filter="status"]'), via);
    dom.close(); assert.equal(dom.applied.length, before + 1, 'Second close is inert');
  }
});

test('Escape discards Status changes, restores checked values and focus, and cannot leak into a later commit', t => {
  const dom = setup(t, '?status=1');
  const applied = dom.applied.at(-1), query = dom.window.location.search;
  dom.open('status');
  const status = dom.get('#status');
  status.children[1].checked = false; status.children[2].checked = true;
  status.dispatchEvent(new Event('change'));
  const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' });
  dom.document.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(dom.applied.length, 1);
  assert.equal(dom.window.location.search, query);
  assert.equal(!dom.get('[data-filter-panel="status"]').matches(':popover-open'), true);
  assert.equal(dom.document.activeElement, dom.get('[data-open-filter="status"]'));
  dom.open('status');
  assert.deepEqual(status.children.filter(node => node.checked).map(node => node.value), ['1']);
  dom.close(); assert.equal(dom.applied.length, 1);
  dom.select({ limit: 100 });
  assert.deepEqual(dom.applied.at(-1).status, applied.status);
});

test('custom inputs prefill the current effective preset window and preserve exact fractional bounds', t => {
  const from = '2026-10-16T16:00:00.1234567Z', to = '2026-10-17T16:00:00.1234567Z';
  const dom = setup(t, '?created=24h', () => ({ from, to }));
  dom.open('created'); dom.click('[data-created-preset="custom"]');
  assert.equal(dom.get('#from-date').value, '2026-10-16');
  assert.equal(dom.get('#from-time').value, '17:00:00');
  assert.equal(dom.get('#to-date').value, '2026-10-17');
  assert.equal(dom.get('#to-time').value, '17:00:00');
  assert.equal(dom.get('#include-time').checked, true);
  dom.click('[data-use-range]');
  assert.equal(dom.applied.length, 2);
  assert.equal(dom.applied.at(-1).created, null);
  assert.equal(dom.applied.at(-1).from, from); assert.equal(dom.applied.at(-1).to, to);
  assert.equal(dom.window.location.searchParams.has('created'), false);
});

test('table headers toggle aria-sort, column-less URL orders load unmarked and page sizes retain arbitrary URL limits', t => {
  const custom = metadata(); custom.execution_sorts.push('ended_at','environment','logging_level');
  const dom = setup(t, '?limit=37', () => null, custom);
  const get = selector => dom.root.querySelector(selector);
  const size = get('[data-order="limit"]');
  assert.deepEqual(size.children.map(option => option.value), ['25','37','50','100','200']);
  assert.equal(size.value, '37');
  const id = get('[data-sort="execution_id"]'), created = get('[data-sort="created_at"]');
  assert.equal(id.parentElement.getAttribute('aria-sort'), 'descending');
  created.click(); assert.equal(created.parentElement.getAttribute('aria-sort'), 'descending');
  assert.equal(id.parentElement.getAttribute('aria-sort'), null);
  created.click(); assert.equal(created.parentElement.getAttribute('aria-sort'), 'ascending');
  assert.equal(get('[data-order="sort"]'), null, 'no Sort select');
  // The API keeps orders without a column; a link that names one still loads it, and no header claims it.
  for (const key of ['ended_at','environment','logging_level']) {
    const linked = setup(t, `?sort=${key}&direction=asc`, () => null, custom);
    assert.deepEqual([linked.applied.at(-1).sort, linked.applied.at(-1).direction], [key, 'asc']);
    for (const button of linked.root.querySelectorAll('[data-sort]')) assert.equal(button.parentElement.getAttribute('aria-sort'), null);
  }
  size.value = '100'; size.dispatchEvent(new Event('change'));
  assert.equal(dom.applied.at(-1).limit, 100);
  assert.equal(dom.window.location.searchParams.get('limit'), '100');
  const narrow = metadata(); narrow.limits.max_limit = 30; narrow.limits.default_limit = 17;
  const limited = setup(t, '', () => null, narrow).root.querySelector('[data-order="limit"]');
  assert.deepEqual(limited.children.map(option => option.value), ['17','25']);
});

test('new numeric and time header sorts start descending; name and category sorts start ascending', t => {
  const custom = metadata();
  custom.execution_sorts = ['execution_id','created_at','started_at','duration_seconds','warning_count','error_count',
    'project_name','package_name','status'];
  const dom = setup(t, '', () => null, custom);
  for (const [key, direction] of [['created_at','desc'], ['started_at','desc'], ['duration_seconds','desc'],
    ['warning_count','desc'], ['error_count','desc'], ['execution_id','desc'], ['project_name','asc'],
    ['package_name','asc'], ['status','asc']]) {
    const header = dom.root.querySelector(`[data-sort="${key}"]`);
    header.click();
    assert.equal(dom.applied.at(-1).sort, key);
    assert.equal(dom.applied.at(-1).direction, direction, key);
    assert.equal(header.parentElement.getAttribute('aria-sort'), direction === 'desc' ? 'descending' : 'ascending');
    header.click();
    assert.equal(dom.applied.at(-1).direction, direction === 'desc' ? 'asc' : 'desc', key);
  }
});

test('row scopes set folder and project together and selection links apply status filters once', t => {
  const dom = setup(t, '?folder=Old&project=Old');
  dom.select({ folder, project });
  assert.equal(dom.applied.at(-1).folder, folder); assert.equal(dom.applied.at(-1).project, project);
  dom.select({ folder: 'Another' }); assert.equal(dom.applied.at(-1).project, null);
  const before = dom.applied.length;
  dom.select({ status: [2] }); dom.select({ status: [2] });
  assert.equal(dom.applied.length, before + 1);
  assert.equal(dom.window.location.searchParams.get('status'), '2');
});

function eventAt(type, target) {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

test('clicking a card/header/scope with an open Status draft commits one merged change', t => {
  for (const changes of [{ status: [2] }, { sort: 'created_at', direction: 'asc' }, { folder, project }]) {
    const dom = setup(t); dom.open('status');
    const status = dom.get('#status'); status.children[1].checked = true; status.dispatchEvent(new Event('change'));
    const action = dom.document.createElement('a'); action.dataset.selectionLink = '';
    const pointer = eventAt('pointerdown', action); dom.document.dispatchEvent(pointer);
    assert.equal(pointer.defaultPrevented, false, 'Native pointer focus is allowed; the draft waits for activation');
    dom.get('[data-filter-panel="status"]').hidePopover();
    assert.equal(dom.applied.length, 1);
    dom.select(changes); dom.document.dispatchEvent(eventAt('click', action));
    assert.equal(dom.applied.length, 2);
    assert.deepEqual(dom.applied.at(-1).status, changes.status ?? [1]);
  }
});

test('a timeline drill with an open Status draft commits status and bucket range once', t => {
  const dom = setup(t); dom.open('status');
  const status = dom.get('#status'); status.children[1].checked = true; status.dispatchEvent(new Event('change'));
  const drill = dom.document.createElement('button'); drill.dataset.selectionAction = '';
  const pointer = eventAt('pointerdown', drill); dom.document.dispatchEvent(pointer);
  assert.equal(pointer.defaultPrevented, false, 'the chart can receive focus before its merged drill');
  dom.get('[data-filter-panel="status"]').hidePopover();
  assert.equal(dom.applied.length, 1);
  const range = { created: null, from: '2026-10-17T00:00:00.0000000Z', to: '2026-10-17T05:00:00.0000000Z' };
  dom.select(range); dom.document.dispatchEvent(eventAt('click', drill));
  assert.equal(dom.applied.length, 2);
  assert.deepEqual([dom.applied.at(-1).status, dom.applied.at(-1).from, dom.applied.at(-1).to], [[1], range.from, range.to]);
});

test('a single timeline click keeps the Status draft visible and cancellable or committable', t => {
  for (const finish of ['Escape', 'Done', 'focused Done', 'outside focus']) {
    const dom = setup(t); dom.open('status');
    const status = dom.get('#status'), panel = dom.get('[data-filter-panel="status"]');
    status.children[1].checked = true; status.dispatchEvent(new Event('change'));
    const bar = dom.document.createElement('g'); bar.dataset.selectionAction = '';
    dom.document.dispatchEvent(eventAt('pointerdown', bar));
    bar.focus();
    panel.hidePopover();
    dom.document.dispatchEvent(eventAt('click', bar));
    assert.equal(panel.matches(':popover-open'), true, 'the uncommitted draft stays visible after a lone chart click');
    assert.equal(dom.applied.length, 1);
    assert.equal(dom.window.location.search, '');
    assert.equal(status.children[1].checked, true);
    assert.equal(dom.document.activeElement, bar, 'restoring the picker preserves the chart activation focus');
    assert.equal(dom.get('[data-filter-notice]').textContent, 'Close Status to apply; Escape cancels.');
    if (finish === 'Escape') {
      const escape = eventAt('keydown', dom.document.activeElement);
      Object.defineProperty(escape, 'key', { value: 'Escape' });
      dom.document.dispatchEvent(escape);
      assert.equal(escape.defaultPrevented, true);
      assert.equal(dom.applied.length, 1);
      assert.equal(dom.window.location.search, '');
      assert.equal(status.children[1].checked, false);
    } else {
      if (finish === 'focused Done') dom.get('[data-status-done]').focus();
      if (finish.endsWith('Done')) dom.click('[data-status-done]');
      else dom.document.dispatchEvent(eventAt('focusin', bar));
      assert.equal(dom.applied.length, 2);
      assert.deepEqual(dom.applied.at(-1).status, [1]);
      assert.equal(dom.window.location.searchParams.get('status'), '1');
    }
    // F003: Done, focused or not, returns focus to the Status trigger, not to the chart point.
    assert.equal(dom.document.activeElement, finish === 'outside focus' ? bar : dom.get('[data-open-filter="status"]'), finish);
    assert.equal(panel.matches(':popover-open'), false);
    assert.equal(dom.get('[data-filter-notice]').textContent, '');
    dom.select({ limit: 100 });
    assert.deepEqual(dom.applied.at(-1).status, finish === 'Escape' ? [] : [1], 'no hidden draft can leak later');
  }
});

test('a canceled selection pointer leaves Status open and allows a later keyboard close', t => {
  for (const action of ['selectionAction', 'selectionLink', 'sort', 'executionLink', 'timelineToggle', 'resetFilters']) {
    const dom = setup(t); dom.open('status');
    const status = dom.get('#status'), panel = dom.get('[data-filter-panel="status"]');
    status.children[1].checked = true; status.dispatchEvent(new Event('change'));
    const target = dom.document.createElement('button'); target.dataset[action] = '';
    dom.document.dispatchEvent(eventAt('pointerdown', target));
    dom.document.dispatchEvent(eventAt('pointercancel', target));
    assert.equal(panel.matches(':popover-open'), true);
    assert.equal(dom.applied.length, 1, 'canceling a pointer does not submit Status');
    dom.document.dispatchEvent(eventAt('focusin', target));
    assert.equal(panel.matches(':popover-open'), false, 'keyboard focus can close after a canceled pointer');
    assert.equal(dom.applied.length, 2);
    assert.deepEqual(dom.applied.at(-1).status, [1]);
  }
});

test('a timeline double click keeps an open Status draft through its first click', t => {
  const dom = setup(t); dom.open('status');
  const status = dom.get('#status'); status.children[1].checked = true; status.dispatchEvent(new Event('change'));
  const bar = dom.document.createElement('g'); bar.dataset.selectionAction = '';
  for (const type of ['pointerdown', 'click', 'pointerdown', 'click']) {
    dom.document.dispatchEvent(eventAt(type, bar));
    if (type === 'pointerdown') { bar.focus(); dom.get('[data-filter-panel="status"]').hidePopover(); }
    else assert.equal(dom.get('[data-filter-panel="status"]').matches(':popover-open'), true);
  }
  assert.equal(dom.applied.length, 1, 'no commit before the dblclick drill');
  assert.equal(dom.document.activeElement, bar, 'the drill can move focus from the chart to the list');
  const range = { created: null, from: '2026-10-17T00:00:00.0000000Z', to: '2026-10-17T05:00:00.0000000Z' };
  dom.select(range);
  assert.equal(dom.applied.length, 2);
  assert.deepEqual([dom.applied.at(-1).status, dom.applied.at(-1).from], [[1], range.from]);
});

test('a detail link consumes closing Status into its URL before rows can be cleared', t => {
  for (const activation of ['click','auxclick']) {
    for (const fragment of ['', '#events/errors', '#events/warnings']) {
    const dom = setup(t, '?created=24h'); dom.open('status');
    const status = dom.get('#status'); status.children[2].checked = true; status.dispatchEvent(new Event('change'));
    const link = dom.document.createElement('a'); link.dataset.executionLink = ''; link.dataset.executionId = '17';
    link.href = '/dashboard/app/executions/17' + fragment;
    const pointer = eventAt('pointerdown', link); dom.document.dispatchEvent(pointer);
    assert.equal(pointer.defaultPrevented, false); assert.equal(dom.applied.length, 1);
    dom.get('[data-filter-panel="status"]').hidePopover();
    assert.equal(dom.applied.length, 1, 'Native light dismiss must not consume the activation target');
    const click = eventAt(activation, link); dom.document.dispatchEvent(click);
    assert.equal(click.defaultPrevented, false, 'Native link activation remains available');
    assert.equal(dom.applied.length, 2); assert.deepEqual(dom.applied.at(-1).status, [2]);
    const url = new URL(link.getAttribute('href'), dom.window.location.origin);
    assert.equal(url.hash, fragment, 'Status commit preserves the event category');
    const returned = readOverviewReturn(url.search, { metadata: settings, appBase: '/dashboard/app/', origin: dom.window.location.origin });
    assert.deepEqual(parseSelection(new URL(returned.href, dom.window.location.origin).search, settings).status, [2]);
    assert.equal(returned.selection.created, '24h');
    }
  }
});

test('a fragment-only history entry keeps the applied selection; a changed query still restores', t => {
  const dom = setup(t, search(folder, project));
  const applied = dom.applied.length;
  dom.window.dispatchEvent(new Event('popstate'));
  assert.equal(dom.applied.length, applied, 'same query: nothing is re-applied');
  dom.restore('?status=2');
  assert.equal(dom.applied.length, applied + 1);
  assert.deepEqual([...dom.applied.at(-1).status], [2]);
  dom.restore('?status=bad'); assert.equal(dom.applied.at(-1), null);
  // No selection is applied, so no column is marked sorted.
  for (const button of dom.root.querySelectorAll('[data-sort]')) assert.equal(button.parentElement.getAttribute('aria-sort'), null);
  dom.window.dispatchEvent(new Event('popstate'));
  assert.equal(dom.applied.at(-1), null, 'an invalid URL is still reported on every entry');
});

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the default range reads in days and exact timestamps sit under a closed Advanced disclosure', () => {
  const settings = metadata();
  settings.limits = { ...settings.limits, default_range_hours: 360 };
  const dom = filtersDOM(settings);
  const filters = mountFilters(dom.root, { metadata: settings, appBase: '/app/', effectiveWindow: () => null,
    onApplied: () => {}, api: { get: async () => envelope([]) } });
  assert.equal(dom.get('[data-created-preset="default"]'), null);
  assert.equal(dom.get('[data-filter-label="created"]').textContent, 'Last 15 days');
  filters.dispose?.();
  const html = source('../../dashboard/templates/app/index.html');
  assert.match(html, /<details class="exact-times"><summary>Advanced: exact timestamps<\/summary>/);
  assert.doesNotMatch(html, /<details class="exact-times" open/);
});

const templates = new URL('../../dashboard/templates/app/', import.meta.url);
const readTemplate = name => readFileSync(new URL(name, templates), 'utf8');
const overview = readTemplate('index.html'), historyPanel = readTemplate('history-panel.html');

test('picker fields have native clear buttons and only folder and project retain an All choice', () => {
  assert.match(overview, /\{% for kind in \['folder', 'project'\] %\}/);
  assert.match(overview, /data-all-scope="\{\{ kind \}\}">All \{\{ kind \}\}s<\/button>/);
  assert.doesNotMatch(overview, /data-all-scope="package"/);
  for (const label of ['Clear search', 'Clear package name']) {
    const field = new RegExp(`<div class="picker-field">\\s*<input[^>]+>\\s*` +
      `<button type="button" data-clear-picker="[^"]+" aria-label="${label}" hidden>[^<]+</button>\\s*</div>`);
    assert.match(overview, field);
  }
  for (const [key, label] of [['from', 'From'], ['to', 'To']]) {
    assert.match(overview, new RegExp(`<div><label for="${key}">[^<]+</label><span class="clear-field"><input id="${key}" type="text"[^>]*>` +
      `<button type="button" data-clear-exact="${key}" aria-label="Clear ${label} timestamp" hidden>×</button></span></div>`));
  }
});

function mount(t, hours = 24, maximum = 4320) {
  const settings = metadata();
  settings.limits = { ...settings.limits, default_range_hours: hours, max_range_hours: maximum };
  const dom = filtersDOM(settings), applied = [];
  const filters = mountFilters(dom.root, { metadata: settings, appBase: '/dashboard/app/',
    onApplied: selection => applied.push(selection), api: { get: async () => envelope([]) } });
  t.after(filters.dispose);
  return { ...dom, applied, settings, filters };
}

for (const [hours, label, pressed] of [[24, 'Last 24 hours', '24h'], [168, 'Last 7 days', '7d'],
  [360, 'Last 15 days', null], [25, 'Last 25 hours', null], [720, 'Last 30 days', '30d'], [4320, 'Last 180 days', '180d']]) {
  test(`${hours} default hours: trigger label, matching pressed preset and absent range URL`, t => {
    const dom = mount(t, hours);
    assert.equal(rangeLabel(dom.applied[0], 'Europe/London', hours), label);
    assert.equal(dom.get('[data-filter-label="created"]').textContent, label);
    assert.equal(dom.get('[data-open-filter="created"]').getAttribute('aria-label'), `Created: ${label}`);
    dom.get('[data-open-filter="created"]').click();
    const buttons = dom.form.querySelectorAll('[data-created-preset]');
    assert.deepEqual(buttons.map(button => button.dataset.createdPreset), ['today', '24h', '7d', '30d', '180d', 'custom']);
    assert.deepEqual(buttons.filter(button => button.getAttribute('aria-pressed') === 'true')
      .map(button => button.dataset.createdPreset), pressed ? [pressed] : []);
    assert.equal(dom.document.activeElement, dom.get('[data-created-preset="today"]'));
    assert.equal(dom.get('[data-created-preset="default"]'), null);
    assert.equal(dom.applied[0].created, null);
    assert.equal(dom.applied[0].from, null);
    assert.equal(dom.applied[0].to, null);
    assert.equal(dom.window.location.search.includes('created='), false);
  });
}

test('explicit preset selection and Reset keep the existing URL semantics and pressed state', t => {
  const dom = mount(t);
  dom.get('[data-open-filter="created"]').click();
  dom.get('[data-created-preset="7d"]').click();
  assert.equal(dom.applied.at(-1).created, '7d');
  assert.equal(dom.window.location.search, '?created=7d');
  dom.get('[data-open-filter="created"]').click();
  assert.equal(dom.get('[data-created-preset="7d"]').getAttribute('aria-pressed'), 'true');
  dom.get('[data-reset-filters]').click();
  assert.equal(dom.window.location.search, '');
  assert.equal(dom.get('[data-filter-label="created"]').textContent, 'Last 24 hours');
  dom.get('[data-open-filter="created"]').click();
  assert.equal(dom.get('[data-created-preset="24h"]').getAttribute('aria-pressed'), 'true');
});

test('an empty custom range reports the concise error and never applies it', t => {
  const dom = mount(t);
  dom.get('[data-open-filter="created"]').click();
  dom.get('[data-created-preset="custom"]').click();
  dom.get('[data-use-range]').click();
  assert.equal(dom.get('[data-time-notice]').textContent, 'Choose at least one date.');
  assert.equal(dom.applied.length, 1);
  assert.equal(dom.get('[data-created-preset="custom"]').getAttribute('aria-pressed'), 'true');
});

test('dates in the wrong order are named as such, and so is a period that is empty or too long', t => {
  const dom = mount(t, 24, 744), notice = dom.get('[data-time-notice]');
  const edit = (selector, value) => { dom.get(selector).value = value; dom.get(selector).dispatchEvent(new Event('input')); };
  const use = () => { dom.get('[data-use-range]').click(); return notice.textContent; };
  dom.get('[data-open-filter="created"]').click(); dom.get('[data-created-preset="custom"]').click();
  edit('#from-date', '2026-10-17'); edit('#to-date', '2026-10-01');
  assert.equal(use(), 'Choose an end date on or after the start date.');
  edit('#from-date', '2026-08-01');
  assert.equal(use(), 'The period can be at most 744 hours.');
  edit('#from', '2026-10-17T00:00:00Z'); edit('#to', '2026-10-17T00:00:00Z');
  assert.equal(use(), 'The end must be after the start.');
  assert.equal(dom.applied.length, 1);
  const hourly = mount(t, 1, 1);
  hourly.get('[data-open-filter="created"]').click(); hourly.get('[data-created-preset="custom"]').click();
  hourly.get('#from-date').value = '2026-10-17'; hourly.get('#from-date').dispatchEvent(new Event('input'));
  hourly.get('#to-date').value = '2026-10-17'; hourly.get('#to-date').dispatchEvent(new Event('input'));
  hourly.get('[data-use-range]').click();
  assert.equal(hourly.get('[data-time-notice]').textContent, 'The period can be at most 1 hour.');
});

test('the capped 180-day preset leaves the flow while the remaining presets keep their order', async t => {
  const dom = mount(t, 24, 744);
  const buttons = dom.form.querySelectorAll('[data-created-preset]');
  assert.deepEqual(buttons.filter(button => !button.hidden).map(button => button.dataset.createdPreset),
    ['today', '24h', '7d', '30d', 'custom']);
  assert.equal(dom.get('[data-created-preset="180d"]').disabled, true);
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, '.creation-presets', 'display', 'grid');
  await expectStyle(assert, sheet, '.creation-presets', 'grid-template-columns',
    'repeat(auto-fit, minmax(min(100%, max(10rem, calc((100% - 0.4rem) / 2))), 1fr))');
  await expectStyle(assert, sheet, '.creation-presets', 'gap', '0.4rem');
  await expectStyle(assert, sheet, '.creation-presets > button', 'white-space', 'nowrap');
  await expectStyle(assert, sheet, '.catalog-choice[aria-pressed="true"]', 'background', 'var(--sd-action-soft)');
  await expectStyle(assert, sheet, '[hidden]', 'display', 'none !important');
});

test('a filter mount missing a node throws and leaves no listener behind', t => {
  const count = activeListeners(t);
  // The form's main nodes are checked first; a panel control missing later fails after other listeners were added.
  for (const [missing, error] of [['[data-order-notice]', /Missing filter markup/], ['[data-recover-filters]', /Missing filter markup/],
    ['[data-filter-label="folder"]', /Missing filter markup/], ['[data-open-filter="created"]', /Missing filter markup/],
    ['[data-package-status]', /Missing filter markup/], ['[data-catalog-more="project"]', /Missing filter markup/],
    ['[data-use-range]', /Missing created range markup/], ['[data-time-help]', /Missing created range markup/],
    ['[data-custom-window]', /Missing created range markup/], ['[data-time-fields]', /Missing created range markup/],
    ['[data-occurrence-label="from"]', /Missing created range markup/], ['[data-occurrence-label="to"]', /Missing created range markup/],
    ...['from', 'to'].flatMap(key => ['0', '1'].map(value => [`#${key}-occurrence option ${value}`, /Missing created range markup/])),
    ['[data-status-done]', TypeError]]) {
    const dom = filtersDOM(settings, ''), form = dom.root.querySelector('#overview-filters');
    const option = /^(#\w+-occurrence) option (\d)$/.exec(missing);
    if (option) {
      const select = form.querySelector(option[1]);
      select.children = select.children.filter(node => node.value !== option[2]);
    }
    for (const node of [dom.root, form]) {
      const query = node.querySelector.bind(node);
      node.querySelector = selector => selector === missing ? null : query(selector);
    }
    const before = count();
    assert.throws(() => mountFilters(dom.root, { metadata: settings, appBase: '/dashboard/app/', api: { get: async () => envelope() } }),
      error, missing);
    assert.equal(count(), before, `${missing}: every listener is removed`);
  }
});

test('a filter mount whose first apply throws reports that error and leaves no listener or observer behind', t => {
  const count = activeListeners(t), dom = filtersDOM(settings, ''), before = count(), observed = [];
  dom.window.ResizeObserver = class { observe() {} disconnect() { observed.push('disconnected'); } };
  const failure = new Error('applied failed');
  assert.throws(() => mountFilters(dom.root, { metadata: settings, appBase: '/dashboard/app/',
    api: { get: async () => envelope() }, onApplied: () => { throw failure; } }), error => error === failure);
  assert.equal(count(), before);
  assert.deepEqual(observed, ['disconnected']);
});

// The pointer goes down, the popover closes itself and the control takes the focus, all before the click.
function press(dom, target) {
  dom.document.dispatchEvent(eventAt('pointerdown', target));
  dom.get('[data-filter-panel="status"]').hidePopover();
  dom.document.dispatchEvent(eventAt('focusin', target));
}
function draftStatus(dom, index) {
  dom.open('status');
  const status = dom.get('#status'); status.children[index].checked = true; status.dispatchEvent(new Event('change'));
}

test('Timeline takes its click before an open Status draft applies', t => {
  const dom = setup(t); draftStatus(dom, 1);
  const toggle = dom.document.createElement('button'); toggle.dataset.timelineToggle = '';
  press(dom, toggle);
  assert.equal(dom.applied.length, 1, 'the list on view stays until the click');
  dom.document.dispatchEvent(eventAt('click', toggle));
  assert.equal(dom.applied.length, 2);
  assert.deepEqual(dom.applied.at(-1).status, [1]);
});

test('Reset drops an open Status draft without applying it first', t => {
  const dom = setup(t, '?' + new URLSearchParams({ folder, sort: 'created_at' })), pushed = t.mock.method(dom.window.history, 'pushState');
  draftStatus(dom, 1);
  const reset = dom.get('[data-reset-filters]');
  press(dom, reset); reset.click(); dom.document.dispatchEvent(eventAt('click', reset));
  assert.equal(dom.applied.length, 1, 'the filters are as before, so nothing is read');
  assert.equal(pushed.mock.callCount(), 0);
  assert.equal(dom.get('#status').children[1].checked, false);
});

test('the status of a last run ends the No run list; Escape brings it back, Reset leaves it and keeps the view', t => {
  const none = '?view=packages&run=none', dom = setup(t, none);
  draftStatus(dom, 1);
  const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' });
  dom.document.dispatchEvent(event);
  dom.select({ limit: 100 });
  assert.equal(dom.window.location.search, '?view=packages&run=none&limit=100');
  draftStatus(dom, 1); dom.close();
  assert.equal(dom.window.location.search, '?view=packages&status=1&limit=100');
  dom.select({ run: 'none', status: [] });
  dom.get('[data-reset-filters]').click();
  assert.equal(dom.window.location.search, '?view=packages&limit=100');
  const ticked = setup(t, none);
  draftStatus(ticked, 1);
  ticked.get('#status').children[1].checked = false; ticked.get('#status').dispatchEvent(new Event('change'));
  ticked.close();
  assert.equal(ticked.window.location.search, none, 'a status ticked and taken back leaves the list');
});

test('the list on view, asked for again, drops an open Status draft and keeps its order', t => {
  const search = '?view=packages&run=none&sort=package_name&direction=asc', dom = setup(t, search), reads = dom.applied.length;
  draftStatus(dom, 1);
  dom.select(dom.applied.at(-1));
  assert.deepEqual([dom.window.location.search, dom.applied.length], [search, reads]);
});

test('with an open Status draft, a folder of the No run list leaves that list and a History leads back to the new one', t => {
  const dom = setup(t, '?view=packages&run=none');
  draftStatus(dom, 1);
  const link = dom.document.createElement('a'); link.dataset.selectionLink = '';
  link.href = '/dashboard/app/?view=packages&run=none&folder=A&project=B'; link.setAttribute('href', link.href);
  press(dom, link); dom.document.dispatchEvent(eventAt('auxclick', link));
  assert.equal(link.getAttribute('href'), '/dashboard/app/?view=packages&folder=A&project=B&status=1');
  const other = setup(t, '?view=packages&run=none');
  draftStatus(other, 1);
  const history = other.document.createElement('a'); history.dataset.historyLink = '';
  history.href = '/dashboard/app/history?match=exact&folder=A+b&overview=%3Fview%3Dpackages%26run%3Dnone'; history.setAttribute('href', history.href);
  press(other, history); other.document.dispatchEvent(eventAt('click', history));
  assert.equal(history.getAttribute('href'), '/dashboard/app/history?match=exact&folder=A+b&overview=%3Fview%3Dpackages%26status%3D1');
  assert.equal(other.window.location.search, '?view=packages&status=1');
});

test('a folder or project opened in another tab takes the Status draft with it, a card keeps its own statuses', t => {
  for (const [card, expected] of [[false, [1]], ['statusCard', [2]], ['ownStatus', [2]]]) for (const activation of ['click', 'auxclick']) {
    const dom = setup(t); draftStatus(dom, 1);
    const link = dom.document.createElement('a'); link.dataset.selectionLink = '';
    if (card) link.dataset[card] = 'running';
    const query = new URLSearchParams({ folder, project, sort: 'created_at', ...card ? { status: '2' } : {} });
    link.href = `/dashboard/app/?${query}`; link.setAttribute('href', link.href);
    press(dom, link); dom.document.dispatchEvent(eventAt(activation, link));
    assert.deepEqual(dom.applied.at(-1).status, [1]);
    const opened = parseSelection(new URL(link.getAttribute('href'), dom.window.location.origin).search, settings);
    assert.deepEqual(opened, { ...parseSelection(`?${query}`, settings), status: expected });
  }
});

test('Enter during a catalog search that is being read leaves it alone', async t => {
  const dom = filtersDOM(settings), reads = [];
  const filters = mountFilters(dom.root, { metadata: settings, appBase: '/dashboard/app/', effectiveWindow: () => null, onApplied() {},
    api: { get: (kind, { params, signal }) => { const wait = deferred(); reads.push({ params, signal }); return wait.promise; } } });
  t.after(() => filters.dispose());
  const enter = () => dom.get('#folder-search').dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' }));
  dom.open('folder'); dom.edit('#folder-search', 'Fol'); enter();
  const count = reads.length;
  enter(); await settled();
  assert.equal(reads.length, count); assert.equal(reads.at(-1).signal.aborted, false);
  dom.edit('#folder-search', 'Fold'); enter();
  assert.equal(reads.length, count + 1, 'other text is read'); assert.equal(reads.at(-2).signal.aborted, true);
});
