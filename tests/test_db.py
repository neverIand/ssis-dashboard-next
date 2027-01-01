from datetime import datetime, timezone
from decimal import Decimal
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import pyodbc

from dashboard import create_app
from dashboard.db import execute_query, load_query
from dashboard.ssis import monitor
from dashboard.timestamps import SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset


class ConnectionFixture:
    """Observe ownership and timeout ordering without native ODBC handles."""

    def __init__(self, cursor, events):
        self.events = events
        self._timeout = None
        self.timeout_error = None
        self.close_error = None
        self.cursor = Mock(side_effect=lambda: events.append('cursor') or cursor)
        self.add_output_converter = Mock(side_effect=lambda *args: events.append('converter'))
        self.close = Mock(side_effect=self.close_connection)

    @property
    def timeout(self):
        return self._timeout

    @timeout.setter
    def timeout(self, value):
        self.events.append('query-timeout')
        if self.timeout_error is not None:
            raise self.timeout_error
        self._timeout = value

    def close_connection(self):
        self.events.append('connection-close')
        if self.close_error is not None:
            raise self.close_error


class DatabaseBoundaryTests(unittest.TestCase):
    def setUp(self):
        connector = patch('dashboard.db.pyodbc.connect')
        self.connect = connector.start()
        self.addCleanup(connector.stop)
        self.configure_resources()

    def configure_resources(self):
        self.events = []
        self.cursor_close_error = None
        self.cursor = Mock()
        self.cursor.description = [('execution_id',), ('label',)]
        self.cursor.execute.side_effect = lambda *args: self.events.append('execute')
        self.cursor.fetchall.side_effect = lambda: self.events.append('fetchall') or [(1, 'alpha'), (2, None)]
        self.cursor.fetchone.side_effect = lambda: self.events.append('fetchone') or (1, 'alpha')
        self.cursor.close.side_effect = self.close_cursor
        self.connection = ConnectionFixture(self.cursor, self.events)
        self.connect.reset_mock()
        self.connect.return_value = self.connection

    def close_cursor(self):
        self.events.append('cursor-close')
        if self.cursor_close_error is not None:
            raise self.cursor_close_error

    def query(self, query_file='engine-info.sql', parameters=(), **overrides):
        options = {'connection_string': 'synthetic connection', 'login_timeout': 10, 'query_timeout': 30}
        options.update(overrides)
        return execute_query(query_file, parameters, **options)

    def assert_resources_closed(self):
        self.cursor.close.assert_called_once_with()
        self.connection.close.assert_called_once_with()
        self.assertEqual(self.events[-2:], ['cursor-close', 'connection-close'])

    def test_multi_row_shape_timeouts_and_close_order(self):
        result = self.query()
        self.assertEqual(result, [{'execution_id': 1, 'label': 'alpha'}, {'execution_id': 2, 'label': None}])
        self.connect.assert_called_once_with('synthetic connection', timeout=10, autocommit=False)
        self.assertEqual(self.connection.timeout, 30)
        self.assertEqual(self.events, ['query-timeout', 'cursor', 'execute', 'fetchall', 'cursor-close', 'connection-close'])
        self.assert_resources_closed()

    def test_single_row_shape_uses_fetchone(self):
        self.assertEqual(self.query(one_row=True), {'execution_id': 1, 'label': 'alpha'})
        self.cursor.fetchall.assert_not_called()
        self.assert_resources_closed()

    def test_typed_timestamps_register_converter_before_cursor(self):
        self.query(typed_timestamps=True)
        self.connection.add_output_converter.assert_called_once_with(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        self.assertEqual(self.events[:4], ['query-timeout', 'converter', 'cursor', 'execute'])
        self.assert_resources_closed()
        self.configure_resources()
        self.query()
        self.connection.add_output_converter.assert_not_called()

    def test_converter_setup_failure_closes_connection_and_reports_safe_stage(self):
        error = RuntimeError('private-converter-diagnostic')
        self.connection.add_output_converter.side_effect = error
        reports = []
        with self.assertRaises(RuntimeError) as caught:
            self.query(typed_timestamps=True, on_complete=reports.append)
        self.assertIs(caught.exception, error)
        self.connection.close.assert_called_once_with()
        self.connection.cursor.assert_not_called()
        self.assertEqual(reports[0]['failure_stage'], 'converter_setup')
        self.assertEqual(reports[0]['outcome'], 'error')
        self.assertNotIn('private-', str(reports))

    def test_invalid_converter_option_fails_before_connecting(self):
        for value in (None, 1, 'true'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.query(typed_timestamps=value)
        self.connect.assert_not_called()

    def test_empty_results_retain_legacy_shapes_without_column_metadata(self):
        for one_row, expected in ((False, []), (True, {})):
            with self.subTest(one_row=one_row):
                self.configure_resources()
                self.cursor.description = None
                self.cursor.fetchall.side_effect = None
                self.cursor.fetchall.return_value = []
                self.cursor.fetchone.side_effect = None
                self.cursor.fetchone.return_value = None
                self.assertEqual(self.query(one_row=one_row), expected)
                self.assert_resources_closed()

    def test_result_sets_returns_every_result_of_a_batch_in_order(self):
        names = iter([[('a',)], [('b',), ('c',)], [('d',)]])
        self.cursor.description = next(names)
        self.cursor.fetchall.side_effect = [[(1,), (2,)], [], [(3,)]]

        def nextset():
            self.cursor.description = next(names, None)
            return self.cursor.description is not None
        self.cursor.nextset.side_effect = nextset
        reports = []
        self.assertEqual(self.query(result_sets=True, on_complete=reports.append), [[{'a': 1}, {'a': 2}], [], [{'d': 3}]])
        self.assertEqual((reports[0]['outcome'], reports[0]['rows']), ('ok', 3))
        self.cursor.close.assert_called_once_with()
        self.connection.close.assert_called_once_with()

    def test_an_error_after_the_first_result_fails_the_batch_and_closes_it(self):
        self.cursor.nextset.side_effect = pyodbc.ProgrammingError('42000', 'private-diagnostic')
        reports = []
        with self.assertRaises(pyodbc.ProgrammingError):
            self.query(result_sets=True, on_complete=reports.append)
        self.assertEqual((reports[0]['outcome'], reports[0]['rows'], reports[0]['failure_stage']), ('error', None, 'fetch'))
        self.cursor.close.assert_called_once_with()
        self.connection.close.assert_called_once_with()

    def test_one_result_is_read_without_asking_for_another(self):
        self.query()
        self.cursor.nextset.assert_not_called()

    def test_invalid_result_set_options_fail_before_connecting(self):
        for options in ({'result_sets': 1}, {'result_sets': None}, {'result_sets': True, 'one_row': True}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.query(**options)
        self.connect.assert_not_called()

    def test_parameters_are_bound_without_interpolation(self):
        value = "a'; DROP TABLE example; --"
        self.query('package-info.sql', [value])
        sql, parameters = self.cursor.execute.call_args.args
        self.assertEqual(sql, load_query('package-info.sql'))
        self.assertNotIn(value, sql)
        self.assertEqual(parameters, (value,))
        self.assert_resources_closed()

    def test_declared_parameters_preserve_nulls_and_every_nonnull_value(self):
        values = [None, "private-quote' %_[~ 東京", '😀' * 130, '<b>' + 'x' * 5000 + '</b>',
                  '2026-10-15T12:00:00.1234567+05:45', 2**63 - 1, -(2**31), 0,
                  Decimal('12345678901234567890.1234567'), False, b'', None]
        for declared in (False, True):
            with self.subTest(declared=declared):
                self.configure_resources()
                reports = []
                self.query(parameters=iter(values), declared_parameters=declared, on_complete=reports.append)
                sql, bound = self.cursor.execute.call_args.args
                self.assertEqual(sql, load_query('engine-info.sql'))
                self.assertEqual(len(bound), len(values))
                for actual, original in zip(bound, values):
                    self.assertIs(actual, pyodbc.BinaryNull if declared and original is None else original)
                self.assertIsNone(values[0])
                self.assertIsNone(values[-1])
                self.assertEqual(reports[0]['outcome'], 'ok')
                self.assertNotIn('private-', str(reports) + sql)
                self.cursor.setinputsizes.assert_not_called()
                self.assert_resources_closed()

    def test_autocommit_is_the_caller_s_choice(self):
        self.query(autocommit=True)
        self.connect.assert_called_once_with('synthetic connection', timeout=10, autocommit=True)
        self.assert_resources_closed()

    def test_boolean_options_are_checked_before_connecting(self):
        for option in ('declared_parameters', 'autocommit'):
            for value in (None, 0, 1, 'true', (), []):
                with self.subTest(option=option, value=value), self.assertRaisesRegex(ValueError, option):
                    self.query(**{option: value})
        self.connect.assert_not_called()

    def test_declared_parameter_failure_or_cancellation_preserves_primary_and_closes_both(self):
        for error in (pyodbc.Error('HYT00', 'private-query-canary'), KeyboardInterrupt('private-cancel-canary')):
            with self.subTest(error=type(error).__name__):
                self.configure_resources()
                self.cursor.execute.side_effect = error
                self.cursor_close_error = RuntimeError('private-close-canary')
                self.connection.close_error = RuntimeError('private-close-canary')
                reports = []
                with self.assertRaises(type(error)) as caught:
                    self.query(parameters=(None,), declared_parameters=True, on_complete=reports.append)
                self.assertIs(caught.exception, error)
                self.assertIs(self.cursor.execute.call_args.args[1][0], pyodbc.BinaryNull)
                self.assertEqual(reports[0]['failure_stage'], 'execute')
                self.assertEqual(reports[0]['outcome'], 'error' if isinstance(error, Exception) else 'cancelled')
                self.assertTrue(reports[0]['cleanup_failed'])
                self.assertNotIn('private-', str(reports))
                self.assert_resources_closed()

    def test_odbc_values_are_preserved_without_display_or_json_conversion(self):
        values = (9007199254740993, Decimal('1.250'), datetime(2026, 10, 12, tzinfo=timezone.utc), True, None)
        names = ('id', 'duration', 'timestamp', 'flag', 'end_time')
        self.cursor.description = [(name,) for name in names]
        self.cursor.fetchone.side_effect = None
        self.cursor.fetchone.return_value = values
        result = self.query(one_row=True)
        self.assertEqual(result, dict(zip(names, values)))
        self.assertIs(result['duration'], values[1])
        self.assertIs(result['timestamp'], values[2])
        self.assert_resources_closed()

    def test_connect_failure_does_not_close_unacquired_resources(self):
        error = pyodbc.OperationalError('HYT00', 'synthetic login timeout')
        self.connect.side_effect = error
        with self.assertRaises(pyodbc.OperationalError) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.connection.close.assert_not_called()
        self.cursor.close.assert_not_called()

    def test_query_timeout_configuration_failure_closes_connection(self):
        error = pyodbc.Error('synthetic timeout configuration failure')
        self.connection.timeout_error = error
        with self.assertRaises(pyodbc.Error) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.connection.cursor.assert_not_called()
        self.cursor.close.assert_not_called()
        self.connection.close.assert_called_once_with()

    def test_cursor_creation_failure_closes_connection(self):
        error = pyodbc.Error('synthetic cursor creation failure')
        self.connection.cursor.side_effect = error
        with self.assertRaises(pyodbc.Error) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.cursor.close.assert_not_called()
        self.connection.close.assert_called_once_with()

    def test_execute_and_fetch_failures_close_both_resources(self):
        for stage in ('execute', 'fetchall', 'fetchone'):
            with self.subTest(stage=stage):
                self.configure_resources()
                error = pyodbc.OperationalError('HYT00', 'synthetic query failure')
                getattr(self.cursor, stage).side_effect = error
                with self.assertRaises(pyodbc.OperationalError) as caught:
                    self.query(one_row=stage == 'fetchone')
                self.assertIs(caught.exception, error)
                self.assert_resources_closed()

    def test_row_mapping_failures_close_both_resources(self):
        for one_row in (False, True):
            with self.subTest(one_row=one_row):
                self.configure_resources()
                self.cursor.description = [()]
                with self.assertRaises(IndexError):
                    self.query(one_row=one_row)
                self.assert_resources_closed()

    def test_cancellation_still_closes_both_resources(self):
        error = KeyboardInterrupt('synthetic cancellation')
        self.cursor.execute.side_effect = error
        with self.assertRaises(KeyboardInterrupt) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.assert_resources_closed()

    def test_cleanup_failures_do_not_replace_original_query_failure(self):
        error = pyodbc.OperationalError('HYT00', 'synthetic primary failure')
        self.cursor.execute.side_effect = error
        self.cursor_close_error = pyodbc.Error('synthetic cursor close failure')
        self.connection.close_error = pyodbc.Error('synthetic connection close failure')
        with self.assertRaises(pyodbc.OperationalError) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.assert_resources_closed()

    def test_cursor_close_failure_still_closes_connection_and_fails_operation(self):
        error = pyodbc.Error('synthetic cursor close failure')
        self.cursor_close_error = error
        self.connection.close_error = pyodbc.Error('synthetic second close failure')
        with self.assertRaises(pyodbc.Error) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.assert_resources_closed()

    def test_connection_close_failure_is_not_reported_as_success(self):
        error = pyodbc.Error('synthetic connection close failure')
        self.connection.close_error = error
        with self.assertRaises(pyodbc.Error) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.assert_resources_closed()

    def test_cancellation_during_cursor_close_still_attempts_connection_close(self):
        error = KeyboardInterrupt('synthetic cursor-close cancellation')
        self.cursor_close_error = error
        with self.assertRaises(KeyboardInterrupt) as caught:
            self.query()
        self.assertIs(caught.exception, error)
        self.assert_resources_closed()

    def test_calls_do_not_share_connections_or_cursors(self):
        other_cursor = Mock(description=[('execution_id',), ('label',)])
        other_cursor.fetchall.return_value = [(3, 'second connection')]
        other = ConnectionFixture(other_cursor, [])
        self.connect.side_effect = [self.connection, other]
        self.query()
        result = self.query()
        self.assertEqual(result, [{'execution_id': 3, 'label': 'second connection'}])
        self.assertEqual(self.connect.call_count, 2)
        self.assert_resources_closed()
        other_cursor.close.assert_called_once_with()
        other.close.assert_called_once_with()

    def test_missing_sql_fails_before_connecting(self):
        with self.assertRaises(FileNotFoundError):
            self.query('missing-query.sql')
        self.connect.assert_not_called()

    def test_paths_and_non_sql_names_are_rejected_before_connecting(self):
        for name in ('../engine-info.sql', 'query/engine-info.sql', '..\\engine-info.sql',
                     'C:\\secret.sql', 'engine-info.sql:secret.sql', 'config.cfg', '', None):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.query(name)
        self.connect.assert_not_called()

    def test_invalid_timeouts_fail_before_connecting(self):
        for setting in ('login_timeout', 'query_timeout'):
            for value in (0, -1, True, False, '5', 5.5, None, 2**31):
                with self.subTest(setting=setting, value=value), self.assertRaises(ValueError):
                    self.query(**{setting: value})
        self.connect.assert_not_called()

    def test_query_loads_and_monitor_executes_outside_project_directory(self):
        self.cursor.description = [('server_name',)]
        self.cursor.fetchone.side_effect = None
        self.cursor.fetchone.return_value = ('Synthetic SQL Server',)
        app = create_app({
            'CONNECTION_STRING': {'main': 'synthetic outside-directory connection'},
            'DB_LOGIN_TIMEOUT_SECONDS': 7, 'DB_QUERY_TIMEOUT_SECONDS': 19,
        })
        original_directory = Path.cwd()
        with TemporaryDirectory() as directory:
            try:
                os.chdir(directory)
                with app.app_context():
                    result = monitor().get_engine_info()
            finally:
                os.chdir(original_directory)
        self.assertEqual(result, {'server_name': 'Synthetic SQL Server'})
        self.connect.assert_called_once_with('synthetic outside-directory connection', timeout=7, autocommit=False)
        self.assertEqual(self.connection.timeout, 19)
        self.assert_resources_closed()

    def test_timeout_validation_runs_at_app_construction(self):
        for key in ('DB_LOGIN_TIMEOUT_SECONDS', 'DB_QUERY_TIMEOUT_SECONDS'):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, key):
                create_app({key: 0})
        self.connect.assert_not_called()

    def test_modified_app_timeout_is_revalidated_when_query_runs(self):
        app = create_app({})
        app.config['DB_QUERY_TIMEOUT_SECONDS'] = 0
        with app.app_context(), self.assertRaisesRegex(ValueError, 'DB_QUERY_TIMEOUT_SECONDS'):
            monitor().get_engine_info()
        self.connect.assert_not_called()

    def test_utf8_sql_with_bom_loads_without_losing_unicode(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'query').mkdir()
            (root / 'query' / 'unicode.sql').write_text('\ufeffSELECT N\'Ω\';\n', encoding='utf-8')
            with patch('dashboard.db.files', return_value=root):
                self.assertEqual(load_query('unicode.sql'), "SELECT N'Ω';\n")
        self.connect.assert_not_called()


if __name__ == '__main__':
    unittest.main()
