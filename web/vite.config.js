import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, minifySync } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // Keep generated imports relative to their asset, including under a URL prefix.
  base: './',
  publicDir: false,
  appType: 'mpa',
  plugins: [{
    // The views of the Tree tab bring their stylesheet: the browser has it before the view is mounted, and the import
    // in tree-tab.js fails with it. It is added here, as Node, which runs the tests on these modules, imports no CSS.
    name: 'tree-styles',
    transform(code, id) {
      return /\/src\/render-(?:tree|step-timeline|package-file)\.js$/.test(id) ? { code: `${code}\nimport './tree.css';\n`, map: null } : null;
    },
  }, {
    name: 'packaged-static-files',
    generateBundle() {
      // A classic, render-blocking script: it must run before the stylesheet paints.
      const themeInit = readFileSync(new URL('src/theme-init.js', import.meta.url), 'utf8');
      const { code, errors } = minifySync('theme-init.js', themeInit, { compress: { target: 'es2015' }, mangle: true });
      if (errors.length) this.error(`Could not minify theme-init.js\n${errors.map(error => error.codeframe ?? error.message).join('\n')}`);
      this.emitFile({
        type: 'asset',
        fileName: 'theme-init.js',
        source: code,
      });
      // Served from 'self' (CSP img-src), so the browser stops requesting a missing /favicon.ico.
      this.emitFile({
        type: 'asset',
        fileName: 'favicon.svg',
        source: readFileSync(new URL('src/favicon.svg', import.meta.url), 'utf8'),
      });
    },
  }],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '^/api/v1(?:/|$)': 'http://127.0.0.1:5000',
    },
  },
  build: {
    // Baseline 2025: the last 2025 releases support every feature that was Baseline by the end of 2025.
    // Baseline 2025 browsers support modulepreload, so no polyfill ships and the bundle has no third-party code.
    target: ['chrome143', 'edge143', 'firefox146', 'safari26.2', 'ios26.2'],
    modulePreload: { polyfill: false },
    // Only this dedicated generated directory is emptied by a build.
    outDir: fileURLToPath(new URL('../dashboard/static/app/', import.meta.url)),
    emptyOutDir: true,
    manifest: 'manifest.json',
    rolldownOptions: {
      // One entry per shell template (dashboard/frontend.py names them); shared modules become shared chunks.
      input: Object.fromEntries(['overview', 'execution', 'history'].map(page =>
        [page, fileURLToPath(new URL(`src/entry-${page}.js`, import.meta.url))])),
      output: {
        // Stylesheets keep this name instead of taking that of the chunk that imports them.
        assetFileNames: asset => asset.names?.some(name => name.endsWith('.css')) ? 'assets/styles-[hash][extname]'
          : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
