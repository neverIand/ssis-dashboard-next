"""Execute the child-observation page SQL against temporary sources.

Pairing is checked against an independent Python control over the same rows,
for every cursor page of every order and direction (names ranked by the
catalog collation in SQL, the other keys in Python).
"""
from collections import defaultdict
import os
from pathlib import Path
import unittest

import pyodbc

from dashboard import create_app
from dashboard.db import load_query
from dashboard.timestamps import (SQL_SS_TIMESTAMPOFFSET, Timestamp, decode_datetimeoffset, parse_timestamp,
                                  sql_timestamp)


CONFIG = os.environ.get('SSIS_DASHBOARD_NATIVE_TEST_CONFIG')
BASE_TICKS = parse_timestamp('2026-10-01T00:00:00Z').utc_ticks
OLD_TICKS = parse_timestamp('1700-01-01T00:00:00Z').utc_ticks
ORDERS = ('id', 'time', 'name', 'ended', 'duration', 'state')
# Instants stored under different offsets; the order and durations are UTC.
OFFSETS = ('+00:00', '+05:30', '-08:00')
PREFIX = 32769
EXECUTION = 7
SOURCES = """
CREATE TABLE #child_executions(execution_id bigint PRIMARY KEY);
INSERT #child_executions VALUES(7),(8),(9);
CREATE TABLE #child_events(event_message_id bigint NULL,operation_id bigint NOT NULL,message_time datetimeoffset(7) NOT NULL,
 event_name nvarchar(1024),package_name nvarchar(260),package_path nvarchar(max) COLLATE Latin1_General_100_CI_AS_SC,
 execution_path nvarchar(max) COLLATE Latin1_General_100_CI_AS_SC,message_source_id nvarchar(38),
 message_source_name nvarchar(4000),message_source_type smallint);
CREATE INDEX IX_child_events_id ON #child_events(operation_id,event_message_id);
"""


def keyed(path, source='s', package='Child.dtsx', source_type=40):
    return dict(package_name=package, execution_path=path, message_source_id=source, message_source_type=source_type)


