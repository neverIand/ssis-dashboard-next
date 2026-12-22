// Read the Node tests' structure for the test-tidy skill: prints JSON, runs no test, changes nothing.
// Usage (repository root): node .claude/skills/test-tidy/extract.mjs [TESTS_DIR]
// A test's `code` is its text without its title. Its `context` is the file-level helpers, constants and hooks it is seen to
// reach, also through this folder's own modules, and what encloses it (a describe with its hooks, a forEach table). So a
// moved test that now binds to a different helper of the same name does not compare as equal, and one whose helper moved
// unchanged into a shared file does. A file's `rest` is everything outside those tests: what this script cannot follow
// (named callbacks, dynamic imports, set-up statements) still shows there when it changes.
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const dir = path.resolve(process.argv[2] ?? 'web/tests');
const { parseAst } = await import(pathToFileURL(path.join(root, 'web/node_modules/rolldown/dist/parse-ast-index.mjs')));
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const CHECK = /^(?:assert|expect|check|verify|validate|must)/i;

function walk(node, visit, parent = null, key = '') {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit, parent, key); return; }
  if (typeof node.type === 'string') { if (visit(node, parent, key) === false) return; parent = node; }
  for (const name of Object.keys(node)) if (name !== 'type') walk(node[name], visit, parent, name);
}
// Names a node may refer to. A property or parameter with the name of a file-level binding is counted too: that can only
// report a difference that is not there, never hide one.
function names(node) {
  const found = new Set();
  walk(node, (child, parent, key) => {
    if (child.type !== 'Identifier') return;
    if (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) return;
    if (parent?.type === 'Property' && key === 'key' && !parent.computed && !parent.shorthand) return;
    found.add(child.name);
  });
  return found;
}
function patternNames(node) {
  const found = [];
  walk(node, (child, parent, key) => {
    if (child.type === 'Identifier' && !(parent?.type === 'Property' && key === 'key' && !parent.shorthand)) found.push(child.name);
  });
  return found;
}
const calleeName = node => node.type === 'Identifier' ? node.name
  : node.type === 'MemberExpression' && !node.computed ? `${calleeName(node.object)}.${node.property.name}` : '';
const isTest = node => node.type === 'CallExpression' && /^(?:test|it|\w+\.test)(?:\.(?:skip|only|todo))?$/.test(calleeName(node.callee))
  && node.arguments.length > 0 && node.arguments.some(item => /FunctionExpression$/.test(item.type));

// The text with each cut replaced by the mark: a file's rest keeps where its tests stand between its set-up statements.
function without(text, cuts, offset, mark = '') {
  let kept = '', at = 0;
  for (const cut of [...cuts].sort((a, b) => a.start - b.start)) {
    if (cut.start - offset < at) continue;   // two tests in one loop share its range
    kept += text.slice(at, cut.start - offset) + mark;
    at = cut.end - offset;
  }
  return kept + text.slice(at);
}

