"""HTTP, binding and serialization of the three packages reads; tests/native/test_package_queries.py runs the SQL."""

from copy import deepcopy
from decimal import Decimal
from unittest.mock import patch
import unittest

from dashboard import create_app
from dashboard.packages import RECENT_EXECUTIONS, SORTS
from dashboard.timestamps import parse_timestamp
from tests import test_api_contract as contract_tests


NOW = parse_timestamp('2026-10-16T12:00:00.1234567Z')
WINDOW = {'from': '2026-10-14T00:00:00.0000001Z', 'to': '2026-10-16T00:00:00.7654321Z'}
PAGE, RECENT, ERRORS = (f'/api/v1/metrics/packages{suffix}' for suffix in ('', '/recent', '/errors'))
NO_STATUS = (None,) * 9
at = lambda text: parse_timestamp(f'2026-10-15T{text}Z')  # noqa: E731


def row(identifier, **changes):
    return {'last_id': identifier, 'folder_name': 'F', 'project_name': 'P', 'package_name': f'Package {identifier}.dtsx',
            'run_count': 3, 'failed_count': 1, 'last_failed_id': identifier, 'status': 4, 'created_at': at('10:00:00'),
            'started_at': at('10:00:01'), 'ended_at': at('10:00:21.5'), 'last_failed_created_at': at('10:00:00'), **changes}


def earlier(identifier, **changes):
    """A row of the recent runs: no counts, but the estimate's sample."""
    names = ('run_count', 'failed_count', 'last_failed_id', 'last_failed_created_at')
    base = {name: value for name, value in row(identifier, status=7).items() if name not in names}
    return {**base, 'estimate_sample_count': 2, 'estimate_total_ticks': Decimal(600_000_000), **changes}


def latest(identifier, *runs):
    return [{'last_id': identifier, 'execution_id': run, 'status': status} for run, status in runs]


class PackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        contract_tests.APIContractTests.setUpClass()
        cls.contract = contract_tests.APIContractTests()

    def setUp(self):
        self.enterContext(patch('pyodbc.connect', side_effect=AssertionError('Unexpected SQL')))
        self.enterContext(patch('dashboard.packages.utc_now', return_value=NOW))
        self.query = self.enterContext(patch('dashboard.db.execute_query'))
        self.app = create_app({'TESTING': True, 'LOG_LEVEL': 'ERROR', 'API_EVENTS_ENABLED': True})
        self.client = self.app.test_client()

    def read(self, path, schema, result, **values):
        self.query.reset_mock()
        self.query.return_value = result
        response = self.client.get(path, query_string=values)
        self.assertEqual(response.status_code, 200, response.json)
        self.contract.validator(schema).validate(response.json)
        self.query.assert_called_once()
        return response.json['data'], response.json['meta']

    def page(self, counts=(), rows=(), **values):
        return self.read(PAGE, 'PackageRunsResponse', [list(counts), list(rows)], **values)

    def refused(self, path, **values):
        self.query.reset_mock()
        response = self.client.get(path, query_string=values)
        self.contract.validator('Problem').validate(response.json)
        self.query.assert_not_called()
        return response.status_code

    def broken(self, path, result, **values):
        self.query.return_value = result
        with self.assertLogs(self.app.logger, level='ERROR'):
            response = self.client.get(path, query_string=values)
        self.assertEqual(response.status_code, 500)
        self.assertNotIn('data', response.json)

    def test_a_row_holds_the_last_run_its_counts_and_the_last_failed_run(self):
        running = row(9, status=2, ended_at=None, last_failed_id=5, last_failed_created_at=at('08:00:00'))
        data, meta = self.page([{'status_code': 2, 'package_count': 1}, {'status_code': 4, 'package_count': 1}], [row(7), running],
                               **WINDOW)
        failed, active = data['packages']
        self.assertEqual(failed, {
            'folder_name': 'F', 'project_name': 'P', 'package_name': 'Package 7.dtsx', 'run_count': 3, 'failed_count': 1,
            'last_run': {'execution_id': '7', 'status': {'code': 4, 'name': 'failed'}, 'created_at': '2026-10-15T10:00:00.0000000Z',
                         'started_at': '2026-10-15T10:00:01.0000000Z', 'ended_at': '2026-10-15T10:00:21.5000000Z',
                         'duration_seconds': 20.5, 'elapsed_seconds': 20.5},
            'last_failed_run': {'execution_id': '7', 'created_at': '2026-10-15T10:00:00.0000000Z'}})
        self.assertEqual((active['last_run']['duration_seconds'], active['last_run']['elapsed_seconds']), (None, 93599.1234567))
        self.assertEqual(active['last_failed_run'], {'execution_id': '5', 'created_at': '2026-10-15T08:00:00.0000000Z'})
        self.assertEqual((data['total'], data['no_run_count'], data['recent']), (2, None, None))
        self.assertEqual([item['count'] for item in data['by_status']], [0, 1, 0, 1, 0, 0, 0, 0, 0])
        self.assertEqual({key: meta[key] for key in ('from', 'to', 'status_scope', 'run', 'limit', 'page', 'sort', 'direction',
                                                     'has_more')},
                         {**WINDOW, 'status_scope': 'all', 'run': 'period', 'limit': 50, 'page': 1, 'sort': 'status',
                          'direction': 'asc', 'has_more': False})

    def test_scope_status_order_and_page_are_bound_once(self):
        self.page(folder='F', project_pattern='P*', package='A.dtsx', status='4,6', sort='failed_count', direction='desc',
                  limit='25', page='3', **WINDOW)
        resource, parameters = self.query.call_args.args
        self.assertEqual(resource, 'api-metrics-packages.sql')
        self.assertEqual(parameters, ('2026-10-14T00:00:00.0000001+00:00', '2026-10-16T00:00:00.7654321+00:00', 'F', None, 'A.dtsx',
                                      None, 'P%', 4, 6, *[None] * 7, 26, 50, 'failed_count', 1))
        self.assertTrue(self.query.call_args.kwargs['result_sets'])
        self.assertTrue(self.query.call_args.kwargs['typed_timestamps'])

    def test_one_more_row_than_the_page_only_says_that_there_is_more(self):
        data, meta = self.page([{'status_code': 4, 'package_count': 3}], [row(9), row(8), row(7)], limit='2')
        self.assertEqual(([item['last_run']['execution_id'] for item in data['packages']], meta['has_more']), (['9', '8'], True))
        data, meta = self.page([{'status_code': 4, 'package_count': 2}], [row(9), row(8)], limit='2')
        self.assertEqual((len(data['packages']), meta['has_more']), (2, False))

    def test_a_last_failed_run_that_is_gone_is_left_out(self):
        data, _ = self.page([], [row(9, status=7, last_failed_id=5, last_failed_created_at=None)])
        self.assertEqual((data['packages'][0]['failed_count'], data['packages'][0]['last_failed_run']), (1, None))

    def test_packages_without_a_run_come_with_their_recent_runs(self):
        counts = [{'status_code': None, 'package_count': 2}, {'status_code': 7, 'package_count': 5}]
        runs = [*latest(6, (3, 4), (6, 7)), *latest(4, (4, 7))]
        data, meta = self.read(PAGE, 'PackageRunsResponse', [counts, [earlier(6), earlier(4, estimate_sample_count=0,
                               estimate_total_ticks=None)], runs], run='none', sort='last_run', direction='desc', **WINDOW)
        resource, parameters = self.query.call_args.args
        self.assertEqual((resource, parameters[7:]), ('api-metrics-packages-recent.sql',
                                                      (*NO_STATUS, 51, 0, 'last_run', 1, None, RECENT_EXECUTIONS)))
        self.assertEqual((data['no_run_count'], data['total'], meta['run']), (2, 5, 'none'))
        self.assertEqual([(item['run_count'], item['failed_count'], item['last_failed_run']) for item in data['packages']],
                         [(0, 0, None)] * 2)
        self.assertEqual(data['recent'], [
            {'execution_id': '6', 'latest_runs': [{'execution_id': '3', 'status': {'code': 4, 'name': 'failed'}},
                                                  {'execution_id': '6', 'status': {'code': 7, 'name': 'succeeded'}}],
             'estimate': {'method': 'mean_last_5_successful', 'sample_count': 2, 'duration_seconds': 30.0,
                          'ended_at': '2026-10-15T10:00:31.0000000Z'}},
            {'execution_id': '4', 'latest_runs': [{'execution_id': '4', 'status': {'code': 7, 'name': 'succeeded'}}], 'estimate': None}])

    def test_the_row_after_a_page_without_runs_leaves_no_recent_entry(self):
        rows = [earlier(6), earlier(4)]
        data, meta = self.read(PAGE, 'PackageRunsResponse', [[{'status_code': None, 'package_count': 2}], rows,
                               [*latest(6, (6, 7)), *latest(4, (4, 7))]], run='none', limit='1')
        self.assertEqual(([item['execution_id'] for item in data['recent']], len(data['packages']), meta['has_more']), (['6'], 1, True))

    def test_recent_runs_are_read_for_the_rows_named(self):
        data, meta = self.read(RECENT, 'PackageRecentResponse', [[{'status_code': 7, 'package_count': 1}], [earlier(9)],
                               latest(9, (9, 7))], executions='9,8', folder='F', **WINDOW)
        resource, parameters = self.query.call_args.args
        self.assertEqual(resource, 'api-metrics-packages-recent.sql')
        self.assertEqual(parameters[2:], ('F', None, None, None, None, *NO_STATUS, 0, 0, 'status', 0, '<t><i>9</i><i>8</i></t>',
                                          RECENT_EXECUTIONS))
        self.assertEqual((data['no_run_count'], [item['execution_id'] for item in data['recent']]), (0, ['9']))
        self.assertEqual((meta['from'], meta['to'], meta['execution_limit']), (*WINDOW.values(), 20000))

    def test_without_rows_only_the_packages_without_a_run_are_counted(self):
        data, _ = self.read(RECENT, 'PackageRecentResponse', [[{'status_code': None, 'package_count': 4}], [], []], **WINDOW)
        self.assertEqual(self.query.call_args.args[1][-2:], ('<t></t>', RECENT_EXECUTIONS))
        self.assertEqual(data, {'no_run_count': 4, 'recent': []})

    def test_the_first_error_keeps_its_source_and_says_when_it_is_cut(self):
        found = {'execution_id': 9, 'event_id': 31, 'message_time': at('10:00:20'), 'source_name': 'Load rows',
                 'subcomponent_name': None, 'message': 'x' * 1300, 'truncated': 1}
        none = {**dict.fromkeys(found), 'execution_id': 7}
        data, _ = self.read(ERRORS, 'PackageErrorsResponse', [found, none], executions='9,7,8')
        self.assertEqual(self.query.call_args.args, ('api-metrics-packages-errors.sql', ('<t><i>7</i><i>8</i><i>9</i></t>',)))
        self.assertEqual(data, [{'execution_id': '9', 'error': {
            'event_id': '31', 'message_time': '2026-10-15T10:00:20.0000000Z', 'source_name': 'Load rows', 'subcomponent_name': None,
            'message': 'x' * 1300, 'truncated': True}}, {'execution_id': '7', 'error': None}])

    def test_errors_need_the_events_capability_before_any_sql(self):
        self.app.config['API_EVENTS_ENABLED'] = False
        self.assertEqual(self.refused(ERRORS, executions='9'), 403)

    def test_invalid_selections_fail_before_sql(self):
        for path, selections in {
            PAGE: [{'run': 'all'}, {'sort': 'execution_id'}, {'direction': 'up'}, {'page': '0'}, {'page': '1000001'}, {'limit': '201'},
                   {'cursor': 'x'}, {'status': '0'}, {'executions': '1'}, {'from': '2026-10-15'}, {'folder': 'F', 'folder_pattern': '*'}],
            RECENT: [{'executions': ''}, {'executions': '1,1'}, {'executions': '01'}, {'executions': '1, 2'}, {'executions': '1,'},
                     {'executions': '0'}, {'executions': '9223372036854775808'}, {'executions': '1', 'status': '7'},
                     {'executions': ','.join(map(str, range(1, 202)))}],
            ERRORS: [{}, {'executions': 'x'}, {'executions': ','.join(map(str, range(1, 22)))}, {'executions': '1', 'folder': 'F'}],
        }.items():
            for selection in selections:
                with self.subTest(path=path, selection=str(selection)[:60]):
                    self.assertEqual(self.refused(path, **selection), 400)

    def test_the_largest_sets_of_ids_and_every_order_are_accepted(self):
        self.read(RECENT, 'PackageRecentResponse', [[], [], []], executions=','.join(map(str, range(1, 201))))
        self.read(ERRORS, 'PackageErrorsResponse', [], executions=','.join(map(str, range(1, 21))))
        for sort in SORTS:
            for direction in ('asc', 'desc'):
                _, meta = self.page(sort=sort, direction=direction)
                self.assertEqual((meta['sort'], meta['direction']), (sort, direction))
        schema = self.contract.spec['components']['parameters']['PackageRunSort']['schema']
        self.assertEqual((schema['enum'], schema['default']), (list(SORTS), SORTS[0]))

    def test_rows_that_contradict_themselves_fail_without_partial_data(self):
        for name, rows in {'more failed than runs': [row(9, failed_count=4)], 'no run': [row(9, run_count=0, failed_count=0)],
                           'failed without its ID': [row(9, last_failed_id=None)], 'an ID without a failure': [row(9, failed_count=0)],
                           'twice': [row(9), row(9)], 'too many': [row(n) for n in range(1, 53)],
                           'an empty name': [row(9, folder_name='')]}.items():
            with self.subTest(name=name):
                self.broken(PAGE, [[], rows])
        good = [[{'status_code': None, 'package_count': 1}], [earlier(9)], latest(9, (9, 7))]
        for name, position, value in (('two groups without a run', 0, good[0] * 2), ('another row', 1, [earlier(8)]),
                                      ('no latest run', 2, []), ('eleven runs', 2, latest(9, *[(n, 7) for n in range(1, 12)]))):
            with self.subTest(name=name):
                result = deepcopy(good)
                result[position] = value
                if position == 1:
                    result[2] = latest(8, (8, 7))
                self.broken(RECENT, result, executions='9')
        bad = {'execution_id': 9, 'event_id': 1, 'message_time': None, 'source_name': None, 'subcomponent_name': None, 'message': None,
               'truncated': 0}
        for name, rows in {'no time': [bad], 'another execution': [{**bad, 'execution_id': 8, 'event_id': None}],
                           'too long': [{**bad, 'message_time': NOW, 'message': 'x' * 1301}]}.items():
            with self.subTest(name=name):
                self.broken(ERRORS, rows, executions='9')


if __name__ == '__main__':
    unittest.main()
