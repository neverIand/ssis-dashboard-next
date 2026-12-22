"""Survey the tests and compare them before and after a tidy. Changes no tracked file.

Run from the repository root with the project's environment (PyYAML etc. are needed to import the tests):
  python -B .claude/skills/test-tidy/tidy.py survey RAW.md [INVENTORY.json]
  python -B .claude/skills/test-tidy/tidy.py inventory OUT.json [--native]
  python -B .claude/skills/test-tidy/tidy.py compare BEFORE.json AFTER.json
`inventory` runs the Python and Node suites side by side and records every test: file, name, result, subtests, time and a
fingerprint of its code and of the helpers it is seen to reach. It exits 1 when a test failed, a declared test did not run,
or two tests of a file share a name, since a result could then stand for either.
The native SQL tests need the user's configuration, so they stay skipped without --native. It also keeps the text of
everything outside the tests: fixtures, hooks, imports, SQL, JSON. `compare` lists what differs, a plain move included, and
exits 0 only when nothing does; it finds changes, and mutations and the review judge them."""
import ast
import ctypes
from collections import Counter, defaultdict
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
NATIVE = 'SSIS_DASHBOARD_NATIVE_TEST_CONFIG'
TIMEOUT = 900
# File names that say when a test was written, not what it covers.
DATED = re.compile(r'batch|round|office|review|small|misc|(?:^|[-_])(?:ux|r\d+|v\d+|new|old|more|extra)(?:[-_.]|$)|\d{6}', re.I)
# Review findings and batch parts in a title (R-04, F001, H-02, D2:, UX B3). Phase and gate names (C8.1, P5.3a) stay.
REVIEW_ID = re.compile(r'\b(?!UTF-|ISO-|RFC-|SQL-|CP-|SHA-)[A-Z][A-Z0-9]{0,2}-\d{1,3}\b|\bF\d{3}\b|^[A-Z]\d{1,2}(?=[:, ])|\((?:UX )?[A-Z]\d{1,2}\)')
CHECK = re.compile(r'^_?(?:assert|check|expect|fail|raises|validate|verify)', re.I)
CHECK_CALL = re.compile(r'\bassert\s|\b_?(?:assert|check|expect|fail|raises|validate|verify)\w*\(', re.I)
# Parts of a subtest's description that differ on every run: object addresses, signed cursors and inherited socket handles.
VARIES = re.compile(r"0x[0-9A-Fa-f]{6,}|eyJ[\w-]{40,}\.[\w-]{40,}|(?<=SERVER_FD': ')\d{1,6}(?=')")
TOKEN = re.compile(r"[A-Za-z_$][\w$]*|\d[\w.]*|'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|[^\s\w]")


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def python_files():
    return sorted((ROOT / 'tests').rglob('*.py'))


