"""Set the release version everywhere the code and contract state it, or check that they agree.

    python -B .claude/skills/version-bump/bump.py 0.7.2 [--stage alpha]   # write
    python -B .claude/skills/version-bump/bump.py --check                 # verify only

dashboard/version.py holds the version as 'X.Y.Z (stage)'. The same string appears in the OpenAPI /meta
example (and its generated copy for the web tests) and in the web test fixtures; the README title carries
'X.Y.Z' alone. PROGRESS, the roadmap and the README status describe the release in prose and are edited by hand.

Each place must state the version exactly once, as the value itself (not a comment that mentions it), and all
must agree. Every new file content, the generated JSON included, is prepared and checked before anything is
written; a failed write restores the files already written. The files must have no uncommitted changes, so an
interrupted run is undone with `git restore` on them.
"""
import argparse
import ast
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from tests.export_openapi_examples import render as examples_json  # noqa: E402  the exporter's own output
NUMBER = r'(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)'
FULL = re.compile(rf'({NUMBER}) \(([a-z]+)\)', re.ASCII)
MAX_LENGTH = 64  # the OpenAPI schema's maxLength for app_version

# (path, pattern): group 'v' is the stated version; every other character of a match is kept. Each pattern must
# match once, and ANY_FORM (any quoting, spacing or comment) must find no other mention of the key.
PLACES = [
    ('dashboard/version.py', re.compile(r"^APP_VERSION = '(?P<v>[^'\r\n]*)'(?=\r?$)", re.M)),
    ('docs/openapi.yaml', re.compile(r"^[ ]*app_version: '(?P<v>[^'\r\n]*)'(?=\r?$)", re.M)),
    ('web/tests/fixtures.js', re.compile(r"\bapp_version: '(?P<v>[^'\r\n]*)'")),
    ('README.md', re.compile(r'^SSIS Dashboard Next (?P<v>[^\r\n]*)(?P<nl>\r?\n)(?P<rule>=+)(?=\r?$)', re.M)),
]
GENERATED = 'web/tests/openapi-examples.json'
ANY_FORM = {
    'dashboard/version.py': re.compile(r'\bAPP_VERSION\b'),
    'docs/openapi.yaml': re.compile(r'''^[ ]*['"]?app_version['"]?[ ]*:[ ]*(?![ {\r]|$)''', re.M),
    'web/tests/fixtures.js': re.compile(r'''\bapp_version\b|['"`]app_version['"`]'''),
    'README.md': re.compile(r'^SSIS Dashboard Next\b', re.M),
}


def fail(message):
    sys.exit(message)


def parse(full):
    match = FULL.fullmatch(full)
    if not match or len(full) > MAX_LENGTH:
        fail(f'{full!r} is not "X.Y.Z (stage)" (ASCII digits without leading zeros, a lower-case stage, '
             f'at most {MAX_LENGTH} characters).')
    return match.group(1), match.group(2)


def assignments(text):
    """The values assigned to APP_VERSION anywhere in version.py (any assignment form)."""
    values = []
    for node in ast.walk(ast.parse(text)):
        targets = node.targets if isinstance(node, ast.Assign) else [node.target] if isinstance(
            node, (ast.AnnAssign, ast.AugAssign, ast.NamedExpr)) else []
        names = [name for target in targets for name in ast.walk(target) if isinstance(name, ast.Name)]
        if any(name.id == 'APP_VERSION' for name in names):
            value = getattr(node, 'value', None)
            values.append(value.value if isinstance(node, ast.Assign) and isinstance(value, ast.Constant) else None)
    return values


def fixture_version(text):
    """metadata().app_version as Node evaluates fixtures.js (the module has no imports), or a problem string."""
    node = shutil.which('node')
    if node is None:
        return 'node not found'
    url = 'data:text/javascript;base64,' + base64.b64encode(text.encode('utf-8')).decode('ascii')
    script = 'const m = await import(process.argv[1]); console.log(JSON.stringify(m.metadata().app_version ?? null));'
    result = subprocess.run([node, '--input-type=module', '-e', script, url], capture_output=True, text=True, timeout=60)
    return json.loads(result.stdout) if result.returncode == 0 else f'node failed: {result.stderr.strip()[:300]}'


def openapi_values(text):
    import yaml
    found = []

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == 'app_version' and not isinstance(value, dict):
                    found.append(value)
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)
    walk(yaml.safe_load(text))
    return found


def stated(path, pattern, text):
    """The one version a file states, or a list of problems."""
    matches, mentions = list(pattern.finditer(text)), len(ANY_FORM[path].findall(text))
    if len(matches) != 1 or mentions != 1:
        return None, [f'{path}: expected one version statement, found {len(matches)} (and {mentions} mentions)']
    if path == 'dashboard/version.py' and assignments(text) != [matches[0].group('v')]:
        return None, [f'{path}: APP_VERSION must be assigned once, as a plain string']
    if path == 'web/tests/fixtures.js' and fixture_version(text) != matches[0].group('v'):
        return None, [f'{path}: metadata().app_version evaluates to {fixture_version(text)!r}']
    if path == 'docs/openapi.yaml' and openapi_values(text) != [matches[0].group('v')]:
        return None, [f'{path}: the parsed app_version values are {openapi_values(text)}']
    match = matches[0]
    if path == 'README.md' and len(match.group('rule')) != len(f'SSIS Dashboard Next {match.group("v")}'):
        return None, [f'{path}: the title underline does not match the title length']
    return match, []


