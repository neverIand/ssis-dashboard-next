"""The packages statements over connection-local sources, against an independent reckoning in Python.

Both forms in which the batches read the view run here: the one for who sees every execution and the one with hints.
"""
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import random
import re
import unittest

import pyodbc

from dashboard import create_app
from dashboard.db import load_query, tracked_xml
from dashboard.packages import SORTS
from dashboard.timestamps import SQL_SS_TIMESTAMPOFFSET, TICKS_PER_SECOND, as_timestamp, decode_datetimeoffset, sql_timestamp


CONFIG = os.environ.get('SSIS_DASHBOARD_NATIVE_TEST_CONFIG')
END = datetime(2026, 10, 30, tzinfo=timezone.utc)
RANK = {4: 0, 6: 0, 2: 2, 7: 3}
SOURCES = """
SET NOCOUNT ON;
CREATE TABLE #sample_executions (
    execution_id bigint PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
    project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT, status int,
    created_time datetimeoffset(7), start_time datetimeoffset(7), end_time datetimeoffset(7));
CREATE TABLE #sample_messages (
    event_message_id bigint NULL, operation_id bigint, message_type smallint, event_name nvarchar(1024) COLLATE DATABASE_DEFAULT,
    message_time datetimeoffset(7), message_source_name nvarchar(4000) COLLATE DATABASE_DEFAULT,
    subcomponent_name nvarchar(4000) COLLATE DATABASE_DEFAULT, message nvarchar(max) COLLATE DATABASE_DEFAULT);
"""
ticks = lambda value: None if value is None else as_timestamp(value).utc_ticks  # noqa: E731


def executions():
    """400 runs of 24 packages over 20 days: the same names in two projects and two folders, gaps between the IDs, every
    status, runs without times, ends before their starts, durations that tie, and some created out of the order of IDs."""
    pick = random.Random(20270101)
    rows, identifier = [], 1000
    for index in range(400):
        identifier += pick.choice((1, 1, 2, 7))
        # Packages 20 to 23 stop early, so that they have no run in a short period.
        number = pick.randrange(24) if index < 200 else pick.randrange(20)
        created = END - timedelta(minutes=72 * (400 - index)) + timedelta(minutes=pick.choice((0, 0, 0, -400, 300)))
        status = pick.choice((7, 7, 7, 7, 4, 6, 2, 1, 3, 5, 8, 9))
        started = None if status in (1, 5) else created + timedelta(seconds=pick.choice((0, 1, 30)), microseconds=pick.randrange(3))
        length = timedelta(seconds=pick.choice((0, 5, 5, 60, 3600, 90000, -3)), microseconds=pick.randrange(3))
        rows.append({'id': identifier, 'name': (f'Folder {number % 2}', f'Project {number // 2 % 2}', f'Package {number // 4:02}.dtsx'),
                     'status': status, 'created': created, 'started': started,
                     'ended': None if started is None or status in (2, 8) else started + length})
    return rows