def python_structure():
    """The same shape as extract.mjs gives for the Node tests, one entry for each test method of each class."""
    files, modules, pending = [], {}, []
    for path in python_files():
        source = path.read_text(encoding='utf-8')
        tree = ast.parse(source)
        dotted = path.relative_to(ROOT).with_suffix('').as_posix().replace('/', '.').removesuffix('.__init__')
        lines = source.splitlines()
        text = lambda node: '\n'.join(lines[min([node.lineno, *(d.lineno for d in getattr(node, 'decorator_list', []))]) - 1:node.end_lineno])  # noqa: B023,E731
        names = lambda node: {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}  # noqa: E731
        bindings, imports, helpers, classes, setup, cut = {}, [], [], [], [], set()
        for node in tree.body:
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                module = '.' * getattr(node, 'level', 0) + (getattr(node, 'module', None) or '')
                for alias in node.names:
                    target = f'{module}.{alias.name}' if module else alias.name
                    # A relative import names the module from this file's own package.
                    package = dotted if path.name == '__init__.py' else dotted.rpartition('.')[0]
                    base = '.'.join([*package.split('.')[:len(package.split('.')) + 1 - node.level], *filter(None, [node.module])]) if getattr(node, 'level', 0) else module
                    bindings[alias.asname or alias.name.split('.')[0]] = (f'import {target}', set(), base, alias.name)
                    # `from . import fixtures` and `import tests.x` bring a whole module, a name or both.
                    imports.append({'module': base if isinstance(node, ast.ImportFrom) else alias.name, 'names': [alias.name] if isinstance(node, ast.ImportFrom) else ['*']})
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                bindings[node.name] = (text(node), names(node))
                if node.name in ('setUpModule', 'tearDownModule'):
                    setup.append(node)
                helpers.append({'name': node.name, 'code': text(node), 'line': node.lineno, 'exported': True, 'function': True})
            elif isinstance(node, ast.ClassDef):
                bindings[node.name] = (text(node), names(node))
                classes.append(node)
            elif isinstance(node, (ast.Assign, ast.AnnAssign)):
                for target in (node.targets if isinstance(node, ast.Assign) else [node.target]):
                    for name in names(target):
                        bindings[name] = (text(node), names(node))
            elif not isinstance(node, ast.Expr) or not isinstance(node.value, ast.Constant):
                setup.append(node)   # a loop or call that fills a fixture touches every test
        setup = [n for n in setup if not (isinstance(n, ast.If) and '__main__' in ast.unparse(n.test))]
        tests = []
        for cls in classes:
            methods = [n for n in cls.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
            own = {n.name: n for n in methods if not n.name.startswith('test')}
            shared = [n for n in cls.body if n not in methods and not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant))]
            fixtures = [own[n] for n in ('setUp', 'setUpClass', 'tearDown', 'tearDownClass', 'asyncSetUp', 'asyncTearDown') if n in own]
            last = {n.name: n for n in methods}   # an earlier method of the same name never runs
            for method in methods:
                if not method.name.startswith('test'):
                    continue
                reached, queue, wanted = {}, [method, *fixtures, *shared, *cls.decorator_list, *setup], set()
                while queue:
                    node = queue.pop()
                    wanted |= names(node)
                    for attribute in ast.walk(node):
                        if isinstance(attribute, ast.Attribute) and attribute.attr in own and attribute.attr not in reached:
                            reached[attribute.attr] = text(own[attribute.attr])
                            queue.append(own[attribute.attr])
                wanted |= {name for base in cls.bases for name in names(base)}
                own_context = '\n'.join([*(f'{k}={v}' for k, v in sorted(reached.items())), *(text(n) for n in fixtures + shared + setup),
                                         *(ast.unparse(b) for b in cls.bases + cls.decorator_list)])
                code = text(method).replace(f'def {method.name}(', 'def test(', 1)
                tests.append({'title': f'{cls.name}.{method.name}', 'literal': True, 'loop': False, 'line': method.lineno,
                              'lines': method.end_lineno - method.lineno + 1, 'code': code,
                              'body': '\n'.join(text(n) for n in method.body), 'hidden': last[method.name] is not method,
                              'asserts': any(isinstance(n, ast.Assert) or isinstance(n, ast.Call) and CHECK.search(getattr(n.func, 'attr', getattr(n.func, 'id', '')))
                                             for n in ast.walk(method))})
                cut.update(range(min([method.lineno, *(d.lineno for d in method.decorator_list)]), method.end_lineno + 1))
                pending.append((tests[-1], dotted, wanted - {cls.name}, own_context))
        modules[dotted] = (bindings, source)
        files.append({'file': path.relative_to(ROOT).as_posix(), 'lines': len(lines), 'imports': imports, 'helpers': helpers,
                      'tests': tests, 'rest': '\n'.join('<test>' if number in cut else line for number, line in enumerate(lines, 1) if number not in cut or number - 1 not in cut)})
    for test, dotted, wanted, own_context in pending:
        context = '\n'.join([own_context, *python_reach(modules, dotted, wanted)])
        test['context'] = digest(context)
        test['asserts'] = test['asserts'] or bool(CHECK_CALL.search(context))
    return files


