"""Exact history, prior-success estimates and bounded cursor contracts."""

import base64
from copy import deepcopy
from decimal import Decimal
from functools import cmp_to_key
import json
from unittest.mock import Mock, patch
import unittest

import pyodbc

from dashboard.db import execute_query as real_execute_query
from dashboard import create_app, cursors
from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests import test_api_contract as contract_tests
from tests.test_db import ConnectionFixture
from tests.test_executions import execution


NOW = parse_timestamp('2026-10-16T12:00:00.1234567Z')
IDENTITY = {'folder':'Folder', 'project':'Project', 'package':'Package.dtsx'}


def history(identifier=1, **changes):
    return execution(identifier, **{'logging_rows':1, 'estimate_sample_count':0, 'estimate_total_ticks':None, **changes})


def duration_ticks(row):
    if row['started_at'] is None or row['ended_at'] is None or row['ended_at'].utc_ticks < row['started_at'].utc_ticks:
        return None
    return row['ended_at'].utc_ticks - row['started_at'].utc_ticks


# The page SQL's keys by @order, as the database compares them (times as UTC instants, durations in exact ticks).
ticks = lambda value: None if value is None else value.utc_ticks
KEYS = {1: lambda r: ticks(r['created_at']), 2: lambda r: ticks(r['started_at']), 3: lambda r: ticks(r['ended_at']),
        4: duration_ticks, 5: lambda r: r['status']}


def compare(a, b, descending):
    """(key, id) pairs: a missing key last in either direction, then the key and the ID in the order's direction."""
    if (a[0] is None) != (b[0] is None):
        return 1 if a[0] is None else -1
    for x, y in ((a[0], b[0]), (a[1], b[1])):
        if x is not None and x != y:
            return (1 if x > y else -1) * (-1 if descending else 1)
    return 0


class HistoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        contract_tests.APIContractTests.setUpClass()
        cls.contract = contract_tests.APIContractTests()

    def setUp(self):
        self.connect = self.enterContext(patch('pyodbc.connect', side_effect=AssertionError('Unexpected SQL')))
        self.clock = self.enterContext(patch('dashboard.history.utc_now', return_value=NOW))
        self.query = self.enterContext(patch('dashboard.db.execute_query', side_effect=self.query_fixture))
        self.app = create_app({'TESTING':True, 'LOG_LEVEL':'ERROR', 'EXECUTION_COUNT':1,
                               'CONNECTION_STRING':{'main':'private-connection-canary'}})
        self.client = self.app.test_client()
        self.rows = [history(i) for i in range(1, 252)]
        self.sql_orders = []

    def query_fixture(self, resource, parameters, **settings):
        folder, project, package, *statuses = parameters[:12]
        scope = [r for r in self.rows if (r['folder_name'], r['project_name'], r['package_name'])==(folder, project, package)]
        source = [r for r in scope if r['status'] in statuses]
        if resource=='api-history-fence.sql':
            return {'upper_id':max((r['execution_id'] for r in source), default=None)}
        take, upper, last, descending, order, last_time, last_number, last_null = parameters[12:]
        self.assertEqual(len(parameters), 20)
        # The batches bind no NULL.
        self.assertNotIn(None, parameters)
        self.sql_orders.append((order, descending, last, last_time, last_number, last_null))
        last = None if last == 0 else last
        pair = lambda r: (KEYS[order](r) if order else None, r['execution_id'])
        source = sorted((r for r in source if r['execution_id']<=upper),
                        key=cmp_to_key(lambda a, b: compare(pair(a), pair(b), descending)))
        if last is not None:
            key = (None if order == 0 or last_null else parse_timestamp(last_time).utc_ticks if order <= 3
                   else last_number)
            source = [r for r in source if compare(pair(r), (key, last), descending) > 0]
        page = deepcopy(source[:take])
        for row in page:
            samples = [] if row['started_at'] is None else sorted(
                (r for r in scope if r['status']==7 and r['execution_id']!=row['execution_id']
                 and r['started_at'] is not None and r['ended_at'] is not None
                 and r['started_at']<=r['ended_at']<=row['started_at']),
                key=lambda r:(r['ended_at'], r['execution_id']), reverse=True)[:5]
            row['estimate_sample_count'] = len(samples)
            row['estimate_total_ticks'] = Decimal(sum(r['ended_at'].utc_ticks-r['started_at'].utc_ticks for r in samples)) if samples else None
        return page

    def get(self, values=None, **kwargs):
        return self.client.get('/api/v1/history', query_string={**IDENTITY, **(values or {})}, **kwargs)

    def page(self, values=None):
        response = self.get(values)
        self.assertEqual(response.status_code, 200, response.json)
        self.contract.validator('HistoryResponse').validate(response.json)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(response.headers['X-Request-ID'], response.json['meta']['request_id'])
        self.assertIsNone(response.json['meta']['from'])
        self.assertIsNone(response.json['meta']['to'])
        return response.json

    def payload(self, page):
        return json.loads(base64.urlsafe_b64decode(page['meta']['next_cursor'].split('.')[0]+'=='))

    def test_explicit_like_mode_binds_patterns_and_keeps_mixed_package_identities(self):
        def query(resource, parameters, **settings):
            self.assertEqual(parameters[:3], ('F%', 'Project_[AB]', '%'))
            if resource == 'api-history-pattern-fence.sql':
                return {'upper_id': 2}
            self.assertEqual(resource, 'api-history-pattern-page.sql')
            return [history(2, folder_name='Finance', project_name='Project_A', package_name='A.dtsx'),
                    history(1, folder_name='Folder', project_name='Project_B', package_name='B.dtsx')]
        self.query.side_effect = query
        response = self.page({'match': 'like', 'folder': 'F*', 'project': 'Project_[AB]', 'package': '%'})
        self.assertEqual([row['package_name'] for row in response['data']], ['A.dtsx', 'B.dtsx'])
        self.assertEqual(self.query.call_count, 2)
        self.connect.assert_not_called()

    def test_like_mode_cursors_cannot_be_reused_as_exact_or_changed_patterns(self):
        def query(resource, parameters, **settings):
            if resource.endswith('fence.sql'):
                return {'upper_id': 3}
            return [history(3), history(2)]
        self.query.side_effect = query
        response = self.page({'match': 'like', 'limit': '1'})
        cursor = response['meta']['next_cursor']
        self.query.reset_mock()
        for changes in ({'match': 'exact'}, {'match': 'like', 'folder': 'F*'}, {'match': 'like', 'package': '*'}):
            with self.subTest(changes=changes):
                rejected = self.get({'limit': '1', 'cursor': cursor, **changes})
                self.assertEqual(rejected.status_code, 400)
        self.query.assert_not_called()

    def test_like_mode_width_validation_and_empty_scope_are_bounded(self):
        self.query.side_effect = lambda *args, **kwargs: {'upper_id': None}
        empty = self.page({'match': 'like', 'folder': '界' * 512})
        self.assertEqual(empty['data'], [])
        self.assertEqual(self.query.call_count, 1)
        self.query.reset_mock()
        for values in ({'match': 'unknown'}, {'match': 'like', 'folder': '界' * 513},
                       {'match': 'like', 'package': ''}, {'match': 'like', 'project': '\0'}):
            self.assertEqual(self.get(values).status_code, 400)
        self.query.assert_not_called()

    def invalid_cursor(self, values):
        before = self.query.call_count
        response = self.get(values)
        self.assertEqual(response.status_code, 400, response.json)
        self.assertIn(response.json['code'], ('invalid_cursor', 'cursor_expired'))
        self.assertEqual(before, self.query.call_count)

    def test_defaults_use_last_50_running_successful_without_overview_dates(self):
        self.app.config.update(AS_OF_DATE='2000-01-01T00:00:00Z', HOUR_SPAN=1)
        self.rows += [history(900, status=4), history(901, folder_name='Other')]
        page = self.page()
        self.assertEqual([r['execution_id'] for r in page['data']], [str(i) for i in range(251, 201, -1)])
        self.assertEqual((page['meta']['sort'], page['meta']['direction'], page['meta']['upper_id']), ('execution_id', 'desc', '251'))
        self.assertEqual(self.query.call_args.args, ('api-history-page.sql',
            ('Folder', 'Project', 'Package.dtsx', 2, 7, 2, 2, 2, 2, 2, 2, 2, 51, 251, 0, 1, 0, '', 0, 0)))
        self.assertTrue(all(r['estimate'] is None for r in page['data']))
        self.assertFalse(self.app.config['API_EVENTS_ENABLED'])
        self.assertFalse(self.app.config['API_VALUES_ENABLED'])

    def test_both_global_directions_traverse_251_rows_at_limit_200(self):
        for direction in ('asc', 'desc'):
            values = {'direction':direction, 'limit':'200'}
            first = self.page(values)
            second = self.page({**values, 'cursor':first['meta']['next_cursor']})
            expected = sorted(range(1, 252), reverse=direction=='desc')
            self.assertEqual([r['execution_id'] for r in first['data']+second['data']], list(map(str, expected)))
            self.assertEqual((len(first['data']), len(second['data'])), (200, 51))
            self.assertFalse(second['meta']['has_more'])
            self.assertEqual(first['meta']['as_of'], second['meta']['as_of'])

    def test_exact_identity_keeps_same_package_names_in_other_scopes_separate(self):
        self.rows = [history(1), history(2, folder_name='Other'), history(3, project_name='Other'),
                     history(4, package_name='PackageXdtsx')]
        self.assertEqual([r['execution_id'] for r in self.page()['data']], ['1'])
        self.assertEqual([r['execution_id'] for r in self.page({'folder':'Other'})['data']], ['2'])
        self.assertEqual([r['execution_id'] for r in self.page({'project':'Other'})['data']], ['3'])

    def test_special_names_and_full_utf16_width_are_bound_as_literals(self):
        for name in ('all', '*', '%_[~+#/\\東京', "O'Brien %25", '😀'*64):
            self.rows = [history(1, folder_name=name, project_name=name, package_name=name)]
            self.assertEqual(len(self.page({'folder':name, 'project':name, 'package':name})['data']), 1)
            self.assertEqual(self.query.call_args.args[1][:3], (name, name, name))
        self.rows = [history(1, package_name='😀'*130)]
        self.assertEqual(self.page({'package':'😀'*130})['data'][0]['package_name'], '😀'*130)

    def test_status_is_explicit_canonical_and_excludes_unknown_future_codes(self):
        self.rows = [history(i, status=i, started_at=None if i==1 else history()['started_at']) for i in range(1, 10)]
        self.rows.extend((history(20, status=2147483647), history(21, status=0)))
        self.assertEqual([r['execution_id'] for r in self.page()['data']], ['7', '2'])
        page = self.page({'status':'9,8,7,6,5,4,3,2,1'})
        self.assertEqual([r['status']['code'] for r in page['data']], list(range(9, 0, -1)))
        first = self.page({'limit':'1'})
        next_page = self.page({'limit':'1', 'status':'7,2', 'cursor':first['meta']['next_cursor']})
        self.assertEqual(next_page['data'][0]['execution_id'], '2')

    def test_actual_nulls_precision_and_duration_are_never_forecasts(self):
        start = parse_timestamp('2026-10-16T11:59:00.1234567+05:45')
        end = Timestamp(start.utc_ticks+1)
        self.rows = [history(1, status=7, started_at=start, ended_at=end),
                     history(2, started_at=start, ended_at=None), history(3, status=1, started_at=None, ended_at=None)]
        page = self.page({'status':'1,2,7', 'direction':'asc'})
        complete, active, pending = page['data']
        self.assertEqual(complete['duration_seconds'], 0.0000001)
        self.assertEqual(complete['started_at'], '2026-10-16T06:14:00.1234567Z')
        self.assertIsNone(active['ended_at'])
        self.assertIsNone(active['duration_seconds'])
        self.assertIsNotNone(active['elapsed_seconds'])
        self.assertIsNone(pending['elapsed_seconds'])
        self.assertTrue(all(r['estimate'] is None for r in page['data']))

    def test_long_observed_duration_and_bigints_remain_exact_wire_types(self):
        self.rows = [history(9223372036854775807, project_lsn=9007199254740993, status=7,
                            started_at=parse_timestamp('1000-01-01T00:00:00Z'), ended_at=parse_timestamp('9000-01-01T00:00:00.0000001Z'),
                            logging_level=2147483647, environment_folder_name='Env folder', environment_name=None)]
        item = self.page()['data'][0]
        self.assertEqual((item['execution_id'], item['project_lsn']), ('9223372036854775807', '9007199254740993'))
        self.assertGreater(item['duration_seconds'], 1e11)
        self.assertEqual(item['logging_level'], {'code':2147483647, 'name':'unknown'})
        self.assertEqual(item['environment'], {'folder_name':'Env folder', 'name':None})

    def test_estimate_uses_last_five_valid_visible_successes_outside_page_status_and_fence(self):
        def sample(identifier, duration, finish=0, **changes):
            return history(identifier, **{'status':7, 'started_at':Timestamp(NOW.utc_ticks+finish-duration),
                                         'ended_at':Timestamp(NOW.utc_ticks+finish), **changes})
        self.rows = [history(1, started_at=NOW), sample(10,100,-50), sample(11,20,-40), sample(12,30,-30),
                     sample(13,40,-20), sample(14,50,-10), sample(15,60,-10), sample(16,0), sample(17,1000,1),
                     sample(18,1000,started_at=None), sample(19,1000,ended_at=None), sample(20,-1),
                     sample(21,1000,status=4), sample(22,1000,status=9), sample(23,1000,folder_name='Other'),
                     sample(24,1000,project_name='Other'), sample(25,1000,package_name='Other')]
        page = self.page({'status':'2', 'limit':'1'})
        item = page['data'][0]
        self.assertEqual(page['meta']['upper_id'], '1')
        self.assertEqual(item['estimate'], {'method':'mean_last_5_successful', 'sample_count':5,
            'duration_seconds':0.0000036, 'ended_at':Timestamp(NOW.utc_ticks+36).isoformat()})
        self.assertIsNone(item['ended_at'])
        self.assertIsNone(item['duration_seconds'])
        self.assertNotIn('estimate_total_ticks', item)

    def test_estimate_includes_zero_samples_and_rounds_only_its_end_to_nearest_tick(self):
        for zero_count, seconds, rounded_ticks in ((1,0.00000005,1), (4,0.00000002,0)):
            self.rows = [history(1, started_at=NOW), history(2,status=7,started_at=Timestamp(NOW.utc_ticks-1),ended_at=NOW)]
            self.rows += [history(3+i,status=7,started_at=NOW,ended_at=NOW) for i in range(zero_count)]
            estimate = self.page({'status':'2'})['data'][0]['estimate']
            self.assertEqual(estimate, {'method':'mean_last_5_successful', 'sample_count':zero_count+1,
                'duration_seconds':seconds, 'ended_at':Timestamp(NOW.utc_ticks+rounded_ticks).isoformat()})
        self.rows[1]['started_at'] = NOW
        self.assertIsNone(self.page({'status':'2'})['data'][0]['estimate'])

    def test_successful_target_is_excluded_and_actual_end_is_preserved(self):
        self.rows = [history(99,status=7,started_at=NOW,ended_at=NOW),
                     history(10,status=7,started_at=Timestamp(NOW.utc_ticks-2),ended_at=NOW),
                     history(11,status=7,started_at=NOW,ended_at=Timestamp(NOW.utc_ticks+1))]
        item = self.page({'status':'7', 'limit':'1'})['data'][0]
        self.assertEqual(item['execution_id'], '99')
        self.assertEqual(item['estimate']['sample_count'], 1)
        self.assertEqual(item['estimate']['duration_seconds'], 0.0000002)
        self.assertEqual(item['estimate']['ended_at'], Timestamp(NOW.utc_ticks+2).isoformat())
        self.assertEqual((item['ended_at'], item['duration_seconds']), (NOW.isoformat(), 0))

    def test_estimates_recheck_current_visible_samples_without_changing_cursor_time(self):
        self.rows = [history(1,started_at=NOW), history(2,started_at=NOW),
                     history(10,status=7,started_at=Timestamp(NOW.utc_ticks-10),ended_at=NOW)]
        first = self.page({'status':'2','limit':'1','direction':'asc'})
        self.assertIsNotNone(first['data'][0]['estimate'])
        self.rows = self.rows[:2]
        self.clock.return_value = Timestamp(NOW.utc_ticks+100)
        second = self.page({'status':'2','limit':'1','direction':'asc','cursor':first['meta']['next_cursor']})
        self.assertIsNone(second['data'][0]['estimate'])
        self.assertEqual(first['meta']['as_of'], second['meta']['as_of'])

    def test_long_sample_durations_and_unrepresentable_estimated_end(self):
        begin = parse_timestamp('0001-01-01T00:00:00.0000001Z')
        end = parse_timestamp('8001-01-01T00:00:00.0000002Z')
        self.rows = [history(1,started_at=parse_timestamp('9000-01-01T00:00:00Z'))]
        self.rows += [history(i,status=7,started_at=begin,ended_at=end) for i in range(2,7)]
        self.assertGreater(sum(end.utc_ticks-begin.utc_ticks for _ in range(5)), 2**63-1)
        self.assertIsNone(self.page({'status':'2'})['data'][0]['estimate'])
        self.rows = [history(1,started_at=parse_timestamp('5000-01-01T00:00:00.0000001Z')),
                     history(2,status=7,started_at=begin,ended_at=parse_timestamp('1001-01-01T00:00:00.0000002Z'))]
        item = self.page({'status':'2'})['data'][0]
        ticks = self.rows[1]['ended_at'].utc_ticks-begin.utc_ticks
        self.assertEqual(item['estimate']['duration_seconds'], ticks/TICKS_PER_SECOND)
        self.assertEqual(item['estimate']['ended_at'], Timestamp(self.rows[0]['started_at'].utc_ticks+ticks).isoformat())

    def test_malformed_estimate_aggregates_including_sentinel_fail_closed(self):
        changes = ({'estimate_sample_count':True}, {'estimate_sample_count':-1}, {'estimate_sample_count':6},
                   {'estimate_total_ticks':Decimal(1)}, {'estimate_sample_count':1},
                   *({'estimate_sample_count':1,'estimate_total_ticks':v} for v in
                     (1,1.0,'1',Decimal('-1'),Decimal('0.5'),Decimal('NaN'),Decimal('Infinity'),Decimal('1e30'))),
                   {'estimate_sample_count':1,'estimate_total_ticks':Decimal(1),'started_at':None})
        for change in changes:
            self.query.side_effect = lambda r,*a,**kw:({'upper_id':251} if r.endswith('fence.sql') else
                                                     [history(1),history(2,**change)])
            with self.assertLogs(self.app.logger, level='ERROR'):
                self.assertEqual(self.get({'limit':'1'}).status_code, 500)

    def test_initial_empty_and_absent_or_hidden_names_are_successful_empty(self):
        for values in ({'folder':'Absent'}, {'project':'Hidden'}, {'package':'Absent'}):
            self.query.reset_mock()
            page = self.page(values)
            self.assertEqual((page['data'], page['meta']['upper_id'], page['meta']['next_cursor']), ([], None, None))
            self.assertFalse(page['meta']['has_more'])
            self.query.assert_called_once()

    def test_cursor_survives_retention_excludes_insertions_and_rechecks_visibility(self):
        values = {'direction':'asc', 'limit':'2'}
        first = self.page(values)
        self.rows = [r for r in self.rows if r['execution_id']!=2]+[history(900)]
        self.clock.return_value = Timestamp(NOW.utc_ticks+10*TICKS_PER_SECOND)
        second = self.page({**values, 'cursor':first['meta']['next_cursor']})
        self.assertEqual([r['execution_id'] for r in second['data']], ['3', '4'])
        self.assertEqual((second['meta']['upper_id'], second['meta']['as_of']), ('251', NOW.isoformat()))
        self.assertEqual(second['data'][0]['elapsed_seconds'], first['data'][0]['elapsed_seconds'] + 10)
        self.rows = []
        empty = self.page({**values, 'cursor':second['meta']['next_cursor']})
        self.assertEqual(empty['data'], [])
        self.assertFalse(empty['meta']['has_more'])

    def test_status_membership_is_live_below_the_original_ceiling(self):
        self.rows = [history(1, status=2), history(2, status=4), history(3, status=7)]
        values = {'direction':'asc', 'limit':'1'}
        first = self.page(values)
        self.rows[1]['status'] = 2
        next_page = self.page({**values, 'cursor':first['meta']['next_cursor']})
        self.assertEqual(next_page['data'][0]['execution_id'], '2')

    def test_cursor_binds_exact_names_status_limit_direction_and_sql_policy_scope(self):
        token = self.page({'limit':'1'})['meta']['next_cursor']
        for change in ({'folder':'Other'}, {'project':'Other'}, {'package':'Other'}, {'status':'2'},
                       {'limit':'2'}, {'direction':'asc'}, {'sort':'started_at'}):
            self.invalid_cursor({'limit':'1', 'cursor':token, **change})
        self.app.config['API_VALUES_ENABLED'] = True
        self.invalid_cursor({'limit':'1', 'cursor':token})
        self.app.config['API_VALUES_ENABLED'] = False
        self.app.config['CONNECTION_STRING']['main'] = 'another-private-scope'
        self.invalid_cursor({'limit':'1', 'cursor':token})

    def test_cursor_tampering_expiry_restart_and_wrong_resource_do_no_sql(self):
        page = self.page({'limit':'1'})
        token = page['meta']['next_cursor']
        self.invalid_cursor({'limit':'1', 'cursor':token[:-1]+('A' if token[-1]!='A' else 'B')})
        self.invalid_cursor({'limit':'1', 'cursor':cursors.seal({**self.payload(page), 'resource':'v1/executions'})})
        with patch('dashboard.cursors._KEY', b'another-key'):
            self.invalid_cursor({'limit':'1', 'cursor':token})
        self.clock.return_value = Timestamp(NOW.utc_ticks+1800*TICKS_PER_SECOND)
        self.invalid_cursor({'limit':'1', 'cursor':token})

    def test_authenticated_bad_keys_and_fences_are_rejected_before_sql(self):
        payload = self.payload(self.page({'limit':'1'}))
        for change in ({'upper_id':'0'}, {'last_id':'9223372036854775807'}, {'sort_key':[]}, {'sort_key':[1]},
                       {'sort_key':['2']}, {'sort_nulls':[0]}, {'sort_nulls':[True]}, {'sort_nulls':[]}):
            self.invalid_cursor({'limit':'1', 'cursor':cursors.seal({**payload, **change})})

    def sortable_rows(self):
        """Ties, missing starts and ends, an end before its start, long and 100-ns durations, offsets and statuses."""
        stamp = lambda seconds, extra=0: Timestamp(NOW.utc_ticks + seconds * TICKS_PER_SECOND + extra)
        rows = []
        for i in range(1, 25):
            start = None if i % 7 == 3 else stamp(-3600 + i % 4 * 60, i % 3)
            end = (None if start is None or i % 5 == 1 else Timestamp(start.utc_ticks - 1) if i % 11 == 4
                   else Timestamp(start.utc_ticks + (i % 3) * 10**17 + i % 2))
            rows.append(history(i, created_at=stamp(-7200 + i % 5 * 60, i % 2), started_at=start, ended_at=end,
                                status=(2, 4, 7, 7, 6, 9)[i % 6]))
        return rows

    def test_every_order_walks_both_directions_with_missing_keys_last_and_exact_keys(self):
        self.rows = self.sortable_rows()
        statuses = '1,2,3,4,5,6,7,8,9'
        orders = {'execution_id': 0, 'created_at': 1, 'started_at': 2, 'ended_at': 3, 'duration_seconds': 4, 'status': 5}
        for sort, order in orders.items():
            pair = lambda r: (KEYS[order](r) if order else None, r['execution_id'])
            for direction in ('asc', 'desc'):
                with self.subTest(sort=sort, direction=direction):
                    expected = sorted(self.rows, key=cmp_to_key(lambda a, b: compare(pair(a), pair(b), direction == 'desc')))
                    self.sql_orders.clear()
                    values, seen, keys = {'status': statuses, 'limit': '4', 'sort': sort, 'direction': direction}, [], []
                    # Bounded: a walk that restarts or repeats fails instead of looping.
                    for _ in range(len(self.rows) // 4 + 2):
                        page = self.page(values)
                        self.assertEqual((page['meta']['sort'], page['meta']['direction']), (sort, direction))
                        seen += [row['execution_id'] for row in page['data']]
                        if not page['meta']['next_cursor']:
                            break
                        keys.append(self.payload(page)['sort_key'][0])
                        values = {**values, 'cursor': page['meta']['next_cursor']}
                    else:
                        self.fail('the walk did not end')
                    self.assertEqual(seen, [str(r['execution_id']) for r in expected])
                    self.assertEqual({entry[:2] for entry in self.sql_orders}, {(order, int(direction == 'desc'))})
                    # Each cursor carries the exact key of the last row of its page.
                    last_rows = [expected[n * 4 - 1] for n in range(1, len(keys) + 1)]
                    wire = {0: lambda r: str(r['execution_id']), 4: lambda r: None if duration_ticks(r) is None
                            else str(duration_ticks(r)), 5: lambda r: str(r['status'])}.get(order)
                    if wire is None:
                        column = {1: 'created_at', 2: 'started_at', 3: 'ended_at'}[order]
                        wire = lambda r: None if r[column] is None else r[column].isoformat()
                    self.assertEqual(keys, [wire(r) for r in last_rows])
        # Long durations (centuries) differ by one tick where JSON seconds tie: the cursor keeps the ticks.
        long = {duration_ticks(r) for r in self.rows if duration_ticks(r) and duration_ticks(r) > 10**17}
        self.assertTrue(any(a + 1 in long and a / 10**7 == (a + 1) / 10**7 for a in long))

    def test_sort_cursors_are_bound_to_their_order_and_reject_bad_keys(self):
        self.rows = self.sortable_rows()
        base = {'status': '1,2,3,4,5,6,7,8,9', 'limit': '2'}
        for sort, bad in (('created_at', ([None], ['x'], [], [1], ['2026-10-16T12:00:00Z', None])),
                          ('started_at', (['2026-02-30T00:00:00Z'], [5])),
                          ('duration_seconds', (['-1'], ['01'], ['9223372036854775808'], [7], ['1.5'])),
                          ('status', ([None], ['2147483648'], ['-2147483649'], ['+2'], [2]))):
            page = self.page({**base, 'sort': sort})
            payload, cursor = self.payload(page), page['meta']['next_cursor']
            for other in ({'sort': 'execution_id'}, {'sort': 'ended_at'}, {'direction': 'asc'}):
                with self.subTest(sort=sort, other=other):
                    self.invalid_cursor({**base, 'sort': sort, **other, 'cursor': cursor})
            for key in bad:
                with self.subTest(sort=sort, key=key):
                    nulls = [False] * len(key) if key else []
                    if key == [None]:
                        nulls = [True]
                    self.invalid_cursor({**base, 'sort': sort, 'cursor': cursors.seal({**payload, 'sort_key': key,
                                                                                         'sort_nulls': nulls})})
        # A status key is one of the selected statuses: each row keeps the status its page was selected by.
        page = self.page({'status': '2,7', 'limit': '2', 'sort': 'status'})
        payload = self.payload(page)
        self.assertIn(payload['sort_key'][0], ('2', '7'))
        for key in ('4', '1'):
            with self.subTest(status_key=key):
                self.invalid_cursor({'status': '2,7', 'limit': '2', 'sort': 'status',
                                     'cursor': cursors.seal({**payload, 'sort_key': [key]})})
        # A NULL end continues as a NULL key, bound as its flag with no time.
        page = self.page({**base, 'sort': 'ended_at', 'direction': 'desc', 'limit': '20'})
        self.assertIsNone(self.payload(page)['sort_key'][0])
        self.sql_orders.clear()
        self.page({**base, 'sort': 'ended_at', 'direction': 'desc', 'limit': '20', 'cursor': page['meta']['next_cursor']})
        self.assertEqual(self.sql_orders[-1][3:], ('', 0, 1))

    def test_required_names_invalid_selectors_and_encoding_fail_without_sql(self):
        for missing in IDENTITY:
            self.assertEqual(self.client.get('/api/v1/history', query_string={k:v for k,v in IDENTITY.items() if k!=missing}).status_code, 400)
        for values in ({'folder':'x'*129}, {'project':'😀'*65}, {'package':'x'*261}, {'package':'😀'*131},
                       {'status':'0'}, {'status':'2,2'}, {'status':'2,7,'}, {'status':'20'}, {'status':'all'},
                       {'limit':'201'}, {'limit':'0'}, {'limit':'1.0'}, {'sort':'name'}, {'sort':'warning_count'},
                       {'sort':'CREATED_AT'}, {'direction':'DESC'},
                       {'from':'bad'}, {'to':'bad'}, {'folder_pattern':'*'}, {'package_pattern':'*'}, {'q':'private'}):
            self.assertEqual(self.get(values).status_code, 400)
        for query in ('folder=F&folder=F&project=P&package=X', 'folder=%ZZ&project=P&package=X', 'folder=%FF&project=P&package=X'):
            self.assertEqual(self.client.get('/api/v1/history?'+query).status_code, 400)
        self.query.assert_not_called()

    def test_methods_bodies_and_head_keep_http_contracts(self):
        self.assertEqual(self.get(data='private-body').status_code, 400)
        self.assertEqual(self.client.post('/api/v1/history').status_code, 405)
        self.assertEqual(self.client.open('/api/v1/history', method='OPTIONS').status_code, 200)
        self.query.assert_not_called()
        response = self.client.head('/api/v1/history', query_string=IDENTITY)
        self.assertEqual((response.status_code, response.data), (200, b''))

    def test_an_end_before_its_start_keeps_the_row_with_a_null_duration(self):
        self.query.side_effect = lambda r, *a, **kw:({'upper_id':251} if r.endswith('fence.sql') else
                                                     [history(started_at=NOW, ended_at=Timestamp(NOW.utc_ticks-1))])
        with self.assertLogs(self.app.logger, level='WARNING') as logged:
            item, = self.page()['data']
        self.assertEqual((item['duration_seconds'], item['elapsed_seconds']), (None, 0))
        self.assertLess(item['ended_at'], item['started_at'])
        self.assertEqual(json.loads(logged.records[0].getMessage())['reversed_timings'], 1)

    def test_bad_rows_duplicates_and_sentinel_fail_safely(self):
        changes = ({'execution_id':True}, {'execution_id':252}, {'created_at':None}, {'folder_name':None},
                   {'package_name':'x'*261}, {'project_lsn':-1}, {'logging_rows':2}, {'logging_rows':True},
                   {'logging_rows':0, 'logging_level':1}, {'warning_count':2**53}, {'error_count':-1},
                   {'status':4})  # a status the default selection (2, 7) did not ask for
        for change in changes:
            self.query.side_effect = lambda r, *a, **kw:({'upper_id':251} if r.endswith('fence.sql') else [history(**change)])
            with self.assertLogs(self.app.logger, level='ERROR'):
                self.assertEqual(self.get().status_code, 500)
        self.query.side_effect = lambda r, *a, **kw:({'upper_id':251} if r.endswith('fence.sql') else [history(), history()])
        with self.assertLogs(self.app.logger, level='ERROR'):
            self.assertEqual(self.get().status_code, 500)
        self.query.side_effect = lambda r, *a, **kw:({'upper_id':251} if r.endswith('fence.sql') else
                                                    [history(1), history(2, logging_rows=2)])
        with self.assertLogs(self.app.logger, level='ERROR'):
            self.assertEqual(self.get({'limit':'1'}).status_code, 500)

    def test_message_value_and_estimate_canaries_are_never_exposed(self):
        self.rows = [history(i, message='private-message', parameter_value='private-value',
                             estimate={'secret':'private-forecast'}) for i in (1, 2)]
        with self.assertLogs(self.app.logger, level='INFO') as logged:
            page = self.page({'limit':'1'})
        self.assertNotIn('private-', str(page))
        self.assertNotIn('private-', '\n'.join(logged.output))
        self.assertNotIn('private-', json.dumps(self.payload(page)))
        self.assertIsNone(page['data'][0]['estimate'])

    def test_native_boundary_binds_names_statuses_and_closes_both_connections(self):
        execute_query = real_execute_query
        self.query.side_effect = execute_query
        connections, cursors_used = [], []
        for record in ({'upper_id':1}, history()):
            cursor = Mock()
            cursor.description = [(key,) for key in record]
            cursor.fetchone.return_value = tuple(record.values())
            cursor.fetchall.return_value = [tuple(record.values())]
            connections.append(ConnectionFixture(cursor, []))
            cursors_used.append(cursor)
        self.connect.side_effect = connections
        self.page()
        for connection, cursor in zip(connections, cursors_used):
            sql, parameters = cursor.execute.call_args.args
            self.assertEqual(sql.count('?'), len(parameters))
            self.assertEqual(parameters[:5], ('Folder', 'Project', 'Package.dtsx', 2, 7))
            self.assertNotIn('m.message,', sql)
            connection.add_output_converter.assert_called_once()
            cursor.close.assert_called_once()
            connection.close.assert_called_once()

    def test_database_errors_preserve_safe_status_and_diagnostics(self):
        for suffix, state, status in (('fence.sql', '08001', 503), ('page.sql', 'HYT00', 504)):
            def fail(resource, *a, **kw):
                if resource.endswith(suffix):
                    raise pyodbc.OperationalError(state, 'private-diagnostic-canary')
                return self.query_fixture(resource, *a, **kw)
            self.query.side_effect = fail
            with self.assertLogs(self.app.logger, level='ERROR') as logged:
                response = self.get()
            self.assertEqual(response.status_code, status)
            self.assertNotIn('private-', response.get_data(as_text=True)+'\n'.join(logged.output))
