"""Execute the event statements with a step's path against temporary sources.

Which errors belong to the step is checked against an independent Python control, with and without a search, in
both orders and directions, page by page.
"""
import os
from pathlib import Path
import unittest

import pyodbc

from dashboard import create_app
from dashboard.db import load_query
from dashboard.timestamps import SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset, sql_timestamp


CONFIG = os.environ.get('SSIS_DASHBOARD_NATIVE_TEST_CONFIG')
EXECUTION = 7
STEP = '\\Main\\Load'
# At the step, in it and in its iterations; then what only looks alike: a longer name, another case, spaces at the end.
WITHIN = (STEP, STEP + '\\Copy', STEP + '[1]', STEP + '[12]\\Copy', STEP + '\\', STEP + '\\[x')
OUTSIDE = (STEP + ' copy', STEP + ' ', STEP + ' \\Copy', STEP + 'er', STEP + '\u3000', '\\main\\load', '\\MAIN\\LOAD\\Copy', '\\Main',
           '\\Main\\Load each', '\\Main\\Loa', '\\Other' + STEP, '\\Main\\Lo\u00e4d', '', None)
SOURCES = """
CREATE TABLE #event_executions(execution_id bigint PRIMARY KEY);
INSERT #event_executions VALUES(7),(8);
CREATE TABLE #events(event_message_id bigint NULL,operation_id bigint NOT NULL,message_time datetimeoffset(7) NOT NULL,
 event_name nvarchar(1024),message_type smallint NOT NULL,message_source_type smallint,message nvarchar(max),package_name nvarchar(260),
 package_path nvarchar(max),execution_path nvarchar(max) COLLATE SQL_Latin1_General_CP1_CI_AS,message_source_name nvarchar(4000),
 subcomponent_name nvarchar(4000));
"""


def beneath(path, step):
    return path is not None and (path == step or path.startswith((step + '\\', step + '[')))