def python_reach(modules, dotted, wanted):
    """The helpers a test is seen to reach, by name and text, wherever the tests keep it."""
    seen, found, queue = set(), set(), [(dotted, name) for name in wanted]
    while queue:
        module, name = queue.pop()
        binding = modules[module][0].get(name)
        if binding is None or (module, name) in seen:
            continue
        seen.add((module, name))
        if len(binding) == 4:   # an import
            text, _, source, imported = binding
            if imported != name and '.' not in imported:
                found.add(f'{name} is {imported}')   # swapped aliases
            if source in modules and imported in modules[source][0]:
                queue.append((source, imported))
                continue
            whole = next((m for m in (f'{source}.{imported}', imported) if m in modules), None)
            found.add(f'{text}={digest(modules[whole][1])}' if whole else text)   # a test module as a whole
            continue
        found.add(f'{name}={binding[0]}')
        queue.extend((module, used) for used in binding[1])
    return sorted(found)


def structure():
    node = subprocess.run([shutil.which('node') or 'node', str(HERE / 'extract.mjs')], cwd=ROOT, capture_output=True,
                          text=True, encoding='utf-8', timeout=120)
    if node.returncode:
        sys.exit(node.stderr)
    return python_structure() + json.loads(node.stdout)


def outside(files):
    """The text of everything in the test folders but the tests themselves, by file; exact but for CRLF."""
    found = {f['file']: f['rest'] for f in files}
    for folder in ('tests', 'web/tests'):
        for path in sorted((ROOT / folder).rglob('*')):
            name = path.relative_to(ROOT).as_posix()
            if path.is_file() and '__pycache__' not in path.parts and name not in found:
                found[name] = path.read_bytes().decode('utf-8', 'backslashreplace')
    return {name: text.replace('\r\n', '\n').split('\n') for name, text in found.items()}


# --- survey -------------------------------------------------------------------------------------------------------------

def similar(tests, floor=0.6, size=5):
    """Pairs of tests whose bodies share most of their five-token runs (Jaccard index)."""
    runs, where = [], defaultdict(list)
    for index, (_, test) in enumerate(tests):
        tokens = TOKEN.findall(test['body'])
        run = {hash(tuple(tokens[i:i + size])) for i in range(len(tokens) - size + 1)} if len(tokens) >= 25 else set()
        runs.append(run)
        for item in run:
            where[item].append(index)
    shared = Counter()
    for owners in where.values():
        if len(owners) <= 60:   # a run in more tests than that is an idiom, not a copy
            for i, a in enumerate(owners):
                for b in owners[i + 1:]:
                    shared[a, b] += 1
    pairs = ((count / (len(runs[a]) + len(runs[b]) - count), a, b) for (a, b), count in shared.items())
    return sorted((p for p in pairs if p[0] >= floor), reverse=True)


