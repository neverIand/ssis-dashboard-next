// Read-only survey for the ui-smells skill: the texts of the native pages, and candidates per smell. Changes nothing.
// Run from the repository root: node .claude/skills/ui-smells/survey.mjs > <run dir>/survey-raw.md
// It finds words and declarations, not smells: whether a border, a hint or a badge has a reason is judged on the page.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const load = relative => import(pathToFileURL(path.join(root, relative)));
const { parseAst } = await load('web/node_modules/rolldown/dist/parse-ast-index.mjs');
const { stylesheet } = await load('web/tests/css-rules.js');
const read = relative => readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');
const files = (dir, type) => readdirSync(path.join(root, dir)).filter(name => name.endsWith(type)).sort().map(name => `${dir}/${name}`);

// Texts: { place, kind, text }. Kind is "text", an attribute's name, or "script".
const texts = [];
const sign = /\p{Extended_Pictographic}|[^\x00-\x7f\s…]/u; // An arrow, a cross or a dash can be the whole text.
const add = (file, source, index, kind, text) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (/\p{L}/u.test(clean) || sign.test(clean)) texts.push({ place: `${file}:${source.slice(0, index).split('\n').length}`, kind, text: clean });
};
const blank = text => text.replace(/[^\n]/g, ' ');
const shown = new Set(['title', 'aria-label', 'aria-description', 'aria-roledescription', 'placeholder', 'alt', 'label']);
for (const file of files('dashboard/templates/app', '.html')) {
  // Macro arguments hold texts too, so Jinja's quoted strings are listed before its tags are blanked.
  const source = read(file).replace(/<!--[\s\S]*?-->|\{#[\s\S]*?#\}|<style[\s\S]*?<\/style>|<script\b[\s\S]*?<\/script>|<path[^>]*>/g, blank);
  for (const tag of source.matchAll(/\{[{%][\s\S]*?[%}]\}/g)) {
    // In a loop's values, labels can be single lower-case words among the keys: all are listed, each once.
    if (/^\{%-?\s*for\b/.test(tag[0])) {
      const values = [...tag[0].matchAll(/"([^"]*)"|'([^']*)'/g)].map(item => item[1] ?? item[2]);
      for (const text of new Set(values)) add(file, source, tag.index, 'loop', text);
      continue;
    }
    for (const item of tag[0].matchAll(/"([^"]*)"|'([^']*)'/g)) {
      const text = item[1] ?? item[2];
      if (/\s|^\p{Lu}/u.test(text)) add(file, source, tag.index + item.index, 'macro', text);
    }
  }
  const markup = source.replace(/\{%[\s\S]*?%\}/g, blank).replace(/\{\{[\s\S]*?\}\}/g, match => /["'<>]/.test(match) ? blank(match) : match);
  for (const item of markup.matchAll(/([\w-]+)="([^"]*)"/g)) if (shown.has(item[1])) add(file, markup, item.index, item[1], item[2]);
  for (const item of markup.matchAll(/>([^<>]+)(?=<)/g)) add(file, markup, item.index + 1, 'text', item[1].replace(/\{\{[\s\S]*?\}\}/g, '…'));
}
const walk = (node, visit, parent = null, key = '') => {
  if (Array.isArray(node)) { for (const item of node) walk(item, visit, parent, key); return; }
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') { if (visit(node, parent, key) === false) return; parent = node; }
  for (const name of Object.keys(node)) if (name !== 'type') walk(node[name], visit, parent, name);
};
for (const file of files('web/src', '.js')) {
  const source = read(file);
  walk(parseAst(source, { lang: 'js', sourceType: 'module' }), (node, parent) => {
    if (/^(Import|Export(Named|All))Declaration$/.test(node.type) && node.source) return false;
    const text = node.type === 'Literal' && typeof node.value === 'string' ? node.value
      : node.type === 'TemplateLiteral' ? node.quasis.map(item => item.value.cooked).join('…') : null;
    if (text === null) return;
    // Selectors, fixed SVG paths and single lower-case words are left out; other code strings are listed too.
    const selector = /^(querySelector(All)?|closest|matches|matchMedia|createElement(NS)?|(add|remove)EventListener)$/
      .test(parent?.type === 'CallExpression' ? parent.callee.property?.name ?? '' : '');
    if (!selector && (/\s\p{L}|\p{L}\s/u.test(text) || /^\p{Lu}/u.test(text) || /^\(.*\p{L}.*\)$/u.test(text) || sign.test(text))
        && !/^[MmLlHhVvCcSsQqTtAaZz\d\s.,…-]*\d[MmLlHhVvCcSsQqTtAaZz\d\s.,…-]*$/.test(text)) add(file, source, node.start, 'script', text);
  });
}

const out = [];
const section = (title, items) => { out.push(`\n## ${title} (${items.length})\n`, ...(items.length ? items.map(item => `- ${item}`) : ['None.'])); };
const quote = item => `${item.place} [${item.kind}] ${item.text}`;
const matching = pattern => texts.filter(item => pattern.test(item.text)).map(quote);
const css = [];
const { rules } = await stylesheet();
for (const rule of rules) for (const item of rule.declarations) {
  css.push({ property: item.property, value: item.value, text: `\`${rule.selectors.map(entry => entry.text).join(', ')}\` ${item.property}: ${item.value}${rule.media ? ` (${rule.media})` : ''}` });
}
const styles = (property, value = /./) => css.filter(item => property.test(item.property) && value.test(item.value)).map(item => item.text);
// Hue, saturation and lightness of each hex colour in a value.
const colours = value => [...value.matchAll(/#([\da-f]{6}|[\da-f]{3})(?=[\da-f]{0,2}\b)/gi)].map(match => {
  const hex = match[1].length === 3 ? match[1].replace(/./g, '$&$&') : match[1];
  const [r, g, b] = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), range = high - low, light = (high + low) / 2;
  const hue = range === 0 ? 0 : 60 * (high === r ? ((g - b) / range + 6) % 6 : high === g ? (b - r) / range + 2 : (r - g) / range + 4);
  return { hue, light, saturation: range === 0 ? 0 : range / (1 - Math.abs(2 * light - 1)) };
});
const coloured = test => [...new Set(css.filter(item => colours(item.value).some(test)).map(item => item.text))];

out.push('# UI smell survey', '', `${texts.length} texts, ${css.length} declarations. Candidates only; most hits are fine.`);
section('Core: movement, blur and shadow, each needs a reason', [...styles(/^(animation|transition)(-name|-property)?$/, /^(?!none|0s)/),
  ...styles(/^(-webkit-)?(backdrop-)?filter$/, /^(?!none)/), ...styles(/^box-shadow$/, /^(?!none)/), ...styles(/^animation-timeline$|^perspective$/)]);
section('1 Eyebrows: capitals, spaced letters, monospace, numbered or slashed labels', [...styles(/^text-transform$/, /uppercase/),
  ...styles(/^letter-spacing$/, /^(?!0(?!\.)|normal|-)/), ...styles(/^font(-family)?$/, /mono|consol|courier/i),
  ...matching(/(^|\s)\/\/(\s|$)|^\d{2}\s*[—–/-]\s|^[^a-z]*\p{Lu}{4,}[^a-z]*[:|][^a-z]*$/u)]);
section('2 Leakage: words of the backend, the build or the task given to the model', matching(
  /\b(client.side|server.side|in (this|your|the) browser|locally|built (with|on)|powered by|written (in|with)|api|sql|quer(y|ies)|cache\w*|cursor|token|payload|schema|endpoint|polling|stream|queued?|processed|not stored|not sent|mocks?|real (data|services)|worker|thread|bucket|observations?|identity|numeric|instance|null|cohort|\w+_\w+)\b/i));
section('3 Badges and telemetry: words of a normal state, and what looks like a badge', [
  ...matching(/^\W*(active|verified|live|synced|online|connected|ready|optimal|healthy|operational|enabled|up to date|ok|normal|recorded)\W*$/i),
  ...[...new Set(css.flatMap(item => item.text.match(/^`[^`]+`/)[0].match(/\.[\w-]*(badge|chip|pill|dot|pulse|status|state|mark)[\w-]*/g) ?? []))].sort()]);
section('4 Purple and gradients', [...styles(/./, /gradient\(/), ...coloured(({ hue, saturation, light }) => hue >= 235 && hue <= 300 && saturation > 0.3 && light > 0.15 && light < 0.9)]);
section('5 Containers: grids of equal columns, and boxes with a border and a radius', [...styles(/^grid-template/, /repeat\(/),
  ...rules.filter(rule => rule.declarations.some(item => /^border(-width)?$/.test(item.property) && !/^(0|none)/.test(item.value))
    && rule.declarations.some(item => /radius/.test(item.property))).map(rule => `\`${rule.selectors.map(item => item.text).join(', ')}\``)]);
section('6 Emoji and pictographs', [...matching(/\p{Extended_Pictographic}|[\u2190-\u21ff\u2300-\u27bf]/u), ...styles(/^content$/, /[^\x00-\x7f]/)]);
section('7 Marketing words, greetings and formulas', matching(
  /\b(elevate|supercharge|unleash|streamline|empower|unlock|transform|seamless\w*|intuitive\w*|effortless\w*|powerful|cutting.edge|next.generation|smart|command cent(er|re)|experience the|welcome|pro tip|ready to|it.s not just)\b|!$/i));
section('7 Texts of 20 words or more: hints, tips and explanations', texts.filter(item => item.text.split(' ').length >= 20).map(quote));
section('8 Serif type and cream, clay or sage colours', [...styles(/^font(-family)?$/, /(?<!sans-)serif|georgia|fraunces|playfair|cormorant|jetbrains/i),
  ...coloured(({ hue, saturation, light }) => (hue >= 25 && hue <= 65 && light > 0.85 && saturation > 0.1) || (hue >= 8 && hue <= 25 && saturation > 0.3 && light > 0.35 && light < 0.75)
    || (hue >= 80 && hue <= 160 && saturation > 0.05 && saturation < 0.45 && light > 0.4 && light < 0.8))]);
section('All texts', texts.map(quote));
console.log(out.join('\n'));
