"""Packaged browser assets work through Flask without Node or SQL at runtime."""

import gzip
import json
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from flask import Flask, url_for
from werkzeug.middleware.dispatcher import DispatcherMiddleware
from werkzeug.test import Client
from werkzeug.wrappers import Response

from dashboard import create_app
from dashboard.frontend import SHELL_ENTRIES
from tests.source_size import ASSET_ROOT, SOURCE_ROOT, authored_bytes, packaged_gzip_bytes, screen_closures


# What one page loads first (its entry, static imports, CSS and theme-init.js), and what one import() adds.
PACKAGED_GZIP_BUDGET = 64 * 1024
LAZY_GZIP_BUDGET = 32 * 1024


class FrontendSizeBudgetTests(unittest.TestCase):
    """The roadmap ceiling is per page: each shell's initial load, with each lazy chunk counted separately.

    The total of all delivered JS/CSS and the authored size are only reported (`python -m tests.source_size`).
    """

    def closures(self):
        if not ASSET_ROOT.is_dir():
            self.skipTest('Frontend assets are not built; run npm --prefix web run build')
        initial, lazy = screen_closures()
        self.assertTrue(packaged_gzip_bytes(), 'Packaged JS/CSS is missing; run npm --prefix web run build')
        return initial, lazy

    def test_authored_size_is_measurable(self):
        self.assertGreater(authored_bytes(), 0, 'Authored JS/CSS is missing')

    def test_every_shell_entry_is_measured(self):
        initial, _ = self.closures()
        self.assertEqual(sorted(initial), sorted(SHELL_ENTRIES.values()))

    def test_packaged_gzip_budget(self):
        initial, lazy = self.closures()
        for key, size in initial.items():
            with self.subTest(entry=key):
                self.assertLessEqual(size, PACKAGED_GZIP_BUDGET, f'{key} initial load: {size} > {PACKAGED_GZIP_BUDGET} bytes')
        for key, size in lazy.items():
            with self.subTest(lazy=key):
                self.assertLessEqual(size, LAZY_GZIP_BUDGET, f'{key} lazy chunk: {size} > {LAZY_GZIP_BUDGET} bytes')

    def test_budget_check_accepts_the_ceiling_and_rejects_one_byte_above(self):
        initial, _ = self.closures()
        largest = max(initial.values())
        at_largest = sum(size == largest for size in initial.values())
        for ceiling, failures in [(largest, 0), (largest - 1, at_largest)]:
            with self.subTest(ceiling=ceiling), patch(f'{__name__}.PACKAGED_GZIP_BUDGET', ceiling):
                result = unittest.TestResult()
                FrontendSizeBudgetTests('test_packaged_gzip_budget').run(result)
                self.assertEqual(result.errors, [])
                self.assertEqual(result.skipped, [])
                self.assertEqual(len(result.failures), failures)

    def test_lazy_budget_counts_what_one_import_adds(self):
        # The lazy import also uses the page's shared chunk and stylesheet, which the page already loaded.
        manifest = {
            'src/a.js': {'file': 'a.js', 'isEntry': True, 'imports': ['_shared'], 'dynamicImports': ['src/lazy.js']},
            '_shared': {'file': 'shared.js', 'css': ['styles.css']},
            'src/lazy.js': {'file': 'lazy.js', 'isDynamicEntry': True, 'imports': ['_dep', '_shared'],
                            'css': ['lazy.css', 'styles.css'], 'dynamicImports': ['src/later.js']},
            '_dep': {'file': 'dep.js'},
            'src/later.js': {'file': 'later.js', 'isDynamicEntry': True, 'imports': ['_dep']}}
        parent = ASSET_ROOT.parents[2] / '.local/tmp'
        parent.mkdir(parents=True, exist_ok=True)
        root = Path(self.enterContext(TemporaryDirectory(dir=parent)))
        (root / 'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
        for name, body in {'a.js': 'a', 'shared.js': 's' * 300, 'styles.css': 'c' * 400, 'lazy.js': 'l' * 50,
                           'dep.js': 'd' * 70, 'lazy.css': 'x' * 90, 'later.js': 'n' * 20, 'theme-init.js': 't'}.items():
            (root / name).write_text(body, encoding='utf-8')
        initial, lazy = screen_closures(root)
        gz = lambda name: len(gzip.compress((root / name).read_bytes(), compresslevel=9, mtime=0))
        self.assertEqual(initial, {'src/a.js': gz('a.js') + gz('shared.js') + gz('styles.css') + gz('theme-init.js')})
        self.assertEqual(lazy, {'src/a.js -> src/lazy.js': gz('lazy.js') + gz('dep.js') + gz('lazy.css'),
                                'src/a.js -> src/later.js': gz('later.js') + gz('dep.js')})


class PackagedFrontendTests(unittest.TestCase):
    def setUp(self):
        if not ASSET_ROOT.is_dir():
            self.skipTest('Frontend assets are not built; run npm --prefix web run build')
        guard = patch('pyodbc.connect', side_effect=AssertionError('Assets must not query SQL'))
        self.connect = guard.start()
        self.addCleanup(guard.stop)
        self.app = create_app({'TESTING': True})
        self.manifest = json.loads((ASSET_ROOT / 'manifest.json').read_text(encoding='utf-8'))

    def test_manifest_includes_the_entry_styles_and_only_packaged_relative_files(self):
        stylesheets = {name for chunk in self.manifest.values() for name in chunk.get('css', [])}
        self.assertEqual(stylesheets, {path.relative_to(ASSET_ROOT).as_posix() for path in ASSET_ROOT.rglob('*.css')},
                         'every built stylesheet is a manifest stylesheet')
        self.assertEqual(len(stylesheets), 2, 'the shared stylesheet and that of the Tree tab')
        for filename in stylesheets:
            self.assertRegex(filename, r'\Aassets/styles-[\w-]+\.css\Z')
        for key in SHELL_ENTRIES.values():
            entry = self.manifest[key]
            self.assertTrue(entry['isEntry'])
            self.assertTrue(entry['file'].endswith('.js'))
        for chunk in self.manifest.values():
            for dependency in chunk.get('imports', []) + chunk.get('dynamicImports', []):
                self.assertIn(dependency, self.manifest)
            for filename in [chunk['file'], *chunk.get('css', []), *chunk.get('assets', [])]:
                path = PurePosixPath(filename)
                self.assertFalse(path.is_absolute())
                self.assertNotIn('..', path.parts)
                self.assertNotIn('\\', filename)
                self.assertNotIn(':', filename)
                self.assertTrue((ASSET_ROOT / filename).is_file(), filename)
        self.assertFalse((ASSET_ROOT / 'index.html').exists())
        self.assertFalse((ASSET_ROOT / 'LICENSES.txt').exists())
        theme_init = (ASSET_ROOT / 'theme-init.js').read_bytes()
        self.assertLess(len(theme_init), (SOURCE_ROOT / 'theme-init.js').stat().st_size)
        self.assertNotRegex(theme_init, rb'//|/\*', 'Packaged theme-init.js must be comment-free')
        self.assertNotRegex(theme_init, rb'\b(?:import|export)\b', 'Packaged theme-init.js must be a classic script')
        self.assertEqual((ASSET_ROOT / 'favicon.svg').read_bytes(),
                         (ASSET_ROOT.parents[2] / 'web/src/favicon.svg').read_bytes())
        self.connect.assert_not_called()

    def test_packaged_detail_uses_the_current_entry_at_root_and_prefix(self):
        for prefix in ['', '/dashboard']:
            client = Client(DispatcherMiddleware(Flask('mount'), {prefix: self.app}), Response) if prefix else self.app.test_client()
            for path, template, screen in (('/app/', 'app/index.html', 'overview'),
                                           ('/app/executions/9223372036854775807', 'app/execution.html', 'execution'),
                                           ('/app/history', 'app/history.html', 'history')):
                with self.subTest(prefix=prefix, path=path), client.get(prefix + path) as response:
                    self.assertEqual(response.status_code, 200)
                    html = response.get_data(as_text=True)
                    entries = {key: f'{prefix}/static/app/{chunk["file"]}' for key, chunk in self.manifest.items()
                               if chunk.get('isEntry')}
                    own = entries.pop(SHELL_ENTRIES[template])
                    self.assertIn(f'<script type="module" src="{own}">', html)
                    for other in entries.values():
                        self.assertNotIn(other, html, 'a shell loads no other page entry')
                    self.assertIn(f'data-screen="{screen}"', html)
        self.connect.assert_not_called()

    def test_only_hashed_assets_have_immutable_cache_headers_including_conditional_reads(self):
        assets = [path.relative_to(ASSET_ROOT).as_posix()
                  for path in (ASSET_ROOT / 'assets').rglob('*') if path.is_file()]
        self.assertTrue(assets)
        for prefix in ['', '/dashboard']:
            client = Client(DispatcherMiddleware(Flask('mount'), {prefix: self.app}), Response) if prefix else self.app.test_client()
            for filename in assets:
                url = f'{prefix}/static/app/{filename}'
                with self.subTest(prefix=prefix, filename=filename):
                    with client.get(url) as response:
                        self.assertEqual(response.status_code, 200)
                        etag = response.headers['ETag']
                        self.assertEqual(response.headers['Cache-Control'], 'public, max-age=31536000, immutable')
                    for method, headers, status in [('HEAD', {}, 200), ('GET', {'If-None-Match': etag}, 304),
                                                     ('GET', {'Range': 'bytes=0-7'}, 206)]:
                        with client.open(url, method=method, headers=headers) as response:
                            self.assertEqual(response.status_code, status)
                            self.assertEqual(response.headers['Cache-Control'], 'public, max-age=31536000, immutable')
            for path in ['app/theme-init.js', 'app/favicon.svg', 'app/manifest.json', 'css/main.css',
                         'app/assets/../theme-init.js', 'app/assets/../favicon.svg',
                         'app/assets/%2e%2e/manifest.json', 'app/assets/../../css/main.css']:
                url = f'{prefix}/static/{path}'
                with self.subTest(prefix=prefix, path=path):
                    with client.get(url) as response:
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response.headers['Cache-Control'], 'no-cache')
                        etag = response.headers['ETag']
                    with client.get(url, headers={'If-None-Match': etag}) as response:
                        self.assertEqual(response.status_code, 304)
                        self.assertEqual(response.headers['Cache-Control'], 'no-cache')
            for path, method, headers, status in [('assets/missing.js', 'GET', {}, 404),
                                                  (assets[0], 'POST', {}, 405),
                                                  (assets[0], 'GET', {'Sec-Fetch-Site': 'cross-site'}, 403)]:
                with client.open(f'{prefix}/static/app/{path}', method=method, headers=headers) as response:
                    self.assertEqual(response.status_code, status)
                    self.assertNotIn('immutable', response.headers.get('Cache-Control', ''))
        self.connect.assert_not_called()

    def test_manifest_assets_load_at_root_and_mounted_prefix_without_sql(self):
        files = {chunk['file'] for chunk in self.manifest.values()} | {'theme-init.js', 'favicon.svg'}
        files.update(filename for chunk in self.manifest.values() for filename in chunk.get('css', []))
        files.update(filename for chunk in self.manifest.values() for filename in chunk.get('assets', []))
        for prefix in ['', '/dashboard']:
            client = Client(DispatcherMiddleware(Flask('mount'), {prefix: self.app}), Response) if prefix else self.app.test_client()
            with self.app.test_request_context(environ_overrides={'SCRIPT_NAME': prefix}):
                urls = [(filename, url_for('static', filename=f'app/{filename}')) for filename in files]
            for filename, url in urls:
                with self.subTest(prefix=prefix, filename=filename):
                    self.assertTrue(url.startswith(f'{prefix}/static/app/'))
                    with client.get(url) as response:
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response.data, (ASSET_ROOT / filename).read_bytes())
                        if filename.endswith('.css'):
                            self.assertEqual(response.mimetype, 'text/css')
                        elif filename.endswith('.js'):
                            self.assertIn(response.mimetype, ['text/javascript', 'application/javascript'])
            with client.get(f'{prefix}/static/app/missing.js') as response:
                self.assertEqual(response.status_code, 404)
        self.connect.assert_not_called()


if __name__ == '__main__':
    unittest.main()