def survey(out, inventory=None):
    files = structure()
    every = [(f['file'], t) for f in files for t in f['tests']]
    lines = [f'# Test survey (raw)\n\n{len(every)} tests declared in {sum(bool(f["tests"]) for f in files)} files'
             ' (a loop or a shared base runs more). Candidates only: read each before proposing a change.']

    def section(title, items):
        lines.append(f'\n## {title} ({len(items)})\n')
        lines.extend([f'- {item}' for item in items] or ['None.'])

    at = lambda file, test: f'`{file}:{test["line"]}` {test["title"][:110]}'  # noqa: E731
    section('Hidden tests: a later method of the same name replaces them, so they never run',
            [at(f, t) for f, t in every if t.get('hidden')])
    section('No assertion found in the test or the helpers it is seen to reach (read them: a check may have another name)', [at(f, t) for f, t in every if not t['asserts']])
    section('File names by batch or date', [f'`{f["file"]}`' for f in files if f['tests'] and DATED.search(Path(f['file']).name)])
    section('Titles with a review ID', [at(f, t) for f, t in every if REVIEW_ID.search(t['title'].rpartition('.')[2] if f.endswith('.py') else t['title'])])
    titles = Counter((f, t['title']) for f, t in every if not t.get('hidden') and t['literal'])
    section('Titles used twice in a file', [f'`{f}` {title} (×{n})' for (f, title), n in titles.items() if n > 1])
    section('Tests alike (share of common five-token runs)',
            [f'{score:.2f} {at(*every[a])} ↔ {at(*every[b])}' for score, a, b in similar(every)])
    bodies = defaultdict(list)
    for f, t in every:
        bodies[' '.join(TOKEN.findall(t['body']))].append(at(f, t))
    section('Tests with the same body', [' = '.join(found) for found in bodies.values() if len(found) > 1])
    copies, texts = defaultdict(list), defaultdict(list)
    for f in files:
        for helper in f['helpers']:
            if helper.get('function', True) and len(TOKEN.findall(helper['code'])) >= 12:
                suffix, own = f['file'].endswith('.py'), re.escape(helper['name'])
                text = ' '.join(TOKEN.findall(re.sub(rf'(?<![\w$]){own}(?![\w$])', '_', helper['code'])))
                copies[suffix, helper['name']].append((f['file'], helper, text))
                texts[suffix, text].append((f['file'], helper))
    same = [f'{" / ".join(sorted({f"`{h["name"]}`" for _, h in found}))} ×{len(found)}: ' + ', '.join(f'`{f}:{h["line"]}`' for f, h in found)
            for _, found in sorted(texts.items(), key=lambda x: x[1][0][1]['name']) if len({f for f, _ in found}) > 1]
    differ = []
    for (_, name), found in sorted(copies.items()):
        versions = len({text for _, _, text in found})
        if versions > 1:
            differ.append(f'`{name}` ×{len(found)}, {versions} versions: ' + ', '.join(f'`{f}:{h["line"]}`' for f, h, _ in found))
    section('Helpers with the same code in several files', same)
    section('Helpers with one name and different code (keep apart, or rename)', differ)
    text = {f['file']: (ROOT / f['file']).read_text(encoding='utf-8') for f in files}
    mentions = lambda name, file: len(re.findall(rf'(?<![\w$]){re.escape(name)}(?![\w$])', text[file]))  # noqa: E731
    unused = []
    for f in files:
        if f['tests'] or f['file'].endswith('__init__.py'):
            continue
        module = f['file'] if f['file'].endswith('js') else f['file'][:-3].replace('/', '.')
        for helper in f['helpers']:
            name = helper['name']
            # Imported by name and then mentioned again, or the whole module imported and the name mentioned.
            used = any(i['module'] == module and (name in i['names'] and mentions(name, g['file']) > 1 or '*' in i['names'] and mentions(name, g['file']))
                       or f'{i["module"]}.{i["names"][0]}' == module and mentions(name, g['file']) for g in files if g is not f for i in g['imports'] if i['names'])
            if helper['exported'] and not used and mentions(name, f['file']) < 2:
                unused.append(f'`{f["file"]}:{helper["line"]}` {name}')
    section('Fixture exports nothing uses (check `tools/` and `.local/tools/` too)', unused)
    section('Longest tests', [f'{t["lines"]} lines {at(f, t)}' for f, t in sorted(every, key=lambda x: -x[1]['lines'])[:15]])
    section('Longest files', [f'{f["lines"]} lines, {len(f["tests"])} tests `{f["file"]}`' for f in sorted(files, key=lambda x: -x['lines'])[:15]])
    if inventory:
        data = json.loads(Path(inventory).read_text(encoding='utf-8'))
        ran = data['ran']
        section('Declared but not run', [f'`{file}` {title}' for file, title in data['idle']])
        section('Names that ran twice in a file', [f'`{f}` {n} (×{c})' for (f, n), c in Counter((r['file'], r['name']) for r in ran).items() if c > 1])
        section('Slowest tests', [f'{t["ms"]} ms `{t["file"]}` {t["name"][:110]}' for t in sorted(ran, key=lambda x: -x['ms'])[:20]])
    Path(out).write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print('\n'.join(line for line in lines if line.startswith('\n## ')).replace('\n## ', ''))


# --- inventory ----------------------------------------------------------------------------------------------------------

