"""Validate the tracked API draft without importing the app or querying SQL."""

from copy import deepcopy
import json
from pathlib import Path
import shutil
import subprocess
import unittest

import yaml
from jsonschema import Draft202012Validator, FormatChecker, ValidationError
from openapi_spec_validator import OpenAPIV31SpecValidator


PROJECT_ROOT = Path(__file__).resolve().parent.parent
STAGE_C_PATHS = {
    '/api/v1/meta', '/api/v1/server', '/api/v1/folders', '/api/v1/projects', '/api/v1/packages',
    '/api/v1/metrics/summary', '/api/v1/metrics/timeline', '/api/v1/executions',
    '/api/v1/executions/{id}', '/api/v1/executions/{id}/executables',
    '/api/v1/executions/{id}/children', '/api/v1/executions/{id}/events',
    '/api/v1/executions/{id}/values', '/api/v1/history', '/healthz', '/readyz', '/api/v1/changes',
}
STREAM = '/api/v1/changes'


def server_sent_events(text):
    """Each blank-line-terminated block of a text/event-stream example: its fields, with ':' for a comment line.
    The text must end with a blank line, or its last frame would never be dispatched."""
    assert text.endswith('\n\n'), 'the last block must end with a blank line'
    blocks = []
    for block in text[:-2].split('\n\n'):
        fields = {}
        for line in block.split('\n'):
            name, _, value = line.partition(':')
            # A browser joins repeated data lines, which would no longer be one JSON object.
            assert (name or ':') not in fields, f'repeated {name or "comment"} line'
            fields[name or ':'] = value[1:] if value.startswith(' ') else value
        blocks.append(fields)
    return blocks


class APIContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.spec = yaml.safe_load((PROJECT_ROOT / 'docs/openapi.yaml').read_text(encoding='utf-8'))
        cls.examples = cls.spec['components']['examples']

    def resolve(self, pointer):
        self.assertTrue(pointer.startswith('#/'), f'External reference: {pointer}')
        node = self.spec
        for part in pointer[2:].split('/'):
            node = node[part.replace('~1', '/').replace('~0', '~')]
        return node

    def validator(self, name):
        return Draft202012Validator({
            '$schema': 'https://json-schema.org/draft/2020-12/schema',
            '$ref': f'#/components/schemas/{name}',
            'components': self.spec['components'],
        }, format_checker=FormatChecker())

    def example_row(self, name):
        return deepcopy(self.examples[name]['value']['data'][0])

    def test_openapi_and_json_schemas_are_valid(self):
        OpenAPIV31SpecValidator(self.spec).validate()
        for name, schema in self.spec['components']['schemas'].items():
            with self.subTest(schema=name):
                Draft202012Validator.check_schema(schema)

    def test_all_references_resolve_locally(self):
        def walk(node):
            if isinstance(node, dict):
                if '$ref' in node:
                    with self.subTest(reference=node['$ref']):
                        self.resolve(node['$ref'])
                for value in node.values():
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)
        walk(self.spec)

    def test_stage_c_operations_are_read_only_and_have_unique_parameters(self):
        self.assertEqual(set(self.spec['paths']), STAGE_C_PATHS)
        operations = []
        for path, item in self.spec['paths'].items():
            with self.subTest(path=path):
                self.assertEqual(set(item), {'get'})
                operation = item['get']
                self.assertEqual(operation['x-implementation-status'], 'implemented')
                self.assertEqual(operation.get('x-delivery'), 'development' if path == STREAM else None)
                self.assertTrue(operation['x-milestone'].startswith('C') or
                                (path, operation['x-milestone']) in {('/api/v1/server', 'G02'), ('/api/v1/packages', 'F2'),
                                                                     (STREAM, 'P5.3')})
                self.assertNotIn('requestBody', operation)
                operations.append(operation['operationId'])
                parameters = [self.resolve(p['$ref']) if '$ref' in p else p for p in operation['parameters']]
                keys = [(p['in'], p['name']) for p in parameters]
                self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(len(operations), len(set(operations)))

    def test_every_pattern_ends_at_the_string_end_and_compiles_as_ecmascript(self):
        # Python's $ also matches before a final line feed, so '1\n' passed as an Id (R-09 of the 12 December
        # review). (?![\s\S]) means the end of the string in both ECMAScript and Python.
        patterns = []
        def walk(node):
            if isinstance(node, dict):
                if isinstance(node.get('pattern'), str):
                    patterns.append(node['pattern'])
                for value in node.values():
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)
        walk(self.spec)
        self.assertGreaterEqual(len(patterns), 10)
        for pattern in patterns:
            with self.subTest(pattern=pattern[:40]):
                self.assertFalse(pattern.endswith('$'))
                if pattern.startswith('^'):
                    self.assertTrue(pattern.endswith(r'(?![\s\S])'))
        # OpenAPI patterns are ECMAScript: each compiles with the u and the stricter v flag (a literal hyphen in a
        # character class needs escaping under v).
        node = shutil.which('node')
        if node is None:
            self.skipTest('Node.js is not installed')
        # A Node without the v flag (before 20) checks u only.
        script = ("const flags = ['u', 'v'].filter(flag => { try { new RegExp('', flag); return true; } catch { return false; } });"
                  "const failed = JSON.parse(require('fs').readFileSync(0, 'utf8')).flatMap(p => flags"
                  ".flatMap(flag => { try { new RegExp(p, flag); return []; } catch { return [[flag, p]]; } }));"
                  "process.stdout.write(JSON.stringify(failed));")
        result = subprocess.run([node, '-e', script], input=json.dumps(patterns), capture_output=True, text=True,
                                encoding='utf-8', check=True, timeout=30)
        self.assertEqual(json.loads(result.stdout), [])

    def test_lexical_schemas_reject_line_breaks_and_codes_outside_sql_int(self):
        headers = self.spec['components']['headers']
        def check(name, values, valid):
            schema = (Draft202012Validator(headers[name[7:]]['schema'], format_checker=FormatChecker())
                      if name.startswith('header ') else self.validator(name))
            for value in values:
                with self.subTest(schema=name, value=value):
                    self.assertEqual(schema.is_valid(value), valid)
        utc = '2026-10-17T16:00:00.0000000Z'
        level = lambda code, name='unknown': {'code': code, 'name': name}  # noqa: E731
        for name, valid, invalid in (
                ('Id', ['1', '9223372036854775807'], ['1\n', '0', '01', '9223372036854775808', '1\r']),
                ('Lsn', ['0', '9223372036854775807'], ['0\n', '-1', '9223372036854775808']),
                ('Cursor', ['a', 'A-z_0.9'], ['a\n', '', 'a b']),
                ('UtcTimestamp', [utc], [utc + '\n', utc[:-1] + '\n']),
                ('InputTimestamp', ['2026-10-17T16:00:00Z', '2026-10-17T16:00:00.1234567+14:00'],
                 ['2026-10-17T16:00:00Z\n', '2026-10-17T16:00:00-00:00', '2026-10-17T16:00:00+14:01']),
                ('RequestId', ['0' * 32], ['0' * 31 + '\n', '0' * 32 + '\n']),
                ('ChangeCursor', ['0123456789abcdef:0'], ['0123456789abcdef:0\n']),
                ('header ChangeCursor', ['0123456789abcdef:0'], ['0123456789abcdef:0\n']),
                ('header RetryAfter', ['0', '9999'], ['1\n', '10000']),
                ('LoggingLevel', [level(-2147483648), level(2147483647), level(0, 'none'), level(42)],
                 [level(2147483648), level(-2147483649), level(1.5)])):
            check(name, valid, True)
            check(name, invalid, False)

    def test_values_has_optional_parameter_scope_and_type_sets_without_an_all_token(self):
        from dashboard.values import PARAMETER_SCOPES, PARAMETER_TYPES
        operation = self.spec['paths']['/api/v1/executions/{id}/values']['get']
        parameters = [self.resolve(p['$ref']) for p in operation['parameters']]
        for name, vocabulary in (('scope', list(PARAMETER_SCOPES)), ('sql_type', list(PARAMETER_TYPES))):
            with self.subTest(name=name):
                selection = next(p for p in parameters if p['name'] == name)
                self.assertEqual((selection['in'], selection['required'], selection['style'], selection['explode']),
                                 ('query', False, 'form', False))
                self.assertEqual(selection['schema'], {'type': 'array', 'items': {'type': 'string', 'enum': vocabulary},
                                                       'minItems': 1, 'maxItems': len(vocabulary), 'uniqueItems': True})
        self.assertIn('400', operation['responses'])

    def test_the_browser_test_copy_of_the_examples_is_current(self):
        # web/tests/openapi-examples.test.js runs this copy through the browser readers.
        from tests.export_openapi_examples import TARGET, examples
        # Compare as canonical JSON text: Python's == treats false as 0 and true as 1, JavaScript does not.
        canonical = lambda value: json.dumps(value, sort_keys=True, ensure_ascii=False)  # noqa: E731
        self.assertNotEqual(canonical({'flag': False}), canonical({'flag': 0}))
        self.assertEqual(canonical(examples()),
                         canonical({name: example['value'] for name, example in self.examples.items()}))
        self.assertEqual(canonical(json.loads(TARGET.read_text(encoding='utf-8'))), canonical(examples()),
                         'Stale copy: run python -m tests.export_openapi_examples')

    def test_response_examples_and_shared_headers_match_the_contract(self):
        for name, example in self.examples.items():
            with self.subTest(example=name):
                self.validator(name).validate(example['value'])
        for path, item in self.spec['paths'].items():
            for status, response in item['get']['responses'].items():
                with self.subTest(path=path, status=status):
                    if '$ref' in response:
                        response = self.resolve(response['$ref'])
                    self.assertTrue({'X-Request-ID', 'Cache-Control'} <= response['headers'].keys())
                    if status == '200' and path == STREAM:
                        self.assertEqual(set(response['content']), {'text/event-stream'})
                    elif status == '200':
                        media = response['content']['application/json']
                        name = media['schema']['$ref'].split('/')[-1]
                        for example in media['examples'].values():
                            self.validator(name).validate(self.resolve(example['$ref'])['value'])
                    else:
                        example = response['content']['application/problem+json']['example']
                        self.validator('Problem').validate(example)
                        self.assertEqual(example['status'], int(status))

    def test_the_change_stream_examples_follow_the_frame_contract(self):
        operation = self.spec['paths'][STREAM]['get']
        self.assertEqual(set(operation['responses']), {'200', '400', '403', '404', '405', '500', '503'})
        capacity = self.resolve(operation['responses']['503']['$ref'])
        self.assertIn('Retry-After', capacity['headers'])
        self.assertEqual(capacity['content']['application/problem+json']['example']['code'], 'stream_capacity')
        media = operation['responses']['200']['content']['text/event-stream']
        schemas = {event: ref['$ref'].split('/')[-1] for event, ref in media['x-events'].items()}
        self.assertEqual(set(schemas), {'resync', 'changes', 'stale'})
        cursor = self.validator('ChangeCursor')
        expected = {   # each example's blocks in order: a frame by its event, a heartbeat as ':', a retry by its value
            'lifetime': ['resync', ':', 'changes', 'retry 1000'],
            'reconnect': ['changes'],
            'stale': ['retry 30000', 'stale'],
        }
        self.assertEqual(set(media['examples']), set(expected))
        for name, example in media['examples'].items():
            with self.subTest(example=name):
                blocks = server_sent_events(example['value'])
                kinds = []
                for fields in blocks:
                    if 'data' in fields:
                        self.assertLessEqual(set(fields), {'event', 'id', 'data'})
                        event = fields['event']
                        self.validator(schemas[event]).validate(json.loads(fields['data']))
                        if event == 'stale':
                            self.assertEqual(fields['id'], '', 'stale clears the browser cursor')
                        else:
                            cursor.validate(fields['id'])
                        kinds.append(event)
                    elif 'retry' in fields:
                        self.assertEqual(set(fields), {'retry'})
                        kinds.append('retry ' + fields['retry'])
                    else:
                        self.assertEqual(set(fields), {':'})
                        kinds.append(':')
                self.assertEqual(kinds, expected[name])

    def test_change_stream_frame_data_rejects_names_and_shapes_outside_the_contract(self):
        valid = [('ChangeStreamResync', {'reason': reason}) for reason in ('subscribe', 'cursor', 'detector')]
        valid += [('ChangeStreamChanges', {'ids': ids}) for ids in (None, [], ['42'], [str(i) for i in range(1, 101)])]
        valid += [('ChangeStreamStale', {'reason': 'detector'}), ('ChangeCursor', '0123456789abcdef:0'),
                  ('ChangeCursor', '0123456789abcdef:999999999999999999')]
        for name, value in valid:
            with self.subTest(valid=name, value=value):
                self.validator(name).validate(value)
        invalid = [('ChangeStreamResync', {'reason': 'restart'}), ('ChangeStreamResync', {}),
                   ('ChangeStreamResync', {'reason': 'cursor', 'cursor': '0123456789abcdef:1'}),
                   ('ChangeStreamChanges', {'ids': [42]}), ('ChangeStreamChanges', {'ids': ['0']}),
                   ('ChangeStreamChanges', {'ids': ['42', '42']}), ('ChangeStreamChanges', {}),
                   ('ChangeStreamChanges', {'ids': [str(i) for i in range(1, 102)]}),
                   ('ChangeStreamChanges', {'ids': None, 'status': 7}),
                   ('ChangeStreamStale', {'reason': 'database'}), ('ChangeStreamStale', {'reason': 'detector', 'id': ''}),
                   ('ChangeCursor', '0123456789ABCDEF:1'), ('ChangeCursor', '0123456789abcdef:'),
                   ('ChangeCursor', '0123456789abcdef:1\n'),
                   ('ChangeCursor', '0123456789abcdef:1234567890123456789'), ('ChangeCursor', 'abc:1')]
        for name, value in invalid:
            with self.subTest(invalid=name, value=value):
                self.assertFalse(self.validator(name).is_valid(value))

    def test_invalid_ids_timestamps_and_status_selections_are_rejected(self):
        cases = [
            ('Id', 9007199254740993), ('Id', '0'), ('Id', '-1'),
            ('Id', '9223372036854775808'), ('Lsn', '9223372036854775808'),
            ('UtcTimestamp', '2026-10-15T11:00:00'),
            ('UtcTimestamp', '2026-10-15T11:00:00+01:00'),
            ('UtcTimestamp', '2026-02-30T11:00:00.0000000Z'),
            # Responses always carry seven fractional digits; the browser readers accept nothing else.
            ('UtcTimestamp', '2026-10-15T11:00:00Z'), ('UtcTimestamp', '2026-10-15T11:00:00.123Z'),
            ('UtcTimestamp', '2026-10-15T11:00:00.12345678Z'),
            ('InputTimestamp', '2026-10-15T11:00:00+14:01'),
            ('InputTimestamp', '2026-10-15T11:00:00-00:00'),
            ('StatusSelection', [2, 2]), ('StatusSelection', [0]),
            ('StatusSelection', [500]), ('StatusSelection', []),
            ('StatusSelection', [40000]),
        ]
        for name, value in cases:
            with self.subTest(schema=name, value=value):
                self.assertFalse(self.validator(name).is_valid(value))

    def test_large_ids_and_offset_timestamps_are_preserved_as_strings(self):
        for name, value in [
            ('Id', '9007199254740993'), ('Id', '9223372036854775807'),
            ('Lsn', '0'), ('Lsn', '9223372036854775807'),
            ('UtcTimestamp', '2026-10-15T11:00:00.1234567Z'),
            ('InputTimestamp', '2026-10-15T12:00:00.1234567+01:00'),
            ('InputTimestamp', '2026-10-15T12:00:00+14:00'),
        ]:
            with self.subTest(schema=name, value=value):
                self.validator(name).validate(value)

    def test_execution_status_accepts_unknown_codes_across_sql_int_range(self):
        for name in ('ExecutionStatus', 'StatusCount'):
            for code in (-2147483648, -40000, 40000, 2147483647):
                with self.subTest(schema=name, code=code):
                    value = {'code': code, 'name': 'unknown'}
                    if name == 'StatusCount':
                        value['count'] = 1
                    self.validator(name).validate(value)
            for code in (-2147483649, 2147483648):
                with self.subTest(schema=name, invalid_code=code):
                    value = {'code': code, 'name': 'unknown'}
                    if name == 'StatusCount':
                        value['count'] = 1
                    self.assertFalse(self.validator(name).is_valid(value))
        execution = self.example_row('ExecutionsResponse')
        execution.update(status={'code': 40000, 'name': 'unknown'},
                         logging_level={'code': 123, 'name': 'unknown'})
        self.validator('Execution').validate(execution)

    def test_value_meta_binds_section_to_its_sorts(self):
        for example, section, sort in (('ParametersResponse', 'parameters', 'object_type'),
                                       ('OverridesResponse', 'overrides', 'property_path')):
            meta = deepcopy(self.examples[example]['value']['meta'])
            self.assertEqual((meta['section'], meta['sort'], meta['direction']), (section, sort, 'asc'))
            self.validator('ValuesPageMeta').validate(meta)
            wrongs = ('execution_parameter_id', 'property_id') if section == 'parameters' else (
                'execution_parameter_id', 'object_type', 'name')
            for wrong in wrongs:
                self.assertFalse(self.validator('ValuesPageMeta').is_valid({**meta, 'sort': wrong}))
            # Parameters sort by scope or name, overrides by ID or path, each in either direction.
            other = 'name' if section == 'parameters' else 'property_path'
            for changes in ({'sort': other}, {'direction': 'desc'}, {'sort': other, 'direction': 'desc'}):
                self.validator('ValuesPageMeta').validate({**meta, **changes})
            if section == 'parameters':
                self.assertFalse(self.validator('ValuesPageMeta').is_valid({**meta, 'sort': 'property_path'}))
            self.assertFalse(self.validator('ValuesPageMeta').is_valid({**meta, 'direction': 'up'}))

    def test_sensitive_values_and_invalid_cross_field_states_are_rejected(self):
        cases = []
        parameter = self.example_row('ParametersResponse')
        parameter['value'] = 'must-not-leak'
        cases.append(('Parameter', deepcopy(parameter)))
        parameter.update(value=None, redacted=False)
        cases.append(('Parameter', parameter))
        override = self.example_row('OverridesResponse')
        override.update(sensitive=None, redacted=False, redaction_reason=None)
        cases.append(('PropertyOverride', override))
        page = deepcopy(self.examples['ExecutionsResponse']['value']['meta'])
        cases.append(('WindowPageMeta', {**page, 'has_more': True}))
        cases.append(('WindowPageMeta', {**page, 'next_cursor': 'unusable.example.token'}))
        child = self.example_row('ChildrenResponse')
        child['ended_at'] = '2026-10-15T11:00:00.0000000Z'
        cases.append(('ChildObservation', child))
        execution = self.example_row('ExecutionsResponse')
        execution.update(status={'code': 5, 'name': 'pending'}, started_at=None,
                         elapsed_seconds=None, duration_seconds=5)
        cases.append(('Execution', execution))
        execution = self.example_row('ExecutionsResponse')
        execution['error_count'] = 9007199254740992
        cases.append(('Execution', execution))
        history = self.example_row('HistoryResponse')
        history.update(started_at=None, elapsed_seconds=None)
        cases.append(('HistoryExecution', history))
        for count in (0,6):
            cases.append(('Estimate', {'method':'mean_last_5_successful', 'sample_count':count,
                                      'duration_seconds':1, 'ended_at':'2026-10-15T11:00:00.0000000Z'}))
        cases.append(('Capabilities', {'events': False, 'values': False, 'override_values': True}))
        capabilities = deepcopy(self.examples['MetaResponse']['value']['data']['capabilities'])
        self.validator('Capabilities').validate(capabilities)
        cases.append(('Capabilities', {key: value for key, value in capabilities.items() if key != 'change_stream'}))
        cases.append(('Capabilities', {**capabilities, 'change_stream': 'true'}))
        for number, (name, value) in enumerate(cases):
            with self.subTest(case=number, schema=name):
                self.assertFalse(self.validator(name).is_valid(value))

    def test_pending_rows_and_cursor_continuation_metadata_are_valid(self):
        pending = self.example_row('ExecutionsResponse')
        pending.update(status={'code': 5, 'name': 'pending'}, started_at=None, elapsed_seconds=None)
        # Batch C4: only a started, unfinished row carries an estimate.
        with self.assertRaises(ValidationError):
            self.validator('Execution').validate(pending)
        pending['estimate'] = None
        self.validator('Execution').validate(pending)
        ended = self.example_row('ExecutionsResponse')
        ended.update(status={'code': 7, 'name': 'succeeded'}, ended_at='2026-10-15T11:00:00.0000000Z', duration_seconds=29.8765433)
        with self.assertRaises(ValidationError):
            self.validator('Execution').validate(ended)
        ended['estimate'] = None
        self.validator('Execution').validate(ended)
        page = deepcopy(self.examples['ExecutionsResponse']['value']['meta'])
        page.update(has_more=True, next_cursor='synthetic.cursor.signature')
        self.validator('WindowPageMeta').validate(page)
