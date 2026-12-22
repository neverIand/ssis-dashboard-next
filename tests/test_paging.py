"""Rules shared by the paged resources through dashboard.paging (decision D1/Q1, option A)."""

import unittest
from unittest.mock import patch

from werkzeug.exceptions import NotFound

from dashboard import cursors, paging
from dashboard.timestamps import Timestamp, parse_timestamp
from dashboard.validation import InvalidInput


def row(identity=7, *, execution_id=42, page_empty=False, flag=False):
    return {'execution_id': execution_id, 'event_id': identity, 'page_empty': page_empty, 'flagged': flag}


class ObservationRowTests(unittest.TestCase):
    def check(self, rows, *, limit=2, flag='flagged'):
        return paging.observation_rows(rows, limit=limit, execution_id='42', identity='event_id', label='event',
                                       flag=flag)

    def test_a_page_within_limit_plus_one_returns_its_rows_and_flag(self):
        rows = [row(1, flag=True), row(2, flag=True), row(3, flag=True)]
        self.assertEqual(self.check(rows), (rows, True))
        self.assertEqual(self.check(rows[:1], flag=None), (rows[:1], None))

    def test_rejected_pages(self):
        cases = {
            'more than limit + 1 rows': [row(1), row(2), row(3), row(4)],
            'another execution': [row(1), row(2, execution_id=43)],
            'flag differs between rows': [row(1), row(2, flag=True)],
            'sentinel with other rows': [row(None, page_empty=True), row(2)],
            'sentinel with an ID': [row(5, page_empty=True)],
        }
        for label, rows in cases.items():
            with self.subTest(label), self.assertRaisesRegex(ValueError, 'Unexpected (empty )?event page'):
                self.check(rows)

    def test_the_sentinel_alone_is_an_empty_page_that_still_carries_the_flag(self):
        self.assertEqual(self.check([row(None, page_empty=True, flag=True)]), ([], True))

    def test_no_rows_means_the_execution_is_no_longer_visible(self):
        with self.assertRaises(NotFound):
            self.check([])


class FenceTests(unittest.TestCase):
    def test_scoped_and_cohort_fences(self):
        self.assertEqual(paging.fence(lambda *a, **k: {'upper_id': 9, 'f': 1}, 'r.sql', (), scoped=True, flag='f'),
                         (9, True))
        self.assertEqual(paging.fence(lambda *a, **k: {'upper_id': None}, 'r.sql', ()), (None, None))
        with self.assertRaises(NotFound):
            paging.fence(lambda *a, **k: {}, 'r.sql', (), scoped=True)
        with self.assertRaises(KeyError):
            paging.fence(lambda *a, **k: {}, 'r.sql', ())

    def test_the_flag_is_checked_before_the_upper_id(self):
        with self.assertRaises(KeyError):
            paging.fence(lambda *a, **k: {'upper_id': 0}, 'r.sql', (), scoped=True, flag='f')
        with self.assertRaisesRegex(ValueError, 'BIGINT'):
            paging.fence(lambda *a, **k: {'upper_id': 0, 'f': False}, 'r.sql', (), scoped=True, flag='f')

    def test_the_query_reads_one_row_with_the_given_parameters(self):
        calls = []
        paging.fence(lambda *a, **k: calls.append((a, k)) or {'upper_id': None}, 'r.sql', (1, None))
        self.assertEqual(calls, [(('r.sql', (1, None)), {'one_row': True})])


class CursorTests(unittest.TestCase):
    NOW = parse_timestamp('2026-11-25T12:00:00Z')

    def open(self, state):
        with patch('dashboard.paging.cursors.open_cursor', return_value=state):
            return paging.continuation({'cursor': 'c'}, resource='v1/x', selection='s', scope='p', now=self.NOW)

    def test_first_page_and_continuation(self):
        self.assertEqual(paging.continuation({}, resource='v1/x', selection='s', scope='p', now=self.NOW),
                         (None, None, None, self.NOW))
        state = {'upper_id': '9', 'last_id': '9', 'as_of': '2026-11-25T11:00:00Z'}
        self.assertEqual(self.open(state), (state, 9, 9, parse_timestamp('2026-11-25T11:00:00Z')))

    def test_last_above_upper_or_a_non_id_is_an_invalid_cursor(self):
        for upper, last in (('9', '10'), ('9', '09'), ('x', '1')):
            with self.subTest(upper=upper, last=last), self.assertRaises(InvalidInput):
                self.open({'upper_id': upper, 'last_id': last, 'as_of': '2026-11-25T11:00:00Z'})

    def test_invalid_input_with_a_cursor_becomes_an_invalid_cursor(self):
        for values, expected in (({}, InvalidInput), ({'cursor': 'c'}, cursors.InvalidCursor)):
            with self.subTest(values=values):
                with self.assertRaises(expected) as raised, paging.cursor_inputs(values):
                    raise InvalidInput('bad')
                self.assertIs(type(raised.exception), expected)
        with self.assertRaises(cursors.InvalidCursor) as raised, paging.cursor_inputs({}):
            raise cursors.InvalidCursor(expired=True)
        self.assertTrue(raised.exception.expired)
        with self.assertRaises(ValueError) as raised, paging.cursor_inputs({'cursor': 'c'}):
            raise ValueError('not input')
        self.assertIs(type(raised.exception), ValueError)