class Recorder(unittest.TestResult):
    """Every test with its result, subtests and time. A failure stays a failure, whatever its other subtests do."""
    def __init__(self):
        super().__init__()
        self.rows, self.now = [], None

    def startTest(self, test):
        super().startTest(test)
        self.case = test
        method = getattr(type(test), test._testMethodName, None)
        self.now = {'source': (getattr(method, '__module__', '') or '').replace('.', '/') + '.py', 'subtests': {}, 'file': type(test).__module__.replace('.', '/') + '.py', 'name': f'{type(test).__name__}.{test._testMethodName}',
                    'declared': (getattr(method, '__qualname__', '')), 'result': 'pass', 'started': time.perf_counter()}

    def stopTest(self, test):
        self.now['ms'] = round((time.perf_counter() - self.now.pop('started')) * 1000)
        self.rows.append(self.now)
        self.now = None
        super().stopTest(test)

    def mark(self, test, result):
        if self.now:
            if self.now['result'] != 'fail':
                self.now['result'] = result
        else:   # setUpClass or an import: no test has started
            self.rows.append({'file': '', 'name': str(test), 'source': '', 'declared': '', 'subtests': {}, 'result': result, 'ms': 0})

    def addError(self, test, error):
        super().addError(test, error)
        self.mark(test, 'fail')

    def addFailure(self, test, error):
        super().addFailure(test, error)
        self.mark(test, 'fail')

    def addSubTest(self, test, subtest, error):
        super().addSubTest(test, subtest, error)
        self.count(subtest, 'fail' if error else 'pass')
        if error:
            self.mark(test, 'fail')

    def count(self, subtest, result):
        case = f'{result} {VARIES.sub("*", subtest._subDescription())}'   # which cases ran, not only how many
        self.now['subtests'][case] = self.now['subtests'].get(case, 0) + 1

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        if self.now and test is not self.case:   # a skipped subtest
            self.count(test, 'skip')
        self.mark(test, 'skip')

    def addExpectedFailure(self, test, error):
        super().addExpectedFailure(test, error)
        self.mark(test, 'expected failure')

    def addUnexpectedSuccess(self, test):
        super().addUnexpectedSuccess(test)
        self.mark(test, 'fail')


def run_python(out, root):
    sys.path.insert(0, root)
    os.chdir(root)
    recorder = Recorder()
    suite = unittest.defaultTestLoader.discover('tests', top_level_dir='.')
    found = suite.countTestCases()
    suite.run(recorder)
    Path(out).write_text(json.dumps({'found': found, 'successful': recorder.wasSuccessful(), 'rows': recorder.rows}), encoding='utf-8')


class Limits(ctypes.Structure):
    """JOBOBJECT_EXTENDED_LIMIT_INFORMATION; only the flags are set."""
    _fields_ = [('times', ctypes.c_int64 * 2), ('flags', ctypes.c_uint32), ('sizes', ctypes.c_size_t * 2), ('processes', ctypes.c_uint32),
                ('affinity', ctypes.c_size_t), ('classes', ctypes.c_uint32 * 2), ('io', ctypes.c_uint64 * 6), ('memory', ctypes.c_size_t * 4)]


class Accounting(ctypes.Structure):
    """JOBOBJECT_BASIC_ACCOUNTING_INFORMATION."""
    _fields_ = [('times', ctypes.c_int64 * 4), ('faults', ctypes.c_uint32), ('total', ctypes.c_uint32), ('active', ctypes.c_uint32), ('ended', ctypes.c_uint32)]


