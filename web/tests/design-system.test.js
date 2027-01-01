import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { expectStyle, loadStylesheet, sharedStyles, styles as css, stylesheet, treeStyles } from './css-rules.js';
import { mountFilters } from '../src/filters.js';
import { statusChoiceOrder } from '../src/overview-screen.js';
import { historySorts } from '../src/history.js';
import { mountThemeChoice } from '../src/ui.js';
import { envelope, metadata } from './fixtures.js';
import { filtersDOM } from './filters-dom.js';

const settled = () => new Promise(resolve => setImmediate(resolve));

function storage({ fail = false, initial = {} } = {}) {
  const values = new Map(Object.entries(initial));
  const guard = () => { if (fail) throw new Error('storage blocked'); };
  return { values, getItem: key => { guard(); return values.has(key) ? values.get(key) : null; },
    setItem: (key, value) => { guard(); values.set(key, String(value)); }, removeItem: key => { guard(); values.delete(key); } };
}
function themeDOM(localStorage) {
  const attributes = new Map();
  const html = { setAttribute: (key, value) => attributes.set(key, value), removeAttribute: key => attributes.delete(key),
    getAttribute: key => attributes.get(key) ?? null };
  const window = Object.assign(new EventTarget(), { localStorage });
  const document = { documentElement: html, defaultView: window };
  const select = Object.assign(new EventTarget(), { value: 'system' });
  const root = { ownerDocument: document, querySelector: selector => selector === '[data-theme-choice]' ? select : null };
  return { root, html, window, select };
}
const choose = (dom, value) => { dom.select.value = value; dom.select.dispatchEvent(new Event('change')); };

test('the theme choice applies, remembers and clears Light/Dark, and System removes both', () => {
  const store = storage({ initial: { 'sd-theme': 'dark' } }), dom = themeDOM(store);
  const dispose = mountThemeChoice(dom.root);
  assert.equal(dom.html.getAttribute('data-theme'), 'dark'); assert.equal(dom.select.value, 'dark');
  choose(dom, 'light');
  assert.equal(dom.html.getAttribute('data-theme'), 'light'); assert.equal(store.values.get('sd-theme'), 'light');
  choose(dom, 'system');
  assert.equal(dom.html.getAttribute('data-theme'), null); assert.equal(store.values.has('sd-theme'), false);
  // Another tab's choice is followed; an unknown stored value means System.
  const event = Object.assign(new Event('storage'), { key: 'sd-theme', newValue: 'dark' });
  dom.window.dispatchEvent(event);
  assert.equal(dom.html.getAttribute('data-theme'), 'dark'); assert.equal(dom.select.value, 'dark');
  dom.window.dispatchEvent(Object.assign(new Event('storage'), { key: 'sd-theme', newValue: 'sepia' }));
  assert.equal(dom.html.getAttribute('data-theme'), null); assert.equal(dom.select.value, 'system');
  dispose();
  choose(dom, 'dark');
  assert.equal(dom.html.getAttribute('data-theme'), null, 'Disposed listeners no longer apply choices');
});

test('blocked storage still applies the choice for the page and never throws', () => {
  const dom = themeDOM(storage({ fail: true }));
  mountThemeChoice(dom.root);
  assert.equal(dom.select.value, 'system');
  choose(dom, 'dark');
  assert.equal(dom.html.getAttribute('data-theme'), 'dark');
});

for (const [label, path] of [['source', '../src/theme-init.js'], ['packaged', '../../dashboard/static/app/theme-init.js']]) {
  test(`${label} theme-init.js applies saved Light/Dark, tolerates blocked storage and flags older browsers`, t => {
    const file = new URL(path, import.meta.url);
    if (label === 'packaged' && !existsSync(file)) {
      t.skip('Packaged theme-init.js is missing. Run npm --prefix web run build.');
      return;
    }
    const script = readFileSync(file, 'utf8');
    const Current = class {}, Old = class {};
    Object.defineProperty(Current.prototype, 'command', { value: '' });
    for (const [stored, theme] of [['dark', 'dark'], ['light', 'light'], ['sepia', null], [null, null], [undefined, null]]) {
      const localStorage = storage({ fail: stored === undefined, initial: stored ? { 'sd-theme': stored } : {} });
      for (const [HTMLButtonElement, unsupported] of [[Current, null], [Old, ''], [undefined, '']]) {
        const attributes = new Map();
        const context = { window: { localStorage, HTMLButtonElement },
          document: { documentElement: { setAttribute: (key, value) => attributes.set(key, value) } } };
        vm.runInNewContext(script, context, { filename: fileURLToPath(file) });
        assert.equal(attributes.get('data-theme') ?? null, theme, String(stored));
        assert.equal(attributes.get('data-browser-unsupported') ?? null, unsupported, String(HTMLButtonElement?.name));
        assert.deepEqual(Object.keys(context), ['window', 'document']);
      }
    }
  });
}

test('the Baseline 2025 browser notice becomes visible when theme-init.js flags the browser', async () => {
  const html = readFileSync(new URL('../../dashboard/templates/app/base.html', import.meta.url), 'utf8');
  assert.match(html, /<p data-browser-notice hidden>[^<]*143[^<]*146[^<]*26\.2[^<]*<\/p>/);
  // The global [hidden] rule is !important, so the notice rule must be too.
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, '[hidden]', 'display', 'none !important');
  await expectStyle(assert, sheet, ':root[data-browser-unsupported] [data-browser-notice]', 'display', 'block !important');
});

test('each colour token is one light-dark() pair, a manual choice only fixes color-scheme, and no literal colour sits outside the tokens', async () => {
  const tokens = [sharedStyles, treeStyles].map(sheet => sheet.match(/:root \{([^}]*)\}/));
  assert.ok(tokens.every(Boolean));
  const declarations = block => block.split(';').map(line => line.trim()).filter(Boolean);
  const colour = /#[0-9a-f]{3,8}\b|rgba?\(/i, value = String.raw`(?:#[0-9a-f]{6}|rgb\([^),]*\))`;
  const colours = tokens.map(([, block]) => declarations(block).filter(line => colour.test(line)));
  assert.ok(colours[0].length > 20 && colours[1].length > 10);
  for (const line of colours.flat()) assert.match(line, new RegExp(String.raw`^--sd-[\w-]+: light-dark\(${value}, ${value}\)$`, 'i'));
  assert.ok(declarations(tokens[0][1]).includes('color-scheme: light dark'));
  const sheet = await loadStylesheet();
  for (const theme of ['light', 'dark']) await expectStyle(assert, sheet, `:root[data-theme="${theme}"]`, 'color-scheme', theme);
  // Any other color-scheme would flip the light-dark() tokens inside that element.
  // In forced colours the shades follow the ground of the system's palette, not the choice made on the page.
  assert.deepEqual(sheet.setting('color-scheme').map(rule => rule.selector),
    [':root', ':root[data-theme="light"]', ':root[data-theme="dark"]', ':root', ':root[data-theme]']);
  await expectStyle(assert, sheet, [':root[data-theme="light"]', ':root[data-theme]'], 'color-scheme', 'light dark', { media: '(forced-colors: active)' });
  assert.doesNotMatch(css, /prefers-color-scheme/);
  const rest = tokens.reduce((text, [block]) => text.replace(block, ''), css);
  assert.doesNotMatch(rest, colour);
  assert.doesNotMatch(css, /#fff(fff)?\b|#000(000)?\b|\bwhite\b(?!-space)|\bblack\b/i);
});