class SeekKeyTests(unittest.TestCase):
    ORDERS = {'identities': ('id', 'name'), 'required': ('created', 'state'), 'numbers': {'code': (-2, 12), 'ticks': paging.TICKS},
              'words': {'state': ('complete', 'incomplete')}}

    def seek(self, sort, key, nulls=(False,), last='7'):
        return paging.seek_key({'sort_key': key, 'sort_nulls': list(nulls), 'last_id': last}, sort, **self.ORDERS)

    def test_each_kind_of_key_binds_one_value(self):
        self.assertEqual(paging.seek_key(None, 'id', **self.ORDERS), (None, None, None))
        time = '2026-12-21T10:00:00.1234567Z'
        for sort, key, binds in (('id', '7', (None, None, 0)), ('name', '7', (None, None, 0)), ('code', '-2', (None, -2, 0)),
                                 ('code', '0', (None, 0, 0)), ('code', '12', (None, 12, 0)),
                                 ('ticks', str(2**63 - 1), (None, 2**63 - 1, 0)), ('state', 'incomplete', (None, 1, 0))):
            with self.subTest(sort=sort, key=key):
                self.assertEqual(self.seek(sort, [key]), binds)
        for sort in ('created', 'ended'):
            stamp, number, null = self.seek(sort, [time])
            self.assertEqual((parse_timestamp(stamp).utc_ticks, number, null), (parse_timestamp(time).utc_ticks, None, 0))
        for sort in ('code', 'ticks', 'ended'):
            self.assertEqual(self.seek(sort, [None], [True]), (None, None, 1))

    def test_malformed_keys_are_refused(self):
        cases = {'id': ['8', '07', 7, True], 'name': ['8', 'x'], 'code': ['-3', '13', '01', '-0', '+1', '1.0', '1\n', '\u0661', 1, ''],
                 'ticks': ['-1', str(2**63)], 'state': ['Complete', '0', 0, []], 'created': ['2026-02-30T00:00:00Z', 5], 'ended': ['x', '']}
        for sort, keys in cases.items():
            for key in keys:
                with self.subTest(sort=sort, key=key), self.assertRaises(InvalidInput):
                    self.seek(sort, [key])

    def test_the_null_flag_must_match_and_required_orders_have_no_null(self):
        for sort, key, nulls in (('ended', [None], [False]), ('ended', ['2026-12-21T10:00:00Z'], [True]), ('code', ['1'], [0]),
                                 ('code', [], []), ('code', ['1', '1'], [False]), ('code', ['1'], [False, False]), ('code', '1', [False]),
                                 ('id', [None], [True]), ('name', [None], [True]), ('created', [None], [True]), ('state', [None], [True])):
            with self.subTest(sort=sort, key=key, nulls=nulls), self.assertRaises(cursors.InvalidCursor):
                self.seek(sort, key, nulls)
        for flags in (None, False, {'0': False}):   # a signed cursor can hold any JSON value here
            with self.subTest(flags=flags), self.assertRaises(cursors.InvalidCursor):
                paging.seek_key({'sort_key': ['1'], 'sort_nulls': flags, 'last_id': '7'}, 'code', **self.ORDERS)

    def test_a_duration_key_is_exact_ticks_or_none(self):
        start = parse_timestamp('2026-12-21T10:00:00Z')
        at = lambda ticks: Timestamp(start.utc_ticks + ticks)  # noqa: E731
        for ended, key in ((at(12345671), '12345671'), (at(0), '0'), (at(-1), None), (None, None)):
            with self.subTest(key=key, ended=ended):
                self.assertEqual(paging.duration_key({'started_at': start, 'ended_at': ended}), key)
        self.assertIsNone(paging.duration_key({'started_at': None, 'ended_at': start}))


if __name__ == '__main__':
    unittest.main()