def build_events():
    """Repeated, ambiguous, distant and unidentified child identities."""
    events, state = [], {'id': 1000, 'tick': 0}

    def add(name, key, *, operation=EXECUTION, identified=True, package_path='\\Package', tick=None, id_step=1):
        state['id'] += id_step
        state['tick'] += 10
        events.append(dict(event_message_id=state['id'] if identified else None, operation_id=operation,
                           message_time=BASE_TICKS + (state['tick'] if tick is None else tick), event_name=name,
                           package_path=package_path, message_source_name='Call', **key))

    def noise(count):
        for index in range(count):
            # Same-shape posts of another key and non-child events; both lie
            # between neighbors and must be passed over without pairing.
            add('OnPostExecute', keyed('\\Parent\\Noise', 'n'))
            add('OnInformation', keyed('\\Parent\\A', 'a'), package_path='\\Package\\Task')
            add('OnPreExecute', keyed('\\Parent\\A', 'a'), operation=8)

    a, spaced, untyped = keyed('\\Parent\\A', 'a'), keyed('\\Parent\\A ', 'a'), keyed('\\Parent\\B', 'b', source_type=None)
    tainted, far, ambiguous = keyed('\\Parent\\C', 'c'), keyed('\\Parent\\Far', 'f'), keyed('\\Parent\\Twice', 't')
    add('OnPreExecute', ambiguous)
    noise(700)
    for index in range(40):
        add('OnPreExecute', a)
        add('OnPreExecute', spaced if index % 3 else untyped)
        if index % 7 != 3:
            add('OnPostExecute', a, tick=state['tick'] - 15 if index == 5 else None)
        if index % 9 == 4:
            add('OnPreExecute', a)
        add('OnPostExecute', spaced if index % 3 else untyped)
        add('OnPreExecute', tainted)
        add('OnPostExecute', tainted)
        add('OnPreExecute', keyed('\\Parent\\Unkeyed', None))
        add('OnPreExecute', keyed('\\Parent\\Unnamed', 'u', package=None))
        add('OnPreExecute', a, tick=state['tick'])
        add('OnPostExecute', a, tick=state['tick'])
        noise(index % 4)
    # Names that tie under the catalog collation (case, trailing space) and durations across a second, 100 ns
    # apart and over 292 years (nanoseconds overflow bigint, ticks do not).
    for index, (package, start, end) in enumerate((
            ('Beta.dtsx', 9_999_999, 10_000_001), ('beta.DTSX', 9_999_999, 10_000_000), ('Beta.dtsx ', 5, 5),
            ('alpha.dtsx', OLD_TICKS - BASE_TICKS, 20), ('Alpha.dtsx', 30, 31), ('Zulu.dtsx', 40, None))):
        key = keyed(f'\\Parent\\Named{index}', 'm', package=package)
        add('OnPreExecute', key, tick=start)
        if end is not None:
            add('OnPostExecute', key, tick=end)
    # Repeating early start times scatter one time-ordered page across the ID
    # range, with unselected same-key starts/posts between its rows.
    wrap = keyed('\\Parent\\Wrap', 'w')
    for index in range(60):
        add('OnPreExecute', wrap, tick=(index % 6) * 7)
        add('OnInformation', wrap, package_path='\\Package\\Task')
        if index % 5 != 2:
            add('OnPostExecute', wrap, tick=(index % 6) * 7 + 3)
        noise(1)
    # Same-key starts tied at the earliest time share a time-ordered page with
    # off-page starts between them, each 80 events from its neighbors: a gap
    # search needs more than one batch from each end, and the high end must
    # find the off-page start without a post, not the low end's post.
    spread = keyed('\\Parent\\Spread', 'p')
    for index in range(9):
        add('OnPreExecute', spread, tick=0 if index % 3 == 0 else 7 + index)
        if index % 3 != 2:
            add('OnPostExecute', spread)
        noise(40)

    def filler(count):
        for index in range(count):
            add('OnInformation', a, package_path='\\Package\\Task')

    # Wide gaps (beyond one search pass) whose only post lies exactly one batch
    # of 64 IDs past the low end, then exactly one batch short of the high end:
    # each must be read by the range that continues the previous one.
    edge = keyed('\\Parent\\Edge', 'e')
    add('OnPreExecute', edge)
    filler(64)
    add('OnPostExecute', edge)
    filler(100)
    add('OnPreExecute', edge)
    filler(100)
    add('OnPostExecute', edge)
    filler(64)
    add('OnPreExecute', edge)
    add('OnPostExecute', edge)
    # A short gap of one key, read whole in the first pass, inside another
    # key's wide gap that a later pass reads: the inner post is read twice.
    outer, inner = keyed('\\Parent\\Outer', 'o'), keyed('\\Parent\\Inner', 'i')
    add('OnPreExecute', outer)
    filler(70)
    add('OnPreExecute', inner)
    add('OnPostExecute', inner)
    add('OnPreExecute', inner)
    add('OnPostExecute', inner)
    filler(70)
    add('OnPreExecute', outer)
    add('OnPostExecute', outer)
    # A source-less start with its own post next is never paired; identities differing only by source type pair
    # separately (interleaved, a merged identity would pair neither); a parent-level start is not a call.
    sourceless = keyed('\\Parent\\Sourceless', None)
    add('OnPreExecute', sourceless)
    add('OnPostExecute', sourceless)
    typed, retyped = keyed('\\Parent\\Typed', 'y'), keyed('\\Parent\\Typed', 'y', source_type=30)
    add('OnPreExecute', typed)
    add('OnPreExecute', retyped)
    add('OnPostExecute', typed)
    add('OnPostExecute', retyped)
    # Identities differing only by name case or trailing space, source ID case or trailing space, path case, or a
    # NULL source type against a set one: interleaved, each pairs on its own (a merged identity would pair neither).
    for first, second in ((keyed('\\Parent\\Same', 'q', package='Case.dtsx'), keyed('\\Parent\\Same', 'q', package='case.dtsx')),
                          (keyed('\\Parent\\Same', 'q', package='Pad.dtsx'), keyed('\\Parent\\Same', 'q', package='Pad.dtsx ')),
                          (keyed('\\Parent\\Same', 'g'), keyed('\\Parent\\Same', 'G')),
                          (keyed('\\Parent\\Same', 'g'), keyed('\\Parent\\Same', 'g ')),
                          (keyed('\\Parent\\Same', 'k'), keyed('\\Parent\\SAME', 'k')),
                          (keyed('\\Parent\\Same', 'j'), keyed('\\Parent\\Same', 'j', source_type=None))):
        add('OnPreExecute', first)
        add('OnPreExecute', second)
        add('OnPostExecute', first)
        add('OnPostExecute', second)
    # A start with no package name and its own post next is never paired.
    nameless = keyed('\\Parent\\Nameless', 'v', package=None)
    add('OnPreExecute', nameless)
    add('OnPostExecute', nameless)
    parent = keyed('\\Parent', 'r')
    add('OnPreExecute', parent)
    add('OnPostExecute', parent)
    # A root whose name holds a full-width backslash, which most catalog collations take for the separator of a path.
    wide_named = keyed('\\Main\uff3cAlias', 'z')
    add('OnPreExecute', wide_named)
    add('OnPostExecute', wide_named)
    # A path longer than the page's stored prefix (32,769 characters) is never paired, even with its own post next.
    wide = keyed('\\Parent\\' + 'W' * PREFIX, 'x')
    add('OnPreExecute', wide)
    add('OnPostExecute', wide)
    add('OnPostExecute', tainted, identified=False)
    add('OnPreExecute', keyed('\\Parent\\Hidden', 'h'), identified=False)
    add('OnPreExecute', far)
    add('OnPreExecute', ambiguous)
    add('OnPostExecute', ambiguous)
    noise(900)
    add('OnPostExecute', far, id_step=10**12)
    add('OnPostExecute', a)
    # A last start whose post ends the execution: its forward window is short.
    lone = keyed('\\Parent\\Lone', 'l')
    add('OnPreExecute', lone)
    add('OnPostExecute', lone)
    return events


