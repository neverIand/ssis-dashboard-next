import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { once } from 'node:events';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';
import { createServer, mergeConfig } from 'vite';
import config from '../vite.config.js';

test('production assets are present for Flask packaging', async () => {
  const output = new URL('../../dashboard/static/app/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', output), 'utf8'));
  // One entry per shell template; their shared chunk carries the one stylesheet that a page starts with.
  const entries = Object.entries(manifest).filter(([, chunk]) => chunk.isEntry).map(([key]) => key).toSorted();
  assert.deepEqual(entries, ['src/entry-execution.js', 'src/entry-history.js', 'src/entry-overview.js']);
  const closure = (key, files = new Set()) => {
    const chunk = manifest[key];
    files.add(chunk.file);
    for (const sheet of chunk.css ?? []) files.add(sheet);
    for (const next of chunk.imports ?? []) if (!files.has(manifest[next].file)) closure(next, files);
    return files;
  };
  for (const key of entries) {
    const files = [...closure(key)];
    assert.deepEqual(files.filter(name => name.endsWith('.css')).map(name => name.replace(/-[\w-]+\.css$/, '.css')),
      ['assets/styles.css'], key);
    for (const filename of [...files, 'theme-init.js', 'favicon.svg']) await access(new URL(filename, output));
  }
  // The views of the Tree tab bring one more, the same for all, and each import of a view loads it first.
  const [start] = [...closure('src/entry-execution.js')].filter(name => name.endsWith('.css'));
  const sheets = ['src/render-tree.js', 'src/render-package-file.js', 'src/render-step-timeline.js'].map(key =>
    [...closure(key)].filter(name => name.endsWith('.css') && name !== start));
  assert.equal(sheets[0].length, 1); for (const other of sheets) assert.deepEqual(other, sheets[0]);
  const own = await readFile(new URL(sheets[0][0], output), 'utf8'), first = await readFile(new URL(start, output), 'utf8');
  assert.match(own, /\.tree-row/); assert.match(own, /\.package-step/); assert.match(own, /\.time-row/);
  assert.doesNotMatch(first, /\.tree-row|\.package-step|--sd-dial/);
  const script = await readFile(new URL(manifest['src/entry-execution.js'].file, output), 'utf8');
  const named = JSON.parse(script.match(/m\.f=(\[[^\]]*\])/)[1]);
  const imports = [...script.matchAll(/import\(`\.\/(render-[\w-]+)\.js`\),__vite__mapDeps\((\[[\d,]*\])\)/g)];
  assert.deepEqual(imports.map(([, name]) => name.replace(/-[\w-]{8}$/, '')).toSorted(), ['render-package-file', 'render-step-timeline', 'render-tree']);
  for (const [, name, places] of imports) {
    assert.ok(JSON.parse(places).some(place => named[place] === sheets[0][0].replace('assets/', './')), name);
  }
  await assert.rejects(access(new URL('LICENSES.txt', output)), 'No third-party code ships, so no notice either');
});

test('production targets Baseline 2025 browsers without a modulepreload polyfill', async () => {
  assert.deepEqual(config.build.target, ['chrome143', 'edge143', 'firefox146', 'safari26.2', 'ios26.2']);
  assert.equal(config.build.modulePreload.polyfill, false);
  const output = new URL('../../dashboard/static/app/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', output), 'utf8'));
  // The polyfill's distinctive part reads the page's existing preload links (link[rel="modulepreload"]) before
  // watching for new ones. The header menu's own MutationObserver and Vite's preload helper for a future lazy chunk,
  // which may mention modulepreload, are allowed.
  for (const chunk of Object.values(manifest).filter(chunk => chunk.file.endsWith('.js'))) {
    assert.doesNotMatch(await readFile(new URL(chunk.file, output), 'utf8'), /link\[rel=\W?modulepreload/, chunk.file);
  }
  assert.doesNotMatch(await readFile(new URL('../src/main.js', import.meta.url), 'utf8'), /modulepreload-polyfill/);
});

test('development serves modules and proxies API requests on the same origin', async (t) => {
  const requests = [];
  const backend = createHttpServer((request, response) => {
    requests.push(request.url);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ developmentProxy: true }));
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    backend.close((error) => error ? reject(error) : resolve());
    backend.closeAllConnections();
  }));

  const server = await createServer(mergeConfig(config, {
    configFile: false,
    logLevel: 'silent',
    server: {
      port: 0,
      proxy: {
        '^/api/v1(?:/|$)': `http://127.0.0.1:${backend.address().port}`,
      },
    },
  }));
  t.after(() => server.close());
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;

  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /src="\/src\/main.js"/);
  for (const path of ['/src/main.js', '/src/styles.css', '/@vite/client']) {
    const response = await fetch(`${origin}${path}`);
    assert.equal(response.status, 200, path);
    assert.ok((await response.text()).length > 0, path);
  }

  const apiPath = '/api/v1/meta?probe=%E6%B5%8B%E8%AF%95%2B%2F';
  const api = await fetch(`${origin}${apiPath}`);
  assert.equal(api.status, 200);
  assert.deepEqual(await api.json(), { developmentProxy: true });
  assert.deepEqual(requests, [apiPath]);
  for (const path of ['/api/v10/meta', '/missing']) {
    const response = await fetch(`${origin}${path}`);
    assert.equal(response.status, 404, path);
    await response.text();
  }
  assert.deepEqual(requests, [apiPath]);
});
