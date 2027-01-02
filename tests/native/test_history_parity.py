"""Run both History forms, and each form's fence and page, over the same boundary fixtures.

The exact and pattern statements are hand-tuned separately (decision D1 of the 12 December review), so their shared
filter and projection are compared here rather than generated from one source. One catalog holds every boundary:
letter-case and trailing-space spellings of one identity, LIKE metacharacters, the longest exact names, wide Unicode,
every status, unstarted and failed runs, event and logging rows that must be ignored, and identities interleaved by
ID. Each check compares whole rows:

- each form's fence equals the highest ID its page selects with no fence, or none when the page selects nothing;
- a pattern that spells a name literally returns the exact form's rows, apart from names with other trailing spaces,
  which `=` pads and LIKE does not;
- every row of a wildcard pattern equals the exact form's row for the same execution, estimate included;
- every order (created, started, ended, duration, status; each followed by the ID) walks both forms in both
  directions in an independently computed order, with missing keys last, and returns the ID order's rows.

All of it runs once with the statements for an account that sees all and once with those for a reader with rights on
single executions.
"""
from contextlib import contextmanager
import itertools
import os
from pathlib import Path
import unittest

import pyodbc

from dashboard import create_app
from dashboard.db import load_query
from dashboard.timestamps import (SQL_SS_TIMESTAMPOFFSET, Timestamp, decode_datetimeoffset, parse_timestamp,
                                  sql_timestamp)
from tests.native.test_history_queries import as_account


CONFIG = os.environ.get('SSIS_DASHBOARD_NATIVE_TEST_CONFIG')
BASE = parse_timestamp('2026-10-01T00:00:00Z').utc_ticks
SECOND = 10**7
NO_FENCE = 2**63 - 1
ALL_STATUSES = tuple(range(1, 10))
# Catalog name columns use the SSISDB collation; DATABASE_DEFAULT gives the temporary copies the same one.
SOURCES = """
CREATE TABLE #p_executions(execution_id bigint PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT,
 project_lsn bigint, environment_folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 environment_name nvarchar(128) COLLATE DATABASE_DEFAULT, status int, created_time datetimeoffset(7),
 start_time datetimeoffset(7), end_time datetimeoffset(7));
CREATE TABLE #p_events(operation_id bigint, event_name nvarchar(1024));
CREATE TABLE #p_parameters(execution_id bigint, object_type smallint, parameter_name nvarchar(128),
 parameter_value sql_variant);
"""
# Canonical spellings. Each variant shares an identity with its canonical spelling under the catalog collation
# (letter case; trailing spaces in one field at a time), and each lookalike is its own identity that differs in one
# field and that a pattern escaping that field wrongly would also match.
IDENTITIES = {
    'plain': ('Finance', 'Load', 'Daily.dtsx'),
    'metacharacters': ('F_1~', 'P%[x]', 'Pkg_[a]%~.dtsx'),
    'longest': ('f' * 128, 'p' * 128, 'k' * 255 + '.dtsx'),
    'wide': ('财务\U0001F600', 'Ünïcode', 'パッケージ.dtsx'),
}
VARIANTS = {
    'plain': [('FINANCE', 'load', 'DAILY.DTSX'), ('Finance ', 'Load', 'Daily.dtsx'), ('Finance', 'Load ', 'Daily.dtsx'),
              ('Finance', 'Load', 'Daily.dtsx  ')],
    'metacharacters': [],
    'longest': [],
    'wide': [('财务\U0001F600', 'ÜNÏCODE', 'パッケージ.DTSX')],
}
LOOKALIKES = [('FX1~', 'P%[x]', 'Pkg_[a]%~.dtsx'), ('F_1~', 'Pz[x]', 'Pkg_[a]%~.dtsx'),
              ('F_1~', 'P%[x]', 'PkgX[a]%~.dtsx')]
# Seven successes end together, with durations of 1 to 7 seconds in ascending ID order, before a running target with
# a lower ID: its five samples are the five highest IDs (25 seconds); the opposite tie-break at the cutoff gives 20,
# and sampling under the page's ID fence gives none.
TIES = ('Ties', 'T', 'Tie.dtsx')
OFFSETS = ('Offsets', 'O', 'Offset.dtsx')
INTEGERS = ('execution_id', 'project_lsn', 'status', 'warning_count', 'error_count', 'logging_level', 'logging_rows',
            'estimate_sample_count')