def control(events, sort, descending, ranks=None):
    rows = [e for e in events if e['operation_id'] == EXECUTION]
    starts = [e for e in rows if e['event_name'] == 'OnPreExecute' and e['package_path'] == '\\Package'
              and '\\' in e['execution_path'][1:] and e['event_message_id'] is not None]
    groups = defaultdict(list)
    for e in rows:
        if e['package_path'] == '\\Package' and e['event_name'] in ('OnPreExecute', 'OnPostExecute'):
            groups[tuple(e[k] for k in ('package_name', 'execution_path', 'message_source_id', 'message_source_type'))].append(e)
    ends = {}
    for key, sequence in groups.items():
        if (key[0] is None or key[2] is None or len(key[1]) > PREFIX
                or any(e['event_message_id'] is None for e in sequence)):
            continue
        sequence.sort(key=lambda e: e['event_message_id'])
        for index, e in enumerate(sequence):
            previous = sequence[index - 1] if index else None
            following = sequence[index + 1] if index + 1 < len(sequence) else None
            if (e['event_name'] == 'OnPreExecute' and (previous is None or previous['event_name'] != 'OnPreExecute')
                    and following is not None and following['event_name'] == 'OnPostExecute'
                    and following['message_time'] >= e['message_time']):
                ends[e['event_message_id']] = following['message_time']
    sign = -1 if descending else 1

    def order(e):
        identifier, end = e['event_message_id'], ends.get(e['event_message_id'])
        value = {'id': 0, 'time': e['message_time'], 'name': ranks.get(identifier), 'ended': end,
                 'duration': None if end is None else end - e['message_time'], 'state': int(end is None)}[sort]
        # Missing keys last in either direction; the ID breaks ties in the order's direction.
        return value is None, 0 if value is None else sign * value, sign * identifier
    starts.sort(key=order)
    return [(s['event_message_id'], s['package_name'], s['execution_path'][:PREFIX], s['message_source_name'],
             s['message_source_type'], s['message_time'], ends.get(s['event_message_id'])) for s in starts]