test('the shared stylesheet stands without that of the Tree tab, which repeats none of it', async () => {
  const defined = text => new Set([...text.matchAll(/(--sd-[\w-]+):/g)].map(([, name]) => name));
  const used = text => new Set([...text.matchAll(/var\((--sd-[\w-]+)/g)].map(([, name]) => name));
  const shared = defined(sharedStyles), own = defined(treeStyles);
  assert.deepEqual([...own].filter(name => shared.has(name) || used(sharedStyles).has(name)), []);
  assert.deepEqual([...used(treeStyles)].filter(name => !own.has(name) && !shared.has(name)), []);
  assert.deepEqual([...own].filter(name => !used(treeStyles).has(name)), []);
  // The page shows the frame of a diagram before its view has loaded; the parts that the views make are in tree.css alone.
  const [base, tree] = await Promise.all([stylesheet(sharedStyles), stylesheet(treeStyles)]);
  const named = sheet => [...new Set(sheet.rules.flatMap(rule => rule.selectors.map(item => item.text)))];
  assert.deepEqual(named(base).filter(text => /\.(tree|dial|package)-(?!cell|call-name)/.test(text)).sort(), ['.tree-canvas', '.tree-diagram']);
  assert.deepEqual(named(tree).filter(text => !/tree|dial|package|file-|\.time-/.test(text)), [':root']);
});

test('wide content cap, auto-fit summary strip, shared status tokens and lighter dense values', async () => {
  const sheet = await loadStylesheet();
  for (const selector of ['.header-content', 'main']) await expectStyle(assert, sheet, selector, 'max-width', '120rem');
  // The header lays out its own row; main takes the page padding, smaller on narrow screens and phones.
  for (const [property, value] of [['justify-content', 'space-between'], ['flex-wrap', 'wrap'], ['row-gap', '0.8rem'],
    ['column-gap', '1.6rem']]) await expectStyle(assert, sheet, '.header-content', property, value, { width: 1400 });
  for (const [width, block, inline] of [[1400, '1.0667rem', 'clamp(1.6rem, 2vw, 2.4rem)'], [700, '1.3333rem', '1.0667rem'],
    [420, '1rem', '1rem']]) {
    for (const side of ['top', 'bottom']) await expectStyle(assert, sheet, 'main', `padding-${side}`, block, { width });
    for (const side of ['left', 'right']) await expectStyle(assert, sheet, 'main', `padding-${side}`, inline, { width });
  }
  for (const side of ['top', 'bottom']) await expectStyle(assert, sheet, '.header-content', `padding-${side}`, '0.4rem');
  // Beyond the cap both stay centred; narrow screens give the header more height and tighter gaps.
  for (const selector of ['.header-content', 'main']) {
    for (const side of ['left', 'right']) await expectStyle(assert, sheet, selector, `margin-${side}`, 'auto', { width: 2400 });
  }
  for (const width of [700, 420]) {
    for (const side of ['top', 'bottom']) await expectStyle(assert, sheet, '.header-content', `padding-${side}`, '0.8rem', { width });
    await expectStyle(assert, sheet, '.header-content', 'row-gap', '0.5333rem', { width });
    await expectStyle(assert, sheet, '.header-content', 'column-gap', '1.0667rem', { width });
  }
  await expectStyle(assert, sheet, '.detail-fields', 'display', 'grid', { width: 1400 });
  await expectStyle(assert, sheet, '.detail-fields', 'grid-template-columns', 'repeat(auto-fit, minmax(9.5rem, 1fr))', { width: 1400 });
  for (const selector of ['.time-cell', 'td.number-cell']) await expectStyle(assert, sheet, selector, 'font-weight', '400');
  await expectStyle(assert, sheet, '.id-cell', 'font-weight', '600');
  // Segoe UI has no medium face: at 500 Chrome paints Semibold and Ladybird Regular, so the sheets name a weight it has.
  assert.doesNotMatch(css, /font(?:-weight)?:\s*500\b/);
  // Firefox 153 leaves out most stripes of a repeating gradient that blends in oklab, the default with color-mix() colours.
  assert.doesNotMatch(css, /repeating-[a-z]+-gradient\((?![^,]* in srgb,)/);
  // One status mapping sets --sd-tone/--sd-tone-soft; badges, chart groups, bars, legends and summary dots read them.
  const tone = { '--sd-tone': 'other', '--sd-tone-soft': 'other-soft' };
  const checks = [['.status-badge', tone], ['.chart-frame g', tone], ['[data-chart-status]', tone], ['.metric-other', tone],
    ['.metric-running', { '--sd-tone': 'running' }],
    ['.metric-succeeded', { '--sd-tone': 'succeeded' }], ['.metric-failed', { '--sd-tone': 'failed' }]];
  for (const [status, token] of [[2, 'running'], [4, 'failed'], [6, 'failed'], [5, 'pending'], [8, 'pending']]) {
    const mapped = { '--sd-tone': token, '--sd-tone-soft': `${token}-soft` };
    checks.push([`.status-badge[data-status="${status}"]`, mapped], [`.chart-frame g[data-status="${status}"]`, mapped]);
  }
  checks.push(['.status-badge[data-status="7"]', { '--sd-tone': 'succeeded', '--sd-tone-soft': 'succeeded-soft' }]);
  for (const [status, token] of [[2, 'running'], [4, 'failed'], [5, 'pending']]) checks.push([`[data-chart-status="${status}"]`, { '--sd-tone': token }]);
  // Charts alone show a success paler; the thin outline of a zero-duration dot keeps the full green.
  for (const selector of ['.chart-frame g[data-status="7"]', '[data-chart-status="7"]']) {
    await expectStyle(assert, sheet, selector, '--sd-tone', 'var(--sd-chart-succeeded)');
  }
  await expectStyle(assert, sheet, ['.chart-frame [data-zero]', '.chart-frame g[data-status="7"] [data-zero]'], 'stroke', 'var(--sd-status-succeeded)');
  await expectStyle(assert, sheet, '.history-duration-plot [data-failed]', 'vector-effect', 'non-scaling-stroke');
  for (const property of ['fill', 'stroke']) await expectStyle(assert, sheet, '.history-duration-plot [data-failed]', property, 'var(--sd-tone)');
  assert.doesNotMatch(readTemplate('history-panel.html'), /Actual</, 'no bar is drawn in a colour of its own for actual');
  for (const [selector, expected] of checks) {
    for (const [property, token] of Object.entries(expected)) {
      await expectStyle(assert, sheet, selector, property, `var(--sd-status-${token})`);
    }
  }
  for (const [selector, property, value] of [['.status-badge', 'color', 'var(--sd-tone)'],
    ['.status-badge', 'background', 'var(--sd-tone-soft)'], ['.metric-other::before', 'background', 'var(--sd-tone)'],
    ['[data-chart-status]::before', 'background', 'var(--sd-tone)'], ['[data-chart-status]', 'fill', 'var(--sd-tone)'],
    ['.history-duration-plot [data-series="actual"]', 'fill', 'var(--sd-tone)'], ['.chart-frame [data-zero]', 'stroke', 'var(--sd-tone)']]) {
    await expectStyle(assert, sheet, selector, property, value);
  }
});

test('status choices list Running, Succeeded and Failed first, others in code order', () => {
  const statuses = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(code => ({ code, name: `s${code}` }));
  assert.deepEqual(statusChoiceOrder(statuses).map(item => item.code), [2, 7, 4, 1, 3, 5, 6, 8, 9]);
  assert.deepEqual(statuses.map(item => item.code), [1, 2, 3, 4, 5, 6, 7, 8, 9], 'The metadata list is not mutated');
});

test('ArrowDown/ArrowUp move from the folder search through its choices and back', async t => {
  const settings = metadata(), dom = filtersDOM(settings, '');
  const filters = mountFilters(dom.root, { metadata: settings, appBase: '/app/', effectiveWindow: () => null, onApplied: () => {},
    api: { get: async (kind, { params }) => ({ ...envelope(['A', 'B'].map((name, i) => ({ folder_id: String(i + 1), name, description: null }))),
      meta: { ...envelope().meta, from: null, to: null, limit: params.limit, sort: 'name', direction: 'asc', has_more: false, next_cursor: null } }) } });
  t.after(() => filters.dispose());
  dom.open('folder'); await settled();
  const search = dom.get('#folder-search'), choices = dom.get('[data-catalog-choices="folder"]');
  const key = (node, name, target = node) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperty(event, 'key', { value: name }); Object.defineProperty(event, 'target', { value: target });
    node.dispatchEvent(event); return event;
  };
  assert.equal(key(search, 'ArrowDown').defaultPrevented, true);
  assert.equal(dom.document.activeElement, choices.children[0]);
  key(choices, 'ArrowDown', choices.children[0]); assert.equal(dom.document.activeElement, choices.children[1]);
  key(choices, 'ArrowDown', choices.children[1]); assert.equal(dom.document.activeElement, choices.children[1], 'The last choice stays focused');
  key(choices, 'ArrowUp', choices.children[1]); key(choices, 'ArrowUp', choices.children[0]);
  assert.equal(dom.document.activeElement, search);
});

const templates = new URL('../../dashboard/templates/app/', import.meta.url);
const readTemplate = name => readFileSync(new URL(name, templates), 'utf8');
const overview = readTemplate('index.html'), historyPanel = readTemplate('history-panel.html');

test('the selection rule applies to buttons and leaves text inputs, links, cells and status text selectable', async () => {
  const sheet = await loadStylesheet();
  // The unprefixed property and Chromium's -webkit- alias, with or without !important.
  const none = value => /^none( |$)/.test(value);
  assert.deepEqual([...new Set([...sheet.setting('user-select', none), ...sheet.setting('-webkit-user-select', none)]
    .map(rule => rule.selector))], ['button', '.dial-face', '.dial-strip', '.dial-controls', '[data-file-diagram]']);
});

const popovers = { 'execution.html': ['parameters-filter-picker'], 'history-panel.html': ['history-status-picker'],
  'index.html': ['{{ kind }}-picker', 'package-picker', 'status-picker', 'created-picker'] };
test('auto popovers are named, keep a press inside them, have no close buttons and keep their named actions', () => {
  for (const file of readdirSync(templates).filter(name => name.endsWith('.html'))) {
    const html = readTemplate(file);
    // Without its own tabindex, a press on a popover's text moves the focus to the page around it, which closes it.
    const dialogs = [...html.matchAll(/<div id="([^"]+)"[^>]*\brole="dialog"[^>]*>/g)];
    assert.deepEqual(dialogs.map(([, id]) => id), popovers[file] ?? [], file);
    for (const [tag] of dialogs) {
      const [, label, heading] = /role="dialog" (?:aria-label="([^"]+)"|aria-labelledby="([^"]+)") popover="auto" tabindex="-1"/.exec(tag) ?? [];
      assert.ok(label || html.includes(`<h2 id="${heading}">`), tag);
    }
    for (const [, heading] of html.matchAll(/<div class="popover-heading">([^]*?)<\/div>/g)) assert.match(heading, /^<h2\b[^>]*>[^<]+<\/h2>$/);
    assert.doesNotMatch(html, /data-(?:close-filter|history-close)|aria-label="Close [^"]*picker"/);
  }
  assert.match(overview, /data-status-done popovertarget="status-picker" popovertargetaction="hide">Done<\/button>/);
  assert.match(overview, /data-cancel-range popovertarget="created-picker" popovertargetaction="hide">Cancel<\/button>/);
  assert.match(overview, /data-use-range>Use range<\/button>/);
  assert.match(historyPanel, /<button type="submit" data-history-apply>Done<\/button>/);
  assert.doesNotMatch(historyPanel + readTemplate('execution.html'), /popover-heading/);
  for (const [html, name, picker] of [[historyPanel, 'history', 'history-status-picker'],
    [readTemplate('execution.html'), 'parameters', 'parameters-filter-picker']]) {
    assert.match(html, new RegExp(`data-${name}-custom[^>]* popovertarget="${picker}">Custom…</button>`));
    assert.match(html, new RegExp(`class="button-quiet" data-${name}-reset [^>]*hidden>Reset</button>`));
  }
});

test('CSS keeps detail times intact, gates sticky headers by fit, and shares the Reset row with the tip', async () => {
  const sheet = await loadStylesheet(), wide = { width: 1400 }, mid = { width: 900 }, phone = { width: 600 };
  // Above 1067 px, spare width goes to the name and estimate columns; observation tables keep their own widths.
  await expectStyle(assert, sheet, '[data-execution-table] th:not(:nth-child(2), :nth-child(3), .count-cell)', 'width', '1%', wide);
  await expectStyle(assert, sheet, '[data-execution-table] .time-cell', 'min-width', '0', wide);
  await expectStyle(assert, sheet, '[data-execution-table] .time-cell', 'max-width', '11.5rem', wide);
  // With only an empty-state row, the content-width columns keep their usual populated width instead of bunching:
  // the overview's above 1067 px, History's at every width, as its columns are.
  // History sizes its columns through <col>, whose 1% outranks a cell width, so its rule names the columns.
  for (const [table, column, widths] of [['execution', 'thead th', { 1: '3.8rem', 4: '9.7rem', 5: '4.6rem', 6: '5.4rem', 9: '6.3rem' }],
    ['history', 'colgroup > col', { 2: '10.3rem', 3: '4.9rem', 4: '4.9rem', 5: '5.7rem', 7: '6rem' }]]) {
    for (const [index, expected] of Object.entries(widths)) {
      const selector = `[data-${table}-table]:has(> tbody > tr > .empty-state) > ${column}:nth-child(${index})`;
      await expectStyle(assert, sheet, selector, 'width', expected, wide);
      assert.equal(await sheet.get(selector, 'width', mid), table === 'history' ? expected : undefined, `${selector} at 900 px`);
    }
  }
  // No media query of any width or feature changes the observation tables or shared detail-table columns; their
  // widths are global. Only the History table's cells change, and only in the wide query, besides the forced-colors
  // edge of its failed rows.
  const wideQuery = '@media (width >= 66.67rem)';
  assert.ok(sheet.rules.some(rule => rule.media === wideQuery && rule.selectors.some(({ text }) => text.startsWith('[data-history-table]'))));
  assert.deepEqual(sheet.rules.filter(rule => rule.context.length).flatMap(rule => rule.selectors.map(({ text }) => [rule.media, text]))
    .filter(([media, text]) => !(media === wideQuery && text.startsWith('[data-history-table]'))
      && !(media === '@media (forced-colors: active)' && text.endsWith('td:first-child'))
      && /\[data-(executables|children|history)-table\]|\.detail-table(?![\w-])|(^|[\s>+~(,])col(?![\w-])/.test(text)), []);
  await expectStyle(assert, sheet, '[data-children-table] col:nth-child(3)', 'width', '12.5rem', wide);
  await expectStyle(assert, sheet, '[data-execution-table] .time-cell', 'min-width', '5.6rem', mid);
  await expectStyle(assert, sheet, '[data-execution-table] .time-cell', 'white-space', 'normal', mid);
  await expectStyle(assert, sheet, '[data-sticky-toolbar]', 'position', 'sticky', wide);
  await expectStyle(assert, sheet, '[data-sticky-toolbar]', 'top', '0', wide);
  assert.equal(await sheet.get('[data-sticky-toolbar]', 'position', phone), undefined, 'phones do not stick the toolbar');
  // Both bounds of both gaps (a media-query rem is 16 px): the narrow layout holds through 49.3333rem (789.33 px)
  // and sticky toolbars start at 49.4rem (790.4 px); the mid layout holds through 66.6667rem (1066.67 px) and the
  // wide layout starts at 66.67rem (1066.72 px). Inside each gap neither query of that pair matches.
  const twoColumns = 'repeat(auto-fit, minmax(min(100%, max(6rem, calc(50% - 0.5rem))), 1fr))';
  await expectStyle(assert, sheet, '.detail-fields', 'grid-template-columns', twoColumns, { width: 789.33 });
  // A time with its offset is wider than a column, so it has to wrap.
  for (const width of [789.33, 790, 1400]) assert.equal(await sheet.get('.detail-fields time', 'white-space', { width }), undefined);
  assert.notEqual(await sheet.get('.detail-fields', 'grid-template-columns', { width: 790 }), await sheet.value('grid-template-columns', twoColumns));
  assert.equal(await sheet.get('[data-sticky-toolbar]', 'position', { width: 790 }), undefined);
  await expectStyle(assert, sheet, '[data-sticky-toolbar]', 'position', 'sticky', { width: 790.4 });
  await expectStyle(assert, sheet, '[data-execution-table]', 'min-width', '44rem', { width: 1066.66 });
  assert.equal(await sheet.get('[data-execution-table]', 'min-width', { width: 1066.69 }), undefined);
  assert.equal(await sheet.get('[data-execution-table] .time-cell', 'min-width', { width: 1066.69 }), undefined);
  await expectStyle(assert, sheet, '[data-execution-table] .time-cell', 'min-width', '0', { width: 1066.72 });
  await expectStyle(assert, sheet, '[data-sticky-table][data-fits]', 'overflow-x', 'clip', wide);
  // A control reached with Shift+Tab stops below what sticks, where something does.
  for (const control of ['a', 'button', 'summary', '[tabindex]']) {
    await expectStyle(assert, sheet, `[data-sticky-table] tbody ${control}`, 'scroll-margin-top',
      'calc(var(--sd-list-toolbar-height, 3.0667rem) + var(--sd-list-header-height, 0px) + .5rem)', wide);
  }
  await expectStyle(assert, sheet, '[data-sticky-table][data-fits] thead th', 'top', 'var(--sd-list-toolbar-height, 3.0667rem)', wide);
  await expectStyle(assert, sheet, '[data-sticky-table][data-fits] thead th', 'background', 'var(--sd-subtle)', wide);
  for (const options of [phone, wide]) {
    await expectStyle(assert, sheet, '.filter-meta', 'flex', '1', options);
    await expectStyle(assert, sheet, '.filter-meta', 'justify-content', 'end', options);
    assert.equal(await sheet.get('.filter-meta', 'flex-basis', options), undefined);
  }
});

test('Overview sorts in run column order and History has a separate trailing Status header', async () => {
  const template = name => readFileSync(new URL(`../../dashboard/templates/app/${name}.html`, import.meta.url), 'utf8');
  const overview = template('index').match(/<table data-execution-table>[\s\S]*?<thead>([\s\S]*?)<\/thead>/)[1];
  assert.deepEqual([...overview.matchAll(/\('([a-z_]+)','([^']+)'\)/g)].map(match => match.slice(1)), [
    ['execution_id', 'ID'], ['project_name', 'Project'], ['package_name', 'Entry package'],
    ['created_at', 'Created'], ['started_at', 'Started'], ['duration_seconds', 'Duration'],
    ['warning_count', 'Warn'], ['error_count', 'Err'], ['status', 'Status'],
  ]);
  assert.match(overview, /key in \('warning_count', 'error_count'\) %\} class="number-cell count-cell"/);
  assert.match(overview, /<th scope="col"[^\n]+<button type="button" data-sort="\{\{ key \}\}" disabled>/);
  // Only the sorted column states aria-sort, which the scripts set; the arrow is drawn with empty alternative text,
  // on the sort button only (a header tip's info button sits in the same cell, as Recording's does).
  for (const name of ['index', 'execution', 'history-panel']) assert.doesNotMatch(template(name), /aria-sort/, name);
  // Browsers without that syntax keep the plain arrow declared before it.
  const sheet = await loadStylesheet();
  for (const table of ['[data-execution-table]', '.detail-table']) {
    const head = `${table} th`, button = `${head} button:not(.info-trigger)`, arrow = `${button}::after`;
    for (const [state, sign] of [['', '↕'], ['[aria-sort="ascending"]', '↑'], ['[aria-sort="descending"]', '↓']]) {
      const drawn = `${head}${state} button:not(.info-trigger)::after`, name = await sheet.value('content', `' ${sign}'`);
      await expectStyle(assert, sheet, [arrow, drawn], 'content', `' ${sign}' / ''`);
      const { declarations } = sheet.rules.find(rule => rule.selectors.some(item => item.aliases.has(drawn.replace('::', ':'))));
      assert.deepEqual(declarations.filter(item => item.property === 'content').map(item => item.value),
        [name, await sheet.value('content', `' ${sign}' / ''`)], drawn);
    }
    // The pointer underlines an enabled sort button, and no other.
    const hover = `${button}:hover:enabled:not([aria-disabled="true"])`;
    await expectStyle(assert, sheet, [`${head} button`, button, hover], 'text-decoration', 'underline');
    await expectStyle(assert, sheet, [`${head} button`, button, hover], 'text-underline-offset', '0.2em');
    // Every header sorts, so an unsorted one shows a faint two-way arrow, and its button reaches into the cell's padding.
    await expectStyle(assert, sheet, arrow, 'opacity', '0.75');
    await expectStyle(assert, sheet, [arrow, `${head}[aria-sort] button:not(.info-trigger)::after`], 'opacity', '1');
    for (const side of ['top', 'bottom']) {
      await expectStyle(assert, sheet, [`${head} button`, button], `padding-${side}`, '0.4rem');
      await expectStyle(assert, sheet, button, `margin-${side}`, '-0.4rem');
    }
  }
  assert.match(template('execution'), /data-children-header-state>Recording<\/button> \{\{ tip\(/);
  // Each sortable table's caption says how it sorts.
  for (const name of ['index', 'execution', 'history-panel']) {
    for (const [table] of template(name).matchAll(/<table[\s\S]*?<\/thead>/g)) {
      if (!/<th[^>]*>[^<]*<button type="button" data-(sort|[a-z]+-header-)/.test(table)) continue;
      assert.match(table, /<caption class="visually-hidden">[^<]+, sortable by column header<\/caption>/, name);
    }
  }
  const count = '[data-execution-table] .count-cell';
  const width = await sheet.get(count, 'width');
  assert.match(width, /^[\d.]+rem$/);
  for (const property of ['min-width', 'max-width']) assert.equal(await sheet.get(count, property), width, property);
  // Below wide screens the counts give their spare room to a running row's elapsed note, which else hides Status.
  for (const at of [420, 853, 1066.66]) {
    for (const property of ['width', 'min-width', 'max-width']) await expectStyle(assert, sheet, count, property, '3.5rem', { width: at });
    await expectStyle(assert, sheet, [count, '[data-execution-table] :is(th, td)'], 'padding-inline', '0.3rem', { width: at });
  }
  await expectStyle(assert, sheet, count, 'width', '4.4rem', { width: 1400 });
  for (const status of [4, 6]) {
    assert.ok(await sheet.get(`[data-execution-table] tr[data-status="${status}"] > td:first-child`, 'box-shadow'), status);
  }
  const history = template('history-panel');
  assert.deepEqual([...history.matchAll(/<th scope="col"[^>]*>(?:<button[^>]*>|<span class="info-label">)?([A-Za-z]+)/g)]
    .map(match => match[1]),
    ['Execution', 'Created', 'Started', 'Ended', 'Duration', 'Estimate', 'Status']);
  // Every History order has its header button.
  for (const { key } of historySorts) assert.match(history, new RegExp(`<button type="button" data-history-header-${key}>`), key);
  assert.match(history, /<colgroup>(<col>){7}<\/colgroup>/);
  assert.match(history, /<td class="empty-state" colspan="7">/);
});

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the outline of a field keeps 3:1 on the page and on a panel, and that of other buttons stays light', async () => {
  const sheet = await loadStylesheet(), field = 'var(--sd-field-border)';
  for (const own of ['input', 'select', 'textarea', ['input', '.history-scope input'], ['select', '.history-scope select'],
    ['select', '.theme-choice']]) await expectStyle(assert, sheet, own, 'border-color', field);
  for (const box of ['.open-execution', '.search-field']) await expectStyle(assert, sheet, box, 'border', `1px solid ${field}`);
  assert.deepEqual(sheet.setting('border-color', value => value === field).map(rule => rule.selector),
    ['input', 'select', 'textarea', '.filter-trigger']);
  await expectStyle(assert, sheet, ['button', '.filter-trigger'], 'border-color', field);
  await expectStyle(assert, sheet, 'button', 'border-color', 'var(--sd-control-border)');
  for (const disabled of ['input:disabled', 'select:disabled']) {
    await expectStyle(assert, sheet, [disabled.split(':')[0], disabled], 'border-color', 'var(--sd-border)');
  }
  await expectStyle(assert, sheet, ['button', '.filter-trigger', 'button:disabled'], 'border-color', 'var(--sd-border)');
  const luminance = colour => {
    const parts = [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16) / 255)
      .map(part => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
    return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
  };
  const pair = name => css.match(new RegExp(`--sd-${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`)).slice(1).map(luminance);
  for (const ground of ['page', 'surface']) pair('field-border').forEach((line, theme) => {
    const [low, high] = [line, pair(ground)[theme]].toSorted((a, b) => a - b);
    assert.ok((high + 0.05) / (low + 0.05) >= 3, `${ground}, ${theme ? 'dark' : 'light'}`);
  });
});

test('one height for a control and one for a small control inside a line', async () => {
  const sheet = await loadStylesheet(), one = 'var(--sd-control-height)', small = 'var(--sd-control-height-small)';
  await expectStyle(assert, sheet, ':root', '--sd-control-height', '2.2rem');
  await expectStyle(assert, sheet, ':root', '--sd-control-height-small', '1.6rem');
  // Filters, tabs, the History form, the theme choice and the buttons of a popover have no height of their own.
  for (const [tag, own] of [['button', '.filter-trigger'], ['button', '.button-quiet'], ['button', '.detail-tab-list button'],
    ['button', '.creation-presets > button'], ['button', '.catalog-choice'], ['input', '.history-scope input'],
    ['select', '.history-scope select'], ['select', '.theme-choice']]) {
    await expectStyle(assert, sheet, [tag, own], 'min-height', one);
    assert.equal(await sheet.get(own, 'height'), undefined, own);
    for (const property of ['padding', 'padding-block', 'padding-top', 'padding-bottom']) {
      assert.equal(await sheet.get(own, property), undefined, `${own} ${property}`);
    }
    assert.match(await sheet.get([tag, own], 'font-size'), /^var\(--sd-font-x?s\)$/, own);
  }
  // One line of the largest control text, 1.5 × 0.9333rem, and this padding stay below the height, so that it applies.
  await expectStyle(assert, sheet, 'button', 'padding', '0.2rem 0.6667rem');
  // The button beside the chosen bucket's values stays on one line; the values give way.
  await expectStyle(assert, sheet, '.chart-selection-row > button', 'flex', 'none');
  for (const own of ['.info-trigger', '.toolbar-meta > button', '.choice-actions button', '.copy-message']) {
    await expectStyle(assert, sheet, ['button', own], 'min-height', small);
    // Any block padding could make the text's line higher than that.
    assert.equal(await sheet.get(own, 'padding-block'), undefined, own);
    for (const side of ['padding-top', 'padding-bottom']) await expectStyle(assert, sheet, own, side, '0');
  }
  // Also in a table header, where only the sort buttons give up their height.
  await expectStyle(assert, sheet, ['button', '.info-trigger', '.detail-table th button', '.detail-table th .info-trigger'], 'min-height', small);
  await expectStyle(assert, sheet, '.detail-table th .info-trigger', 'margin-block', '-0.2rem');
  // A touch screen keeps its larger targets in the filters, and the title beside such buttons takes their height.
  await expectStyle(assert, sheet, '.parameter-filter-popover legend', 'line-height', '44px', { media: '(pointer: coarse)' });
  await expectStyle(assert, sheet, ['button', '.choice-actions button', '.filter-popover button'], 'min-height', '44px', { media: '(pointer: coarse)' });
  // The arrow of a filter button is drawn: a character sits low in the line and differs between fonts.
  await expectStyle(assert, sheet, '.chevron', 'border-width', '1.5px 1.5px 0 0');
  const arrows = [...source('../../dashboard/templates/app/index.html').matchAll(/<span class="chevron" aria-hidden="true">([^<]*)<\/span>/g)];
  assert.deepEqual(arrows.map(match => match[1]), ['', '']);
});

test('compact toolbar controls, inline Retry, aligned titles and grouped pagers', async () => {
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, '.toolbar-meta > .inline-status', 'flex', '0 1 auto');
  for (const control of ['.table-toolbar > button', '.toolbar-filters > button', '.table-toolbar select']) {
    await expectStyle(assert, sheet, control, 'height', 'var(--sd-control-height)');
  }
  // The History name suggestions lie over the page beneath their field.
  await expectStyle(assert, sheet, '.suggestions', 'position', 'absolute');
  await expectStyle(assert, sheet, '.history-field', 'position', 'relative');
  for (const chosen of ['.suggestions li:hover', '.suggestions [aria-selected="true"]']) {
    await expectStyle(assert, sheet, ['.suggestions li', chosen], 'background', 'var(--sd-action-soft)');
    await expectStyle(assert, sheet, ['.suggestions li', chosen], 'color', 'var(--sd-action)');
  }
  await expectStyle(assert, sheet, '.detail-title', 'display', 'flex');
  await expectStyle(assert, sheet, '.detail-title', 'align-items', 'baseline');
  await expectStyle(assert, sheet, ['.detail-table th button', '.detail-table th button:not(.info-trigger)'], 'min-height', '0');
  await expectStyle(assert, sheet, '.table-paging', 'display', 'flex');
  await expectStyle(assert, sheet, '.table-paging', 'margin-inline-start', 'auto');
  // With large text on a narrow screen the toolbar's select shrinks and the paging controls wrap.
  for (const [property, value] of [['flex-wrap', 'wrap'], ['justify-content', 'flex-end'], ['max-width', '100%']]) {
    await expectStyle(assert, sheet, '.table-paging', property, value);
  }
  await expectStyle(assert, sheet, '.table-toolbar > :where(label)', 'max-width', '100%');
  await expectStyle(assert, sheet, ['.table-toolbar select', '.table-toolbar > :where(label) > select'], 'min-width', '0');
  // The cap does not outrank a label's own limit: Bucket keeps 28rem on wide screens.
  await expectStyle(assert, sheet, ['.table-toolbar > :where(label)', '.timeline-choice'], 'max-width', 'min(28rem, 100%)', { width: 1280 });
  // The calls of a package file can have long paths: their select gives way to the other controls.
  for (const [property, value] of [['flex', '0 99 auto'], ['min-width', '8rem'], ['max-width', 'min(24rem, 100%)']]) {
    await expectStyle(assert, sheet, ['.table-toolbar > label', '.table-toolbar > :where(label)', '.diagram-toolbar > .file-call'], property, value);
  }
  // Neither a failed refresh nor a note that recorded rows are missing is cut short.
  await expectStyle(assert, sheet, ['.inline-status', '.toolbar-meta > .inline-status', '.toolbar-meta > :is([data-file-status], [data-whole])'], 'white-space', 'normal');
  // The History chart heading wraps its legend and info tip.
  await expectStyle(assert, sheet, '.chart-heading', 'flex-wrap', 'wrap');
  const controls = source('../../dashboard/templates/app/controls.html');
  assert.match(controls, /<div class="table-paging">\s*<label class="page-size">/);
});

test('buttons that belong together are one control, and the toolbars of the Tree tab have one order', async () => {
  const sheet = await loadStylesheet(), narrow = { width: 740 };
  const press = '.segments > button';
  for (const [property, value] of [['border', '0'], ['background', 'none'], ['min-height', 'calc(var(--sd-control-height) - 6px)']]) {
    await expectStyle(assert, sheet, ['button', press], property, value);
  }
  // As high as the other controls, in as many lines as it needs with large text.
  for (const [property, value] of [['min-height', 'var(--sd-control-height)'], ['flex-wrap', 'wrap'], ['max-width', '100%']]) {
    await expectStyle(assert, sheet, '.segments', property, value);
  }
  // A part that takes no press is paler without the ground of a lone button; the chosen one keeps its colour while it waits.
  const off = ':is(button:disabled, button[aria-disabled="true"])';
  for (const state of [':disabled', '[aria-disabled="true"]']) {
    await expectStyle(assert, sheet, [`button${state}`, press, `.segments > ${off}`], 'background', 'none');
    assert.match(await sheet.get([`button${state}`, press, `.segments > ${off}`], 'color'), /^color-mix\(/);
    for (const property of ['background', 'color']) {
      assert.match(await sheet.get([`button${state}`, press, `.segments > ${off}`, `${press}[aria-pressed="true"]`], property), /^var\(--sd-action/);
    }
  }
  // The search button stands in its field, with one ring for the field.
  await expectStyle(assert, sheet, ['input', ':is(.open-execution, .search-field) > :is(input, button)'], 'border', '0');
  await expectStyle(assert, sheet, ':is(.open-execution, .search-field):has(> input:focus-visible)', 'outline', '2px solid var(--sd-action)');
  // With a text that was not sent it is the main button: its own ground at rest, under the pointer and inside the ring.
  const inside = ':is(.open-execution, .search-field) > ', main = ['button', '.button-primary', `${inside}button`];
  await expectStyle(assert, sheet, main, 'background', 'var(--sd-action)');
  await expectStyle(assert, sheet, [...main, 'button:hover:enabled:not([aria-disabled="true"])', '.button-primary:hover:enabled:not([aria-disabled="true"])'],
    'background', 'var(--sd-action-hover)');
  await expectStyle(assert, sheet, [':focus-visible', `${inside}button:focus-visible`, `${inside}.button-primary:focus-visible`], 'outline-color', 'var(--sd-surface)');
  assert.ok(sheet.setting('background').filter(rule => rule.selector.startsWith(inside)).every(rule => rule.selector.includes(':not(.button-primary)')));
  // The chosen part keeps its ground under the pointer too.
  await expectStyle(assert, sheet, ['button:hover:enabled:not([aria-disabled="true"])', `${press}[aria-pressed="true"]`, `${press}[aria-pressed="true"]:hover`],
    'background', 'var(--sd-action-soft)');
  // Narrow: the view with Expand view and the tip, the tools, the calls of a package, what the toolbar says.
  const part = name => [`.diagram-toolbar > *`, `.diagram-toolbar > ${name}`];
  for (const [name, order] of [['.segments:first-child', '0'], ['.toolbar-ends', '0'], ['.button-quiet', '2'], ['.file-call', '3'], ['.toolbar-meta', '4']]) {
    await expectStyle(assert, sheet, part(name), 'order', order, narrow);
    assert.equal(await sheet.get(part(name), 'order', { width: 1280 }), undefined);
  }
  await expectStyle(assert, sheet, '.diagram-toolbar::after', 'flex-basis', '100%', narrow);
  await expectStyle(assert, sheet, '.diagram-toolbar', 'reading-flow', 'flex-visual', narrow);
  // No line stands before a tool that is not on view.
  await expectStyle(assert, sheet, '.toolbar-rule:has(+ [hidden])', 'display', 'none');
  const detail = source('../../dashboard/templates/app/execution.html');
  const bars = [...detail.matchAll(/<div class="table-toolbar diagram-toolbar">([\s\S]*?)<div class="toolbar-ends">/g)].map(match => match[1]);
  assert.equal(bars.length, 3);
  for (const bar of bars) {
    const names = [...bar.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(match => match[1]);
    assert.deepEqual(names.slice(0, 4), ['Recorded', 'Timeline', 'Package file', 'Collapse all'], 'the same controls at the same place');
    assert.doesNotMatch(bar, /toolbar-rule"><\/span>\s/, 'the line stands right before its tool');
  }
});

test('the page reserves its scrollbar gutter and disclosure styles follow expanded state', async () => {
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, ':root', 'scrollbar-gutter', 'stable');
  for (const key of ['history-chart', 'timeline']) {
    await expectStyle(assert, sheet, `[data-${key}-toggle][aria-expanded="true"]`, 'background', 'var(--sd-action-soft)');
    // No rule styles these toggles by aria-pressed, however the selector is written.
    assert.ok(!sheet.rules.some(rule => rule.selectors.some(({ text }) => text.includes(`[data-${key}-toggle`) && text.includes('aria-pressed'))));
  }
});

test('native templates retain only row/timeline disclosures and one pager per toolbar', () => {
  const read = name => readFileSync(new URL(`../../dashboard/templates/app/${name}.html`, import.meta.url), 'utf8');
  const overview = read('index'), detail = read('execution').replace('{% include "app/history-panel.html" %}',
    read('history-panel')), controls = read('controls');
  assert.equal((overview.match(/<details/g) ?? []).length, 2); assert.match(overview, /<details data-timeline-values>/);
  // UX batch B3 (O7): the only other disclosure is Advanced exact timestamps inside the Created popover.
  assert.match(overview, /<details class="exact-times"><summary>Advanced: exact timestamps<\/summary>/);
  assert.ok(overview.indexOf('<details class="exact-times"') > overview.indexOf('id="created-picker"')
    && overview.indexOf('<details class="exact-times"') < overview.indexOf('data-use-range'));
  assert.doesNotMatch(detail, /<details|data-history-chart-choice|data-history-direction|data-events-scope/);
  assert.equal((detail.match(/{{ pager\(/g) ?? []).length, 6);
  assert.match(controls, /class="info-trigger" aria-label="{{ label }}" aria-describedby="{{ id }}"/);
  assert.match(controls, /role="tooltip"/); assert.match(controls, /aria-hidden="true" focusable="false"/);
  assert.doesNotMatch(overview + detail, /resource-feedback|status-slot|table-footer|More sort options|How estimates work/);
});

const bodyKeys = { executables: 'body', children: 'childBody', events: 'eventBody',
  parameters: 'parameterBody', overrides: 'overrideBody', history: 'historyBody' };

test('native templates put live feedback in existing toolbars and a single page status', () => {
  const template = name => readFileSync(new URL(`../../dashboard/templates/app/${name}.html`, import.meta.url), 'utf8');
  const detail = template('execution').replace('{% include "app/history-panel.html" %}', template('history-panel'));
  const overview = template('index');
  assert.doesNotMatch(detail + overview, /resource-feedback|status-slot|detail-state|More sort options|Choose statuses|Chart key/);
  for (const resource of Object.keys(bodyKeys)) {
    assert.match(detail, new RegExp(`class="toolbar-meta"><span[^>]*data-${resource}-notice role="status"></span><p[^>]*data-${resource}-status role="status"></p><button[^>]*data-${resource}-retry hidden>Retry</button>`));
  }
  assert.match(detail, /data-detail-poll-status data-detail-status role="status"/);
  assert.doesNotMatch(detail, /data-detail-retry|data-detail-request-id|event-search-hint|data-events-scope/);
  assert.doesNotMatch(overview, /data-cohort-window/);
  assert.match(overview, /data-cohort-tip-window/);
  assert.match(overview, /data-execution-scroll data-loading/);
  assert.match(overview, /data-poll-status data-summary-status role="status"/);
});

test('a package opens with a round button at the right of its header, and its chevron turns', async () => {
  const sheet = await loadStylesheet(), head = ':where(.tree-box) > .tree-row:first-child', toggle = `${head} > .tree-toggle`, chevron = `${toggle}::before`;
  for (const [property, value] of [['display', 'none'], ['position', 'absolute'], ['inset-inline-end', '0.6rem'], ['border-radius', '50%'],
    ['width', '1.6rem'], ['height', '1.6rem'], ['padding-left', '0']]) await expectStyle(assert, sheet, ['.tree-toggle', toggle], property, value);
  await expectStyle(assert, sheet, [toggle, `${head}[aria-expanded] > .tree-toggle`], 'display', 'grid');
  await expectStyle(assert, sheet, '.tree-row', 'position', 'relative');
  await expectStyle(assert, sheet, ['.tree-row', head, `${head}[aria-expanded]`], 'padding-inline-end', '2.6rem');
  for (const open of ['true', 'false']) {
    const all = ['.tree-toggle::before', chevron, `[aria-expanded="${open}"] > .tree-toggle::before`, `${head}[aria-expanded="${open}"] > .tree-toggle::before`];
    await expectStyle(assert, sheet, all, 'content', "''");
    for (const side of ['top', 'right']) {
      await expectStyle(assert, sheet, all, `border-${side}-width`, '1.5px');
      await expectStyle(assert, sheet, all, `border-${side}-style`, 'solid');
    }
    for (const side of ['bottom', 'left']) await expectStyle(assert, sheet, all, `border-${side}-width`, '0');
    await expectStyle(assert, sheet, all, 'width', '0.4rem');
    await expectStyle(assert, sheet, all, 'height', '0.4rem');
    await expectStyle(assert, sheet, all, 'transform', open === 'true' ? 'translateY(0.1rem) rotate(-45deg)' : 'translateY(-0.1rem) rotate(135deg)');
  }
});

test('a container opens with a button on a line of its own, and the line to a called package starts at a dot', async () => {
  const sheet = await loadStylesheet(), button = '.tree-toggle';
  for (const [selector, property, value] of [['.tree-row::before', 'order', '1'], ['.tree-row::before', 'flex', '0 0 100%'],
    [':where(.tree-box) > .tree-row:first-child > .tree-toggle > span', 'display', 'none'],
    [button, 'order', '2'], [button, 'cursor', 'pointer'], ['.tree-row > .cell-detail', 'order', '2'],
    ['.tree-row[data-calls]::after', 'position', 'absolute'], ['.tree-row[data-calls]::after', 'top', 'min(50%, 16px)'],
    ['.tree-row[data-calls]::after', 'border-radius', '50%'], ['.tree-failures', 'color', 'var(--sd-error)']]) {
    await expectStyle(assert, sheet, selector, property, value);
  }
  for (const [open, turn] of [['true', '-45deg'], ['false', '135deg']]) {
    const all = [`${button}::before`, `[aria-expanded="${open}"] > ${button}::before`];
    assert.match(await sheet.get(all, 'transform'), new RegExp(`rotate\\(${turn}\\)`));
  }
});

test('the results of the steps are the nodes of a line, which runs on past a frame to the step after it', async () => {
  const sheet = await loadStylesheet(), mark = '.tree-row > .tree-result', head = '.tree-frame > .tree-row:first-child';
  const last = '.tree-frame:last-child > .tree-row:first-child', ends = ':has(+ .tree-dial)';
  await expectStyle(assert, sheet, mark, 'position', 'absolute');
  await expectStyle(assert, sheet, mark, 'background', 'var(--ground)');
  await expectStyle(assert, sheet, [mark, ':where(.tree-box) > .tree-row:first-child > .tree-result'], 'position', 'static');
  // The steps of a package file keep the mark in their head, in the place it takes there.
  assert.equal(await sheet.get('.tree-result', 'position'), undefined);
  // A frame is not seen, and the rows in it stand one level further in than its own.
  assert.equal(await sheet.get('.tree-frame', 'border-left-width'), undefined);
  await expectStyle(assert, sheet, '.tree-row', '--level', 'var(--tree-depth, 0)');
  await expectStyle(assert, sheet, ['.tree-row', head], '--level', 'calc(var(--tree-depth) - 1)');
  // The last step ends the line, unless it is open: then the line leads to what it holds. Past a frame before it the frame draws it.
  await expectStyle(assert, sheet, '.tree-row', '--to', '100%');
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:last-child'], '--to', 'var(--node)');
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:last-child', head], '--to', '0px');
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:last-child', head, last], '--to', 'var(--node)');
  await expectStyle(assert, sheet, ['.tree-row', head, last, `${last}[aria-expanded="true"]:not(:last-child, ${ends})`], '--to', '100%');
  await expectStyle(assert, sheet, '.tree-frame:not(:last-child)::after', 'content', "''");
  assert.equal(await sheet.get('.tree-frame::after', 'content'), undefined);
  // The bend at the header of an inner frame belongs to the frame around it, not to its own.
  const inner = '.tree-frame > .tree-frame > .tree-row:first-child';
  await expectStyle(assert, sheet, [inner, '.tree-frame:last-child > .tree-frame > .tree-row:first-child'], '--stem', '100%');
  await expectStyle(assert, sheet, inner, '--stem', '0px');
});

test('the steps of an iteration stand on a ground as wide as the dial, shared by the loops within', async () => {
  const sheet = await loadStylesheet(), pass = '.tree-pass', inner = `${pass} ${pass}`, ground = `${pass}::before`;
  // The ground lies beneath the rows, which let it through until they show the pointer; the marks cover the line with its colour.
  await expectStyle(assert, sheet, ground, 'background', 'var(--sheet)'); await expectStyle(assert, sheet, ground, 'z-index', '-1');
  await expectStyle(assert, sheet, pass, 'isolation', 'isolate'); await expectStyle(assert, sheet, pass, '--sheet', 'var(--sd-tree-pass)');
  await expectStyle(assert, sheet, pass, '--floor', 'transparent');
  await expectStyle(assert, sheet, '.tree-row', '--ground', 'var(--sheet, var(--sd-tree-box))');
  assert.match(await sheet.get('.tree-row', 'background'), / var\(--floor, var\(--ground\)\)$/);
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:hover'], '--floor', 'var(--ground)');
  // Its edges: those of the dial at the left, and that of the rows' times outside it at the right.
  await expectStyle(assert, sheet, ground, 'inset', '0 .8rem .0625rem calc(var(--rail) - 1.15rem)');
  await expectStyle(assert, sheet, '.tree-box .tree-dial', 'padding', '.375rem var(--end, .8rem) 0 calc(var(--outer) + .95rem)');
  await expectStyle(assert, sheet, pass, '--end', '1.3rem');
  // It fills the round lower corners of the dial from beneath, unless a note stands between the two.
  await expectStyle(assert, sheet, [ground, `.tree-dial:has(> .cell-detail[hidden]) + ${ground}`], 'top', 'calc(-1 * var(--sd-radius))');
  await expectStyle(assert, sheet, '.tree-box .tree-dial', 'z-index', '1');
  assert.match(await sheet.get(pass, '--shift'), /^calc\(2\.1rem - var\(--step\) \* clamp\(/);
  // A loop within has no ground of its own and moves its steps no further in.
  await expectStyle(assert, sheet, [ground, `${inner}::before`], 'content', 'none');
  await expectStyle(assert, sheet, [pass, inner], '--shift', 'inherit');
  // Its dial keeps clear of the line beside it, also where a level is only 0.2rem wide.
  await expectStyle(assert, sheet, `${pass} .tree-dial`, 'padding-inline-start', 'max(var(--rail) - .45rem, var(--outer) + .25rem)');
});

test('screen, strip and controls of the dial are one device, joined to the head of a container in a package file', async () => {
  const sheet = await loadStylesheet(), radius = 'var(--sd-radius)';
  await expectStyle(assert, sheet, '.dial-face', 'border-radius', `${radius} ${radius} 0 0`);
  await expectStyle(assert, sheet, '.dial-controls', 'border-radius', `0 0 ${radius} ${radius}`);
  // One line between two parts: the lower one has none at its top.
  await expectStyle(assert, sheet, '.dial-strip', 'border-width', '0 1px 1px');
  await expectStyle(assert, sheet, '.dial-controls', 'border-top', '0');
  for (const part of ['.dial-face', '.dial-controls']) await expectStyle(assert, sheet, [part, `.package-dial ${part}`], 'border-radius', '0');
  assert.equal(await sheet.get('.tree-dial', 'padding'), undefined, 'only the recorded tree sets the dial off from its edges');
});

test('a row shows the pointer and its selection behind its line, and the header of a package only its selection', async () => {
  const sheet = await loadStylesheet(), head = ':where(.tree-box) > .tree-row:first-child', selected = '.tree-row[aria-selected="true"]';
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:hover'], '--ground', 'var(--sd-subtle)');
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:hover', selected], '--ground', 'var(--sd-action-soft)');
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:hover', head], 'background-color', 'var(--sd-tree-head)');
  await expectStyle(assert, sheet, ['.tree-row', '.tree-row:hover', head, selected], 'background-color', 'var(--ground)');
  // The colour alone: the line is a picture in the background.
  assert.equal(await sheet.get(selected, 'background-image'), undefined);
});

test('the dial of a loop leaves vertical swipes to the page, hides its input from view alone and shows the focus on its face', async () => {
  const sheet = await loadStylesheet();
  for (const [selector, property, value] of [['.dial-face', 'touch-action', 'pan-y'], ['.dial-strip', 'touch-action', 'pan-y'],
    ['.dial-wheel', 'touch-action', 'pan-y'], ['.dial-face > input', 'opacity', '0'], ['.dial-face > input', 'pointer-events', 'none'],
    ['.dial-face:has(:focus-visible)', 'outline', '2px solid var(--sd-action)'], ['.dial-needle', 'left', '50%'],
    ['.dial-failed', 'fill', 'var(--sd-dial-error)'], ['.dial-bars', 'fill', 'var(--sd-dial-bar)']]) {
    await expectStyle(assert, sheet, selector, property, value);
  }
});

test('the hidden words of a link in a row stay in the table, whose own scrolling they would else leave', async () => {
  const sheet = await loadStylesheet();
  await expectStyle(assert, sheet, '.cell-link', 'position', 'relative');
  await expectStyle(assert, sheet, '.row-disclosure > summary', 'position', 'relative');
});

test('Show errors or Show messages stands at the right end of the details, in room that the figures leave for it', async () => {
  const sheet = await loadStylesheet(), wide = { width: 1366 }, narrow = { width: 1000 };
  for (const [property, value] of [['position', 'absolute'], ['top', '0.9rem'], ['right', '0.8rem']]) {
    await expectStyle(assert, sheet, '.tree-events', property, value);
  }
  await expectStyle(assert, sheet, '.tree-details', 'position', 'relative');
  // Wide, always, so that no column moves between two steps; narrow, only beside the name and only with the button.
  await expectStyle(assert, sheet, '.tree-details > dl', 'margin-inline-end', '7rem', wide);
  await expectStyle(assert, sheet, '.tree-details > dl', 'margin-inline-end', '0', narrow);
  await expectStyle(assert, sheet, '.tree-details:has(> .tree-events:not([hidden])) > dl > :first-child', 'padding-inline-end', '7rem', narrow);
});

test('the diagram fills the window in the expanded view, and its results differ in more than colour', async () => {
  const sheet = await loadStylesheet(), panel = '[data-tree-panel][data-expanded]', failed = '.tree-result[data-result="1"]';
  for (const [selector, property, value] of [[panel, 'position', 'fixed'], [panel, 'inset', '0'], [panel, 'flex-direction', 'column'],
    [`${panel} > .tree-canvas`, 'min-height', '0'], [`:root:has(${panel})`, 'overflow', 'hidden'],
    [`${failed} path:first-child`, 'fill', 'currentColor'], [`${failed} path + path`, 'stroke', 'var(--sd-tree-box)'],
    ['.tree-path > dd', 'font-family', 'var(--sd-font-mono)'],
    ['.tree-details', 'max-height', 'min(12rem, 40vh)'], ['.tree-details', 'overflow', 'auto'], ['.tree-details', 'flex', 'none'],
    ['.tree-details dd', 'min-height', '1lh'], ['.tree-canvas', 'overflow', 'auto'],
    ['.tree-row[aria-selected="true"]', 'box-shadow', 'inset 3px 0 var(--sd-action)']]) {
    await expectStyle(assert, sheet, selector, property, value);
  }
  const forced = { media: '(forced-colors: active)' };
  // An outline takes no room: a row that wrapped once selected would move the lines beneath it.
  await expectStyle(assert, sheet, '.tree-row[aria-selected="true"]:not(:focus-visible)', 'outline', '2px dotted Highlight', forced);
  await expectStyle(assert, sheet, `${failed} path + path`, 'stroke', 'Canvas', forced);
  assert.match(readTemplate('execution.html'), /data-tree-scroll[^>]* tabindex="-1"/);
});

test('the package file view fills the window too, and shows a disabled step and an any-of line by more than colour', async () => {
  const sheet = await loadStylesheet(), panel = '[data-file-panel][data-expanded]';
  // A package start without an end has a bar without a right end.
  await expectStyle(assert, sheet, '.time-bar[data-open][data-group]::after', 'display', 'none');
  // The timeline fills the window by the same rules.
  for (const [part, property, value] of [['', 'position', 'fixed'], [' > .table-toolbar', 'flex', 'none'], [' > .tree-canvas', 'flex', '1']]) {
    await expectStyle(assert, sheet, `[data-time-panel][data-expanded]${part}`, property, value);
  }
  await expectStyle(assert, sheet, ':root:has([data-time-panel][data-expanded])', 'overflow', 'hidden');
  for (const [selector, property, value] of [[panel, 'position', 'fixed'], ['.package-step', 'position', 'absolute'],
    [`${panel} > .table-toolbar`, 'max-height', '60%'], [`${panel} > .table-toolbar`, 'overflow', 'auto'],
    ['.package-step[data-off]', 'border-style', 'dashed'],
    [['.package-name', '.package-step[data-off] .package-name'], 'color', 'var(--sd-secondary)'], ['.tree-lines path[data-any]', 'stroke-dasharray', '5 4'],
    // The longest word of a name counts for the least width of its step, and what stands under the name does not.
    ['.package-name', 'overflow-wrap', 'break-word'], ['.package-note', 'contain', 'inline-size'],
    ['.package-label', 'pointer-events', 'none'], ['.tree-canvas[data-pannable][data-dragging]', 'cursor', 'grabbing'],
    ['.package-step:focus-visible', 'outline', '2px solid var(--sd-action)']]) {
    await expectStyle(assert, sheet, selector, property, value);
  }
  assert.match(readTemplate('execution.html'), /<input type="file" accept="\.dtsx" data-file-input aria-label="Package file" hidden>/);
});

test('boxes, steps and the dial of the Tree tab take their colours, corners and type from the tokens', async () => {
  const sheet = await loadStylesheet(), step = '.package-step', failed = `${step}[data-result="1"]`;
  for (const [selector, property, value] of [['.tree-box[data-result="0"]', 'border-color', 'var(--sd-success)'],
    ['.tree-box[data-result="1"]', 'border-color', 'var(--sd-error)'], [`${step}[data-result="0"]`, 'border-color', 'var(--sd-success)'],
    [failed, 'border-color', 'var(--sd-error)'], [[step, failed, `${step}[aria-selected="true"]`], 'border-color', 'var(--sd-action)'],
    ['.package-note', 'color', 'var(--sd-secondary)'], ['.package-label', 'border-radius', 'var(--sd-radius-chip)'],
    ['.dial-face', 'border', '1px solid var(--sd-tree-edge)'], ['.tree-row', 'scroll-margin', '1rem'],
    ['.dial-mark', 'fill', 'var(--sd-error)'], ['.dial-controls .dial-mark', 'stroke', 'none'],
    [':root', '--sd-font-dial', 'Bahnschrift, "DIN Alternate", "Segoe UI", sans-serif'],
    ['.dial-scale text', 'font', '12px var(--sd-font-dial)'], ['.dial-time', 'font', '12px var(--sd-font-dial)'],
    ['.dial-readout', 'font-family', 'var(--sd-font-dial)']]) await expectStyle(assert, sheet, selector, property, value);
  // Under the pointer, and with the focus: the strip of controls cuts what leaves it, so their ring lies within the button.
  const hovered = 'button:hover:enabled:not([aria-disabled="true"])', seek = '.dial-controls > .dial-seek', turn = '.dial-wheel > button';
  for (const toggle of ['.tree-toggle', '.package-toggle']) for (const property of ['border-color', 'color']) {
    await expectStyle(assert, sheet, [toggle, `${toggle}:hover`], property, 'var(--sd-action)');
  }
  await expectStyle(assert, sheet, [hovered, '.dial-controls button', seek, `${seek}:hover:enabled`], 'background', 'var(--sd-subtle)');
  assert.match(await sheet.get([hovered, '.dial-controls button', turn, `.dial-wheel > ${hovered}`], 'background'), /^repeating-linear-gradient\(/);
  await expectStyle(assert, sheet, [':focus-visible', '.dial-controls button:focus-visible'], 'outline-offset', '-3px');
  for (const [selector, offset] of [['.package-step:focus-visible', '2px'], ['.dial-face:has(:focus-visible)', '2px'], ['.tree-row:focus-visible', '-2px']]) {
    await expectStyle(assert, sheet, [':focus-visible', selector], 'outline-offset', offset);
    await expectStyle(assert, sheet, [':focus-visible', selector], 'outline', '2px solid var(--sd-action)');
  }
  await expectStyle(assert, sheet, ['.dial-face', '.dial-face:active'], 'cursor', 'grabbing');
  // The mark is a shape in an svg without a fill: no more specific rule takes its own away.
  assert.deepEqual(sheet.setting('fill').map(rule => rule.selector).filter(selector => selector.includes('.dial-mark')), ['.dial-mark']);
});

test('a package start without a confirmed end has a dashed border, in no colour of a result', async () => {
  const sheet = await loadStylesheet(), box = ['.tree-box', '.tree-box[data-result="incomplete"]'];
  await expectStyle(assert, sheet, box, 'border-left-style', 'dashed');
  await expectStyle(assert, sheet, box, 'border-color', 'var(--sd-action)');
  const mark = ['.tree-result', '.tree-result[data-result="incomplete"]'];
  await expectStyle(assert, sheet, mark, 'color', 'var(--sd-action)');
  await expectStyle(assert, sheet, `${mark[1]} path:first-child`, 'stroke-dasharray', '2.6 2.5');
  // A recorded end changes nothing, so no rule names it.
  const named = sheet.rules.flatMap(rule => rule.selectors).filter(({ text }) => /data-result="?complete/.test(text));
  assert.deepEqual(named, []);
});

test('a zero-duration History dot keeps the surface fill: the [data-zero] rule follows the actual-series rule', async () => {
  // The dot is both [data-series="actual"] and [data-zero]; both selectors have the same specificity, so source order decides.
  const sheet = await loadStylesheet();
  const index = selector => sheet.rules.findLastIndex(rule => rule.media === '' && rule.selectors.some(entry => entry.text === selector)
    && rule.declarations.some(declaration => declaration.property === 'fill'));
  const actual = index('.history-duration-plot [data-series="actual"]'), zero = index('.chart-frame [data-zero]');
  assert.ok(actual >= 0 && zero >= 0);
  assert.ok(zero > actual, 'the zero-dot fill must come later');
  await expectStyle(assert, sheet, '.chart-frame [data-zero]', 'fill', 'var(--sd-surface)');
  // Only these rules set fill; a new or more specific one that could reach the dots must update this list.
  // Those of the iteration dial stand in the Tree tab alone.
  assert.deepEqual([...new Set(sheet.setting('fill').map(rule => `${rule.media} ${rule.selector}`.trim()))]
    .filter(selector => !/(^|\) )\.dial-/.test(selector)).sort(), [
    '.chart-frame [data-chart-hit]', '.chart-frame [data-zero]', '.history-duration-plot [data-failed]',
    '.history-duration-plot [data-series="actual"]',
    '.tree-lines path[data-heads]', '.tree-result[data-result="1"] path:first-child', '[data-chart-status]',
    // The bars of the latest runs, in the Packages view.
    '[data-run="failed"]', '[data-run="other"]', '[data-run="running"]', '[data-run="succeeded"]']);
  // The dot matches both rules: at every width the surface fill wins.
  for (const width of [420, 900, 1400]) {
    await expectStyle(assert, sheet, ['.history-duration-plot [data-series="actual"]', '.chart-frame [data-zero]'], 'fill',
      'var(--sd-surface)', { width });
  }
});

test('summary counts sit flush in their cards and the filter checkbox label keeps its spacing', async () => {
  const sheet = await loadStylesheet();
  const zero = await sheet.value('margin-top', '0');
  for (const width of [420, 900, 1400]) {
    for (const property of ['margin-top', 'margin-bottom']) {
      const value = await sheet.get(['.summary-card strong[data-empty="true"]', '.summary-card strong', 'strong'], property, { width });
      assert.ok([undefined, zero].includes(value), `${property} at ${width}: ${value}`);
    }
    await expectStyle(assert, sheet, ['.check-label', 'label'], 'margin-top', '0.8rem', { width });
    await expectStyle(assert, sheet, ['.check-label', 'label'], 'display', 'flex', { width });
    for (const choices of ['.history-choices', '.parameter-choices']) {
      const inside = [`${choices} .check-label`, `:is(.history-choices, .parameter-choices) .check-label`, '.check-label', 'label'];
      await expectStyle(assert, sheet, inside, 'margin-top', '0', { width });
    }
  }
});

test('in forced colours what only a background or a shade says keeps a colour of its own', async () => {
  const sheet = await loadStylesheet(), forced = { media: '(forced-colors: active)' };
  // The rules that match each control: its own and the one for all controls that are chosen.
  const chosen = [['.filter-presets > [aria-pressed="true"]', 'button[aria-pressed="true"]'],
    ['.segments > button[aria-pressed="true"]', '.segments > button', 'button[aria-pressed="true"]'], ['.catalog-choice[aria-pressed="true"]', 'button[aria-pressed="true"]'],
    ['.detail-tab-list button[aria-selected="true"]', 'button[aria-selected="true"]'], ['.suggestions [aria-selected="true"]', 'li[aria-selected="true"]'],
    ['.summary-card[aria-current="true"]'], ['[data-timeline-toggle][aria-expanded="true"]'], ['[data-history-chart-toggle][aria-expanded="true"]']];
  for (const control of chosen) {
    for (const [property, value] of [['forced-color-adjust', 'none'], ['background', 'var(--sd-action-soft)'], ['--sd-action-soft', 'Highlight'],
      ['--sd-action', 'HighlightText'], ['--sd-secondary', 'HighlightText'], ['--sd-tone', 'HighlightText'], ['--sd-text', 'HighlightText'],
      ['outline-color', 'CanvasText']]) await expectStyle(assert, sheet, control, property, value, forced);
    assert.equal(await sheet.get(control, 'forced-color-adjust'), undefined);
  }
  for (const mark of ['.refresh-status::before', '.summary-card > span::before', '[data-chart-status]::before']) {
    await expectStyle(assert, sheet, mark, 'forced-color-adjust', 'none', forced);
  }
  // Nothing in a chosen card keeps a colour meant for the page: its label, its dot, the count of failures, and all under the pointer.
  const card = '.summary-card[aria-current="true"]';
  for (const part of [[`${card} > span`, '.summary-card > span'], [`${card} > strong`, '.summary-card strong', '.summary-card strong[data-level="error"]'],
    [card, `.summary-card[href]${card.slice(13)}:hover`, '.summary-card[href]:hover']]) await expectStyle(assert, sheet, part, 'color', 'HighlightText', forced);
  await expectStyle(assert, sheet, [`${card} > span`, '.metric-failed'], '--sd-tone', 'HighlightText', forced);
  // Shape or line, not the shade alone: a failure in a bar and in the strip of a loop, a choice that waits, the needle.
  await expectStyle(assert, sheet, '.chart-frame [data-chart-status="4"]', 'stroke', 'CanvasText', forced);
  await expectStyle(assert, sheet, ['.dial-strip-failed', '.dial-strip-bars'], 'fill', 'CanvasText', forced);
  await expectStyle(assert, sheet, '.dial-needle', '--sd-dial-needle', 'CanvasText', forced);
  await expectStyle(assert, sheet, '.dial-needle', 'forced-color-adjust', 'none', forced);
  await expectStyle(assert, sheet, '.chart-frame [data-chart-status="4"]', 'stroke-width', '2', forced);
  await expectStyle(assert, sheet, '.chart-frame [data-chart-status="4"]', 'vector-effect', 'non-scaling-stroke', forced);
  await expectStyle(assert, sheet, '[data-chart-status="4"]::before', 'outline', '1px solid CanvasText', forced);
  const waiting = `:is(${['pressed', 'selected', 'current', 'expanded'].map(state => `[aria-${state}="true"]`).join(', ')}):is([aria-disabled="true"], :disabled)`;
  await expectStyle(assert, sheet, `${waiting}:not(:focus-visible)`, 'outline', '1px dashed HighlightText', forced);
  await expectStyle(assert, sheet, [':focus-visible', waiting], 'outline-style', 'dashed', forced);
  for (const part of ['span', 'strong']) {
    await expectStyle(assert, sheet, [`.summary-card[aria-disabled="true"]:not([aria-current="true"]) > ${part}`, `.summary-card > ${part}`], 'color', 'GrayText', forced);
  }
  await expectStyle(assert, sheet, 'button[aria-disabled="true"]:not([aria-pressed="true"], [aria-selected="true"], [aria-expanded="true"])', 'color', 'GrayText', forced);
  await expectStyle(assert, sheet, 'select[aria-disabled="true"]:not([aria-pressed="true"], [aria-selected="true"], [aria-expanded="true"])', 'color', 'GrayText', forced);
  for (const [token, value] of [['--sd-text', 'CanvasText'], ['--sd-secondary', 'CanvasText'], ['--sd-action', 'CanvasText'], ['--sd-surface', 'Canvas']]) {
    await expectStyle(assert, sheet, 'svg', token, value, forced);
  }
  // A bar of a chart is an option too, and keeps the tokens of its drawing.
  assert.ok(sheet.setting('--sd-text').every(({ branches }) => branches.every(text => !/role="option"|^\[aria-selected/.test(text))));
  await expectStyle(assert, sheet, '.chart-frame g[data-selected="true"] [data-chart-hit]', 'stroke', 'Highlight', forced);
  await expectStyle(assert, sheet, '.package-step[aria-selected="true"]:not(:focus-visible)', 'outline', '2px dotted Highlight', forced);
});