class Owned:
    """A process this run started with everything it starts itself. stop() ends them all and returns when none is left, also
    when the first has gone; on Windows they end with this process too, however it ends."""
    # The command starts only once its group holds the waiting process; if this run ends before, it never starts.
    GATE = 'import subprocess, sys\nif sys.stdin.read(1): sys.exit(subprocess.call(sys.argv[1:], stdin=subprocess.DEVNULL))'

    def __init__(self, command, **options):
        self.group = None
        if os.name == 'nt':   # a job object holds the descendants, whichever parent they lose
            self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
            pointer, number = ctypes.c_void_p, ctypes.c_uint32
            for name, result, arguments in (('CreateJobObjectW', pointer, (pointer, pointer)), ('SetInformationJobObject', ctypes.c_int, (pointer, ctypes.c_int, pointer, number)),
                                            ('AssignProcessToJobObject', ctypes.c_int, (pointer, pointer)), ('TerminateJobObject', ctypes.c_int, (pointer, number)),
                                            ('QueryInformationJobObject', ctypes.c_int, (pointer, ctypes.c_int, pointer, number, pointer)), ('CloseHandle', ctypes.c_int, (pointer,))):
                function = getattr(self.kernel, name)
                function.restype, function.argtypes = result, arguments
            self.group = self.done(self.kernel.CreateJobObjectW(None, None))
            limits = Limits(flags=0x2000)   # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            self.done(self.kernel.SetInformationJobObject(self.group, 9, ctypes.byref(limits), ctypes.sizeof(limits)))
        # A virtual environment's python.exe starts the real interpreter, which could be running before it is in the group.
        self.process = subprocess.Popen([getattr(sys, '_base_executable', None) or sys.executable, '-B', '-I', '-S', '-c', self.GATE, *command], stdin=subprocess.PIPE, start_new_session=os.name != 'nt', **options)
        try:
            if self.group:
                self.done(self.kernel.AssignProcessToJobObject(self.group, int(self.process._handle)))
            self.process.stdin.write(b'1')
        finally:   # without the byte the gate ends by itself
            self.process.stdin.close()

    @staticmethod
    def done(result):
        if not result:
            raise ctypes.WinError(ctypes.get_last_error())
        return result

    def left(self):
        """How many processes of the group still run."""
        if self.group:
            count = Accounting()
            self.done(self.kernel.QueryInformationJobObject(self.group, 1, ctypes.byref(count), ctypes.sizeof(count), None))
            return count.active
        try:
            os.killpg(self.process.pid, signal.SIGKILL)
        except ProcessLookupError:
            return 0
        return 1

    def stop(self):
        if os.name == 'nt' and not self.group:
            return   # stopped before
        try:
            if self.group:
                self.done(self.kernel.TerminateJobObject(self.group, 1))
            limit = time.monotonic() + 30
            while self.left() or self.process.poll() is None:
                if time.monotonic() > limit:
                    raise OSError('a process did not end within 30 seconds')
                time.sleep(0.02)
        finally:
            if self.group:
                self.kernel.CloseHandle(self.group)
                self.group = None


def owner(row, tests):
    """The declared test a result belongs to: (file, title), or None for one registered in a way the source does not show."""
    if 'declared' in row:
        return next(((f, t['title']) for f, t in tests.get(row['source'], ()) if t['title'] == row['declared'] and not t['hidden']), None)
    # By the place it was registered from, outermost first; two on one line are told apart by their titles.
    for part, (file, line) in zip(row['path'], row['at']):
        found = [(f, t) for f, t in tests.get(file, ()) if t['line'] == line]
        if len(found) > 1:
            found = [(f, t) for f, t in found if t['pattern'] and re.fullmatch('.*'.join(re.escape(p) for p in t['pattern']), part, re.S)]
        if len(found) == 1:
            return found[0][0], found[0][1]['title']
    return None


