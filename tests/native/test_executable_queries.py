"""Opt-in SSISDB executable paging in every order, with transaction-rolled-back catalog rows.

Requires a disposable local SSISDB and permission to insert internal executable and statistics rows. Identity
allocations are not rolled back; no reseed or permission change is attempted. This exercises the public views.
"""

from functools import cmp_to_key
import os
from pathlib import Path
import unittest
from uuid import uuid4

import pyodbc

from dashboard import create_app
from dashboard.db import load_query
from dashboard.timestamps import SQL_SS_TIMESTAMPOFFSET, as_timestamp, decode_datetimeoffset, sql_timestamp


CONFIG = os.environ.get('SSIS_DASHBOARD_NATIVE_TEST_CONFIG')
ORDERS = {'statistics_id': 0, 'started_at': 1, 'ended_at': 2, 'duration_seconds': 3, 'result': 4, 'name': 5}
BOUND = 32769  # UTF-16 units the SQL keeps of each path; the fixture's long paths are ASCII.


def ticks(value):
    return None if value is None else as_timestamp(value).utc_ticks


def duration(row):
    """Exact 100-ns ticks from Python's own timestamps, independent of the SQL: NULL without both times or for an
    end before its start."""
    if row['started_at'] is None or row['ended_at'] is None:
        return None
    value = ticks(row['ended_at']) - ticks(row['started_at'])
    return None if value < 0 else value


KEYS = {'started_at': lambda r: ticks(r['started_at']), 'ended_at': lambda r: ticks(r['ended_at']),
        'duration_seconds': duration, 'result': lambda r: r['execution_result']}


