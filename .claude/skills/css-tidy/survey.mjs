// Read-only survey of web/src/styles.css for the css-tidy skill. Prints Markdown; changes nothing.
// Run from the repository root: node .claude/skills/css-tidy/survey.mjs > <run dir>/survey-raw.md
// It reuses the tests' parsed-rule helper (Lightning CSS, nesting flattened), so selectors, media conditions and
// values each have one spelling. Findings are candidates: the skill's judgement step decides what to change.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { sharedStyles, styles, stylesheet } from '../../../web/tests/css-rules.js';

const root = new URL('../../../', import.meta.url);
const path = relative => new URL(relative, root);
const source = styles;   // styles.css, then tree.css
const sheet = await stylesheet(source);
const rules = sheet.rules;
const out = [];
const say = line => out.push(line);
const list = (title, items, limit = 60) => {
  say(`\n## ${title} (${items.length})\n`);
  if (!items.length) say('None.');
  items.slice(0, limit).forEach(item => say(`- ${item}`));
  if (items.length > limit) say(`- … ${items.length - limit} more`);
};
// Where a place in the source is: its file and line.
const place = index => {
  const lines = text => text.split('\n').length, before = lines(source.slice(0, index)), first = lines(sharedStyles);
  return before > first ? `tree.css:${before - first}` : `styles.css:${before}`;
};
// Place of the first occurrence of a selector's first simple name in the source, as a hint for the reader.
const line = selector => {
  const name = selector.match(/[.#][\w-]+|\[[\w-]+/)?.[0];
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let index = source.search(new RegExp(`(^|[\\s,{}])${escaped}\\s*[,{]`, 'm'));
  if (index < 0 && name) index = source.indexOf(name);
  return index < 0 ? '?' : place(index);
};
const where = rule => rule.media || 'top level';
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');

// 1. Size.
const comments = Buffer.byteLength((source.match(/\/\*[\s\S]*?\*\//g) ?? []).join(''));
let packaged = 'not built';
try {
  const dir = path('dashboard/static/app/assets/');
  const files = readdirSync(dir).filter(name => name.endsWith('.css'));
  packaged = files.map(name => `${name}: ${gzipSync(readFileSync(new URL(name, dir)), { level: 9 }).length} B gzip-9`).join(', ');
} catch { /* not built */ }
say(`# CSS survey of web/src/styles.css and web/src/tree.css\n`);
say(`- ${source.split('\n').length} lines, ${Buffer.byteLength(source)} B (${comments} B in comments), ${rules.length} parsed rules.`);
say(`- Packaged: ${packaged}.`);

// 2. Declarations a later rule overrides for the same selector in the same context (dead for that selector).
const dead = [];
rules.forEach((rule, position) => rule.selectors.forEach(item => rule.declarations.forEach(declaration => {
  const later = rules.slice(position + 1).find(next => next.media === rule.media && next.selectors.some(other => other.text === item.text)
    && next.declarations.some(entry => entry.property === declaration.property && (entry.important || !declaration.important)));
  if (later) dead.push(`\`${item.text}\` ${declaration.property}: ${declaration.value} — overridden later (${where(rule)}; ≈ ${line(item.text)})`);
})));
list('Overridden declarations (same selector, same context, later rule wins)', dead);

// 3. A selector declared in several rules of one context: merge candidates, unless a group rule is intended.
const repeats = new Map();
rules.forEach(rule => rule.selectors.forEach(item => {
  const key = `${where(rule)}\u0000${item.text}`;
  repeats.set(key, (repeats.get(key) ?? 0) + 1);
}));
list('Selectors declared in more than one rule of the same context', [...repeats].filter(([, count]) => count > 1)
  .map(([key, count]) => { const [media, text] = key.split('\u0000'); return `\`${text}\` ×${count} (${media}; ≈ ${line(text)})`; }));

// 4. Identical declaration blocks under different selectors in one context: candidates for one selector list.
const blocks = new Map();
// One shared declaration (margin: 0, nowrap) between unrelated components is not worth a selector list.
rules.filter(rule => rule.declarations.length > 1).forEach(rule => {
  const key = `${where(rule)}\u0000${rule.declarations.map(item => `${item.property}:${item.value}`).sort().join(';')}`;
  blocks.set(key, [...(blocks.get(key) ?? []), rule.selectors.map(item => item.text).join(', ')]);
});
list('Identical blocks of two or more declarations under different selectors', [...blocks].filter(([, names]) => names.length > 1)
  .map(([key, names]) => `${key.split('\u0000')[0]}: ${names.map(name => `\`${name}\``).join(' | ')} — { ${key.split('\u0000')[1]} }`));

// 5. Media blocks: the same condition written as several blocks, and conditions outside the breakpoint set.
const mediaBlocks = [...strip(source).matchAll(/@media\s+([^{]+)\{/g)].map(match => match[1].trim());
const counts = mediaBlocks.reduce((map, query) => map.set(query, (map.get(query) ?? 0) + 1), new Map());
list('Media conditions written as more than one block', [...counts].filter(([, count]) => count > 1).map(([query, count]) => `\`${query}\` ×${count}`));
list('Media queries in min-/max- syntax (the sheet uses range syntax)', mediaBlocks.filter(query => /\b(min|max)-width\b/.test(query)).map(query => `\`${query}\``));
say(`\nAll media conditions: ${[...counts.keys()].map(query => `\`${query}\``).join(', ')}`);

// 6. Literal values that equal a token: font sizes and radii, and colours outside the token block.
const tokens = new Map();
for (const rule of rules.filter(rule => !rule.media && rule.selectors.some(item => item.text === ':root'))) {
  for (const item of rule.declarations) if (item.property.startsWith('--') && !/var\(|light-dark\(/.test(item.value)) tokens.set(item.value, item.property);
}
const tokenFamilies = { 'font-size': /^--sd-font-/, 'border-radius': /^--sd-radius/ };
const literals = [], colours = [];
for (const rule of rules) for (const item of rule.declarations.filter(entry => !entry.property.startsWith('--'))) {
  const family = tokenFamilies[item.property] ?? (/radius$/.test(item.property) ? tokenFamilies['border-radius'] : undefined);
  const token = tokens.get(item.value);
  if (family && token && family.test(token)) literals.push(`\`${rule.selectors[0].text}\` ${item.property}: ${item.value} → var(${token}) (${where(rule)})`);
  // Lightning CSS prints `transparent` as #0000.
  if (/#[\da-f]{3,8}\b|\brgba?\(|\bhsla?\(/i.test(item.value.replace(/#0000\b/gi, ''))) colours.push(`\`${rule.selectors[0].text}\` ${item.property}: ${item.value} (${where(rule)})`);
}
list('Literal values equal to a token', literals);
list('Colour literals outside custom properties', colours);
const leadingDot = [...strip(source).matchAll(/[\s:(,/-]\.\d+[a-z%]*/g)].map(match => `\`${match[0].trim()}\` at ${place(match.index)}`);
list('Numbers without a leading zero (the sheet writes 0.75rem)', leadingDot);

// 7. Status colours set outside the tone mapping (the sheet maps each status once to --sd-tone/--sd-tone-soft).
const toneProps = /^(color|background|background-color|fill|stroke|border(-\w+)*-color|border(-left|-right|-top|-bottom)?|outline-color|box-shadow)$/;
list('Status selectors setting colours directly instead of --sd-tone', rules.flatMap(rule => rule.selectors
  .filter(item => /\[data-status/.test(item.text))
  .flatMap(item => rule.declarations.filter(entry => toneProps.test(entry.property) && !/forced-colors/.test(rule.media)
    && !/var\(--sd-(tone|status-)/.test(entry.value))
    .map(entry => `\`${item.text}\` ${entry.property}: ${entry.value} (${where(rule)})`))));

// 8. Class and data-attribute names the sheet uses that no source file or template mentions literally.
const read = dir => readdirSync(path(dir), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(js|html)$/.test(entry.name))
  .map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n');
const pages = readdirSync(path('web')).filter(name => name.endsWith('.html')).map(name => readFileSync(path(`web/${name}`), 'utf8'));
const corpus = [read('web/src'), read('dashboard/templates/app'), ...pages].join('\n');
const names = new Set();
for (const rule of rules) for (const item of rule.selectors) {
  for (const match of item.text.matchAll(/\.([a-zA-Z][\w-]*)|\[(data-[\w-]+)/g)) names.add(match[1] ? `.${match[1]}` : match[2]);
}
// A name built from a template prefix (`metric-{{ key }}`, `status-${code}`) counts as used.
const built = name => {
  const prefix = name.replace(/^\./, '').replace(/[^-]+$/, '');
  return prefix !== '' && (corpus.includes(`${prefix}{{`) || corpus.includes(`${prefix}\${`));
};
// A data attribute may also be written as its dataset key (data-history-chart → historyChart).
const mentioned = name => name.startsWith('.') ? corpus.includes(name.slice(1))
  : corpus.includes(name) || corpus.includes(name.replace(/^data-/, '').replace(/-(\w)/g, (_, letter) => letter.toUpperCase()));
const unused = [...names].filter(name => !built(name) && !mentioned(name));
list('Names not found literally in web/src or the native templates (check for built names before removing)',
  unused.map(name => `\`${name}\` (≈ ${line(name.startsWith('.') ? name : `[${name}`)})`));

// 9. Tests that still read the stylesheet text instead of the parsed-rule helper (N-07).
const testDir = path('web/tests/');
const textReaders = readdirSync(testDir).filter(name => name.endsWith('.test.js')).filter(name => {
  const text = readFileSync(new URL(name, testDir), 'utf8');
  return /styles\.css|sharedStyles|treeStyles/.test(text);
});
list('Tests that read the stylesheets as text (allowed only for how tokens are written)', textReaders.map(name => `web/tests/${name}`));

console.log(out.join('\n'));
