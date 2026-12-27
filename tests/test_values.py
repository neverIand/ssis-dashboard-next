"""Independent value policy, paging and SQL-boundary contracts."""

import base64
from copy import deepcopy
import json
from unittest.mock import Mock, patch
import unittest
from urllib.parse import quote

import pyodbc
from werkzeug.exceptions import NotFound

from dashboard.db import execute_query as real_execute_query
from dashboard import create_app, cursors
from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from dashboard.values import PARAMETER_TYPES as VALUE_TYPES, SECTIONS
from tests import test_api_contract as contract_tests
from tests.test_db import ConnectionFixture
from tests.test_executions import execution


NOW = parse_timestamp('2026-10-16T14:00:00.1234567Z')


def row(section='parameters', identifier=1, **changes):
    metadata = ({'object_type':30, 'name':'Dummy', 'sql_type':'String', 'required':False,
                 'value_set':True, 'runtime_override':False} if section=='parameters'
                else {'property_path':r'\Package.Properties[Description]', 'anchor_missing':0})
    return {'page_empty':0, 'execution_id':42, SECTIONS[section]:identifier,
            'sensitive':False, 'value':'<value>ordinary', **metadata, **changes}


class ValueTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        contract_tests.APIContractTests.setUpClass()
        cls.contract = contract_tests.APIContractTests()

    def setUp(self):
        self.connect = self.enterContext(patch('pyodbc.connect', side_effect=AssertionError('Unexpected SQL')))
        self.clock = self.enterContext(patch('dashboard.values.utc_now', return_value=NOW))
        self.visible = self.enterContext(patch('dashboard.values.visible_execution', return_value={'logging_level':None}))
        self.query = self.enterContext(patch('dashboard.db.execute_query', side_effect=self.query_fixture))
        self.app = create_app({'TESTING':True, 'LOG_LEVEL':'ERROR', 'EXECUTION_COUNT':1,
                               'API_VALUES_ENABLED':True, 'CONNECTION_STRING':{'main':'private-connection-canary'}})
        self.client = self.app.test_client()
        self.rows = {s:[row(s, i) for i in range(1, 252)]+[row(s, 3000, execution_id=43)] for s in SECTIONS}

    def query_fixture(self, resource, parameters, **settings):
        section = resource.split('-')[2]
        identity = SECTIONS[section]
        source = [r for r in self.rows[section] if r['execution_id']==parameters[0]]
        if resource.endswith('fence.sql'):
            return {'upper_id':max((r[identity] for r in source), default=None)}
        _, take, upper, *seek = parameters
        if section == 'parameters':
            # The SQL's four fixed orders: scope or name (case-insensitive here, as a CI catalog collation), each
            # with the ID as tie-break, ascending or descending.
            # A type selection runs its own file with one more parameter, the type mask.
            # The type order runs a third file, with the type mask always there.
            by_type, last_text = resource == 'api-values-parameters-by-type-page.sql', None
            if by_type:
                last_text, last, scopes, types, descending = seek
                by_name = 0
            else:
                last_type, last_text, last, scopes, by_name, descending, *typed = seek
                self.assertEqual(resource, f'api-values-parameters{"-typed" if typed else ""}-page.sql')
                types = typed[0] if typed else None
            scope_bits, type_names = {20: 1, 30: 2, 50: 4}, VALUE_TYPES
            text = 'sql_type' if by_type else 'name' if by_name else None
            key = ((lambda r: (r[text].casefold(), r[identity])) if text
                   else (lambda r: (r['object_type'], r[identity])))
            after = None if last is None else ((last_text.casefold(), last) if text else (last_type, last))
            selected = sorted((r for r in source if r[identity] <= upper
                               and (scopes is None or scope_bits.get(r['object_type'], 0) & scopes)
                               and (types is None or r['sql_type'] in type_names
                                    and 1 << type_names.index(r['sql_type']) & types)
                               and (after is None or (key(r) < after if descending else key(r) > after))),
                              key=key, reverse=bool(descending))[:take]
        else:
            # The SQL's four fixed orders: property ID, or path (case-insensitive here) with the ID as tie-break,
            # ascending or descending. A path page reads the last row's path by its ID and reports a missing row.
            last, _policy, by_path, descending = seek
            key = (lambda r: (r['property_path'].casefold(), r[identity])) if by_path else (lambda r: r[identity])
            anchor = None if last is None else next((r for r in source if r[identity] == last and r[identity] <= upper), None)
            if by_path and last is not None and anchor is None:
                return [{'execution_id':parameters[0], identity:None, 'page_empty':1, 'anchor_missing':1}]
            after = None if last is None else key(anchor) if by_path else last
            selected = sorted((r for r in source if r[identity] <= upper
                               and (after is None or (key(r) < after if descending else key(r) > after))),
                              key=key, reverse=bool(descending))[:take]
        # This deliberately supplies raw forbidden values to test serializer enforcement.
        return deepcopy(selected) or [{'execution_id':parameters[0], identity:None, 'page_empty':1,
                                       **({'anchor_missing':0} if section == 'overrides' else {})}]

    def get(self, values=None, identifier='42', **kwargs):
        return self.client.get('/api/v1/executions/'+quote(identifier, safe='')+'/values', query_string=values or {}, **kwargs)

    def page(self, values=None, identifier='42'):
        response = self.get(values, identifier)
        self.assertEqual(response.status_code, 200, response.json)
        self.contract.validator('ValuesResponse').validate(response.json)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(response.headers['X-Request-ID'], response.json['meta']['request_id'])
        self.assertIsNone(response.json['meta']['from'])
        self.assertIsNone(response.json['meta']['to'])
        return response.json

    def payload(self, page):
        return json.loads(base64.urlsafe_b64decode(page['meta']['next_cursor'].split('.')[0]+'=='))

    def invalid_cursor(self, values, identifier='42'):
        before = self.query.call_count, self.visible.call_count
        response = self.get(values, identifier)
        self.assertEqual(response.status_code, 400)
        self.assertIn(response.json['code'], ('invalid_cursor', 'cursor_expired'))
        self.assertEqual(before, (self.query.call_count, self.visible.call_count))

    def test_defaults_are_independent_of_overview_and_event_capability(self):
        self.app.config.update(AS_OF_DATE='2000-01-01T00:00:00Z', HOUR_SPAN=1)
        page = self.page()
        self.assertEqual((len(page['data']), page['meta']['section'], page['meta']['sort'], page['meta']['direction']),
                         (50, 'parameters', 'object_type', 'asc'))
        self.assertEqual((page['meta']['upper_id'], page['meta']['as_of']), ('251', NOW.isoformat()))
        self.assertEqual(self.query.call_args.args, ('api-values-parameters-page.sql', (42, 51, 251, None, None, None, None, 0, 0)))
        self.assertFalse(self.app.config['API_EVENTS_ENABLED'])
        self.assertFalse(self.app.config['API_OVERRIDE_VALUES_ENABLED'])
        self.visible.assert_called_once_with('42', self.app.config, as_of=NOW)

    def test_each_section_is_globally_ordered_and_bounded_to_200(self):
        for section, identity in SECTIONS.items():
            values = {'section':section, 'limit':'200'}
            first = self.page(values)
            second = self.page({**values, 'cursor':first['meta']['next_cursor']})
            self.assertEqual([r[identity] for r in first['data']+second['data']], [str(i) for i in range(1, 252)])
            self.assertEqual((len(first['data']), len(second['data'])), (200, 51))
            self.assertEqual(second['meta']['as_of'], first['meta']['as_of'])
            self.assertEqual(second['meta']['sort'], 'object_type' if section == 'parameters' else identity)
            self.assertFalse(second['meta']['has_more'])
            self.assertEqual(self.query.call_args.args[1][1], 201)

    def test_parameters_seek_by_scope_then_id_across_interleaved_ids(self):
        for limit in (2, 3):
            with self.subTest(limit=limit):
                self.rows['parameters'] = [row(identifier=i, object_type=code)
                                           for i, code in enumerate((30, 20, 50, 20, 30, 50, -32768, 32767), 1)]
                page = self.page({'limit': str(limit)})
                collected = []
                # These later rows would be eligible by scope/ID seek without the ID fence.
                self.rows['parameters'] += [row(identifier=9, object_type=20), row(identifier=10, object_type=32767)]
                while True:
                    collected.extend(page['data'])
                    self.assertEqual((page['meta']['sort'], page['meta']['upper_id']), ('object_type', '8'))
                    if not page['meta']['has_more']:
                        break
                    last = page['data'][-1]
                    payload = self.payload(page)
                    self.assertEqual(payload['sort_key'], [last['object_type']['code'], last['execution_parameter_id']])
                    self.assertEqual(payload['sort_nulls'], [False, False])
                    page = self.page({'limit': str(limit), 'cursor': page['meta']['next_cursor']})
                self.assertEqual([r['execution_parameter_id'] for r in collected], ['7', '2', '4', '1', '5', '3', '6', '8'])
                self.assertEqual([r['object_type']['code'] for r in collected], [-32768, 20, 20, 30, 30, 50, 50, 32767])

    def test_parameters_sort_by_name_or_scope_in_either_direction_and_continue_in_that_order(self):
        names = ['beta', 'Alpha', 'gamma', 'alpha', 'Delta']
        self.rows['parameters'] = [row(identifier=i, name=name, object_type=(20, 30, 50, 30, 20)[i - 1])
                                   for i, name in enumerate(names, 1)]
        cases = {('name', 'asc'): ['2', '4', '1', '5', '3'], ('name', 'desc'): ['3', '5', '1', '4', '2'],
                 ('object_type', 'asc'): ['1', '5', '2', '4', '3'], ('object_type', 'desc'): ['3', '4', '2', '5', '1']}
        for (sort, direction), expected in cases.items():
            with self.subTest(sort=sort, direction=direction):
                values, seen = {'sort': sort, 'direction': direction, 'limit': '2'}, []
                page = self.page(values)
                self.assertEqual((page['meta']['sort'], page['meta']['direction']), (sort, direction))
                while True:
                    seen += [item['execution_parameter_id'] for item in page['data']]
                    if not page['meta']['has_more']:
                        break
                    key = self.payload(page)['sort_key']
                    last = next(item for item in page['data'] if item['execution_parameter_id'] == key[1])
                    self.assertEqual(key[0], last['name'] if sort == 'name' else last['object_type']['code'])
                    page = self.page({**values, 'cursor': page['meta']['next_cursor']})
                    by_name, descending = self.query.call_args.args[1][7:9]
                    self.assertEqual((by_name, descending), (int(sort == 'name'), int(direction == 'desc')))
                self.assertEqual(seen, expected)
        # A cursor belongs to its order: another sort or direction refuses it before any catalog work.
        first = self.page({'sort': 'name', 'limit': '1'})
        for changes in ({'sort': 'object_type'}, {'sort': 'name', 'direction': 'desc'}, {}):
            self.invalid_cursor({'limit': '1', **changes, 'cursor': first['meta']['next_cursor']})
        scope_desc = self.page({'direction': 'desc', 'limit': '1'})
        for changes in ({}, {'sort': 'object_type'}, {'direction': 'asc'}, {'sort': 'name', 'direction': 'desc'}):
            self.invalid_cursor({'limit': '1', **changes, 'cursor': scope_desc['meta']['next_cursor']})
        payload = self.payload(first)
        for key in ([None, '2'], [1, '2'], ['', '2'], ['a\0b', '2'], ['x' * 129, '2'], ['😀' * 65, '2'], [['a'], '2']):
            self.invalid_cursor({'sort': 'name', 'limit': '1',
                                 'cursor': cursors.seal({**payload, 'sort_key': key, 'last_id': key[1]})})
        self.page({'sort': 'name', 'limit': '1', 'cursor': cursors.seal({**payload, 'sort_key': ['😀' * 64, '2']})})

    def test_parameters_sort_by_data_type_with_or_without_filters_and_continue_in_that_order(self):
        specs = (('String', 30), ('Int32', 20), ('string', 50), ('Boolean', 30), ('Int32', 50), ('Odd type', 30))
        self.rows['parameters'] = [row(identifier=i, sql_type=name, object_type=code) for i, (name, code) in enumerate(specs, 1)]
        whole = ['4', '2', '5', '6', '1', '3']
        for direction, step in (('asc', 1), ('desc', -1)):
            for selected, masks, expected in (({}, (None, None), whole), ({'scope':'system'}, (4, None), ['5', '3']),
                                              ({'sql_type':'Int32,String'}, (None, 64 | 1024), ['2', '5', '1']),
                                              ({'scope':'project,package', 'sql_type':'Int32'}, (3, 64), ['2'])):
                with self.subTest(direction=direction, selected=selected):
                    values, seen, last = {'sort':'sql_type', 'direction':direction, 'limit':'1', **selected}, [], (None, None)
                    page = self.page(values)
                    self.assertEqual((page['meta']['sort'], page['meta']['direction']), ('sql_type', direction))
                    while True:
                        self.assertEqual(self.query.call_args.args, ('api-values-parameters-by-type-page.sql',
                                         (42, 2, 6, *last, *masks, int(direction == 'desc'))))
                        item = page['data'][0]
                        seen.append(item['execution_parameter_id'])
                        if not page['meta']['has_more']:
                            break
                        self.assertEqual(self.payload(page)['sort_key'], [item['sql_type'], seen[-1]])
                        last = (item['sql_type'], int(seen[-1]))
                        page = self.page({**values, 'cursor':page['meta']['next_cursor']})
                    self.assertEqual(seen, expected[::step])
        first = self.page({'sort':'sql_type', 'limit':'1'})
        for changes in ({}, {'sort':'name'}, {'sort':'sql_type', 'direction':'desc'}, {'sort':'sql_type', 'sql_type':'Int32'}):
            self.invalid_cursor({'limit':'1', **changes, 'cursor':first['meta']['next_cursor']})
        payload = self.payload(first)
        for key in ([None, '4'], [30, '4'], ['x' * 129, '4'], ['\U0001f600' * 65, '4'], ['\ud800', '4'], [['Boolean'], '4']):
            self.invalid_cursor({'sort':'sql_type', 'limit':'1', 'cursor':cursors.seal({**payload, 'sort_key':key})})
        chosen = {'sort':'sql_type', 'limit':'1', 'sql_type':'Int32,String'}
        payload = self.payload(self.page(chosen))
        self.invalid_cursor({**chosen, 'cursor':cursors.seal({**payload, 'sort_key':['Boolean', payload['last_id']]})})
        self.assertEqual(self.get({'section':'overrides', 'sort':'sql_type'}).status_code, 400)

    def test_overrides_sort_by_id_or_path_in_either_direction_and_continue_in_that_order(self):
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = True
        paths = [r'\P.Variables[b]', r'\P.Variables[A]', r'\P.Variables[a]', r'\p.variables[a]', r'\P.Connections[x]']
        self.rows['overrides'] = [row('overrides', i, property_path=path) for i, path in enumerate(paths, 1)]
        cases = {('property_path', 'asc'): ['5', '2', '3', '4', '1'], ('property_path', 'desc'): ['1', '4', '3', '2', '5'],
                 ('property_id', 'asc'): ['1', '2', '3', '4', '5'], ('property_id', 'desc'): ['5', '4', '3', '2', '1']}
        for (sort, direction), expected in cases.items():
            for limit in ('1', '2'):
                with self.subTest(sort=sort, direction=direction, limit=limit):
                    values, seen = {'section': 'overrides', 'sort': sort, 'direction': direction, 'limit': limit}, []
                    page = self.page(values)
                    self.assertEqual((page['meta']['sort'], page['meta']['direction']), (sort, direction))
                    while True:
                        seen += [item['property_id'] for item in page['data']]
                        self.assertEqual(self.query.call_args.args[1][-2:],
                                         (int(sort == 'property_path'), int(direction == 'desc')))
                        if not page['meta']['has_more']:
                            break
                        # The cursor keeps only the last ID; the SQL reads that row's path.
                        payload = self.payload(page)
                        self.assertEqual((payload['sort_key'], payload['sort_nulls']), ([page['data'][-1]['property_id']], [False]))
                        self.assertNotIn('Variables', json.dumps(payload))
                        page = self.page({**values, 'cursor': page['meta']['next_cursor']})
                        self.assertEqual(self.query.call_args.args[1][3], int(seen[-1]))
                    self.assertEqual(seen, expected)
        # A cursor belongs to its order: another sort or direction refuses it before any catalog work.
        base = {'section': 'overrides', 'limit': '1'}
        path_asc = self.page({**base, 'sort': 'property_path'})
        for changes in ({}, {'sort': 'property_id'}, {'sort': 'property_path', 'direction': 'desc'}):
            self.invalid_cursor({**base, **changes, 'cursor': path_asc['meta']['next_cursor']})
        id_desc = self.page({**base, 'direction': 'desc'})
        for changes in ({}, {'direction': 'asc'}, {'sort': 'property_path', 'direction': 'desc'}):
            self.invalid_cursor({**base, **changes, 'cursor': id_desc['meta']['next_cursor']})
        payload = self.payload(path_asc)
        for key in (['\\P.Variables[A]', '2'], ['2', '2'], [2], ['3'], []):
            self.invalid_cursor({**base, 'sort': 'property_path',
                                 'cursor': cursors.seal({**payload, 'sort_key': key, 'sort_nulls': [False] * len(key)})})

    def test_cursors_issued_before_override_sorts_still_continue_the_default_order(self):
        # Before path and direction sorts, the selection bound no order; such cursors stay valid for ID ascending.
        self.rows['overrides'] = [row('overrides', i) for i in (1, 2, 3)]
        # Built as the pre-S2 code sealed it, not from a page of this version.
        token = cursors.seal({'v': 2, 'resource': 'v1/values', 'as_of': NOW.isoformat(), 'upper_id': '3', 'last_id': '1',
                              'selection': cursors.digest({'execution_id': '42', 'section': 'overrides', 'limit': 1}),
                              'scope': cursors.scope_digest(self.app.config), 'sort_key': ['1'], 'sort_nulls': [False]})
        for explicit in ({}, {'sort': 'property_id', 'direction': 'asc'}):
            page = self.page({'section': 'overrides', 'limit': '1', **explicit, 'cursor': token})
            self.assertEqual(page['data'][0]['property_id'], '2')
        for changes in ({'direction': 'desc'}, {'sort': 'property_path'}):
            self.invalid_cursor({'section': 'overrides', 'limit': '1', **changes, 'cursor': token})

    def test_a_path_page_whose_last_row_vanished_reports_an_expired_cursor(self):
        values = {'section': 'overrides', 'sort': 'property_path', 'limit': '1'}
        first = self.page(values)
        self.rows['overrides'] = [r for r in self.rows['overrides'] if r['property_id'] != 1]
        response = self.get({**values, 'cursor': first['meta']['next_cursor']})
        self.assertEqual((response.status_code, response.json['code']), (400, 'cursor_expired'))
        self.assertEqual(self.query.call_args.args[0], 'api-values-overrides-page.sql')
        # The ID order needs no anchor row: it continues after the vanished ID.
        id_first = self.page({'section': 'overrides', 'limit': '1'})
        self.rows['overrides'] = [r for r in self.rows['overrides'] if r['property_id'] != 2]
        self.assertEqual(self.page({'section': 'overrides', 'limit': '1', 'cursor': id_first['meta']['next_cursor']})
                         ['data'][0]['property_id'], '3')

    def test_an_anchor_report_the_request_cannot_cause_fails_safely(self):
        sentinel = {'execution_id': 42, 'property_id': None, 'page_empty': 1, 'anchor_missing': 1}
        fence = {'upper_id': 5}
        first = self.page({'section': 'overrides', 'sort': 'property_path', 'limit': '1'})
        by_id = self.page({'section': 'overrides', 'limit': '1'})
        # Only a path continuation reads an anchor: a first page or an ID page cannot report one missing.
        cases = (({'sort': 'property_path'}, [sentinel]), ({'cursor': by_id['meta']['next_cursor']}, [sentinel]),
                 ({'sort': 'property_path', 'cursor': first['meta']['next_cursor']},
                  [row('overrides', 2, anchor_missing=1), row('overrides', 3, anchor_missing=1)]),
                 ({'sort': 'property_path', 'cursor': first['meta']['next_cursor']},
                  [row('overrides', 2, anchor_missing=0), row('overrides', 3, anchor_missing=1)]),
                 ({}, [sentinel]))
        for values, rows in cases:
            with self.subTest(values=values, rows=len(rows)):
                self.query.side_effect = lambda resource, *a, rows=rows, **kw: fence if resource.endswith('fence.sql') else deepcopy(rows)
                with self.assertLogs(self.app.logger, level='ERROR'):
                    self.assertEqual(self.get({'section': 'overrides', 'limit': '1', **values}).status_code, 500)

    def test_cursors_issued_before_parameter_sorts_still_continue_the_default_order(self):
        # Before name and direction sorts, the selection bound only the scope order; such cursors stay valid for it.
        for scope, code in ((None, None), ('package', 30)):
            with self.subTest(scope=scope):
                self.rows['parameters'] = [row(identifier=i, object_type=30) for i in (1, 2, 3)]
                selection = {'execution_id': '42', 'section': 'parameters', 'limit': 1,
                             'order': ['object_type', 'execution_parameter_id'], **({'scope': scope} if scope else {})}
                payload = {**self.payload(self.page({'limit': '1', **({'scope': scope} if scope else {})})),
                           'selection': cursors.digest(selection)}
                token = cursors.seal(payload)
                for explicit in ({}, {'sort': 'object_type', 'direction': 'asc'}):
                    page = self.page({'limit': '1', **explicit, **({'scope': scope} if scope else {}), 'cursor': token})
                    self.assertEqual(page['data'][0]['execution_parameter_id'], '2')
                self.invalid_cursor({'limit': '1', 'direction': 'desc', **({'scope': scope} if scope else {}),
                                     'cursor': token})

    def test_parameter_cursor_accepts_smallint_extremes_and_zero(self):
        for code in (-32768, -1, 0, 32767):
            with self.subTest(code=code):
                self.rows['parameters'] = [row(identifier=i, object_type=code) for i in (1, 2)]
                first = self.page({'limit': '1'})
                self.assertEqual(self.payload(first)['sort_key'], [code, '1'])
                second = self.page({'limit': '1', 'cursor': first['meta']['next_cursor']})
                self.assertEqual(second['data'][0]['execution_parameter_id'], '2')
                self.assertEqual(self.query.call_args.args[1], (42, 2, 2, code, None, 1, None, 0, 0))

    def test_parameter_scope_filters_keys_and_keeps_the_section_wide_fence(self):
        self.rows['parameters'] = [row(identifier=i, object_type=code)
                                   for i, code in enumerate((30, 20, 50, 20, 30, 50, 32767), 1)]
        self.assertEqual([r['object_type']['name'] for r in self.page()['data']],
                         ['project', 'project', 'package', 'package', 'system', 'system', 'unknown'])
        for scope, code, mask, expected in (('project', 20, 1, ['2', '4']), ('package', 30, 2, ['1', '5']),
                                            ('system', 50, 4, ['3', '6'])):
            with self.subTest(scope=scope):
                values = {'limit': '1', 'scope': scope}
                first = self.page(values)
                self.assertEqual(self.query.call_args.args[1], (42, 2, 7, None, None, None, mask, 0, 0))
                self.rows['parameters'].append(row(identifier=8, object_type=code))
                second = self.page({**values, 'cursor': first['meta']['next_cursor']})
                self.rows['parameters'].pop()
                self.assertEqual(self.query.call_args.args[1], (42, 2, 7, code, None, int(expected[0]), mask, 0, 0))
                self.assertEqual([r['execution_parameter_id'] for r in first['data'] + second['data']], expected)
                self.assertEqual(second['meta']['upper_id'], '7')
                self.assertFalse(second['meta']['has_more'])

    def test_empty_filtered_page_uses_the_existing_visible_empty_shape(self):
        self.rows['parameters'] = [row(object_type=32767)]
        page = self.page({'scope': 'system'})
        self.assertEqual((page['data'], page['meta']['upper_id'], page['meta']['next_cursor']), ([], '1', None))
        self.assertFalse(page['meta']['has_more'])

    def test_parameter_cursor_cannot_move_between_scopes_or_all(self):
        scopes = ({}, {'scope': 'project'}, {'scope': 'package'}, {'scope': 'system'})
        self.rows['parameters'] = [row(identifier=i, object_type=code)
                                   for i, code in enumerate((20, 30, 50) * 2, 1)]
        for selected in scopes:
            first = self.page({'limit': '1', **selected})
            for target in scopes:
                if target != selected:
                    self.invalid_cursor({'limit': '1', **target, 'cursor': first['meta']['next_cursor']})
            if selected:
                state = {**self.payload(first), 'sort_key': [0, first['data'][0]['execution_parameter_id']]}
                self.invalid_cursor({'limit': '1', **selected, 'cursor': cursors.seal(state)})

    def test_several_scopes_and_types_filter_keys_in_both_orders(self):
        # Unknown scopes and types are left out of any selection, and the masks keep the scopes between the chosen ones out.
        spec = ((20, 'String'), (30, 'Int32'), (50, 'Boolean'), (20, 'Int32'), (30, 'String'), (50, 'String'),
                (32767, 'String'), (20, 'Object'), (50, 'Int32'))
        self.rows['parameters'] = [row(identifier=i, object_type=code, sql_type=kind, name=f'p{10 - i}')
                                   for i, (code, kind) in enumerate(spec, 1)]
        cases = (({'scope': 'project,system'}, 5, None, ['1', '4', '8', '3', '6', '9']),
                 ({'scope': 'system,project'}, 5, None, ['1', '4', '8', '3', '6', '9']),
                 ({'sql_type': 'String,Int32'}, None, 64 | 1024, ['1', '4', '2', '5', '6', '9', '7']),
                 ({'scope': 'package,system', 'sql_type': 'String'}, 6, 1024, ['5', '6']),
                 ({'sql_type': 'Boolean'}, None, 1, ['3']))
        for selected, scopes, types, expected in cases:
            for sort, direction in (('object_type', 'asc'), ('object_type', 'desc'), ('name', 'asc')):
                with self.subTest(selected=selected, sort=sort, direction=direction):
                    values = {'limit': '1', 'sort': sort, 'direction': direction, **selected}
                    page, seen = self.page(values), []
                    while True:
                        self.assertEqual(self.query.call_args.args[1][6], scopes)
                        self.assertEqual(self.query.call_args.args[1][9:], () if types is None else (types,))
                        seen += [item['execution_parameter_id'] for item in page['data']]
                        if not page['meta']['has_more']:
                            break
                        page = self.page({**values, 'cursor': page['meta']['next_cursor']})
                    order = {('object_type', 'asc'): expected,
                             ('object_type', 'desc'): sorted(expected, key=lambda i: (spec[int(i) - 1][0], int(i)), reverse=True),
                             ('name', 'asc'): sorted(expected, key=int, reverse=True)}[sort, direction]
                    self.assertEqual(seen, order)

    def test_scope_and_type_selections_bind_canonically_into_cursors(self):
        self.rows['parameters'] = [row(identifier=i, object_type=code, sql_type=kind)
                                   for i, (code, kind) in enumerate(((20, 'String'), (50, 'Int32')) * 3, 1)]
        first = self.page({'limit': '1', 'scope': 'system,project', 'sql_type': 'String,Int32'})
        # Another spelling of the same sets continues; another set, or none, refuses the cursor before any SQL.
        token = first['meta']['next_cursor']
        self.page({'limit': '1', 'scope': 'project,system', 'sql_type': 'Int32,String', 'cursor': token})
        for values in ({'scope': 'project,system'}, {'sql_type': 'Int32,String'}, {},
                       {'scope': 'project', 'sql_type': 'Int32,String'}, {'scope': 'project,system', 'sql_type': 'String'},
                       {'scope': 'project,package,system', 'sql_type': 'Int32,String'}):
            with self.subTest(values=values):
                self.invalid_cursor({'limit': '1', **values, 'cursor': token})
        # A cursor whose last scope is outside the selection is refused.
        state = {**self.payload(first), 'sort_key': [30, first['data'][0]['execution_parameter_id']]}
        self.invalid_cursor({'limit': '1', 'scope': 'project,system', 'sql_type': 'String,Int32', 'cursor': cursors.seal(state)})

    def test_rows_outside_the_selected_scopes_or_types_fail_safely(self):
        self.query.side_effect = lambda resource, *a, **kw: ({'upper_id': 2} if resource.endswith('fence.sql')
                                                             else self.rows['parameters'])
        for values, change in (({'scope': 'project,system'}, {'object_type': 30}),
                               ({'scope': 'project,system'}, {'object_type': 32767}),
                               ({'sql_type': 'Int32'}, {'sql_type': 'String'}),
                               ({'sql_type': 'String'}, {'sql_type': 'string'})):
            with self.subTest(values=values, change=change):
                self.rows['parameters'] = [row(**change)]
                with self.assertLogs(self.app.logger, level='ERROR'):
                    self.assertEqual(self.get(values).status_code, 500)
            # The look-ahead row is checked too, though it is never shown: a page of one with a bad second row.
            with self.subTest(values=values, change=change, lookahead=True):
                good = {'object_type': 20} if 'scope' in values else {'sql_type': values['sql_type']}
                self.rows['parameters'] = [row(identifier=1, **good), row(identifier=2, **change)]
                with self.assertLogs(self.app.logger, level='ERROR'):
                    self.assertEqual(self.get({**values, 'limit': '1'}).status_code, 500)

    def test_cursors_bound_before_scope_and_type_sets_continue_in_every_order(self):
        # The selection earlier versions bound, written out: a direction except for the default order, and a single
        # scope's token. A cursor sealed with it must continue, so a page open across the upgrade keeps paging.
        self.rows['parameters'] = [row(identifier=i, object_type=code, name=f'p{i}')
                                   for i, code in enumerate((20, 30, 50) * 2, 1)]
        for sort, direction in (('object_type', 'asc'), ('object_type', 'desc'), ('name', 'asc'), ('name', 'desc')):
            for scope in (None, 'project', 'package', 'system'):
                with self.subTest(sort=sort, direction=direction, scope=scope):
                    values = {'limit': '1', 'sort': sort, 'direction': direction, **({'scope': scope} if scope else {})}
                    first = self.page(values)
                    earlier = {'execution_id': '42', 'section': 'parameters', 'limit': 1,
                               'order': [sort, 'execution_parameter_id']}
                    if (sort, direction) != ('object_type', 'asc'):
                        earlier['direction'] = direction
                    if scope:
                        earlier['scope'] = scope
                    state = self.payload(first)
                    self.assertEqual(state['selection'], cursors.digest(earlier))
                    second = self.page({**values, 'cursor': cursors.seal({**state, 'selection': cursors.digest(earlier)})})
                    self.assertNotEqual(second['data'][0]['execution_parameter_id'], first['data'][0]['execution_parameter_id'])

    def test_invalid_parameter_types_have_the_safe_input_error_without_sql(self):
        for value in ('', 'string', 'STRING', 'Int32,Int32', 'Int32,', ',Int32', 'Int32, String', ' Int32', 'Object',
                      'all', 'String,unknown'):
            with self.subTest(value=value):
                response = self.get({'sql_type': value})
                self.assertEqual((response.status_code, response.json['code']), (400, 'invalid_input'))
                self.contract.validator('Problem').validate(response.json)
        for values in ({'section': 'overrides', 'sql_type': 'String'}, [('sql_type', 'String'), ('sql_type', 'Int32')],
                       {'scope': 'project,project'}, {'scope': 'project,'}, {'scope': 'project, system'}):
            with self.subTest(values=values):
                response = self.get(values)
                self.assertEqual((response.status_code, response.json['code']), (400, 'invalid_input'))
        self.visible.assert_not_called()
        self.query.assert_not_called()

    def test_invalid_parameter_scopes_have_the_safe_input_error_without_sql(self):
        for values in ({'scope': scope} for scope in ('', 'all', 'system ', 'Project', '20', 'unknown')):
            with self.subTest(values=values):
                response = self.get(values)
                self.assertEqual((response.status_code, response.json['code']), (400, 'invalid_input'))
                self.contract.validator('Problem').validate(response.json)
        for values in ({'section': 'overrides', 'scope': 'project'}, {'scope': 'unknown', 'cursor': 'invalid'},
                       [('scope', 'project'), ('scope', 'system')]):
            response = self.get(values)
            self.assertEqual((response.status_code, response.json['code']), (400, 'invalid_input'))
        self.visible.assert_not_called()
        self.query.assert_not_called()

    def test_old_parameter_cursor_shape_and_old_order_binding_are_rejected(self):
        payload = self.payload(self.page({'limit': '1'}))
        selection = {'execution_id': '42', 'section': 'parameters', 'limit': 1}
        self.assertEqual(payload['selection'], cursors.digest({**selection, 'order': ['object_type', 'execution_parameter_id']}))
        old_key = {**payload, 'sort_key': ['1'], 'sort_nulls': [False]}
        self.invalid_cursor({'limit': '1', 'cursor': cursors.seal(old_key)})
        old_selection = cursors.digest(selection)
        for state in (payload, old_key):
            self.invalid_cursor({'limit': '1', 'cursor': cursors.seal({**state, 'selection': old_selection})})

    def test_sensitive_and_policy_redaction_ignore_faulty_plaintext_or_objects(self):
        for section in SECTIONS:
            for permitted in (False, True):
                self.app.config['API_OVERRIDE_VALUES_ENABLED'] = permitted
                for sensitive in (False, True):
                    reason = 'sensitive' if sensitive else 'policy' if section=='overrides' and not permitted else None
                    if reason is None:
                        continue
                    for forbidden in ('private-secret-canary', object(), '\ud800', 123, None):
                        self.rows[section] = [row(section, sensitive=sensitive, value=forbidden)]
                        item = self.page({'section':section})['data'][0]
                        self.assertEqual((item['value'], item['redacted'], item['redaction_reason'], item['truncated']),
                                         (None, True, reason, False))

    def test_unredacted_null_empty_and_safe_display_strings_are_distinct(self):
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = True
        for section in SECTIONS:
            for value in (None, '', '0', '1', '-2147483648', '12345678901234567890.1234567890',
                          '2026-10-16T12:34:56.1234567+05:45', '0x00FF', '<script>東京😀</script>'):
                self.rows[section] = [row(section, value=value)]
                item = self.page({'section':section})['data'][0]
                self.assertEqual((item['value'], item['redacted'], item['redaction_reason'], item['truncated']),
                                 (value, False, None, False))

    def test_parameter_metadata_and_unknown_object_codes_remain_typed(self):
        for code, name in ((20, 'project'), (30, 'package'), (50, 'system'), (-32768, 'unknown'), (32767, 'unknown')):
            self.rows['parameters'] = [row(object_type=code, name='😀'*64, sql_type='CustomType', required=1,
                                           value_set=0, runtime_override=True)]
            item = self.page()['data'][0]
            self.assertEqual(item['object_type'], {'code':code, 'name':name})
            self.assertEqual((item['required'], item['value_set'], item['runtime_override']), (True, False, True))
            self.assertEqual(item['sql_type'], 'CustomType')

    def test_bigint_ids_and_long_property_paths_never_enter_cursors(self):
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = True
        self.rows['overrides'] = [row('overrides', i, execution_id=9007199254740993, property_path='😀'*2000)
                                  for i in (9007199254740993, 9223372036854775807)]
        # Every order, the path orders included, continues from the ID alone: the 4,000-unit path stays out of the cursor.
        for sort, direction, ids in (('property_id', 'asc', ('9007199254740993', '9223372036854775807')),
                                     ('property_id', 'desc', ('9223372036854775807', '9007199254740993')),
                                     ('property_path', 'asc', ('9007199254740993', '9223372036854775807')),
                                     ('property_path', 'desc', ('9223372036854775807', '9007199254740993'))):
            with self.subTest(sort=sort, direction=direction):
                values = {'section':'overrides', 'limit':'1', 'sort':sort, 'direction':direction}
                first = self.page(values, identifier='9007199254740993')
                self.assertEqual(first['data'][0]['property_path'], '😀'*2000)
                self.assertEqual(first['meta']['upper_id'], '9223372036854775807')
                payload = self.payload(first)
                self.assertEqual(payload['sort_key'], [ids[0]])
                self.assertNotIn('😀', json.dumps(payload, ensure_ascii=False))
                self.assertLess(len(first['meta']['next_cursor']), 1024)
                last = self.page({**values, 'cursor':first['meta']['next_cursor']}, identifier='9007199254740993')
                self.assertEqual(last['data'][0]['property_id'], ids[1])
                self.assertEqual(self.query.call_args.args[1][3], int(ids[0]))

    def test_unicode_value_truncation_preserves_complete_characters(self):
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = True
        for value, expected, truncated in (('😀'*16384, '😀'*16384, False),
                                            ('a'+'😀'*20000, 'a'+'😀'*16383, True), ('x'*32770, 'x'*16384, True)):
            self.rows['overrides'] = [row('overrides', value=value)]
            item = self.page({'section':'overrides'})['data'][0]
            self.assertEqual((item['value'], item['truncated']), (expected, truncated))

    def test_empty_sections_stop_after_fence_without_invented_logging_evidence(self):
        for section in SECTIONS:
            self.rows[section] = []
            self.query.reset_mock()
            page = self.page({'section':section})
            self.assertEqual((page['data'], page['meta']['upper_id'], page['meta']['next_cursor']), ([], None, None))
            self.assertFalse(page['meta']['has_more'])
            self.assertNotIn('availability', page['meta'])
            self.query.assert_called_once()

    def test_visibility_and_query_revocation_share_safe_404(self):
        self.visible.side_effect = NotFound()
        first = self.get()
        self.assertEqual(first.status_code, 404)
        self.query.assert_not_called()
        self.visible.side_effect = None
        self.query.side_effect = lambda *a, **kw:{}
        second = self.get()
        self.assertEqual(second.status_code, 404)
        self.assertEqual({k:v for k,v in first.json.items() if k!='request_id'},
                         {k:v for k,v in second.json.items() if k!='request_id'})
        self.query.side_effect = lambda resource, *a, **kw:({'upper_id':1} if resource.endswith('fence.sql') else [])
        self.assertEqual(self.get().status_code, 404)

    def test_cursor_survives_retention_and_excludes_later_insertions(self):
        for section, identity in SECTIONS.items():
            values = {'section':section, 'limit':'2'}
            first = self.page(values)
            self.rows[section] = [r for r in self.rows[section] if r[identity]!=2]+[row(section, 900)]
            second = self.page({**values, 'cursor':first['meta']['next_cursor']})
            self.assertEqual([r[identity] for r in second['data']], ['3', '4'])
            self.assertEqual(second['meta']['upper_id'], '251')
            self.rows[section] = []
            empty = self.page({**values, 'cursor':second['meta']['next_cursor']})
            self.assertEqual(empty['data'], [])
            self.assertFalse(empty['meta']['has_more'])

    def test_cursor_binds_section_target_limit_sql_scope_and_policy(self):
        token = self.page({'limit':'1'})['meta']['next_cursor']
        self.invalid_cursor({'limit':'2', 'cursor':token})
        self.invalid_cursor({'limit':'1', 'section':'overrides', 'cursor':token})
        self.invalid_cursor({'limit':'1', 'cursor':token}, identifier='43')
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = True
        self.invalid_cursor({'limit':'1', 'cursor':token})
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = False
        self.app.config['CONNECTION_STRING']['main'] = 'another-private-scope'
        self.invalid_cursor({'limit':'1', 'cursor':token})

    def test_cursor_tampering_expiry_restart_and_wrong_resource_do_no_sql(self):
        first = self.page({'limit':'1'})
        token = first['meta']['next_cursor']
        self.invalid_cursor({'limit':'1', 'cursor':token[:-1]+('A' if token[-1]!='A' else 'B')})
        self.invalid_cursor({'limit':'1', 'cursor':cursors.seal({**self.payload(first), 'resource':'v1/events'})})
        with patch('dashboard.cursors._KEY', b'another-server-key'):
            self.invalid_cursor({'limit':'1', 'cursor':token})
        self.clock.return_value = Timestamp(NOW.utc_ticks+1800*TICKS_PER_SECOND)
        self.invalid_cursor({'limit':'1', 'cursor':token})

    def test_authenticated_malformed_ids_and_keys_fail_before_visibility(self):
        payload = self.payload(self.page({'limit':'1'}))
        for changes in ({'upper_id':'0'}, {'last_id':'9223372036854775807'}, {'sort_key':[]},
                        {'sort_key':[1]}, {'sort_key':['2']}, {'sort_nulls':[0]}, {'sort_nulls':[True]},
                        {'sort_nulls':[]}, {'sort_key':'1'}, {'sort_key':[30, 1]}, {'sort_key':[30, '2']},
                        {'sort_key':[30, '01']}, {'sort_key':[30, '9223372036854775808']},
                        {'sort_key':[True, '1']}, {'sort_key':[30.0, '1']}, {'sort_key':['30', '1']},
                        {'sort_key':[None, '1']}, {'sort_key':[-32769, '1']}, {'sort_key':[32768, '1']},
                        {'sort_nulls':[False, 0]}, {'sort_nulls':[0, False]}, {'sort_nulls':[False, True]},
                        {'sort_nulls':[True, False]}, {'sort_nulls':[False, False, False]}):
            self.invalid_cursor({'limit':'1', 'cursor':cursors.seal({**payload, **changes})})

    def test_invalid_inputs_methods_and_bodies_do_no_catalog_work(self):
        for identifier in ('0', '01', '-1', '+1', '1.0', '1e3', ' 1', '١', '9223372036854775808', "1' OR 1=1"):
            self.assertEqual(self.get(identifier=identifier).status_code, 400)
        for values in ({'limit':'201'}, {'limit':'0'}, {'limit':'-1'}, {'limit':'1.5'}, {'section':'all'},
                       {'section':'Parameters'}, {'sort':'property_id'}, {'sort':'Name'}, {'sort':'parameter_name'},
                       {'direction':'up'}, {'direction':'DESC'}, {'section':'overrides', 'sort':'name'},
                       {'section':'overrides', 'sort':'object_type'}, {'section':'overrides', 'sort':'Property_Path'},
                       {'sort':'property_path'}, {'section':'overrides', 'direction':'up'}, {'q':'private'},
                       {'from':'bad'}):
            self.assertEqual(self.get(values).status_code, 400)
        self.assertEqual(self.get(data='private-canary').status_code, 400)
        path = '/api/v1/executions/42/values'
        self.assertEqual(self.client.post(path).status_code, 405)
        self.assertEqual(self.client.open(path, method='OPTIONS').status_code, 200)
        self.visible.assert_not_called()
        self.query.assert_not_called()
        response = self.client.head(path)
        self.assertEqual((response.status_code, response.data), (200, b''))

    def test_denied_values_capability_precedes_every_sql_and_section(self):
        self.app.config['API_VALUES_ENABLED'] = False
        for identifier in ('42', '43', '01'):
            for method in ('GET', 'HEAD', 'OPTIONS'):
                for section in ('parameters', 'overrides', 'bad'):
                    response = self.client.open('/api/v1/executions/'+identifier+'/values?section='+section, method=method)
                    self.assertEqual(response.status_code, 403)
                    self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.visible.assert_not_called()
        self.query.assert_not_called()

    def test_malformed_catalog_metadata_and_values_fail_safely(self):
        self.app.config['API_OVERRIDE_VALUES_ENABLED'] = True
        for section in SECTIONS:
            changes = [{'sensitive':None}, {'sensitive':2}, {'value':123}, {'value':'\ud800'}, {'value':'x'*32771}]
            changes += ([{'name':None}, {'name':''}, {'name':'😀'*65}, {'sql_type':None}, {'sql_type':'x'*129},
                         {'object_type':True}, {'object_type':32768}, {'required':None}, {'value_set':'0'}, {'runtime_override':2}]
                        if section=='parameters' else [{'property_path':None}, {'property_path':''}, {'property_path':'😀'*2001}])
            for change in changes:
                self.rows[section] = [row(section, **change)]
                with self.assertLogs(self.app.logger, level='ERROR'):
                    self.assertEqual(self.get({'section':section}).status_code, 500)

    def test_malformed_page_markers_duplicates_and_scope_fail_safely(self):
        self.query.side_effect = lambda resource, *a, **kw:({'upper_id':1} if resource.endswith('fence.sql') else self.rows['parameters'])
        for change in ({'execution_parameter_id':True}, {'execution_parameter_id':2}, {'execution_id':43}, {'page_empty':2}):
            self.rows['parameters'] = [row(**change)]
            with self.assertLogs(self.app.logger, level='ERROR'):
                self.assertEqual(self.get().status_code, 500)
        self.rows['parameters'] = [row(), row()]
        with self.assertLogs(self.app.logger, level='ERROR'):
            self.assertEqual(self.get().status_code, 500)

    def test_authorized_text_and_forbidden_canaries_never_enter_logs_or_tokens(self):
        for section in SECTIONS:
            self.rows[section] = [row(section, 1, value='<script>private-value-canary</script>'),
                                  row(section, 2, sensitive=True, value='private-sensitive-canary')]
            with self.assertLogs(self.app.logger, level='INFO') as logged:
                page = self.page({'section':section, 'limit':'1'})
            self.assertNotIn('private-', '\n'.join(logged.output))
            self.assertNotIn('private-', json.dumps(self.payload(page)))
            self.assertNotIn('private-sensitive-canary', str(page))
            if section=='parameters':
                self.assertEqual(page['data'][0]['value'], '<script>private-value-canary</script>')
            else:
                self.assertNotIn('private-value-canary', str(page))
                self.assertEqual(self.query.call_args.args[1][4], 0)

    def test_native_boundary_binds_section_policy_and_closes_owned_connections(self):
        execute_query = real_execute_query
        from dashboard.inspection import visible_execution
        self.visible.side_effect = visible_execution
        self.query.side_effect = execute_query
        for section, scope, sql_type in (('parameters', None, None), ('parameters', 'package', None),
                                         ('parameters', 'package', 'String'), ('overrides', None, None)):
            records = [execution(42, logging_rows=1), {'upper_id':1}, row(section)]
            connections, cursors_used = [], []
            for record in records:
                cursor = Mock()
                cursor.description = [(key,) for key in record]
                cursor.fetchone.return_value = tuple(record.values())
                cursor.fetchall.return_value = [tuple(record.values())]
                connections.append(ConnectionFixture(cursor, []))
                cursors_used.append(cursor)
            self.connect.side_effect = connections
            self.page({'section': section, **({'scope': scope} if scope else {}),
                       **({'sql_type': sql_type} if sql_type else {})})
            for connection, cursor in zip(connections, cursors_used):
                sql, parameters = cursor.execute.call_args.args
                self.assertEqual(sql.count('?'), len(parameters))
                self.assertEqual(parameters[0], 42)
                connection.add_output_converter.assert_called_once()
                cursor.close.assert_called_once()
                connection.close.assert_called_once()
            seek = (pyodbc.BinaryNull, 0, 0, 0) if section == 'overrides' else (
                pyodbc.BinaryNull, pyodbc.BinaryNull, pyodbc.BinaryNull, 2 if scope else pyodbc.BinaryNull, 0, 0,
                *((1024,) if sql_type else ()))
            expected = (42, 51, 1, *seek)
            self.assertEqual(cursors_used[-1].execute.call_args.args[1], expected)

    def test_database_failures_preserve_safe_status_and_short_circuit(self):
        for suffix, state, status in (('fence.sql', '08001', 503), ('page.sql', 'HYT00', 504)):
            def fail(resource, *args, **kwargs):
                if resource.endswith(suffix):
                    raise pyodbc.OperationalError(state, 'private-diagnostic-canary')
                return self.query_fixture(resource, *args, **kwargs)
            self.query.side_effect = fail
            with self.assertLogs(self.app.logger, level='ERROR') as logged:
                response = self.get()
            self.assertEqual(response.status_code, status)
            self.assertNotIn('private-', response.get_data(as_text=True)+'\n'.join(logged.output))
