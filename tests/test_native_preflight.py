"""The native tests' preflight: which service it reads and what it reports, without SQL Server."""

import io
import subprocess
import unittest
from unittest.mock import patch

import pyodbc

from tests.native import preflight


LOCAL = r'DRIVER={ODBC Driver 17 for SQL Server};SERVER=lpc:.\DEV;DATABASE=SSISDB;PWD=private-value;'


class NativePreflightTests(unittest.TestCase):
    def setUp(self):
        self.connect = self.enterContext(patch('pyodbc.connect'))

    def test_only_a_local_named_or_default_instance_has_a_service(self):
        with patch('socket.gethostname', return_value='Workstation'):
            for server, service in ((r'lpc:.\DEV', 'MSSQL$DEV'), (r'{(local)\DEV}', 'MSSQL$DEV'), ('localhost', 'MSSQLSERVER'),
                                    (r'WORKSTATION\DEV', 'MSSQL$DEV'), (r'elsewhere\DEV', None), ('tcp:localhost,1433', None),
                                    (r'np:\\.\pipe\MSSQL$DEV\sql\query', None)):
                with self.subTest(server=server):
                    self.assertEqual(preflight.local_service(f'DATABASE=SSISDB;Server={server};'), service)
        self.assertIsNone(preflight.local_service('DSN=Private;'))

    def test_a_string_that_does_not_name_one_server_for_certain_names_none(self):
        for string in (r'SERVER=.\DEV;ADDRESS=elsewhere\DEV;', r'SERVER=.\A;Server=.\B', r'PWD=a{b;SERVER=.\DEV;', r'PWD={open;SERVER=.\DEV;',
                       r'PWD={a}b;SERVER=.\DEV', r'nonsense;SERVER=.\DEV', ''):
            with self.subTest(string=string):
                self.assertIsNone(preflight.local_service(string))
        for string in (r'SERVER=.\DEV', r'; ;PWD={a}};SERVER=x;b=};SERVER = {.\DEV} ;', r'PWD=;UID=x;server=.\DEV;;'):
            with self.subTest(string=string):
                self.assertEqual(preflight.local_service(string), 'MSSQL$DEV')

    def test_a_password_in_braces_reaches_neither_the_service_query_nor_the_output(self):
        string = r'DRIVER={ODBC Driver 17 for SQL Server};UID=demo;PWD={prefix;SERVER=.\private-value};SERVER=%s;DATABASE=SSISDB;'
        stopped = subprocess.CompletedProcess([], 0, 'STATE : 1')
        for server, queries in ((r'elsewhere\DEV', []), (r'.\DEV', [['sc.exe', 'query', 'MSSQL$DEV']])):
            with (self.subTest(server=server), patch.object(preflight, 'create_app') as app, patch('sys.stderr', io.StringIO()) as stderr,
                  patch('subprocess.run', return_value=stopped) as run):
                app.return_value.config = {'CONNECTION_STRING': {'main': string % server}}
                self.connect.side_effect = pyodbc.OperationalError('08001', 'private-value')
                self.assertEqual(preflight.main(['ignored.cfg']), 1)
                self.assertEqual([call.args[0] for call in run.call_args_list], queries)
                self.assertNotIn('private-value', stderr.getvalue())

    def test_the_state_is_read_by_number_and_a_missing_service_has_none(self):
        for output, state in (('\n        STATE              : 1  STOPPED \n', 'stopped'), ('        STATE : 4  X\n', 'running'),
                              ('[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\n', None)):
            with self.subTest(state=state), patch('subprocess.run', return_value=subprocess.CompletedProcess([], 0, output)):
                self.assertEqual(preflight.service_state('MSSQL$DEV'), state)
        with patch('subprocess.run', side_effect=FileNotFoundError):
            self.assertIsNone(preflight.service_state('MSSQL$DEV'))

    def test_a_service_that_is_not_running_is_reported_without_a_connection(self):
        for state, text in (('stopped', "Start-Service 'MSSQL$DEV'"), ('starting', 'Try again')):
            with self.subTest(state=state), patch.object(preflight, 'service_state', return_value=state):
                self.assertIn(text, preflight.problem(LOCAL))
        self.connect.assert_not_called()

    def test_the_connection_decides_when_the_service_runs_or_cannot_be_read(self):
        for state in ('running', None):
            with self.subTest(state=state), patch.object(preflight, 'service_state', return_value=state):
                self.connect.side_effect = None
                self.assertIsNone(preflight.problem(LOCAL))
                self.connect.side_effect = pyodbc.OperationalError('08001', 'private-value')
                reason = preflight.problem(LOCAL)
                self.assertIn('08001', reason)
                self.assertNotIn('private-value', reason)
        self.connect.return_value.close.assert_called()


if __name__ == '__main__':
    unittest.main()