NULLABLE = {'project_lsn', 'logging_level'}
# Every ID is above the int range, so each continuation key and fence needs bigint.
ID_BASE = 2**31
NEWER = ID_BASE + 10**6


def build_catalog():
    """Interleaved executions of every spelling, with event and logging rows of every kind."""
    spellings = [spelling for key in IDENTITIES for spelling in [IDENTITIES[key], *VARIANTS[key]]] + LOOKALIKES
    executions, events, parameters = [], [], []
    for index in range(len(spellings) * 24):
        identifier = ID_BASE + index + 1
        cycle, offset = divmod(index, len(spellings))
        folder, project, package = spellings[offset]
        # Every spelling gets every status over its cycles, and successes often enough for full estimates.
        status = 7 if (cycle + offset) % 2 == 0 else ALL_STATUSES[(cycle + offset) // 2 % 9]
        # Sub-millisecond parts down to one 100-ns tick in every timestamp column.
        start = None if index % 13 == 4 else BASE + index * 30 * SECOND + index % 11
        duration = (3 * SECOND + index % 7, 0, 45 * SECOND, None, -SECOND)[index % 5]
        end = None if start is None or duration is None else start + duration
        if index % 17 == 2 and end is not None:
            end = start + 4000 * SECOND  # ends after many later starts
        executions.append((identifier, folder, project, package, 100 + index % 3, None if index % 4 else 'Env',
                           None if index % 4 else 'Prod', status, BASE + index * 30 * SECOND - SECOND + index % 13,
                           start, end))
        events += [(identifier, 'OnWarning')] * (index % 3) + [(identifier, 'OnError')] * (index % 2 + (index % 10 == 1))
        events += [(identifier, 'OnInformation'), (identifier, 'OnPreExecute')][:index % 3]
        if index % 4:
            parameters.append((identifier, 50, 'LOGGING_LEVEL', index % 4))
        parameters += [(identifier, 20, 'LOGGING_LEVEL', 3), (identifier, 50, 'CALLER_INFO', 'x')][:index % 3]
    # Each spelling's newest run, and so each fence, has the first or the last status.
    for offset, (folder, project, package) in enumerate(spellings):
        position = len(executions) + 1
        executions.append((ID_BASE + position, folder, project, package, 100, None, None, (9, 1)[offset % 2],
                           BASE + position * 30 * SECOND - SECOND, BASE + position * 30 * SECOND, None))
    ended = BASE + (len(executions) + 10) * 30 * SECOND
    # The running target starts at the moment the successes end: they count.
    executions.append((ID_BASE + len(executions) + 1, *TIES, 100, None, None, 2, ended - SECOND, ended, None))
    for seconds in range(1, 8):
        executions.append((ID_BASE + len(executions) + 1, *TIES, 100, None, None, 7, ended - 9 * SECOND,
                           ended - seconds * SECOND, ended))
    return executions, events, parameters


def duration(started, ended):
    """Exact 100-ns ticks, or None without both times or for an end before its start."""
    return None if started is None or ended is None or ended < started else ended - started


def continuation(row, order):
    """The API's binds for a continuation after this row: (time, number, NULL flag), never NULL."""
    ticks = lambda column: None if row[column] is None else row[column].utc_ticks
    value = {1: ticks('created_at'), 2: ticks('started_at'), 3: ticks('ended_at'),
             4: duration(ticks('started_at'), ticks('ended_at')), 5: row['status']}.get(order)
    if order == 0:
        return '', 0, 0
    if value is None:
        return '', 0, 1
    return (sql_timestamp(row[('created_at', 'started_at', 'ended_at')[order - 1]]), 0, 0) if order <= 3 else ('', value, 0)


def literal(name):
    """A LIKE pattern that matches the name's own characters."""
    return name.replace('[', '[[]').replace('%', '[%]').replace('_', '[_]')


@unittest.skipUnless(CONFIG, 'Set SSIS_DASHBOARD_NATIVE_TEST_CONFIG to run native SQL tests.')
class HistoryParityTests(unittest.TestCase):
    sees_all = True
    @classmethod
    def setUpClass(cls):
        app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(CONFIG).resolve()))
        # Registered as soon as each is open, so a failure while loading the fixture still closes them.
        cls.connection = pyodbc.connect(app.config['CONNECTION_STRING']['main'], timeout=5)
        cls.addClassCleanup(cls.connection.close)
        cls.connection.timeout = 30
        cls.connection.add_output_converter(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        cls.cursor = cls.connection.cursor()
        cls.addClassCleanup(cls.cursor.close)
        cls.run_batch(SOURCES)
        executions, events, parameters = build_catalog()
        cls.insert(executions)
        cls.cursor.executemany('INSERT #p_events VALUES(?,?)', events)
        cls.cursor.executemany('INSERT #p_parameters VALUES(?,?,?,?)', parameters)
        cls.executions, cls.events = executions, events
        cls.logging = {row[0]: row[3] for row in parameters if row[1:3] == (50, 'LOGGING_LEVEL')}

    @classmethod
    def insert(cls, executions):
        stamp = lambda ticks: None if ticks is None else sql_timestamp(Timestamp(ticks))
        cls.cursor.executemany(
            'INSERT #p_executions VALUES(?,?,?,?,?,?,?,?,CONVERT(datetimeoffset(7),?),CONVERT(datetimeoffset(7),?),'
            'CONVERT(datetimeoffset(7),?))', [(*row[:8], *map(stamp, row[8:])) for row in executions])

    @contextmanager
    def newer(self, names, status):
        """A matching execution above every fence, removed on leaving even after a failure."""
        self.insert([(NEWER, *names, 100, None, None, status, BASE, None, None)])
        try:
            yield
        finally:
            self.run_batch('DELETE #p_executions WHERE execution_id = ?', (NEWER,))

    @classmethod
    def run_batch(cls, sql, parameters=()):
        cls.cursor.execute(sql, parameters)
        rows = []
        while True:
            if cls.cursor.description:
                names = [c[0] for c in cls.cursor.description]
                rows = [dict(zip(names, row)) for row in cls.cursor.fetchall()]
            if not cls.cursor.nextset():
                return rows

    def query(self, resource, parameters, inject=''):
        """The batch over the fixture tables; inject runs just before enrichment (after the page is selected)."""
        sql = load_query(resource)
        if inject:
            marker = '-- Aggregate once for the selected IDs'
            self.assertEqual(sql.count(marker), 1)
            sql = sql.replace(marker, inject + '\n' + marker)
        for source, target in (('catalog.executions', '#p_executions'), ('catalog.event_messages', '#p_events'),
                               ('catalog.execution_parameter_values', '#p_parameters')):
            sql = sql.replace(source, target)
        self.assertNotIn('catalog.', sql)
        sql = as_account(sql, self.sees_all)
        return self.run_batch('DROP TABLE IF EXISTS #history_page, #history_counts, #history_rows, #history_successes,'
                              ' #history_scopes, #history_scope;\n' + sql, parameters)

    def bind(self, names, statuses):
        return (*names, *statuses, *([statuses[0]] * (9 - len(statuses))))

    def fence(self, form, names, statuses):
        resource = 'api-history-pattern' if form == 'pattern' else 'api-history'
        return self.query(resource + '-fence.sql', self.bind(names, statuses))[0]['upper_id']

    def walk(self, form, names, statuses, *, descending=True, take=50, upper=NO_FENCE, order=0, trace=None):
        """Every row of the form's page chain in one order (0 is the ID), unfenced unless upper is given. With a trace
        list, each whole page (look-ahead included) goes into it, then the page after the last row (to be empty)."""
        resource = 'api-history-pattern' if form == 'pattern' else 'api-history'
        rows, last, key = [], 0, ('', 0, 0)
        for _ in range(400):
            page = self.query(resource + '-page.sql', (*self.bind(names, statuses), take + 1, upper, last,
                                                       int(descending), order, *key))
            if trace is not None:
                trace.append(page)
            self.assertLessEqual(len(page), take + 1)
            # The API accepts these columns only as Python integers (a decimal 1 would compare equal to 1).
            for row in page:
                for column in INTEGERS:
                    self.assertIn(type(row[column]), (int, type(None)) if column in NULLABLE else (int,), column)
            rows += page[:take]
            if len(page) <= take:
                if trace is not None and rows:
                    trace.append(self.query(resource + '-page.sql', (
                        *self.bind(names, statuses), take + 1, upper, rows[-1]['execution_id'], int(descending), order,
                        *continuation(rows[-1], order))))
                return rows
            last, key = page[take - 1]['execution_id'], continuation(page[take - 1], order)
        self.fail('Non-progressing history chain')

    def selections(self):
        for key, canonical in IDENTITIES.items():
            for spelling in (canonical, *VARIANTS[key]):
                yield key, spelling
        for spelling in LOOKALIKES:
            yield 'lookalike', spelling
        yield 'ties', TIES

    def expected_ids(self, names, statuses, operator='LIKE'):
        """IDs, newest first, that a plain comparison over the fixture's own columns (and collation) selects."""
        return [row['execution_id'] for row in self.run_batch(
            f'SELECT execution_id FROM #p_executions WHERE folder_name {operator} ? AND project_name {operator} ?'
            f' AND package_name {operator} ? AND status IN (' + ', '.join('?' * len(statuses)) + ')'
            ' ORDER BY execution_id DESC', (*names, *statuses))]

    def test_fixture_reaches_each_boundary(self):
        # Every status, unstarted runs, sampled and unsampled estimates, logging present and absent.
        rows = self.walk('pattern', ('%', '%', '%'), ALL_STATUSES)
        self.assertEqual(len(rows), len(self.executions))
        self.assertEqual({row['status'] for row in rows}, set(ALL_STATUSES))
        self.assertIn(None, {row['started_at'] for row in rows})
        self.assertTrue({0, 1, 5} <= {row['estimate_sample_count'] for row in rows})
        self.assertEqual([(row['warning_count'], row['error_count']) for row in rows],
                         [(self.events.count((row['execution_id'], 'OnWarning')),
                           self.events.count((row['execution_id'], 'OnError'))) for row in rows])
        self.assertTrue({1, 2} <= {row['warning_count'] for row in rows} & {row['error_count'] for row in rows})
        self.assertEqual([(row['logging_rows'], row['logging_level']) for row in rows],
                         [(1, self.logging[row['execution_id']]) if row['execution_id'] in self.logging else (0, None)
                          for row in rows])
        self.assertEqual(set(self.logging.values()), {1, 2, 3})
        self.assertEqual(max(len(row['package_name']) for row in rows), 260)
        # The projected source columns, timestamps included, are the fixture's own values.
        ticks = lambda value: None if value is None else value.utc_ticks
        self.assertEqual([(row['execution_id'], row['folder_name'], row['project_name'], row['package_name'],
                           row['project_lsn'], row['environment_folder_name'], row['environment_name'], row['status'],
                           ticks(row['created_at']), ticks(row['started_at']), ticks(row['ended_at'])) for row in rows],
                         sorted(self.executions, reverse=True))
        self.assertGreater(min(row['execution_id'] for row in rows), 2**31 - 1)

    def test_each_forms_fence_bounds_exactly_what_its_page_selects(self):
        selections = [('exact', spelling) for _, spelling in self.selections()]
        selections += [('pattern', tuple(map(literal, spelling))) for _, spelling in self.selections()]
        selections += [('pattern', names) for names in (('%', '%', '%'), ('F_1~', '%', '%'), ('%', 'P_[[]x]', '%[[]a]%'),
                                                         ('nothing', '%', '%'))]
        selections += [('exact', ('nothing', 'Load', 'Daily.dtsx'))]
        for form, names in selections:
            for statuses in (ALL_STATUSES, ALL_STATUSES[::-1], (2, 7), (4,)):
                with self.subTest(form=form, names=names, statuses=statuses):
                    fence, rows = self.fence(form, names, statuses), self.walk(form, names, statuses)
                    self.assertEqual(fence, max((row['execution_id'] for row in rows), default=None))
        # A matching execution that arrives after the first page stays above the saved fence in both directions.
        for form, names in (('exact', IDENTITIES['plain']), ('pattern', tuple(map(literal, IDENTITIES['plain']))),
                            ('pattern', ('%', '%', '%'))):
            with self.subTest(form=form, names=names, newer=True):
                fence = self.fence(form, names, ALL_STATUSES)
                rows = self.walk(form, names, ALL_STATUSES)
                with self.newer(IDENTITIES['plain'], 1):
                    self.assertEqual(self.fence(form, names, ALL_STATUSES), NEWER)
                    for descending in (True, False):
                        fenced = self.walk(form, names, ALL_STATUSES, descending=descending, take=9, upper=fence)
                        self.assertEqual(fenced, rows if descending else rows[::-1])

    def test_every_status_slot_bounds_the_fence_and_the_page(self):
        # The newest execution's status sits in each of the nine bind positions in turn.
        for form, names in (('exact', IDENTITIES['plain']), ('pattern', tuple(map(literal, IDENTITIES['plain'])))):
            resource = 'api-history-pattern' if form == 'pattern' else 'api-history'
            with self.newer(IDENTITIES['plain'], 5):
                for turn in range(9):
                    statuses = ALL_STATUSES[turn:] + ALL_STATUSES[:turn]
                    with self.subTest(form=form, position=statuses.index(5)):
                        self.assertEqual(self.fence(form, names, statuses), NEWER)
                        page = self.query(resource + '-page.sql', (*self.bind(names, statuses), 2, NO_FENCE, 0, 1, 0, '', 0, 0))
                        self.assertEqual(page[0]['execution_id'], NEWER)
                others = tuple(status for status in ALL_STATUSES if status != 5)
                self.assertLess(self.fence(form, names, others), NEWER)

    def test_a_literal_pattern_returns_the_exact_forms_rows(self):
        compared, padded = 0, 0
        for key, spelling in self.selections():
            for statuses in (ALL_STATUSES, (2, 7)):
                with self.subTest(names=spelling, statuses=statuses):
                    exact = self.walk('exact', spelling, statuses)
                    pattern = self.walk('pattern', tuple(map(literal, spelling)), statuses)
                    # The exact form selects what plain equality over the fixture selects, every padded field kept.
                    ids = self.expected_ids(spelling, statuses, '=')
                    self.assertEqual([row['execution_id'] for row in exact], ids)
                    self.assertEqual(self.fence('exact', spelling, statuses), ids[0])
                    # LIKE keeps trailing spaces on both sides; letter case follows the collation for both forms.
                    same = [row for row in exact if all(
                        row[column].casefold() == name.casefold()
                        for column, name in zip(('folder_name', 'project_name', 'package_name'), spelling))]
                    self.assertEqual(pattern, same)
                    # Both forms, ascending at their own fences, return the same rows in the opposite order.
                    for form, names, rows in (('exact', spelling, exact),
                                              ('pattern', tuple(map(literal, spelling)), pattern)):
                        if rows:
                            fence = self.fence(form, names, statuses)
                            self.assertEqual(fence, rows[0]['execution_id'])
                            self.assertEqual(self.walk(form, names, statuses, descending=False, take=20, upper=fence),
                                             rows[::-1])
                    compared += len(same)
                    padded += len(exact) - len(same)
        self.assertGreater(compared, 0)
        self.assertGreater(padded, 0)

    def test_every_wildcard_row_equals_the_exact_forms_row(self):
        exact = {}
        for _, spelling in self.selections():
            for row in self.walk('exact', spelling, ALL_STATUSES):
                # Each spelling of an identity selects the same rows, so a second copy must be identical.
                self.assertEqual(exact.setdefault(row['execution_id'], row), row)
        self.assertEqual(len(exact), len(self.executions))
        for descending in (True, False):
            for take in (3, 50):
                with self.subTest(descending=descending, take=take):
                    rows = self.walk('pattern', ('%', '%', '%'), ALL_STATUSES, descending=descending, take=take)
                    self.assertEqual(rows, sorted(exact.values(), key=lambda row: row['execution_id'],
                                                  reverse=descending))
        for names, statuses in ((('%', 'P%', '%'), (2, 7)), (('%', 'P%', '%'), (4,)), (('F_1~', '%', '%'), ALL_STATUSES),
                                # Selectors of the full 512 units, whose last characters decide membership.
                                (('%' * 505 + 'Finance', '%' * 508 + 'Load', '%' * 502 + 'Daily.dtsx'), ALL_STATUSES)):
            with self.subTest(names=tuple(name[-12:] for name in names), statuses=statuses):
                self.assertLessEqual(max(map(len, names)), 512)
                ids = self.expected_ids(names, statuses)
                self.assertTrue(ids)
                fence = self.fence('pattern', names, statuses)
                self.assertEqual(fence, ids[0])
                # Both directions at the saved fence, so each page branch applies the status filter.
                for descending in (True, False):
                    rows = self.walk('pattern', names, statuses, descending=descending, take=7, upper=fence)
                    order = ids if descending else ids[::-1]
                    self.assertEqual([row['execution_id'] for row in rows], order)
                    self.assertEqual(rows, [exact[identifier] for identifier in order])

    def test_tied_end_times_keep_the_highest_ids_at_the_cutoff(self):
        for form, names in (('exact', TIES), ('pattern', TIES)):
            with self.subTest(form=form):
                # The running target alone on its page at its own fence, which is below every sampled success.
                fence = self.fence(form, names, (2,))
                self.assertLess(fence, max(row[0] for row in self.executions if row[1:4] == TIES))
                rows = self.walk(form, names, (2,), upper=fence)
                self.assertEqual(len(rows), 1)
                total = rows[0]['estimate_total_ticks']
                self.assertEqual((rows[0]['estimate_sample_count'], None if total is None else int(total)),
                                 (5, 25 * SECOND))

    def test_page_keeps_its_selected_values_and_rechecks_visibility(self):
        # Between page selection and enrichment one page row changes status and times and another disappears: the page
        # keeps the first row's selected values in its order, and the visibility recheck through the view drops the
        # second. Under (2, 7) the new status, 4, is outside the requested set. (Estimates read their successes in
        # between, so they are not compared here.)
        fields = ('execution_id', 'status', 'created_at', 'started_at', 'ended_at')
        for form, names in (('exact', IDENTITIES['plain']), ('pattern', ('%', '%', '%'))):
            resource = 'api-history-pattern-page.sql' if form == 'pattern' else 'api-history-page.sql'
            for order, statuses in itertools.product(range(6), (ALL_STATUSES, (2, 7))):
                with self.subTest(form=form, order=order, statuses=statuses):
                    parameters = (*self.bind(names, statuses), 11, NO_FENCE, 0, 1, order, '', 0, 0)
                    before = self.query(resource, parameters)
                    self.assertEqual(len(before), 11)
                    changed, gone = before[0]['execution_id'], before[1]['execution_id']
                    # Unparameterized, so the copy lives in the session (a parameterized batch is its own scope).
                    self.run_batch(f'SELECT * INTO #p_saved FROM #p_executions WHERE execution_id IN ({changed}, {gone})')
                    try:
                        after = self.query(resource, parameters, inject=(
                            f'UPDATE #p_executions SET status = CASE WHEN status = 4 THEN 7 ELSE 4 END,'
                            f' created_time = DATEADD(day, -1, created_time), start_time = DATEADD(day, 1, start_time),'
                            f' end_time = DATEADD(day, 2, end_time) WHERE execution_id = {changed};'
                            f' DELETE #p_executions WHERE execution_id = {gone};'))
                    finally:
                        self.run_batch(f'DELETE #p_executions WHERE execution_id IN ({changed}, {gone});'
                                       ' INSERT #p_executions SELECT * FROM #p_saved; DROP TABLE #p_saved;')
                    pick = lambda rows: [tuple(row[f] for f in fields) for row in rows]
                    self.assertEqual(pick(after), pick(before[:1] + before[2:]))

    def test_sorted_orders_keep_the_status_selection_and_the_fence(self):
        # Sorted pages select and fence as ID pages do, and their estimates still sample every prior success of the
        # package: a selection without successes, successes only, and a fence just below a success a row samples.
        ticks = lambda value: None if value is None else value.utc_ticks
        keys = {1: lambda row: ticks(row['created_at']), 2: lambda row: ticks(row['started_at']),
                3: lambda row: ticks(row['ended_at']),
                4: lambda row: duration(ticks(row['started_at']), ticks(row['ended_at'])), 5: lambda row: row['status']}
        identity = lambda row: (row['folder_name'], row['project_name'], row['package_name'])
        # A running row (lower ID) that samples a later success (higher ID) ending just before it starts, both after
        # the rest of the fixture, so the success is the row's latest sample.
        later = [(NEWER + 1, *IDENTITIES['plain'], 100, None, None, 2, '2030-01-01 00:00:00 +00:00',
                  '2030-01-01 03:00:00 +00:00', None),
                 (NEWER + 2, *IDENTITIES['plain'], 100, None, None, 7, '2030-01-01 00:00:00 +00:00',
                  '2030-01-01 01:00:00 +00:00', '2030-01-01 02:00:00 +00:00')]
        self.cursor.executemany('INSERT #p_executions VALUES(?,?,?,?,?,?,?,?,CONVERT(datetimeoffset(7),?),'
                                'CONVERT(datetimeoffset(7),?),CONVERT(datetimeoffset(7),?))', later)
        self.addCleanup(self.run_batch, 'DELETE #p_executions WHERE execution_id >= ?', (NEWER,))

        def samples(row, scope):
            """The prior successes an estimate of row takes (its exact package, ending by its start)."""
            start = ticks(row['started_at'])
            if start is None:
                return []
            found = [s for s in scope if identity(s) == identity(row) and s['status'] == 7 and s['execution_id']
                     != row['execution_id'] and duration(ticks(s['started_at']), ticks(s['ended_at'])) is not None
                     and ticks(s['ended_at']) <= start]
            return sorted(found, key=lambda s: (ticks(s['ended_at']), s['execution_id']), reverse=True)[:5]

        # A literal pattern of the plain identity: LIKE keeps trailing spaces significant, so it excludes the spellings
        # with trailing spaces, whose successes its rows' estimates still sample (one identity under SQL equality).
        for form, names in (('exact', IDENTITIES['plain']), ('pattern', ('%', '%', '%')), ('pattern', IDENTITIES['plain'])):
            scope = self.walk(form, names, ALL_STATUSES)
            sampled_above = [s['execution_id'] for row in scope for s in samples(row, scope)
                             if s['execution_id'] > row['execution_id']]
            self.assertTrue(sampled_above, form)  # the fixture has a row sampling a later-ID success
            for statuses, upper in (((2, 4), NO_FENCE), ((7,), NO_FENCE), (ALL_STATUSES, min(sampled_above) - 1)):
                reference = {row['execution_id']: row for row in self.walk(form, names, statuses, upper=upper)}
                self.assertTrue(reference, (form, statuses))
                if upper != NO_FENCE:
                    self.assertLess(len(reference), len(scope))
                if statuses == (2, 4):
                    self.assertTrue(any(row['estimate_sample_count'] for row in reference.values()))
                for order, key in keys.items():
                    for descending in (True, False):
                        with self.subTest(form=form, statuses=statuses, fenced=upper != NO_FENCE, order=order,
                                          descending=descending):
                            trace = []
                            rows = self.walk(form, names, statuses, descending=descending, take=10, upper=upper,
                                             order=order, trace=trace)
                            present = sorted((row for row in reference.values() if key(row) is not None),
                                             key=lambda row: (key(row), row['execution_id']), reverse=descending)
                            missing = sorted((row for row in reference.values() if key(row) is None),
                                             key=lambda row: row['execution_id'], reverse=descending)
                            expected = present + missing
                            self.assertEqual([row['execution_id'] for row in rows],
                                             [row['execution_id'] for row in expected])
                            # Whole pages, look-ahead included, equal the ID order's rows; then an empty page.
                            self.assertEqual(trace[:-1], [expected[n * 10:n * 10 + 11] for n in range(len(trace) - 1)])
                            self.assertEqual(trace[-1], [])

    def test_every_order_walks_both_forms_in_an_independent_order(self):
        # Instants repeated under different offsets (equal in UTC, apart in local time) and out of ID order.
        offsets = [(NEWER + n, *OFFSETS, 100, None, None, (7, 4, 2)[n % 3], created, start, end)
                   for n, (created, start, end) in enumerate((
                       ('2026-10-01 00:00:00.0000001 +05:30', '2026-09-30 19:00:00 +01:00', '2026-09-30 20:00:00 +02:00'),
                       ('2026-09-30 18:30:00.0000001 +00:00', '2026-09-30 18:00:00 +00:00', '2026-09-30 18:00:00 +00:00'),
                       ('2026-09-30 10:30:00 -08:00', None, None),
                       ('2026-09-30 18:30:00 +00:00', '2026-09-30 13:00:00 -05:00', '2026-09-30 17:59:59.9999999 +00:00'),
                       # Three centuries one tick apart (past 292 years, where nanoseconds would overflow a BIGINT).
                       ('2026-09-30 10:00:00 +00:00', '1726-09-30 18:00:00 +00:00', '2026-09-30 18:00:00.0000001 +00:00'),
                       ('2026-09-30 10:00:00 +00:00', '1726-09-30 18:00:00 +00:00', '2026-09-30 18:00:00 +00:00')))]
        self.cursor.executemany('INSERT #p_executions VALUES(?,?,?,?,?,?,?,?,CONVERT(datetimeoffset(7),?),'
                                'CONVERT(datetimeoffset(7),?),CONVERT(datetimeoffset(7),?))', offsets)
        try:
            # The fixture's own instants (UTC ticks from the decoded values) and statuses.
            ticks = lambda value: None if value is None else value.utc_ticks
            keys = {row['execution_id']: (ticks(row['created_time']), ticks(row['start_time']), ticks(row['end_time']),
                                          duration(ticks(row['start_time']), ticks(row['end_time'])), row['status'])
                    for row in self.run_batch('SELECT * FROM #p_executions')}
            self.assertEqual(keys[NEWER][0], keys[NEWER + 1][0])
            self.assertEqual(keys[NEWER + 3][1], keys[NEWER + 1][1])
            self.assertEqual((keys[NEWER + 1][3], keys[NEWER + 3][3]), (0, None))  # an end 100 ns before its start
            # 19:00 +01:00 is 18:00 UTC; 10:30 -08:00 and 18:30 +00:00 are one instant too.
            self.assertEqual((keys[NEWER][1], keys[NEWER + 2][0]), (keys[NEWER + 1][1], keys[NEWER + 3][0]))
            self.assertEqual(keys[NEWER + 4][3] - keys[NEWER + 5][3], 1)
            self.assertEqual(keys[NEWER + 4][3] / SECOND, keys[NEWER + 5][3] / SECOND)  # their JSON seconds tie
            reference = {}
            for form, names in (('exact', IDENTITIES['plain']), ('pattern', ('%', '%', '%')), ('exact', TIES),
                                ('exact', OFFSETS), ('pattern', ('%', '%', '%Offset%'))):
                ids = self.walk(form, names, ALL_STATUSES)
                reference.update({row['execution_id']: row for row in ids})
                for order in range(1, 6):
                    for descending in (True, False):
                        for take in (1, 3, 50):
                            if take == 1 and len(ids) > 60:
                                continue
                            with self.subTest(form=form, names=names[-1][-12:], order=order, descending=descending,
                                              take=take):
                                trace = []
                                rows = self.walk(form, names, ALL_STATUSES, descending=descending, take=take,
                                                 order=order, trace=trace)
                                key = lambda row: keys[row['execution_id']][order - 1]
                                present = sorted((row for row in ids if key(row) is not None),
                                                 key=lambda row: (key(row), row['execution_id']), reverse=descending)
                                missing = sorted((row for row in ids if key(row) is None),
                                                 key=lambda row: row['execution_id'], reverse=descending)
                                self.assertEqual([row['execution_id'] for row in rows],
                                                 [row['execution_id'] for row in present + missing])
                                # The same rows, estimates included, as the ID order returns, in whole pages with
                                # their look-ahead, and an empty page after the last row.
                                expected = [reference[row['execution_id']] for row in present + missing]
                                self.assertEqual(trace[:-1], [expected[n * take:(n + 1) * take + 1]
                                                              for n in range(len(trace) - 1)])
                                self.assertEqual(trace[-1], [])
            # Both missing keys and ties are reached.
            self.assertTrue(any(value[1] is None for value in keys.values()))
            self.assertTrue(any(value[3] is None and value[1] is not None and value[2] is not None
                                for value in keys.values()))
        finally:
            self.run_batch('DELETE #p_executions WHERE execution_id >= ?', (NEWER,))


class ReaderHistoryParityTests(HistoryParityTests):
    """The same through the statements for a reader with rights on single executions."""
    sees_all = False