def inventory(out, native=False):
    out = Path(out).resolve()
    parts = {'python': out.with_suffix('.python.json'), 'node': out.with_suffix('.node.jsonl')}
    for part in (out, *parts.values()):   # a failed run must not leave an older result to compare
        part.unlink(missing_ok=True)
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONIOENCODING': 'utf-8'}
    if not native:
        env.pop(NATIVE, None)
    elif NATIVE not in env:
        sys.exit(f'--native needs {NATIVE}')
    # The reporter needs a file URL; Node reads a bare Windows path as a URL scheme. Without files Node finds what `npm test` does.
    commands = {'python': ([sys.executable, '-B', __file__, '--run-python', str(parts['python']), str(ROOT)], ROOT),
                'node': ([shutil.which('node') or 'node', '--test', f'--test-reporter={(HERE / "reporter.mjs").as_uri()}',
                          f'--test-reporter-destination={parts["node"]}'], ROOT / 'web')}
    limit, jobs, codes = time.monotonic() + (3600 if native else TIMEOUT), {}, {}
    try:
        for name, (command, folder) in commands.items():
            with open(out.with_suffix(f'.{name}.log'), 'w', encoding='utf-8') as log:
                jobs[name] = Owned(command, cwd=folder, env=env, stdout=log, stderr=subprocess.STDOUT)
        for name, job in jobs.items():
            codes[name] = job.process.wait(max(1, limit - time.monotonic()))
    except subprocess.TimeoutExpired as error:
        sys.exit(f'A suite was stopped after its time limit: {error}')
    finally:
        left = []
        for name, job in jobs.items():
            try:
                job.stop()
            except (OSError, subprocess.TimeoutExpired) as error:
                left.append(f'{name}: {error}')
        if left:
            sys.exit(f'Processes of a suite may still be running: {left}')
    if codes['python'] or not parts['python'].exists() or not parts['node'].exists():
        sys.exit(f'A suite did not run to its end {codes}; see {out.with_suffix(".*.log")}')
    python = json.loads(parts['python'].read_text(encoding='utf-8'))
    ran, total = python['rows'], None
    for row in map(json.loads, parts['node'].read_text(encoding='utf-8').splitlines()):
        total = row.get('total', total)
        if 'file' in row:
            place = lambda file: Path(file).resolve().relative_to(ROOT).as_posix() if file else ''  # noqa: E731
            ran.append({**row, 'file': place(row['file']), 'at': [(place(file), line) for file, line in row['at']]})
    node = sum('path' in row for row in ran)
    if total is None or node != total and not any(row.get('problem') for row in ran) or len(ran) - node < python['found'] and python['successful']:
        sys.exit(f'Incomplete: Node counted {total} tests and reported {node}; Python found {python["found"]} and ran {len(ran) - node}')
    files = structure()
    tests = {f['file']: [(f['file'], t) for t in f['tests']] for f in files}
    for row in ran:
        row['owner'] = owner(row, tests)
    seen = {row['owner'] for row in ran}
    idle = [(f, t['title']) for f, found in tests.items() for _, t in found if not t.get('hidden') and (f, t['title']) not in seen]
    unowned = [(r['file'], r['name']) for r in ran if r['owner'] is None and r['file']]
    declared = [{'file': f['file'], 'title': t['title'], 'code': digest(t['code']), 'context': t['context']} for f in files for t in f['tests']]
    failed = [r for r in ran if r['result'] == 'fail']
    twice = [key for rows in (((r['file'], r['name']) for r in ran), ((f, t['title']) for f, found in tests.items() for _, t in found if not t.get('hidden')))
             for key, n in Counter(rows).items() if n > 1]
    good = not (failed or idle or twice or codes['node'] or not python['successful'])
    data = {'commit': subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True).stdout.strip(),
            'counts': {kind: dict(Counter(r['result'] for r in ran if r['file'].endswith(kind) or kind == 'py' and not r['file']))
                       for kind in ('py', 'js')}, 'good': good, 'ran': ran, 'declared': declared, 'idle': idle,
            'unowned': unowned, 'outside': outside(files)}
    out.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding='utf-8')
    for part in parts.values():
        part.unlink()
    print(json.dumps(data['counts']), 'declared', len(declared))
    for row in failed:
        print('FAIL', row['file'], row['name'])
    for label, rows in (('DECLARED, NOT RUN', idle), ('NAME USED TWICE', twice), ('RAN, DECLARED NOWHERE THE SCRIPT SEES', unowned)):
        for file, name in rows:
            print(label, file, name)
    return 0 if good else 1