@unittest.skipUnless(CONFIG, 'Set SSIS_DASHBOARD_NATIVE_TEST_CONFIG to run native SQL tests.')
class EventPathSQLTests(unittest.TestCase):
    def setUp(self):
        app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(CONFIG).resolve()))
        self.connection = pyodbc.connect(app.config['CONNECTION_STRING']['main'], timeout=5, autocommit=True)
        self.addCleanup(self.connection.close)
        self.connection.timeout = 30
        self.connection.add_output_converter(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        self.cursor = self.connection.cursor()
        self.cursor.execute(SOURCES)
        self.events = []
        for number in range(3):
            for path in (*WITHIN, *OUTSIDE):
                for operation in (EXECUTION, 8):
                    identifier = len(self.events) + 1
                    name = ('OnError', 'OnWarning', 'OnError')[number]
                    message = 'needle' if number == 2 else 'other'
                    self.events.append((identifier, operation, f'2026-12-27T00:00:{identifier * 7 % 60:02}+00:00', name, 120 if name == 'OnError' else 110, 40, message,
                                        'Main.dtsx', '\\Package', path, 'Task', None))
        # An error by name alone is in neither list of errors.
        self.events.append((len(self.events) + 1, EXECUTION, '2026-12-27T00:01:00+00:00', 'OnError', 110, 40, 'other', 'Main.dtsx',
                            '\\Package', STEP, 'Task', None))
        # A step whose name ends in a character of two units.
        self.paired = '\\Main\\Load \U0001f600'
        for path in (self.paired, self.paired + '\\Copy', self.paired + '[2]', self.paired + 'x', self.paired[:-1] + '\U0001f601'):
            self.events.append((len(self.events) + 1, EXECUTION, '2026-12-27T00:01:00+00:00', 'OnError', 120, 40, 'other', 'Main.dtsx',
                                '\\Package', path, 'Task', None))
        # The longest path a request may name, and one that only the last unit tells from it.
        self.longest = '\\' + 'x' * 3999
        for path in (self.longest, self.longest + '\\y', self.longest + 'z', self.longest[:-1]):
            self.events.append((len(self.events) + 1, EXECUTION, '2026-12-27T00:01:00+00:00', 'OnError', 120, 40, 'other', 'Main.dtsx',
                                '\\Package', path, 'Task', None))
        self.cursor.executemany('INSERT #events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', self.events)

    def query(self, name, parameters):
        sql = load_query(f'api-events-{name}.sql').replace('catalog.event_messages', '#events').replace('catalog.executions', '#event_executions')
        self.cursor.execute(sql, [pyodbc.BinaryNull if value is None else value for value in parameters])
        while self.cursor.description is None:
            self.assertTrue(self.cursor.nextset())
        columns = [column[0] for column in self.cursor.description]
        return [dict(zip(columns, row)) for row in self.cursor.fetchall()]

    def walk(self, path, *, kind=1, search=None, by_time=1, descending=0, take=4):
        upper = self.query('fence', (EXECUTION, kind, search, path))[0]['upper_id']
        found, last, last_time = [], None, None
        while upper is not None:
            rows = [row for row in self.query('page', (EXECUTION, take, upper, last, last_time, by_time, descending, kind, search, path))
                    if not row['page_empty']]
            found += [row['event_id'] for row in rows]
            if len(rows) < take:
                break
            last, last_time = rows[-1]['event_id'], sql_timestamp(rows[-1]['message_time']) if by_time else None
        return upper, found

    def expected(self, path, *, kind=1, search=None, by_time=1, descending=0):
        rows = [event for event in self.events if event[1] == EXECUTION and (path is None or beneath(event[9], path))
                and (kind == 0 or event[3] == 'OnError' and event[4] == 120) and (search is None or search in event[6])]
        rows.sort(key=lambda event: (event[2], event[0]) if by_time else event[0], reverse=bool(descending))
        return max((event[0] for event in rows), default=None), [event[0] for event in rows]

    def test_a_path_takes_the_step_and_what_it_holds_by_exact_text(self):
        self.assertEqual(self.walk(None, kind=0), self.expected(None, kind=0))
        for path in (None, STEP, STEP + ' ', STEP + '[1]', STEP + '[12]', '\\main\\load', '\\Main', '\\Main\\Nothing', self.paired, self.longest,
                     self.longest[:-1]):
            with self.subTest(path=path and path[:20], length=path and len(path)):
                for kind in (1, 0):
                    self.assertEqual(self.walk(path, kind=kind), self.expected(path, kind=kind))
        self.assertEqual({self.events[identifier - 1][9] for identifier in self.walk(STEP)[1]}, set(WITHIN))

    def test_the_path_goes_with_search_order_and_paging(self):
        for changes in ({'search': 'needle'}, {'by_time': 0}, {'by_time': 0, 'descending': 1}, {'descending': 1},
                        {'search': 'needle', 'descending': 1}):
            for path in (STEP, STEP + '[12]'):
                with self.subTest(path=path, **changes):
                    found = self.walk(path, **changes)
                    self.assertEqual(found, self.expected(path, **changes))
                    self.assertTrue(found[1])

    def test_an_event_without_an_id_counts_only_where_its_path_belongs(self):
        self.cursor.execute("INSERT #events SELECT NULL,7,'2026-12-27T00:00:00+00:00','OnError',120,40,N'other',N'Main.dtsx',N'\\Package',"
                            "N'\\Main\\Load each',N'Task',NULL")
        for path, flag in ((None, True), ('\\Main\\Load each', True), (STEP, False)):
            self.assertIs(self.query('fence', (EXECUTION, 1, None, path))[0]['has_unidentified_events'], flag, path)
            row = self.query('page', (EXECUTION, 4, 1000, None, None, 1, 0, 1, None, path))[0]
            self.assertIs(row['has_unidentified_events'], flag, path)


if __name__ == '__main__':
    unittest.main()