@unittest.skipUnless(CONFIG, 'Set SSIS_DASHBOARD_NATIVE_TEST_CONFIG to run native SQL tests.')
class ExecutableSQLTests(unittest.TestCase):
    def setUp(self):
        app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(CONFIG).resolve()))
        self.connection = pyodbc.connect(app.config['CONNECTION_STRING']['main'], timeout=5, autocommit=False)
        self.connection.add_output_converter(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        self.addCleanup(self.connection.close)
        self.addCleanup(self.connection.rollback)
        self.connection.timeout = 60
        self.cursor = self.connection.cursor()
        self.addCleanup(self.cursor.close)
        self.cursor.execute('SET NOCOUNT ON; BEGIN TRANSACTION;')
        self.prefix = '__s3_' + uuid4().hex[:8]

    def rows(self, sql, parameters=()):
        self.cursor.execute(sql, tuple(pyodbc.BinaryNull if value is None else value for value in parameters))
        while self.cursor.description is None:
            self.assertTrue(self.cursor.nextset())
        names = [column[0] for column in self.cursor.description]
        return [dict(zip(names, row)) for row in self.cursor.fetchall()]

    def insert_executable(self, name, package_path):
        return self.rows("""
SET NOCOUNT ON;
INSERT internal.executables (project_id, project_version_lsn, package_name, executable_name, executable_guid, package_path)
SELECT TOP (1) project_id, project_version_lsn, package_name, ?, NEWID(), ?
FROM internal.executables ORDER BY executable_id DESC;
SELECT CONVERT(bigint, SCOPE_IDENTITY()) AS executable_id;
""", (name, package_path))[0]['executable_id']

    def insert_statistics(self, execution_id, executable_id, path, started, ended, result):
        # Times are datetimeoffset literals (offset included) or None.
        return self.rows("""
SET NOCOUNT ON;
INSERT internal.executable_statistics (execution_id, executable_id, execution_path, start_time, end_time, execution_result)
VALUES (?, ?, ?, CONVERT(datetimeoffset(7), ?), CONVERT(datetimeoffset(7), ?), ?);
SELECT CONVERT(bigint, SCOPE_IDENTITY()) AS statistics_id;
""", (execution_id, executable_id, path, started, ended, result))[0]['statistics_id']

    def page(self, execution_id, limit, upper, sort, descending, last=None, filters=(None, 0, None)):
        """One page; `last` is the previous page's last row, whose key binds as the API binds it."""
        order = ORDERS[sort]
        last_id = last_time = last_number = last_null = None
        if last is not None:
            last_id, last_null = last['statistics_id'], 0
            if sort in ('started_at', 'ended_at'):
                value = last[sort]
                last_time, last_null = (None, 1) if value is None else (sql_timestamp(as_timestamp(value)), 0)
            elif sort == 'duration_seconds':
                if last['started_at'] is None or last['ended_at'] is None:
                    last_null = 1
                else:
                    ticks = as_timestamp(last['ended_at']).utc_ticks - as_timestamp(last['started_at']).utc_ticks
                    last_number, last_null = (None, 1) if ticks < 0 else (ticks, 0)
            elif sort == 'result':
                value = last['execution_result']
                last_number, last_null = (None, 1) if value is None else (value, 0)
        rows = self.rows(load_query('api-executables-page.sql'),
                         (execution_id, limit + 1, upper, last_id, last_time, last_number, last_null, order, int(descending),
                          *filters))
        self.assertLessEqual(len(rows), limit + 1)
        self.assertEqual({row['execution_id'] for row in rows}, {execution_id})
        missing = {row['anchor_missing'] for row in rows}
        self.assertEqual(len(missing), 1)
        if rows[0]['page_empty']:
            self.assertEqual(len(rows), 1)
            return [], bool(rows[0]['anchor_missing'])
        self.assertTrue(all(not row['page_empty'] for row in rows))
        return rows, bool(rows[0]['anchor_missing'])

    def expected(self, execution_id, upper, sort, descending):
        """The rows in the order, projected: names sort under the catalog's own collation in SQL; the other keys in
        Python (exact ticks, codes), missing keys last, the ID in the order's direction breaking ties."""
        direction = 'DESC' if descending else 'ASC'
        order_by = (f'CASE WHEN e.executable_name IS NULL THEN 1 ELSE 0 END, e.executable_name {direction}, '
                    f's.statistics_id {direction}' if sort == 'name' else 's.statistics_id')
        rows = self.rows(f"""
SELECT s.statistics_id, s.executable_id, e.executable_name AS name, e.package_name, e.package_path, s.execution_path,
       s.start_time AS started_at, s.end_time AS ended_at, s.execution_result
FROM catalog.executable_statistics AS s
LEFT JOIN catalog.executables AS e ON e.execution_id = s.execution_id AND e.executable_id = s.executable_id
WHERE s.execution_id = ? AND s.statistics_id <= ? ORDER BY {order_by};""", (execution_id, upper))
        if sort != 'name':
            key = KEYS.get(sort, lambda r: r['statistics_id'])
            sign = -1 if descending else 1
            def compare(a, b):
                x, y = key(a), key(b)
                if (x is None) != (y is None):
                    return 1 if x is None else -1
                if x is not None and x != y:
                    return sign * (1 if x > y else -1)
                return sign * (1 if a['statistics_id'] > b['statistics_id'] else -1)
            rows = sorted(rows, key=cmp_to_key(compare))
        return [self.projected({**row, 'package_path': row['package_path'] and row['package_path'][:BOUND],
                                'execution_path': row['execution_path'] and row['execution_path'][:BOUND]}) for row in rows]

    @staticmethod
    def projected(row):
        return (row['statistics_id'], row['executable_id'], row['name'], row['package_name'], row['package_path'],
                row['execution_path'], ticks(row['started_at']), ticks(row['ended_at']), row['execution_result'])

    def matching(self, rows, filters):
        """The projected rows that the filters take; the fixture's text folds case the same way in Python."""
        result, unrecorded, q = filters
        return [row for row in rows if (result is None or row[8] == result) and not (unrecorded and row[8] is not None)
                and (q is None or any(q.lower() in (row[index] or '').lower() for index in (2, 3, 5)))]

    def test_filtered_pages_walk_every_order_both_directions(self):
        execution_id = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;""")[0]['execution_id']
        stem, base = self.prefix, '2026-12-01T10:00:0'
        names = [stem + ' Load', stem + ' load ', None, stem + ' 100% [x]', stem + ' Copy']
        executables = [self.insert_executable(name, f'\\Package\\{i}') for i, name in enumerate(names)]
        paths = [f'\\Package\\{stem}\\Each[{{}}]\\Task', f'\\Package\\{stem}\\LOAD{{}}', None]
        for i in range(30):
            started = None if i % 9 == 0 else f'{base}{i * 7 % 5}.0000000+00:00'
            ended = None if i % 7 == 0 else f'{base}{i * 7 % 5 + i % 4 - 1 if i * 7 % 5 else 4}.0000001+00:00'
            path = paths[i % 3]
            self.insert_statistics(execution_id, executables[i % 5], path and path.format(i), started, ended, (0, 1, None, 3, -5)[i % 5 if i % 2 else 1])
        upper = self.rows(load_query('api-executables-fence.sql'), (execution_id,))[0]['upper_id']
        cases = ((1, 0, None), (None, 1, None), (3, 0, None), (None, 0, stem), (None, 0, 'LOAD'), (1, 0, 'each['), (None, 0, '100% [X]'),
                 (None, 0, '%'), (None, 1, stem.upper()), (2, 0, stem), (None, 0, 'nothing \u5f71'))
        for sort in ORDERS:
            for descending in (False, True):
                everything = self.expected(execution_id, upper, sort, descending)
                # Every filter in one order, and three of them in all.
                for filters in cases if (sort, descending) == ('started_at', False) else cases[4:7]:
                    with self.subTest(sort=sort, descending=descending, filters=filters):
                        expected, actual, last = self.matching(everything, filters), [], None
                        for _ in range(len(expected) // 6 + 2):
                            rows, missing = self.page(execution_id, 6, upper, sort, descending, last, filters)
                            self.assertFalse(missing)
                            actual += rows[:6]
                            if len(rows) <= 6:
                                break
                            last = rows[5]
                        self.assertEqual([self.projected(row) for row in actual], expected)
        self.assertEqual([bool(self.matching(everything, filters)) for filters in cases], [True] * 9 + [False] * 2)
        # A name order goes on from a row that matches no longer, but not from one that is gone.
        first = self.page(execution_id, 1, upper, 'name', False, None, (1, 0, stem))[0][0]
        self.cursor.execute('UPDATE internal.executable_statistics SET execution_result = 0 WHERE statistics_id = ?;', first['statistics_id'])
        rows, missing = self.page(execution_id, 1, upper, 'name', False, first, (1, 0, stem))
        self.assertEqual((bool(rows), missing), (True, False))
        self.cursor.execute('DELETE internal.executable_statistics WHERE statistics_id = ?;', first['statistics_id'])
        self.assertEqual(self.page(execution_id, 1, upper, 'name', False, first, (1, 0, stem)), ([], True))

    def test_executable_pages_walk_every_order_both_directions_and_report_a_vanished_name_anchor(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        stem = self.prefix
        names = [stem + ' Task', stem + ' task', stem + ' Task ', None, stem + ' Ä', stem + ' a', 'x' * 3980 + stem,
                 stem + ' Task']
        # One package path and one execution path run past the SQL's bound.
        executables = [self.insert_executable(name, 'q' * 40000 if i == 2 else f'\\Package\\{stem}\\{i}')
                       for i, name in enumerate(names)]
        # Instants repeat under different offsets; ends tie; one end precedes its start; durations of zero, across a
        # second boundary, 100 ns apart and over 292 years (past a nanosecond BIGINT); results cover NULL and the
        # smallint extremes.
        base = '2026-12-01T10:00:00'
        timings = [(f'{base}.1234567+00:00', f'{base}.9234567+00:00'), (f'2026-12-01T18:00:00.1234567+08:00', None),
                   (None, None), (f'{base}.5000000-05:00', f'{base}.4000000-05:00'),
                   (f'{base}.0000001+00:00', f'{base}.8000001+00:00'), (f'{base}.1234567+00:00', f'{base}.9234567+00:00'),
                   (f'{base}.2000000+00:00', f'2026-12-01T19:00:00.9234567+09:00'), (None, f'{base}.3000000+00:00'),
                   (f'{base}.5000000+00:00', f'2026-12-01T05:00:00.5000000-05:00'),
                   (f'{base}.9999999+00:00', '2026-12-01T10:00:01.0000001+00:00'),
                   (f'{base}.0000000+00:00', '2026-12-01T10:00:01.0000000+00:00'),
                   (f'{base}.0000000+00:00', '2026-12-01T10:00:01.0000001+00:00'),
                   ('1700-01-01T00:00:00.0000000+00:00', f'{base}.0000000+00:00'),
                   ('1700-01-01T00:00:00.0000001+00:00', f'{base}.0000000+00:00')]
        results = [0, None, -32768, 32767, 1, 0, None, 3]
        ids = []
        for i in range(2 * len(timings)):
            started, ended = timings[i % len(timings)]
            path = 'p' * 40000 if i == 5 else f'\\Package\\{stem}\\Task{i}'
            ids.append(self.insert_statistics(execution_id, executables[i % len(executables)], path, started, ended,
                                              results[(i * 5) % len(results)]))
        upper = self.rows(load_query('api-executables-fence.sql'), (execution_id,))[0]['upper_id']
        self.assertEqual(upper, max(ids))
        later = self.insert_statistics(execution_id, executables[0], '\\Package\\later', timings[0][0], timings[0][1], 0)
        for sort in ORDERS:
            for descending in (False, True):
                expected = self.expected(execution_id, upper, sort, descending)
                for limit in (1, 2, 3):
                    with self.subTest(sort=sort, descending=descending, limit=limit):
                        actual, last = [], None
                        for _ in range(len(expected) // limit + 2):
                            rows, missing = self.page(execution_id, limit, upper, sort, descending, last)
                            self.assertFalse(missing)
                            # Whole rows, the look-ahead row included.
                            position = len(actual)
                            self.assertEqual([self.projected(row) for row in rows], expected[position:position + len(rows)])
                            actual += rows[:limit]
                            if len(rows) <= limit:
                                break
                            last = rows[limit - 1]
                        else:
                            self.fail('Unbounded or non-progressing executable cursor chain.')
                        self.assertEqual([self.projected(row) for row in actual], expected)
                        self.assertNotIn(later, [row['statistics_id'] for row in actual])
                        self.assertEqual(self.page(execution_id, limit, upper, sort, descending, actual[-1]), ([], False))
        # A name page reads its anchor by ID: a deleted row, a later row and the BIGINT maximum are missing anchors;
        # the other orders carry their key and continue.
        # The newest row is one of these, whatever names the execution has of its own.
        anchor = self.page(execution_id, 1, upper, 'statistics_id', True)[0][0]
        self.assertIn(anchor['statistics_id'], ids)
        before = {sort: self.expected(execution_id, upper, sort, False) for sort in ORDERS}
        self.cursor.execute('DELETE internal.executable_statistics WHERE statistics_id = ?;', anchor['statistics_id'])
        for sort in ORDERS:
            with self.subTest(deleted=sort):
                rows, missing = self.page(execution_id, 2, upper, sort, False, anchor)
                self.assertEqual(missing, sort == 'name')
                position = [key[0] for key in before[sort]].index(anchor['statistics_id'])
                following = [] if sort == 'name' else before[sort][position + 1:position + 4]
                self.assertEqual([self.projected(row) for row in rows], following)
        for identifier in (later, 2**63 - 1):
            rows, missing = self.page(execution_id, 2, upper, 'name', True, {**anchor, 'statistics_id': identifier})
            self.assertEqual((rows, missing), ([], True))


if __name__ == '__main__':
    unittest.main()