def compare(before, after):
    before, after = (json.loads(Path(p).read_text(encoding='utf-8')) for p in (before, after))
    old, new = list(before['declared']), list(after['declared'])
    places = {id(test): index for index, test in enumerate(new)}
    found = defaultdict(list)

    def pair(label, *keys):
        index = defaultdict(list)
        for test in new:
            index[tuple(test[k] for k in keys)].append(test)
        for test in list(old):
            match = index.get(tuple(test[k] for k in keys))
            if match:
                other = match.pop(0)
                old.remove(test)
                new.remove(other)
                found[label].append((test, other))
    pair('unchanged', 'file', 'title', 'code', 'context')
    pair('moved, same code and helpers', 'title', 'code', 'context')
    pair('renamed, same code and helpers', 'file', 'code', 'context')
    pair('moved and renamed, same code and helpers', 'code', 'context')
    pair('HELPER CHANGED, same code', 'file', 'title', 'code')
    pair('MOVED, HELPER CHANGED, same code', 'title', 'code')
    pair('CODE CHANGED', 'file', 'title')
    pair('MOVED, CODE CHANGED', 'title')
    for label, pairs in found.items():
        print(f'{label}: {len(pairs)}')
        for a, b in pairs if label != 'unchanged' else ():
            print(f'  {a["file"]} {a["title"][:90]}' + (f' → {b["file"]}' if a['file'] != b['file'] else '') + (f' → {b["title"][:90]}' if a['title'] != b['title'] else ''))
    order = defaultdict(list)
    for a, b in found['unchanged']:
        order[b['file']].append(places[id(b)])
    order = [file for file, indexes in order.items() if indexes != sorted(indexes)]
    for file in order:
        print(f'ORDER CHANGED: {file}')
    for label, left in (('REMOVED', old), ('ADDED', new)):
        print(f'{label}: {len(left)}')
        for test in left:
            print(f'  {test["file"]} {test["title"][:110]}')
    print('ran before', json.dumps(before['counts']), 'after', json.dumps(after['counts']))
    moves = {(a['file'], a['title']): (b['file'], b['title']) for pairs in found.values() for a, b in pairs}

    def key(row, name=None, file=None):
        return file or row['file'], name or row['name'], row['result'], json.dumps(row.get('subtests') or {}, sort_keys=True)

    def moved(row):
        """The key an old result has after its declared test moved; an inherited test stays with the class that runs it."""
        old_owner = tuple(row.get('owner') or ())
        file, title = moves.get(old_owner, (None, None))
        if file is None or 'declared' in row and row['name'] != row['declared']:
            return key(row)
        return key(row, title if 'declared' in row else ' > '.join(title if p == old_owner[1] else p for p in row['path']), file)
    now = Counter(key(r) for r in after['ran'])
    lost = Counter(moved(r) for r in before['ran'])
    lost, gained = lost - now, now - lost
    for label, rows, others in (('ran before only (a moved test under its new name)', lost, gained), ('ran after only', gained, lost)):
        print(f'{label}: {sum(rows.values())}')
        for (file, name, result, subtests), n in sorted(rows.items()):
            print(f'  {result} {file} {name[:120]}' + (f' ×{n}' if n > 1 else ''))
            twin = next((json.loads(s) for f, m, _, s in others if (f, m) == (file, name)), {})
            for case, count in json.loads(subtests).items():   # only the subtests the other side does not have
                if twin.get(case) != count:
                    print(f'    {case} ×{count}')
    texts, other = (before['outside'], after['outside']), 0
    for file in sorted({*texts[0], *texts[1]}):
        if texts[0].get(file) != texts[1].get(file):
            # The first two lines name the files. The others keep their sign and exact text; @@ lines give the place.
            lines = list(difflib.unified_diff(texts[0].get(file, []), texts[1].get(file, []), lineterm='', n=0))[2:]
            other += 1
            print(f'OUTSIDE THE TESTS {file}' + ('' if file in texts[1] else ' (file gone)') + ('' if file in texts[0] else ' (new file)'))
            print('\n'.join(f'  {line}' for line in lines))
    print(f'changed outside the tests: {other} files')
    for label, data in (('before', before), ('after', after)):
        if not data['good']:
            print(f'THE {label.upper()} INVENTORY IS NOT CLEAN: a test failed or did not run')
    return 1 if old or new or lost or gained or other or order or set(found) - {'unchanged'} or not (before['good'] and after['good']) else 0


def main(args):
    if len(args) in (2, 3) and args[0] == 'survey':
        return survey(*args[1:])
    if args[:1] == ['inventory'] and len(args) == 2 or args[:1] == ['inventory'] and args[2:] == ['--native']:
        return inventory(args[1], native='--native' in args)
    if args[:1] == ['compare'] and len(args) == 3:
        return compare(*args[1:])
    if args[:1] == ['--run-python'] and len(args) == 3:
        return run_python(*args[1:])
    sys.exit(__doc__)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.exit(main(sys.argv[1:]))
