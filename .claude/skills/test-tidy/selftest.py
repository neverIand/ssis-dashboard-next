"""Check tidy.py's survey and comparison on small made-up tests in a temporary folder. Touches no project file.
Run from the repository root: python -B .claude/skills/test-tidy/selftest.py"""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tidy  # noqa: E402

ROOT = HERE.parents[2]
JS = {
    'fixtures.js': "export const unusedThing = () => ['never', 'imported', 'by', 'any', 'test', 'file'];\nexport const click = node => { node.click(); return node.state.value.current; };\n",
    'display.test.js': """import assert from 'node:assert/strict';
import test from 'node:test';
import { click } from './fixtures.js';
const settle = async () => { await null; await null; const done = true; return done; };
test('one', async () => { await settle(); assert.equal(click({ click() {}, state: { value: { current: 1 } } }), 1); });
test('R-04: two', () => { assert.ok(2); });
for (const n of [1, 2]) test(`loop ${n}`, () => assert.ok(n));
""",
    'ux-batch-a.test.js': """import assert from 'node:assert/strict';
import test from 'node:test';
const settle = async () => { await null; const done = true; const other = done; return other; };
test('three', async () => { await settle(); assert.ok(3); });
test('silent', () => { [1, 2].map(n => n + 1); });
""",
}
MORE_JS = """import assert from 'node:assert/strict';
import test, { beforeEach, describe } from 'node:test';
import { click as a, unusedThing as b } from './fixtures.js';
let table = [];
describe('group', () => {
  beforeEach(() => { table = [1]; });
  test('inside', () => { for (const n of table) assert.ok(n); });
});
[3, 4].forEach(n => test(`row ${n}`, () => assert.ok(n)));
const named = 1;
function checkRows() { assert.ok(named); }
test('positive', checkRows);
test('aliases', () => { assert.notEqual(a, b); });
"""
MORE_PY = '''import unittest
from tests.kinds import A as first, B as second

ROWS = []


def setUpModule():
    ROWS.extend([1])


for number in (7, 8):
    ROWS.append(number)


def with_rows(count):
    return lambda cls: setattr(cls, 'rows', count) or cls


class Base(unittest.TestCase):
    cases = [9]

    def setUp(self):
        self.value = self.build()

    def build(self):
        return 4

    def test_cases(self):
        for case in self.cases:
            self.assertTrue(case)


@with_rows(3)
class Inherits(Base):
    cases = [1, 2]

    def build(self):
        return 5
'''
LONG = '        rows = [{"id": 1, "name": "a"}, {"id": 2, "name": "b"}]\n        self.assertEqual([r["id"] for r in rows if r["name"]], [1, 2])\n'
PY = {
    '__init__.py': '',
    'test_a.py': 'import unittest\n\n\nLIMIT = 3\n\n\nclass A(unittest.TestCase):\n    def helper(self):\n        return LIMIT\n\n    def test_one(self):\n        self.assertEqual(self.helper(), 3)\n\n'
                 '    def test_twice(self):\n        self.assertTrue(1)\n\n    def test_twice(self):\n        self.assertTrue(2)\n\n    def test_long(self):\n' + LONG,
    'test_b.py': 'import unittest\n\n\nclass B(unittest.TestCase):\n    def test_copy(self):\n' + LONG,
}


class TidyTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix='test-tidy-'))
        self.addCleanup(shutil.rmtree, self.folder)
        for name, files in (('web/tests', JS), ('tests', PY)):
            (self.folder / name).mkdir(parents=True)
            for file, text in files.items():
                (self.folder / name / file).write_text(text, encoding='utf-8')
        # The parser is the project's own; only its path is looked up from the working folder.
        extract = (HERE / 'extract.mjs').read_text(encoding='utf-8').replace(
            "path.join(root, 'web/node_modules/rolldown/dist/parse-ast-index.mjs')",
            json.dumps(str(ROOT / 'web/node_modules/rolldown/dist/parse-ast-index.mjs')))
        (self.folder / 'extract.mjs').write_text(extract, encoding='utf-8')
        shutil.copy(HERE / 'reporter.mjs', self.folder)
        for name, value in (('ROOT', self.folder), ('HERE', self.folder)):
            old = getattr(tidy, name)
            setattr(tidy, name, value)
            self.addCleanup(setattr, tidy, name, old)

    def edit(self, file, *changes):
        path = self.folder / file
        text = path.read_text(encoding='utf-8')
        for old, new in changes:
            self.assertEqual(text.count(old), 1, old)
            text = text.replace(old, new)
        path.write_text(text, encoding='utf-8')

    def declared(self):
        return [{'file': f['file'], 'title': t['title'], 'code': tidy.digest(t['code']), 'context': t['context']}
                for f in tidy.structure() for t in f['tests']]

    def snapshot(self, ran=()):
        return {'declared': self.declared(), 'counts': {}, 'ran': list(ran), 'good': True, 'outside': tidy.outside(tidy.structure())}

    def difference(self, before, ran=()):
        for name, data in (('before', before), ('after', self.snapshot(ran))):
            (self.folder / f'{name}.json').write_text(json.dumps(data), encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()) as out:
            code = tidy.compare(self.folder / 'before.json', self.folder / 'after.json')
        return code, out.getvalue()

    def test_survey_finds_each_planted_problem(self):
        with contextlib.redirect_stdout(io.StringIO()):
            tidy.survey(self.folder / 'raw.md')
        sections = dict(part.split('\n', 1) for part in (self.folder / 'raw.md').read_text(encoding='utf-8').split('\n## ')[1:])
        for start, hit in (('Hidden tests', 'A.test_twice'), ('No assertion found', 'silent'), ('File names by batch', 'ux-batch-a.test.js'),
                           ('Titles with a review ID', 'R-04: two'), ('Tests alike', 'A.test_long'), ('Tests with the same body', 'A.test_long'), ('Helpers with one name and different', '`settle` ×2'),
                           ('Fixture exports nothing uses', 'unusedThing')):
            with self.subTest(section=start):
                text = next(body for title, body in sections.items() if title.startswith(start))
                self.assertIn(hit, text)
                self.assertEqual(text.count('\n- ') + text.startswith('- '), 1, text)

    def test_only_an_unchanged_tree_passes_and_a_plain_move_is_listed(self):
        before = self.snapshot()
        self.assertEqual(self.difference(before)[0], 0)
        self.edit('web/tests/display.test.js', ("test('R-04: two', () => { assert.ok(2); });\n", ''))
        self.edit('web/tests/ux-batch-a.test.js', ("test('silent'", "test('R-04: two', () => { assert.ok(2); });\ntest('silent'"))
        code, out = self.difference(before)
        self.assertEqual(code, 1, out)   # it may read or change what its new file shares
        self.assertIn('moved, same code and helpers: 1', out)
        self.assertEqual([line for line in out.splitlines() if line.startswith('  ') and not line.startswith('  @@')][1:], ['  -<test>', '  +<test>'], out)

    def test_a_new_order_within_a_file_is_reported(self):
        before = self.snapshot()
        three, silent = "test('three', async () => { await settle(); assert.ok(3); });\n", "test('silent', () => { [1, 2].map(n => n + 1); });\n"
        self.edit('web/tests/ux-batch-a.test.js', (three + silent, silent + three))
        code, out = self.difference(before)
        self.assertEqual(code, 1, out)
        self.assertIn('ORDER CHANGED: web/tests/ux-batch-a.test.js', out)

    def test_a_test_moved_across_a_set_up_statement_is_reported(self):
        loop = "for (const n of rows) test(`row ${n}`, () => assert.ok(n));\n"
        file, start = 'web/tests/late.test.js', "import assert from 'node:assert/strict';\nimport test from 'node:test';\nlet rows = [1, 2];\ntest('any', () => {});\n"
        for before, after in ((loop + 'rows = [];\n', 'rows = [];\n' + loop),
                              ("test('last', () => assert.ok(rows));\nrows = [];\n", "rows = [];\ntest('last', () => assert.ok(rows));\n")):
            with self.subTest(before=before):
                (self.folder / file).write_text(start + before, encoding='utf-8')
                old = self.snapshot()
                (self.folder / file).write_text(start + after, encoding='utf-8')
                code, out = self.difference(old)
                self.assertEqual(code, 1, out)
                self.assertIn(f'OUTSIDE THE TESTS {file}', out)

    def test_a_helper_moved_to_a_shared_file_is_the_same_and_a_shared_edit_is_seen(self):
        before = self.snapshot()
        settle = "const settle = async () => { await null; await null; const done = true; return done; };\n"
        self.edit('web/tests/display.test.js', (settle, ''), ('import { click }', 'import { click, settle }'))
        self.edit('web/tests/fixtures.js', ('export const click', 'export ' + settle + 'export const click'))
        self.edit('tests/test_a.py', ('LIMIT = 3\n', 'from tests.shared import LIMIT\n'))
        (self.folder / 'tests/shared.py').write_text('LIMIT = 3\n', encoding='utf-8')
        out = self.difference(before)[1]   # exit 1: the helpers' own lines moved, which the report has to explain
        self.assertIn('unchanged: 10\n', out)
        self.assertIn('OUTSIDE THE TESTS tests/shared.py (new file)', out)
        before = self.snapshot()
        self.edit('web/tests/fixtures.js', ('node.click(); return', 'return'))
        self.edit('tests/shared.py', ('3', '4'))
        code, out = self.difference(before)
        self.assertEqual(code, 1)
        for title in ('display.test.js one', 'test_a.py A.test_one'):
            self.assertIn(title, out.split('HELPER CHANGED', 1)[1])

    def test_every_other_difference_is_reported(self):
        before = self.snapshot()
        moved = "test('three', async () => { await settle(); assert.ok(3); });\n"
        for label, edits in (
                ('MOVED, HELPER CHANGED', (('web/tests/ux-batch-a.test.js', (moved, '')),
                                           ('web/tests/display.test.js', ("test('R-04", moved + "test('R-04")))),
                ('HELPER CHANGED', (('tests/test_a.py', ('LIMIT = 3', 'LIMIT = 4')),)),
                ('CODE CHANGED', (('tests/test_a.py', ('self.helper(), 3)', 'self.helper(), 4)')),)),
                ('CODE CHANGED', (('web/tests/display.test.js', ('of [1, 2]) test', 'of [1]) test')),)),
                ('renamed', (('web/tests/display.test.js', ("'R-04: two'", "'two'")),)),
                ('REMOVED: 1', (('web/tests/ux-batch-a.test.js', (moved, '')),)),
                ('ADDED: 1', (('web/tests/ux-batch-a.test.js', (moved, moved + "test('new', () => assert.ok(1));\n")),))):
            with self.subTest(label=label, file=edits[0][0]):
                saved = {file: (self.folder / file).read_text(encoding='utf-8') for file, _ in edits}
                for file, change in edits:
                    self.edit(file, change)
                code, out = self.difference(before)
                self.assertEqual(code, 1, out)
                self.assertIn(label, out)
                for file, text in saved.items():
                    (self.folder / file).write_text(text, encoding='utf-8')

    def test_a_changed_result_is_reported(self):
        row = {'file': 'tests/test_a.py', 'name': 'A.test_one', 'result': 'pass', 'ms': 1}
        for change in ({'result': 'skip'}, {'subtests': {'pass [two]': 2}}):
            with self.subTest(change=change):
                code, out = self.difference(self.snapshot([{**row, 'subtests': {'pass [one]': 1, 'pass [two]': 1}}]), [{**row, 'subtests': {'pass [one]': 1, 'pass [two]': 1}, **change}])
                self.assertEqual(code, 1)
                self.assertIn(f'{change.get("result", "pass")} tests/test_a.py A.test_one', out)

    def test_two_tests_of_one_name_that_swap_results_are_reported(self):
        a, b = ({'file': f'web/tests/{f}.test.js', 'name': 'same', 'path': ['same'], 'result': r, 'ms': 1} for f, r in (('a', 'pass'), ('b', 'skip')))
        code, out = self.difference(self.snapshot([a, b]), [{**a, 'result': 'skip'}, {**b, 'result': 'pass'}])
        self.assertEqual((code, out.count(' same')), (1, 4), out)

    def test_changes_the_fingerprints_cannot_follow_are_listed(self):
        (self.folder / 'web/tests/more.test.js').write_text(MORE_JS, encoding='utf-8')
        (self.folder / 'web/tests/child.mjs').write_text('assert.ok(kept);\n', encoding='utf-8')
        (self.folder / 'web/tests/cases.json').write_text('[1, 2]\n', encoding='utf-8')
        (self.folder / 'web/tests/cases.txt').write_text('a\n--case\n\nb  \n', encoding='utf-8')
        (self.folder / 'tests/fixture.sql').write_text('INSERT t VALUES (1);\nINSERT t VALUES (2);\n', encoding='utf-8')
        (self.folder / 'tests/test_c.py').write_text(MORE_PY, encoding='utf-8')
        before = self.snapshot()
        for file, old, new in (
                ('tests/test_c.py', 'cases = [1, 2]', 'cases = []'), ('tests/test_c.py', 'return 5', 'return 6'),
                ('tests/test_c.py', '@with_rows(3)\n', '@with_rows(0)\n'), ('tests/test_c.py', 'ROWS.extend([1])', 'ROWS.extend([])'),
                ('tests/test_c.py', 'in (7, 8)', 'in ()'), ('tests/test_c.py', 'A as first, B as second', 'B as first, A as second'),
                ('web/tests/more.test.js', 'table = [1]', 'table = []'), ('web/tests/more.test.js', '[3, 4].forEach', '[].forEach'),
                ('web/tests/more.test.js', 'assert.ok(named)', 'named'), ('web/tests/more.test.js', 'click as a, unusedThing as b', 'click as b, unusedThing as a'),
                ('web/tests/child.mjs', 'assert.ok(kept);', ''), ('web/tests/cases.json', '1, 2', '1'), ('web/tests/cases.txt', '--case\n', ''),
                ('web/tests/cases.txt', '\n\n', '\n'), ('web/tests/cases.txt', 'b  ', 'b'), ('tests/fixture.sql', 'INSERT t VALUES (2);', '')):
            with self.subTest(file=file, old=old):
                text = (self.folder / file).read_text(encoding='utf-8')
                self.edit(file, (old, new))
                code, out = self.difference(before)
                self.assertEqual(code, 1, out)
                self.assertIn(f'OUTSIDE THE TESTS {file}', out)
                (self.folder / file).write_text(text, encoding='utf-8')
        self.assertEqual(self.difference(before)[0], 0)

    def test_moving_a_test_keeps_its_result_and_notices_its_new_surroundings(self):
        (self.folder / 'web/tests/more.test.js').write_text(MORE_JS, encoding='utf-8')
        two = "test('R-04: two', () => { assert.ok(2); });\n"
        row = {'file': 'web/tests/display.test.js', 'name': 'R-04: two > in', 'path': ['R-04: two', 'in'], 'result': 'pass', 'ms': 1,
               'owner': ['web/tests/display.test.js', 'R-04: two']}
        before = self.snapshot([row])
        self.edit('web/tests/display.test.js', (two, ''))
        self.edit('web/tests/ux-batch-a.test.js', ("test('silent'", two + "test('silent'"))
        out = self.difference(before, [{**row, 'file': 'web/tests/ux-batch-a.test.js'}])[1]
        self.assertIn('new name): 0\nran after only: 0', out)   # its result went with it
        self.edit('web/tests/ux-batch-a.test.js', (two, ''))
        self.edit('web/tests/more.test.js', ("  test('inside'", two + "  test('inside'"))
        code, out = self.difference(before, [{**row, 'file': 'web/tests/more.test.js'}])
        self.assertIn('MOVED, HELPER CHANGED, same code: 1', out)

    def inventory(self, **options):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            code = tidy.inventory(self.folder / 'out.json', **options)
        return code, out.getvalue(), json.loads((self.folder / 'out.json').read_text(encoding='utf-8'))

    def test_inventory_refuses_tests_that_did_not_run(self):
        (self.folder / 'web/tests/early.test.js').write_text("import test from 'node:test';\nprocess.exit(0);\ntest('never', () => {});\n", encoding='utf-8')
        (self.folder / 'web/tests/half.test.js').write_text("import test from 'node:test';\nconst check = () => {};\ntest('first', check);\ntest('second', () => process.exit(0));\n", encoding='utf-8')
        (self.folder / 'web/tests/hollow.test.js').write_text("import { describe } from 'node:test';\ndescribe('nothing', () => {});\n", encoding='utf-8')
        (self.folder / 'web/tests/sub').mkdir()
        (self.folder / 'web/tests/sub/deep.test.mjs').write_text("import test from 'node:test';\ntest('deep', () => {});\n", encoding='utf-8')
        (self.folder / 'tests/orphan.py').write_text(PY['test_b.py'].replace('class B', 'class Orphan'), encoding='utf-8')
        (self.folder / 'tests/test_b.py').write_text(PY['test_b.py'] + '\ndef load_tests(loader, tests, pattern):\n    return unittest.TestSuite()\n', encoding='utf-8')
        code, out, data = self.inventory()
        self.assertEqual(code, 1, out)
        self.assertIn('FAIL web/tests/early.test.js (the file ended without registering a test', out)
        self.assertEqual(sorted(title for _, title in data['idle']), ['B.test_copy', 'Orphan.test_copy', 'never', 'second'])
        self.assertIn(('web/tests/sub/deep.test.mjs', 'deep'), {(r['file'], r['name']) for r in data['ran']})
        self.assertFalse(data['good'])
        self.assertRegex(out, r'FAIL \S+ \(\d+ tests reported, \d+ counted at the end of the file\)')
        self.assertIn('FAIL web/tests/hollow.test.js (', out)

    def test_a_name_used_twice_and_a_failed_class_setup_are_not_clean(self):
        self.edit('web/tests/display.test.js', ("test('R-04: two', () => { assert.ok(2); });", "let free = 1;\nif (free--) test('one', () => {});\nif (free > 0) test('late', () => {});"))
        (self.folder / 'tests/test_b.py').write_text('import unittest\n\n\nclass B(unittest.TestCase):\n    @classmethod\n    def setUpClass(cls):\n        raise OSError\n\n    def test_x(self):\n        pass\n', encoding='utf-8')
        code, out, data = self.inventory()
        self.assertEqual((code, data['good']), (1, False))
        self.assertIn('NAME USED TWICE web/tests/display.test.js one', out)
        self.assertIn('FAIL  setUpClass (tests.test_b.B)', out)
        self.assertIn(['web/tests/display.test.js', 'late'], data['idle'])

    def test_a_native_run_without_its_configuration_leaves_no_old_result(self):
        (self.folder / 'out.json').write_text('{}', encoding='utf-8')
        with mock.patch.dict(os.environ), self.assertRaises(SystemExit):
            os.environ.pop(tidy.NATIVE, None)
            tidy.inventory(self.folder / 'out.json', native=True)
        self.assertFalse((self.folder / 'out.json').exists())

    def test_a_failed_subtest_outlives_a_skipped_one_and_helpers_keep_their_parents(self):
        (self.folder / 'tests/test_b.py').write_text('import unittest\n\n\nclass B(unittest.TestCase):\n    def test_parts(self):\n        with self.subTest(1):\n'
                                                     '            self.fail()\n        with self.subTest(2):\n            self.skipTest("x")\n        with self.subTest(3):\n            pass\n', encoding='utf-8')
        self.edit('web/tests/fixtures.js', ('export const click', "export const part = t => t.test('inner', () => {});\nexport const click"))
        self.edit('web/tests/display.test.js', ('import { click }', 'import { click, part }'),
                  ("test('R-04: two', () => { assert.ok(2); });", "test('x', async t => { await part(t); });\ntest('y', async t => { await part(t); });"))
        code, _, data = self.inventory()
        rows = {r['name']: r for r in data['ran']}
        self.assertEqual((code, rows['B.test_parts']['result'], rows['B.test_parts']['subtests']), (1, 'fail', {'fail [1]': 1, 'skip [2]': 1, 'pass [3]': 1}))
        for name in ('x > inner', 'y > inner'):
            self.assertEqual(rows[name]['file'], 'web/tests/display.test.js')

    def test_a_stopped_run_leaves_no_process_and_no_result(self):
        (self.folder / 'out.json').write_text('{}', encoding='utf-8')
        pid = self.folder / 'pid'
        (self.folder / 'tests/test_b.py').write_text('import subprocess, sys, unittest\n\n\nclass B(unittest.TestCase):\n    def test_hang(self):\n        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])\n'
                                                     f'        open({str(pid)!r}, "w").write(str(child.pid))\n        child.wait()\n', encoding='utf-8')
        with mock.patch.object(tidy, 'TIMEOUT', 6), self.assertRaises(SystemExit):
            tidy.inventory(self.folder / 'out.json')
        self.assertFalse((self.folder / 'out.json').exists())
        self.assertFalse(self.alive(int(pid.read_text())))

    def test_a_process_whose_parent_has_ended_is_stopped_too(self):
        pid = self.folder / 'pid'
        script = ('import subprocess, sys, time; time.sleep(0.5); child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"]); '
                  f'open({str(pid)!r}, "w").write(str(child.pid))')
        job = tidy.Owned([sys.executable, '-c', script])
        self.addCleanup(job.stop)
        self.assertEqual(job.process.wait(20), 0)
        self.assertTrue(self.alive(int(pid.read_text()), wait=0))
        job.stop()
        self.assertFalse(self.alive(int(pid.read_text()), wait=0))   # stop() has waited for it

    def test_nothing_starts_before_the_process_is_in_its_group(self):
        pid, keep, early, real = self.folder / 'pid', self.folder / 'keep', [], tidy.subprocess.Popen
        keep.touch()

        def late(command, **options):
            process = real(command, **options)
            time.sleep(1)
            early.append(pid.exists())   # before the gate opens
            return process
        script = f'import os, sys, time; open({str(pid)!r}, "w").write(f"{{os.getpid()}} {{os.getppid()}} {{sys.prefix}}")\nwhile os.path.exists({str(keep)!r}): time.sleep(0.05)'
        self.addCleanup(keep.unlink)   # they end by themselves, also when stop() misses them
        with mock.patch.object(tidy.subprocess, 'Popen', late):
            job = tidy.Owned([sys.executable, '-c', script])
        self.addCleanup(job.stop)
        self.assertEqual(early, [False])
        limit = time.monotonic() + 20
        while not (pid.exists() and pid.read_text()) and time.monotonic() < limit:
            time.sleep(0.05)
        child, parent, prefix = pid.read_text().split(' ', 2)
        self.assertEqual(prefix, sys.prefix)   # the suite still runs in this environment
        job.stop()
        for process in (child, parent):
            self.assertFalse(self.alive(int(process), wait=0))

    @unittest.skipUnless(os.name == 'nt', 'a job object is a Windows feature')
    def test_the_processes_end_when_the_run_itself_is_killed(self):
        pid = self.folder / 'pid'
        child = f'import os, time; open({str(pid)!r}, "w").write(str(os.getpid())); time.sleep(60)'
        run = f'import sys, time; sys.path.insert(0, {str(Path(tidy.__file__).parent)!r}); import tidy; job = tidy.Owned([sys.executable, "-c", {child!r}]); time.sleep(60)'
        owner = tidy.subprocess.Popen([sys.executable, '-c', run])
        self.addCleanup(owner.kill)
        limit = time.monotonic() + 20
        while not (pid.exists() and pid.read_text()) and time.monotonic() < limit:
            time.sleep(0.05)
        self.assertTrue(self.alive(int(pid.read_text()), wait=0))
        owner.kill()   # no `finally` runs
        owner.wait(10)
        self.assertFalse(self.alive(int(pid.read_text())))

    def test_every_process_is_stopped_when_a_launch_or_a_stop_fails(self):
        stopped = []

        class Fake:
            def __init__(self, command, **options):
                if len(stopped) + len(made) == 2:
                    raise OSError('no node')
                made.append(self)
                self.process = mock.Mock(wait=lambda limit: 0)

            def stop(self):
                stopped.append(self)
                raise OSError('denied')
        for made in ([], [None]):   # both start; the second launch fails
            with self.subTest(made=len(made)), mock.patch.object(tidy, 'Owned', Fake), self.assertRaisesRegex(SystemExit, 'may still be running'):
                stopped.clear()
                tidy.inventory(self.folder / 'out.json')
            self.assertEqual(len(stopped), 2 - len([m for m in made if m is None]))

    def alive(self, pid, wait=20):
        for _ in range(wait + 1):
            if os.name == 'nt':
                found = str(pid) in tidy.subprocess.run(['tasklist', '/FI', f'PID eq {pid}', '/NH'], capture_output=True, text=True, errors='replace').stdout
            else:
                found = Path(f'/proc/{pid}').exists()
            if not found:
                return False
            time.sleep(0.1)
        return True

    def test_inventory_records_both_suites_with_failures_and_skips(self):
        self.edit('web/tests/display.test.js', ("test('R-04: two', () => { assert.ok(2); });",
                                                "test('outer', async t => { await t.test('inner', () => assert.ok(0)); });\ntest('later', { skip: true }, () => {});"))
        with contextlib.redirect_stdout(io.StringIO()):
            code = tidy.inventory(self.folder / 'out.json')
        rows = {(r['file'], r['name']): r['result'] for r in json.loads((self.folder / 'out.json').read_text(encoding='utf-8'))['ran']}
        self.assertEqual(code, 1)
        for key, result in ((('web/tests/display.test.js', 'outer > inner'), 'fail'), (('web/tests/display.test.js', 'later'), 'skip'),
                            (('web/tests/display.test.js', 'loop 2'), 'pass'), (('tests/test_a.py', 'A.test_one'), 'pass')):
            self.assertEqual(rows.get(key), result, key)


if __name__ == '__main__':
    unittest.main()