@unittest.skipUnless(CONFIG, 'Set SSIS_DASHBOARD_NATIVE_TEST_CONFIG to run native SQL tests.')
class ChildPairingSQLTests(unittest.TestCase):
    def setUp(self):
        app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(CONFIG).resolve()))
        self.connection = pyodbc.connect(app.config['CONNECTION_STRING']['main'], timeout=5)
        self.addCleanup(self.connection.close)
        self.connection.timeout = 30
        self.connection.add_output_converter(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        self.cursor = self.connection.cursor()
        self.addCleanup(self.cursor.close)
        self.run_batch(SOURCES)
        self.events = build_events()
        self.cursor.fast_executemany = False
        self.cursor.executemany(
            'INSERT #child_events VALUES(?,?,SWITCHOFFSET(CONVERT(datetimeoffset(7),?),?),?,?,?,?,?,?,?)',
            [(e['event_message_id'], e['operation_id'], sql_timestamp(Timestamp(e['message_time'])),
              OFFSETS[index % 3], e['event_name'], e['package_name'], e['package_path'], e['execution_path'],
              e['message_source_id'], e['message_source_name'], e['message_source_type'])
             for index, e in enumerate(self.events)])
        # Names compare in the catalog collation, which SQL applies: rank them there (ties share a rank).
        self.ranks = {r['event_message_id']: r['name_rank'] for r in self.run_batch(
            'SELECT event_message_id, DENSE_RANK() OVER (ORDER BY package_name) AS name_rank FROM #child_events '
            'WHERE operation_id = ? AND event_message_id IS NOT NULL AND package_name IS NOT NULL', (EXECUTION,))}

    def expected(self, sort, descending):
        return control(self.events, sort, descending, self.ranks)

    def run_batch(self, sql, parameters=()):
        self.cursor.execute(sql, tuple(pyodbc.BinaryNull if p is None else p for p in parameters))
        rows = []
        while True:
            if self.cursor.description:
                names = [c[0] for c in self.cursor.description]
                rows = [dict(zip(names, row)) for row in self.cursor.fetchall()]
            if not self.cursor.nextset():
                return rows

    def query(self, resource, parameters):
        self.run_batch('DROP TABLE IF EXISTS #child_page;')
        sql = load_query(resource).replace('catalog.executions', '#child_executions').replace('catalog.event_messages', '#child_events')
        self.assertNotIn('catalog.', sql)
        return self.run_batch(sql, parameters)

    def chain(self, sort, descending, take=7, upper=None):
        fence = self.query('api-children-fence.sql', (EXECUTION,))[0]
        if upper is not None:
            fence['upper_id'] = upper
        expected = [row for row in self.expected(sort, descending) if row[0] <= fence['upper_id']]

        def page_after(key):
            rows = self.query('api-children-page.sql', (EXECUTION, take + 1, fence['upper_id'], *key, ORDERS.index(sort),
                                                         int(descending)))
            self.assertTrue(all(r['has_unidentified_starts'] for r in rows))
            self.assertFalse(any(r['anchor_missing'] for r in rows))
            return rows

        def whole(r):
            return (r['observation_id'], r['package_name'], r['execution_path'], r['source_name'], r['source_type'],
                    r['started_at'].utc_ticks, None if r['ended_at'] is None else r['ended_at'].utc_ticks)

        def key_of(row):
            # The API's keys: the exact time or tick count, NULL flagged; name and ID orders continue from the ID.
            last, last_time, last_number, last_null = row['observation_id'], None, None, 0
            end = row['ended_at']
            if sort == 'time':
                last_time = sql_timestamp(row['started_at'])
            elif sort == 'ended':
                last_time, last_null = (None, 1) if end is None else (sql_timestamp(end), 0)
            elif sort == 'duration':
                last_number, last_null = (None, 1) if end is None else (end.utc_ticks - row['started_at'].utc_ticks, 0)
            elif sort == 'state':
                last_number = int(end is None)
            return last, last_time, last_number, last_null

        actual, key = [], (None, None, None, None)
        for _ in range(400):
            returned = page_after(key)
            rows = [r for r in returned if not r['page_empty']]
            # The whole page is the next take + 1 rows of the order, or the sentinel alone when none are left.
            self.assertEqual([whole(r) for r in rows], expected[len(actual):len(actual) + take + 1])
            self.assertEqual(len(returned), len(rows) or 1)
            actual.extend(whole(r) for r in rows[:take])
            if len(rows) <= take:
                if rows:
                    # Continuing from the last row, which still exists, gives an empty page, not an expired anchor.
                    empty = page_after(key_of(rows[-1]))
                    self.assertEqual([(int(r['page_empty']), r['observation_id']) for r in empty], [(1, None)])
                return fence, actual
            # The look-ahead row is the next row of the order, whole.
            self.assertEqual(whole(rows[take]), expected[len(actual)])
            key = key_of(rows[take - 1])
        self.fail('Unbounded or non-progressing cursor chain')

    def test_fixture_covers_each_pairing_outcome(self):
        expected = self.expected('id', False)
        ends = [row[6] for row in expected]
        self.assertGreater(sum(e is not None for e in ends), 40)
        self.assertGreater(sum(e is None for e in ends), 40)
        far = [row for row in expected if row[2] == '\\Parent\\Far']
        self.assertIsNotNone(far[0][6])
        self.assertEqual([row[6] for row in expected if row[2] == '\\Parent\\Twice'], [None, None])
        self.assertTrue(all(row[6] is None for row in expected if row[2] == '\\Parent\\C'))
        self.assertIsNotNone([row for row in expected if row[2] == '\\Parent\\Lone'][0][6])
        self.assertEqual([row[6] for row in expected if len(row[2]) == PREFIX], [None])
        self.assertTrue(any(e['message_time'] < OLD_TICKS + 1 for e in self.events))
        self.assertEqual([row[6] is not None for row in expected if row[2] == '\\Parent\\Spread'],
                         [True, True, False, False, True, False, False, True, False])
        same = [row[6] for row in expected if row[2] in ('\\Parent\\Same', '\\Parent\\SAME')]
        self.assertEqual((len(same), all(e is not None for e in same)), (12, True))
        ends_at = lambda path: [row[6] is not None for row in expected if row[2] == path]
        self.assertEqual([ends_at(path) for path in ('\\Parent\\Nameless', '\\Parent\\Sourceless', '\\Parent\\Typed', '\\Parent')],
                         [[False], [False], [True, True], []])

    def test_a_full_width_backslash_in_a_name_makes_no_child(self):
        path = '\\Main\uff3cAlias'
        for sort in ('id', 'state'):
            self.assertNotIn(path, [row[2] for row in self.chain(sort, False, 200)[1]])
        # Alone in an execution, such starts neither open its list nor count as children without an ID.
        self.cursor.executemany(
            "INSERT #child_events VALUES(?,9,SYSDATETIMEOFFSET(),N'OnPreExecute',N'Main.dtsx',N'\\Package',?,N'z',N'Call',40)",
            [(1, path), (None, path)])
        places = self.run_batch("SELECT CHARINDEX(N'\\', execution_path, 2) AS place FROM #child_events WHERE operation_id = 9")
        self.assertEqual([row['place'] for row in places], [6, 6],
                         'The collation of the column should take one for the other, or this test shows nothing.')
        fence = self.query('api-children-fence.sql', (9,))[0]
        self.assertEqual((fence['upper_id'], fence['has_unidentified_starts']), (None, False))
        for order in (0, 2, 5):
            self.run_batch('DROP TABLE IF EXISTS #child_page;')
            page = self.query('api-children-page.sql', (9, 8, 1, None, None, None, None, order, 0))
            self.assertEqual([(row['page_empty'], row['has_unidentified_starts']) for row in page], [(1, False)])
        # Nor is one the place where an order by name goes on.
        self.run_batch('DROP TABLE IF EXISTS #child_page;')
        self.assertTrue(self.query('api-children-page.sql', (9, 8, 1, 1, None, None, 0, 2, 0))[0]['anchor_missing'])

    def test_every_page_of_every_order_matches_independent_pairing(self):
        for sort in ORDERS:
            for descending in (False, True):
                # Whole-execution orders pair every start on every page, so they walk larger pages.
                for take in (7, 2) if sort == 'name' else (11,) if sort in ('ended', 'duration', 'state') else (7,):
                    with self.subTest(sort=sort, descending=descending, take=take):
                        fence, actual = self.chain(sort, descending, take)
                        self.assertTrue(fence['has_unidentified_starts'])
                        self.assertEqual(actual, self.expected(sort, descending))

    def test_post_above_the_start_fence_still_pairs(self):
        # A fence taken before the last start: Far's post lies above it, beyond
        # its 64-event window, so only the forward walk past the fence finds it.
        events = [e for e in self.events if e['operation_id'] == EXECUTION and e['event_message_id'] is not None]
        lone = next(e['event_message_id'] for e in events if e['execution_path'] == '\\Parent\\Lone')
        upper = max(e['event_message_id'] for e in events if e['event_name'] == 'OnPreExecute'
                    and e['package_path'] == '\\Package' and e['event_message_id'] < lone)
        far_post = next(e['event_message_id'] for e in events
                        if e['execution_path'] == '\\Parent\\Far' and e['event_name'] == 'OnPostExecute')
        self.assertGreater(far_post, upper)
        for sort in ('id', 'ended'):
            with self.subTest(sort=sort):
                _, actual = self.chain(sort, True, take=200, upper=upper)
                expected = [row for row in self.expected(sort, True) if row[0] <= upper]
                self.assertIsNotNone([row for row in expected if row[2] == '\\Parent\\Far'][0][6])
                self.assertEqual(actual, expected)

    def separate_page(self, rows, key, change=None):
        # Rows of one key in execution 9, alone on its page; change edits the page SQL.
        self.cursor.executemany(
            'INSERT #child_events VALUES(?,9,CONVERT(datetimeoffset(7),?),?,?,?,?,?,?,?)',
            [(i, sql_timestamp(Timestamp(BASE_TICKS + i % 10**9)), name, key['package_name'], path, key['execution_path'],
              key['message_source_id'], 'Call', key['message_source_type']) for i, name, path in rows])
        fence = self.query('api-children-fence.sql', (9,))[0]
        sql = load_query('api-children-page.sql').replace('catalog.executions', '#child_executions').replace(
            'catalog.event_messages', '#child_events')
        if change:
            sql = change(sql)
        self.run_batch('DROP TABLE IF EXISTS #child_page;')
        return [r for r in self.run_batch(sql, (9, 8, fence['upper_id'], None, None, None, None, 0, 1)) if not r['page_empty']]

    def test_starts_at_the_top_of_the_bigint_range(self):
        # Two starts 138 events and a post apart, the second at the largest
        # bigint: after the high end finds the post, the low end's next search
        # step must not overflow.
        top = 2**63 - 1
        rows = ([(top - 140, 'OnPreExecute', '\\Package')] + [(top - 140 + i, 'OnInformation', '\\Package\\Task') for i in range(1, 139)]
                + [(top - 1, 'OnPostExecute', '\\Package'), (top, 'OnPreExecute', '\\Package')])
        page = self.separate_page(rows, keyed('\\Parent\\Top', 'z'))
        self.assertEqual([r['observation_id'] for r in page], [top, top - 140])
        self.assertIsNone(page[0]['ended_at'])
        self.assertEqual(page[1]['ended_at'].utc_ticks, BASE_TICKS + (top - 1) % 10**9)

    def test_gap_closes_when_its_last_message_disappears(self):
        # The low end finds the post and the post is then deleted after every
        # pass: the high end, with no message of the execution left to reach,
        # must close the gap at once instead of walking 10^12 IDs, and the
        # start keeps the post it found.
        far = 10**12 + 100
        rows = [(100, 'OnPreExecute', '\\Package'), (101, 'OnPostExecute', '\\Package'),
                (far, 'OnInformation', '\\Package\\Task'), (far + 1, 'OnPreExecute', '\\Package')]
        marker = '        UPDATE g SET\n            low_found'

        def delete_post(sql):
            self.assertEqual(sql.count(marker), 1)
            return sql.replace(marker, 'DELETE #child_events WHERE event_message_id = 101;\n' + marker)
        page = self.separate_page(rows, keyed('\\Parent\\Vanish', 'v'), delete_post)
        self.assertEqual([r['observation_id'] for r in page], [far + 1, 100])
        self.assertIsNone(page[0]['ended_at'])
        self.assertEqual(page[1]['ended_at'].utc_ticks, BASE_TICKS + 101)

    def test_window_keeps_its_count_when_a_captured_event_disappears(self):
        # A start, 64 other events, then its post: the forward window is full,
        # so the walk must still find the post when one captured event is
        # deleted before the window is matched.
        start = 5_000_000
        key = keyed('\\Parent\\Deleted', 'd')
        rows = ([(start, 'OnPreExecute', '\\Package')] + [(start + i, 'OnInformation', '\\Package\\Task') for i in range(1, 65)]
                + [(start + 65, 'OnPostExecute', '\\Package')])
        self.cursor.executemany(
            'INSERT #child_events VALUES(?,9,CONVERT(datetimeoffset(7),?),?,?,?,?,?,?,?)',
            [(i, sql_timestamp(Timestamp(BASE_TICKS + i)), name, key['package_name'], path, key['execution_path'],
              key['message_source_id'], 'Call', key['message_source_type']) for i, name, path in rows])
        fence = self.query('api-children-fence.sql', (9,))[0]
        sql = load_query('api-children-page.sql').replace('catalog.executions', '#child_executions').replace(
            'catalog.event_messages', '#child_events')
        self.assertEqual(sql.count('UPDATE k SET before_id = w.'), 1)
        sql = sql.replace('UPDATE k SET before_id = w.', f'DELETE #child_events WHERE event_message_id = {start + 1};\nUPDATE k SET before_id = w.')
        self.run_batch('DROP TABLE IF EXISTS #child_page;')
        page = [r for r in self.run_batch(sql, (9, 8, fence['upper_id'], None, None, None, None, 0, 1)) if not r['page_empty']]
        self.assertEqual([r['observation_id'] for r in page], [start])
        self.assertIsNotNone(page[0]['ended_at'])
        self.assertEqual(page[0]['ended_at'].utc_ticks, BASE_TICKS + start + 65)

    def test_a_name_continuation_reports_a_vanished_or_unfenced_anchor_and_other_orders_continue(self):
        fence = self.query('api-children-fence.sql', (EXECUTION,))[0]
        expected = self.expected('name', False)
        # A paired start, so every order has a key to continue from.
        anchor, _, _, _, _, start, end = next(row for row in expected[10:] if row[6] is not None)
        above = max(e['event_message_id'] for e in self.events if e['operation_id'] == EXECUTION
                    and e['event_name'] == 'OnPreExecute' and e['package_path'] == '\\Package' and e['event_message_id'])
        lower = max(row[0] for row in expected if row[0] < above)
        # A start above the fence: the anchor read keeps the fence.
        rows = self.query('api-children-page.sql', (EXECUTION, 8, lower, above, None, None, 0, ORDERS.index('name'), 0))
        self.assertEqual([(r['anchor_missing'], r['page_empty']) for r in rows], [(1, 1)])
        self.run_batch('DELETE #child_events WHERE event_message_id = ?', (anchor,))
        for sort in ORDERS:
            with self.subTest(sort=sort):
                time = {'time': start, 'ended': end}.get(sort)
                number = {'duration': end - start, 'state': 0}.get(sort)
                rows = self.query('api-children-page.sql', (EXECUTION, 8, fence['upper_id'], anchor,
                                                             None if time is None else sql_timestamp(Timestamp(time)),
                                                             number, 0, ORDERS.index(sort), 0))
                if sort == 'name':
                    self.assertEqual([(r['anchor_missing'], r['page_empty']) for r in rows], [(1, 1)])
                else:
                    self.assertTrue(rows and not any(r['anchor_missing'] or r['page_empty'] for r in rows))