const files = [], modules = new Map(), pending = [], rests = new Map();
for (const file of readdirSync(dir, { recursive: true }).filter(name => /\.[cm]?js$/.test(name)).sort()) {
  const source = readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const line = index => source.slice(0, index).split('\n').length;
  const text = node => source.slice(node.start, node.end);
  const id = path.relative(root, path.join(dir, file)).replaceAll('\\', '/');
  const bindings = new Map(), imports = [], helpers = [], tests = [], hooks = [];
  const body = parseAst(source, { lang: 'js', sourceType: 'module' }).body;
  for (const statement of body) {
    if (statement.type === 'ImportDeclaration') {
      const from = statement.source.value;
      const target = from.startsWith('.') ? path.relative(root, path.resolve(dir, path.dirname(file), from)).replaceAll('\\', '/') : from;
      const locals = statement.specifiers.map(item => {
        const imported = item.type === 'ImportSpecifier' ? item.imported.name ?? item.imported.value : item.type === 'ImportDefaultSpecifier' ? 'default' : '*';
        bindings.set(item.local.name, { text: `import ${target}#${imported}`, uses: new Set(), from: target, imported });
        return imported;
      });
      imports.push({ module: target, names: locals });
      continue;
    }
    const exported = /^Export/.test(statement.type);
    const declaration = exported ? statement.declaration : statement;
    if (declaration && /^(?:Function|Class)Declaration$/.test(declaration.type)) {
      bindings.set(declaration.id.name, { text: text(declaration), uses: names(declaration) });
      helpers.push({ name: declaration.id.name, code: text(declaration), line: line(statement.start), exported });
    } else if (declaration?.type === 'VariableDeclaration') {
      for (const item of declaration.declarations) for (const name of patternNames(item.id)) {
        bindings.set(name, { text: text(item), uses: names(item) });
        helpers.push({ name, code: text(item), line: line(statement.start), exported, function: /Function/.test(item.init?.type ?? '') });
      }
    } else if (exported) {
      for (const item of statement.specifiers ?? []) helpers.push({ name: item.exported.name, code: text(statement), line: line(statement.start), exported });
    } else {
      let found = false;
      walk(statement, node => { if (isTest(node)) found = true; });
      if (!found) hooks.push(statement);   // before/after hooks and other set-up at file level touch every test
    }
  }
  modules.set(id, { bindings, source, hooks: hooks.map(text) });
  const hookNames = hooks.flatMap(node => [...names(node)]), cuts = [];
  for (const statement of body) {
    if (statement.type === 'ImportDeclaration' || /Declaration$/.test(statement.type)) continue;
    const inside = [];
    walk(statement, node => {
      if (!isTest(node)) return;
      const title = node.arguments[0], titled = /Literal$/.test(title.type), end = titled ? title.end : node.start;
      // A test registered in a loop keeps the whole loop: its table is part of the case.
      const own = statement.type === 'ExpressionStatement' ? node : statement;
      const code = own === node && titled ? source.slice(node.start, title.start) + source.slice(end, node.end) : text(own);
      const test = {
        title: titled ? (title.value ?? text(title).slice(1, -1)) : text(title), literal: title.type === 'Literal', loop: own !== node,
        line: line(node.start), lines: line(node.end) - line(node.start) + 1, code, body: text(node.arguments.at(-1)),
        // The fixed parts of a title built at run time; null when it is another expression.
        pattern: title.type === 'TemplateLiteral' ? title.quasis.map(item => item.value.cooked) : titled ? [title.value] : null,
      };
      tests.push(test);
      pending.push({ test, id, start: [...names(statement), ...hookNames], hooks: hooks.map(text), node });
      // The rest of its line goes with it, so that a removed test leaves nothing behind.
      const tail = own.end + (/^[ \t]*;?[ \t]*(?:\n|$)/.exec(source.slice(own.end))?.[0].length ?? 0);
      inside.push({ start: own.start, end: tail, looped: own !== node });
      return false;   // subtests belong to their parent
    });
    // What is left of the statement around its tests: empty for a plain test(...).
    const shell = inside.some(item => item.looped) ? '' : without(source.slice(statement.start, statement.end), inside.map(item => ({ start: item.start, end: Math.min(item.end, statement.end) })), statement.start);
    if (/[^\s;]/.test(shell.replace(/^await\b/, ''))) for (const item of pending.slice(-inside.length || pending.length)) item.hooks.push(shell);
    cuts.push(...inside);
  }
  rests.set(id, without(source, cuts, 0, '<test>\n'));
  files.push({ file: id, lines: source.split('\n').length, imports, helpers, tests, rest: rests.get(id) });
}
// Every helper a test reaches, by name and text, wherever this folder keeps it.
function reach(id, start) {
  const seen = new Set(), found = new Set(), queue = start.map(name => [id, name]);
  while (queue.length) {
    const [file, name] = queue.pop(), owner = modules.get(file), binding = owner?.bindings.get(name);
    if (!binding || seen.has(`${file}#${name}`)) continue;
    seen.add(`${file}#${name}`);
    if (binding.from && !['*', 'default', name].includes(binding.imported)) found.add(`${name} is ${binding.imported}`);   // swapped aliases
    if (binding.from && modules.has(binding.from)) {
      const next = modules.get(binding.from);
      if (next.bindings.has(binding.imported)) queue.push([binding.from, binding.imported]);
      else found.add(`${binding.text}=${hash(next.source)}`);   // a namespace or re-export: the whole file counts
      next.hooks.forEach(hook => found.add(hook));
      continue;
    }
    found.add(`${name}=${binding.text}`);
    for (const used of binding.uses) queue.push([file, used]);
  }
  return [...found].sort();
}
for (const { test, id, start, hooks, node } of pending) {
  const context = [...reach(id, start), ...hooks].join('\n');
  test.context = hash(context);
  test.asserts = /\b(?:assert|expect|check|verify|validate|must)[\w.]*\(/i.test(context);
  walk(node.arguments.slice(1), child => {
    if (child.type === 'CallExpression' && calleeName(child.callee).split('.').some(part => CHECK.test(part))) test.asserts = true;
  });
}
process.stdout.write(JSON.stringify(files));