@unittest.skipUnless(CONFIG, 'Set SSIS_DASHBOARD_NATIVE_TEST_CONFIG to run native SQL tests.')
class PackageSQLTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(CONFIG).resolve()))
        cls.connection = pyodbc.connect(app.config['CONNECTION_STRING']['main'], timeout=5)
        cls.addClassCleanup(cls.connection.close)
        cls.connection.timeout = 30
        cls.connection.add_output_converter(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        cls.cursor = cls.connection.cursor()
        cls.cursor.execute(SOURCES)
        cls.executions = executions()
        # One statement a row: an array of parameters would have to settle the type of each NULL first.
        for row in cls.executions:
            times = [None if row[key] is None else sql_timestamp(row[key]) for key in ('created', 'started', 'ended')]
            cls.cursor.execute('INSERT #sample_executions VALUES (?, ?, ?, ?, ?, CONVERT(datetimeoffset(7), ?), '
                               'CONVERT(datetimeoffset(7), ?), CONVERT(datetimeoffset(7), ?));',
                               (row['id'], *row['name'], row['status'], *(pyodbc.BinaryNull if t is None else t for t in times)))

    def run_batch(self, resource, parameters, *, sees_all=True):
        """Every result set; the batch's own temporary tables go with its statement."""
        sql = load_query(resource)
        for source, target in (('catalog.executions', '#sample_executions'), ('catalog.event_messages', '#sample_messages')):
            sql = sql.replace(source, target)
        self.assertNotIn('catalog.', re.sub(r'(?m)--[^\n]*', '', sql))
        sql = sql.replace('IF @sees_all = 1', 'IF 1 = 1' if sees_all else 'IF 1 = 0')
        self.cursor.execute('DROP TABLE IF EXISTS #packages, #rows, #page, #runs, #near, #targets;')
        self.cursor.execute(sql, tuple(pyodbc.BinaryNull if value is None else value for value in parameters))
        results = []
        while True:
            names = [column[0] for column in self.cursor.description]
            results.append([dict(zip(names, row)) for row in self.cursor.fetchall()])
            if not self.cursor.nextset():
                return results

    def parameters(self, days, *, limit=50, skip=0, sort='status', descending=False, statuses=(), names=(None,) * 5):
        return (sql_timestamp(END - timedelta(days=days)), sql_timestamp(END), *names, *statuses, *[None] * (9 - len(statuses)),
                limit, skip, sort, int(descending))

    def packages(self, days, *, names=(None,) * 3, newest=None, sees_all=True):
        """Each package with its runs in the order of their IDs, from the executions that the statement may read: so many of
        them, or for a reader with rights on single runs those of so many IDs."""
        low = END - timedelta(days=days)
        read = [row for row in self.executions if row['created'] < END]
        if newest is not None:
            read = sorted(read, key=lambda row: row['id'])
            read = [row for index, row in enumerate(read) if row['created'] >= low
                    or (index >= len(read) - newest if sees_all else row['id'] > read[-1]['id'] - newest)]
        found = defaultdict(list)
        for row in read:
            if all(name is None or name == value for name, value in zip(names, row['name'])):
                found[row['name']].append(row)
        result = []
        for name, runs in found.items():
            inside = [row for row in runs if row['created'] >= low]
            failed = [row for row in inside if row['status'] in (4, 6)]
            result.append({'name': name, 'all': runs, 'last': (inside or runs)[-1], 'runs': len(inside), 'failed': failed})
        return result

    @staticmethod
    def length(row):
        pair = row['ended'] is not None and row['started'] is not None and row['ended'] >= row['started']
        return ticks(row['ended']) - ticks(row['started']) if pair else None

    def ordered(self, packages, sort, descending):
        """Ties follow by the last run, newest first, and a missing duration comes last in both directions."""
        keys = {'status': lambda p: RANK.get(p['last']['status'], 1), 'last_run': lambda p: p['last']['id'],
                'package_name': lambda p: (p['name'][2], p['name'][0], p['name'][1]), 'run_count': lambda p: p['runs'],
                'failed_count': lambda p: len(p['failed']), 'duration_seconds': lambda p: self.length(p['last'])}
        newest = sorted(packages, key=lambda p: -p['last']['id'])
        present = [p for p in newest if keys[sort](p) is not None]
        return sorted(present, key=keys[sort], reverse=descending) + [p for p in newest if keys[sort](p) is None]

    @staticmethod
    def plain(package):
        last = package['last']
        return (last['id'], *package['name'], last['status'], ticks(last['created']), ticks(last['started']), ticks(last['ended']))

    @staticmethod
    def shown(row):
        return (row['last_id'], row['folder_name'], row['project_name'], row['package_name'], row['status'], ticks(row['created_at']),
                ticks(row['started_at']), ticks(row['ended_at']))

    def test_rows_counts_and_every_order_equal_an_independent_grouping(self):
        for sees_all in (True, False):
            for days in (1, 5, 30):
                expected = self.packages(days)
                expected = [package for package in expected if package['runs']]
                for sort in SORTS:
                    for descending in (False, True):
                        with self.subTest(sees_all=sees_all, days=days, sort=sort, descending=descending):
                            counts, rows = self.run_batch('api-metrics-packages.sql',
                                                          self.parameters(days, sort=sort, descending=descending), sees_all=sees_all)
                            self.assertEqual({row['status_code']: row['package_count'] for row in counts},
                                             Counter(package['last']['status'] for package in expected))
                            want = self.ordered(expected, sort, descending)
                            self.assertEqual([self.shown(row) for row in rows], [self.plain(package) for package in want])
                            self.assertEqual(
                                [(row['run_count'], row['failed_count'], row['last_failed_id'], ticks(row['last_failed_created_at']))
                                 for row in rows],
                                [(p['runs'], len(p['failed']), *((p['failed'][-1]['id'], ticks(p['failed'][-1]['created']))
                                                                 if p['failed'] else (None, None))) for p in want])

    def test_pages_statuses_and_names_select_the_rows_but_statuses_not_the_counts(self):
        every = [package for package in self.packages(30) if package['runs']]
        for changes, keep in (({'statuses': (4, 6)}, lambda p: p['last']['status'] in (4, 6)),
                              ({'statuses': (1, 2, 3, 4, 5, 6, 7, 8, 9)}, lambda p: True), ({'limit': 7, 'skip': 7}, lambda p: True),
                              ({'limit': 7, 'skip': 700}, lambda p: True)):
            with self.subTest(changes=changes):
                counts, rows = self.run_batch('api-metrics-packages.sql', self.parameters(30, **changes))
                self.assertEqual(sum(row['package_count'] for row in counts), len(every))
                want, skip = self.ordered(list(filter(keep, every)), 'status', False), changes.get('skip', 0)
                self.assertEqual([self.shown(row) for row in rows],
                                 [self.plain(package) for package in want][skip:skip + changes.get('limit', 50)])
        for names, patterns in ((('Folder 1', None, None), (None, None)), ((None, 'Project 0', 'Package 03.dtsx'), (None, None)),
                                (('absent', None, None), (None, None)), ((None, None, None), ('%1', 'Project ~_'))):
            with self.subTest(names=names, patterns=patterns):
                for sees_all in (True, False):
                    counts, rows = self.run_batch('api-metrics-packages.sql', self.parameters(30, names=(*names, *patterns)),
                                                  sees_all=sees_all)
                    want = [] if patterns[1] else self.ordered([p for p in self.packages(30, names=names) if p['runs']], 'status', False)
                    self.assertEqual([self.shown(row) for row in rows], [self.plain(package) for package in want])
                    self.assertEqual(sum(row['package_count'] for row in counts), len(want))

    def expected_recent(self, package):
        """(sample count, total ticks) of the History estimate, and the latest ten runs."""
        last = package['last']
        past = [row for row in package['all'] if row['status'] == 7 and self.length(row) is not None and row['id'] != last['id']
                and last['started'] is not None and row['ended'] <= last['started']]
        sample = sorted(past, key=lambda row: (row['ended'], row['id']), reverse=True)[:5]
        return (len(sample), sum(map(self.length, sample)) if sample else None), [(row['id'], row['status']) for row in package['all'][-10:]]

    def check_recent(self, results, packages):
        _, rows, runs = results
        want = [(package['last']['id'], *self.expected_recent(package)) for package in packages]
        latest = defaultdict(list)
        for run in runs:
            latest[run['last_id']].append((run['execution_id'], run['status']))
        self.assertEqual([(row['last_id'], (row['estimate_sample_count'], None if row['estimate_total_ticks'] is None
                                           else int(row['estimate_total_ticks'])), latest[row['last_id']]) for row in rows], want)

    def test_recent_runs_read_the_newest_executions_and_always_the_whole_period(self):
        for sees_all in (True, False):
            # More than there are, exactly as many, and fewer than the period holds or a package's latest runs need.
            for days, newest in ((1, 1000), (5, 400), (5, 60), (1, 150), (30, 1)):
                packages = self.packages(days, newest=newest, sees_all=sees_all)
                inside = sorted((p for p in packages if p['runs']), key=lambda p: -p['last']['id'])
                missing = [p for p in packages if not p['runs']]
                with self.subTest(sees_all=sees_all, days=days, newest=newest, missing=len(missing)):
                    targets = tracked_xml([package['last']['id'] for package in inside] + [1])
                    results = self.run_batch('api-metrics-packages-recent.sql',
                                             (*self.parameters(days, limit=0), targets, newest), sees_all=sees_all)
                    self.check_recent(results, inside)
                    counts = Counter(package['last']['status'] for package in inside)
                    if missing:
                        counts[None] = len(missing)
                    self.assertEqual({row['status_code']: row['package_count'] for row in results[0]}, counts)
                    for sort in SORTS:
                        for descending in (False, True):
                            results = self.run_batch('api-metrics-packages-recent.sql', (
                                *self.parameters(days, sort=sort, descending=descending), None, newest), sees_all=sees_all)
                            want = self.ordered(missing, sort, descending)
                            self.assertEqual([self.shown(row) for row in results[1]], [self.plain(package) for package in want])
                            self.check_recent(results, want)

    def test_recent_runs_answer_once_for_each_package_and_only_within_the_names(self):
        inside = sorted((p for p in self.packages(30) if p['runs']), key=lambda p: -p['last']['id'])
        for names in ((None,) * 3, ('Folder 1', None, None), ('Folder 1', 'Project 0', 'Package 01.dtsx')):
            want = [p for p in inside if all(name is None or name == value for name, value in zip(names, p['name']))]
            # Every run of every package, whatever its name.
            results = self.run_batch('api-metrics-packages-recent.sql', (
                *self.parameters(30, limit=0, names=(*names, None, None)),
                tracked_xml([row['id'] for package in inside for row in package['all']]), 1000))
            self.assertTrue(want)
            self.check_recent(results, want)

    def test_the_fixture_has_packages_without_a_run_and_ties_to_decide(self):
        self.assertGreaterEqual(sum(not package['runs'] for package in self.packages(5)), 4)
        self.assertTrue(any(self.length(package['last']) is None for package in self.packages(30)))
        self.assertLess(len({len(package['failed']) for package in self.packages(30)}), len(self.packages(30)))

    def test_the_first_error_is_found_by_its_type_name_and_id(self):
        at = lambda second: END + timedelta(seconds=second)  # noqa: E731
        ids = [row['id'] for row in self.executions[:6]]
        pair, frame = '\U0001f600', 'failed with the following error: "'
        messages = [
            (20, ids[0], 120, 'OnError', at(2), 'Second', None, 'second'), (10, ids[0], 120, 'OnError', at(9), 'First', 'Part', 'first'),
            (5, ids[0], 110, 'OnWarning', at(0), 'Warned', None, 'a warning'), (6, ids[0], 120, 'OnTaskFailed', at(0), 'Other', None, 'x'),
            (None, ids[0], 120, 'OnError', at(0), 'Without an ID', None, 'x'),
            (30, ids[1], 110, 'OnWarning', at(0), 'Only a warning', None, 'x'),
            (40, ids[2], 120, 'OnError', at(0), None, None, None),
            (50, ids[3], 120, 'OnError', at(0), 'Long', None, 'x' * 1299 + pair + 'y'),
            (60, ids[4], 120, 'OnError', at(0), 'Exact', None, 'x' * 1298 + pair),
            (70, ids[5], 120, 'OnError', at(0), 'Query', None, 'SELECT ' + pair + 'x' * 1300 + frame + 'y' * 1300)]
        self.cursor.execute('DELETE #sample_messages;')
        for message in messages:
            self.cursor.execute('INSERT #sample_messages VALUES (?, ?, ?, ?, CONVERT(datetimeoffset(7), ?), ?, ?, '
                                'CONVERT(nvarchar(max), ?));', (*message[:4], sql_timestamp(message[4]), *message[5:]))
        rows, = self.run_batch('api-metrics-packages-errors.sql', (tracked_xml([*ids, 1]),))
        found = {row['execution_id']: (row['event_id'], row['source_name'], row['subcomponent_name'], row['message'], row['truncated'])
                 for row in rows}
        self.assertEqual(found, {
            ids[0]: (10, 'First', 'Part', 'first', 0), ids[1]: (None,) * 5, ids[2]: (40, None, None, None, 0),
            ids[3]: (50, 'Long', None, 'x' * 1299, 1), ids[4]: (60, 'Exact', None, 'x' * 1298 + pair, 0),
            ids[5]: (70, 'Query', None, (frame + 'y' * 1300)[:1300], 1)})
        self.assertEqual(ticks(rows[0]['message_time']), ticks(at(9)))


if __name__ == '__main__':
    unittest.main()