def generated_versions(json_text):
    found = []

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == 'app_version':
                    found.append(value)
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)
    walk(json.loads(json_text))
    return found


def read_state():
    """(texts, version) after checking that every place states the same version once."""
    texts = {path: (ROOT / path).read_bytes().decode('utf-8') for path, _ in PLACES}
    texts[GENERATED] = (ROOT / GENERATED).read_bytes().decode('utf-8')
    problems, versions = [], {}
    for path, pattern in PLACES:
        match, issues = stated(path, pattern, texts[path])
        problems += issues
        if match:
            versions[path] = match.group('v')
    full = versions.get('dashboard/version.py')
    number = FULL.fullmatch(full).group(1) if full and FULL.fullmatch(full) else None
    for path, value in versions.items() if full is not None else ():
        expected = number if path == 'README.md' else full
        if value != expected:
            problems.append(f'{path}: states {value!r}, dashboard/version.py {full!r}')
    if examples_json(texts['docs/openapi.yaml'].replace('\r\n', '\n')) != texts[GENERATED].replace('\r\n', '\n'):
        problems.append(f'{GENERATED}: differs from what tests.export_openapi_examples writes')
    if full is not None and generated_versions(texts[GENERATED]) != [full]:
        problems.append(f'{GENERATED}: app_version values {generated_versions(texts[GENERATED])}, expected [{full!r}]')
    return texts, full, problems


def check():
    _, full, problems = read_state()
    for problem in problems:
        print(problem)
    print('OK' if not problems else 'MISMATCH', full or '(dashboard/version.py states no single version)')
    return 1 if problems else 0


def write(new_number, stage):
    texts, old_full, problems = read_state()
    if problems:
        fail('The current version is not consistent; fix it first:\n' + '\n'.join(problems))
    old_number, old_stage = parse(old_full)
    new_full = f'{new_number} ({stage or old_stage})'
    parse(new_full)
    if tuple(map(int, new_number.split('.'))) <= tuple(map(int, old_number.split('.'))):
        fail(f'{new_number} is not above the current {old_number}.')
    paths = [path for path, _ in PLACES] + [GENERATED]
    dirty = subprocess.run(['git', 'status', '--porcelain', '--', *paths], cwd=ROOT, capture_output=True, text=True,
                           check=True).stdout
    if dirty:
        fail('These files have uncommitted changes; commit or restore them first:\n' + dirty)

    updated = {}
    for path, pattern in PLACES:
        def replace(match, path=path):
            if path == 'README.md':
                title = f'SSIS Dashboard Next {new_number}'
                return f'{title}{match.group("nl")}{"=" * len(title)}'
            start, end = match.span('v')
            return match.string[match.start():start] + new_full + match.string[end:match.end()]
        updated[path] = pattern.sub(replace, texts[path], count=1)
    generated = examples_json(updated['docs/openapi.yaml'].replace('\r\n', '\n'))
    updated[GENERATED] = generated.replace('\n', '\r\n') if '\r\n' in texts[GENERATED] else generated
    for path, pattern in PLACES:
        match, issues = stated(path, pattern, updated[path])
        if issues or match.group('v') != (new_number if path == 'README.md' else new_full):
            fail(f'{path}: the prepared change is wrong; nothing was written.')
    if generated_versions(updated[GENERATED]) != [new_full]:
        fail(f'{GENERATED}: the prepared change is wrong; nothing was written.')

    written, temporaries = [], []
    try:
        for path in paths:
            target = ROOT / path
            # Created exclusively, so only files this run made are ever replaced or removed.
            handle, temporary = tempfile.mkstemp(prefix=f'.{target.name}.bump-', dir=target.parent)
            temporaries.append(temporary)
            with os.fdopen(handle, 'wb') as file:
                file.write(updated[path].encode('utf-8'))
            os.replace(temporary, target)
            temporaries.remove(temporary)
            written.append(path)
    except BaseException as error:
        failures = []
        for path in written:
            try:
                (ROOT / path).write_bytes(texts[path].encode('utf-8'))
            except OSError as restore_error:
                failures.append(f'{path} not restored: {restore_error}')
        for temporary in temporaries:
            try:
                os.unlink(temporary)
            except OSError as remove_error:
                failures.append(f'{temporary} not removed: {remove_error}')
        if failures:
            raise RuntimeError('The write failed and recovery was incomplete; run `git restore` on '
                               + ', '.join(paths) + ':\n' + '\n'.join(failures)) from error
        raise
    print(f'{old_full} -> {new_full}: ' + ', '.join(paths))
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('version', nargs='?', help='the new X.Y.Z')
    parser.add_argument('--stage', help='release stage, e.g. alpha; defaults to the current one')
    parser.add_argument('--check', action='store_true', help='only check that every place agrees')
    args = parser.parse_args()
    if args.check == (args.version is not None):
        parser.error('give a version or --check')
    if args.check:
        return check()
    if not re.fullmatch(NUMBER, args.version, re.ASCII):
        fail(f'{args.version!r} is not X.Y.Z (ASCII digits without leading zeros).')
    if args.stage is not None and not re.fullmatch(r'[a-z]+', args.stage, re.ASCII):
        fail(f'{args.stage!r} is not a lower-case stage name.')
    return write(args.version, args.stage)


if __name__ == '__main__':
    sys.exit(main())
