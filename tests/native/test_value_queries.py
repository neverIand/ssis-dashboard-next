"""Opt-in SSISDB parameter and override paging with transaction-rolled-back catalog rows.

Requires a disposable local SSISDB and permission to insert internal parameter
and override rows. Identity allocations are not rolled back; no reseed or permission change
is attempted. Unlike the temporary-source suites, this exercises public views.
"""

import itertools
import os
from pathlib import Path
import unittest
from uuid import uuid4

import pyodbc

from dashboard import create_app
from dashboard.db import load_query
from dashboard.values import PARAMETER_TYPES


CONFIG = os.environ.get('SSIS_DASHBOARD_NATIVE_TEST_CONFIG')


@unittest.skipUnless(CONFIG, 'Set SSIS_DASHBOARD_NATIVE_TEST_CONFIG to run native SQL tests.')
class ValueSQLTests(unittest.TestCase):
    def setUp(self):
        app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(CONFIG).resolve()))
        self.connection = pyodbc.connect(app.config['CONNECTION_STRING']['main'], timeout=5, autocommit=False)
        self.addCleanup(self.connection.close)
        self.addCleanup(self.connection.rollback)
        self.connection.timeout = 30
        self.cursor = self.connection.cursor()
        self.addCleanup(self.cursor.close)
        self.cursor.execute('SET NOCOUNT ON; BEGIN TRANSACTION;')
        self.prefix = '__batch_d_' + uuid4().hex
        self.sequence = 0

    def rows(self, sql, parameters=()):
        self.cursor.execute(sql, tuple(pyodbc.BinaryNull if value is None else value for value in parameters))
        names = [column[0] for column in self.cursor.description]
        return [dict(zip(names, row)) for row in self.cursor.fetchall()]

    def insert_parameter(self, execution_id, scope, name=None, data_type='String'):
        self.sequence += 1
        # Let IDENTITY allocate increasing IDs while scopes alternate. Values are
        # synthetic nonsensitive strings; never clone existing parameter values.
        result = self.rows("""
SET NOCOUNT ON;
INSERT internal.execution_parameter_values
    (execution_id, object_type, parameter_data_type, parameter_name, parameter_value,
     sensitive, [required], value_set, runtime_override)
VALUES (?, ?, ?, ?, CONVERT(sql_variant, N'batch D fixture'), 0, 0, 1, 0);
SELECT CONVERT(bigint, SCOPE_IDENTITY()) AS execution_parameter_id;
""", (execution_id, scope, data_type, name if name is not None else f'{self.prefix}_{self.sequence}'))
        return result[0]['execution_parameter_id']

    def keys(self, execution_id, upper):
        return [(row['object_type'], row['execution_parameter_id']) for row in self.rows("""
SELECT object_type, execution_parameter_id FROM catalog.execution_parameter_values
WHERE execution_id = ? AND execution_parameter_id <= ?
ORDER BY object_type, execution_parameter_id;
""", (execution_id, upper))]

    SCOPE_BITS = {20: 1, 30: 2, 50: 4}

    def page(self, execution_id, limit, upper, last=None, *, object_type=None, by_name=False, descending=False,
             scopes=None, types=None):
        # object_type selects one known scope, scopes several (codes); types are SSIS type names (PARAMETER_TYPES).
        last_key, last_id = last if last is not None else (None, None)
        last_type, last_name = (None, last_key) if by_name else (last_key, None)
        if object_type is not None:
            scopes = {object_type}
        # A type selection runs its own file with the type mask as one more parameter, as the API does.
        rows = self.rows(load_query('api-values-parameters-page.sql' if types is None
                                    else 'api-values-parameters-typed-page.sql'),
                         (execution_id, limit + 1, upper, last_type, last_name, last_id,
                          None if scopes is None else sum(self.SCOPE_BITS[code] for code in scopes),
                          int(by_name), int(descending),
                          *(() if types is None else (sum(1 << PARAMETER_TYPES.index(name) for name in types),))))
        self.assertLessEqual(len(rows), limit + 1)
        self.assertEqual({row['execution_id'] for row in rows}, {execution_id})
        if rows[0]['page_empty']:
            self.assertEqual(len(rows), 1)
            self.assertIsNone(rows[0]['execution_parameter_id'])
            return []
        self.assertTrue(all(not row['page_empty'] for row in rows))
        self.assertTrue(all(row['value'] is None for row in rows if row['sensitive']))
        if scopes is not None:
            self.assertLessEqual({row['object_type'] for row in rows}, set(scopes))
        if types is not None:
            self.assertLessEqual({row['sql_type'] for row in rows}, set(types))
        return rows

    def assert_walk(self, execution_id, limit, fence, rows, expected, later, *, object_type):
        actual = []
        for _ in range(len(expected) // limit + 2):
            actual.extend((r['object_type'], r['execution_parameter_id']) for r in rows[:limit])
            if len(rows) <= limit:
                break
            rows = self.page(execution_id, limit, fence, actual[-1], object_type=object_type)
        else:
            self.fail('Unbounded or non-progressing parameter cursor chain.')
        self.assertEqual(actual, expected)
        ids = [key[1] for key in actual]
        self.assertEqual(len(set(ids)), len(expected))
        self.assertTrue(set(ids).isdisjoint(later))
        self.assertEqual(self.page(execution_id, limit, fence, actual[-1], object_type=object_type), [])

    def test_parameter_pages_group_interleaved_scopes_and_keep_id_fence(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions
WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;
""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        baseline = self.keys(execution_id, 2**63 - 1)
        for limit in (2, 3):
            with self.subTest(limit=limit):
                self.cursor.execute('SAVE TRANSACTION parameter_order;')
                try:
                    scopes = (20, 30, 50) * 3
                    inserted = [(scope, self.insert_parameter(execution_id, scope)) for scope in scopes]
                    self.assertEqual([key[1] for key in inserted], sorted(key[1] for key in inserted))
                    self.assertNotEqual(inserted, sorted(inserted))
                    fence = self.rows(load_query('api-values-parameters-fence.sql'), (execution_id,))[0]['upper_id']
                    self.assertEqual(fence, max(key[1] for key in baseline + inserted))
                    expected = sorted(baseline + inserted)
                    self.assertEqual(self.keys(execution_id, fence), expected)
                    filters = (None, 20, 30, 50) if limit == 2 else (None,)
                    first = {code: self.page(execution_id, limit, fence, object_type=code) for code in filters}
                    later = [self.insert_parameter(execution_id, scope) for scope in (20, 30, 50)]
                    self.assertTrue(all(identifier > fence for identifier in later))
                    for code in filters:
                        with self.subTest(object_type=code):
                            wanted = [key for key in expected if code is None or key[0] == code]
                            self.assert_walk(execution_id, limit, fence, first[code], wanted, later, object_type=code)
                finally:
                    self.cursor.execute('ROLLBACK TRANSACTION parameter_order;')
                self.assertEqual(self.keys(execution_id, 2**63 - 1), baseline)

    def test_parameter_pages_by_name_and_scope_walk_both_directions_under_the_catalog_collation(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions
WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;
""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        baseline = self.keys(execution_id, 2**63 - 1)
        self.cursor.execute('SAVE TRANSACTION parameter_names;')
        try:
            # Case and trailing-space spellings tie under the collation; the ID orders them.
            stem = self.prefix
            for scope, name in ((30, stem + '_b'), (20, stem.upper() + '_B'), (50, stem + '_a'), (30, stem + '_b '),
                                (20, stem + '_c'), (50, stem + '_A'), (30, stem + '_ä'), (20, '影' + stem),
                                (32767, stem + '_z'), (-32768, stem + '_y'), (32767, stem + '_x'), (-32768, stem + '_w')):
                self.insert_parameter(execution_id, scope, name)
            fence = self.rows(load_query('api-values-parameters-fence.sql'), (execution_id,))[0]['upper_id']
            later = [self.insert_parameter(execution_id, 30, stem + '_0')]
            # The smallint extremes have no scope after them in one direction (the statement's last-scope branch).
            # The unknown codes stay in the unfiltered walks; a selection names known scopes only.
            for by_name, descending, scope in itertools.product((True, False), (False, True),
                                                                (None, (30,), (20,), (20, 50), (50,))):
                column = 'parameter_name' if by_name else 'object_type'
                order = 'DESC' if descending else 'ASC'
                expected = [(row['k'], row['execution_parameter_id']) for row in self.rows(f"""
SELECT {column} AS k, object_type AS t, execution_parameter_id FROM catalog.execution_parameter_values
WHERE execution_id = ? AND execution_parameter_id <= ?
ORDER BY {column} {order}, execution_parameter_id {order};
""", (execution_id, fence)) if scope is None or row['t'] in scope]
                if scope is not None:
                    self.assertGreaterEqual(len(expected), 3)
                for limit in (1, 2, 3):
                    with self.subTest(by_name=by_name, descending=descending, scope=scope, limit=limit):
                        actual, last = [], None
                        for _ in range(len(expected) + 2):
                            rows = self.page(execution_id, limit, fence, last, by_name=by_name,
                                             descending=descending, scopes=scope)
                            actual += [(r['name'] if by_name else r['object_type'], r['execution_parameter_id'])
                                       for r in rows[:limit]]
                            if len(rows) <= limit:
                                break
                            last = actual[-1]
                        else:
                            self.fail('Unbounded or non-progressing parameter cursor chain.')
                        self.assertEqual([key[1] for key in actual], [key[1] for key in expected])
                        self.assertTrue({key[1] for key in actual}.isdisjoint(later))
        finally:
            self.cursor.execute('ROLLBACK TRANSACTION parameter_names;')
        self.assertEqual(self.keys(execution_id, 2**63 - 1), baseline)

    def test_parameter_scope_and_type_selections_walk_every_order(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions
WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;
""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        baseline = self.keys(execution_id, 2**63 - 1)
        self.cursor.execute('SAVE TRANSACTION parameter_filters;')
        try:
            # Every known type in each known scope (but UInt64 in package, for an empty selection), interleaved by ID,
            # plus spellings no selection matches: another case (equal under the catalog's CI collation, not under the
            # filter's binary one), a trailing space and an unknown type; and unknown scopes at both smallint ends.
            spellings = (*PARAMETER_TYPES, 'string', 'String ', 'Object')
            fixture = []
            for index, data_type in enumerate(spellings):
                for scope in (20, 30, 50) if index % 2 else (50, 20, 30):
                    if (scope, data_type) != (30, 'UInt64'):
                        fixture.append(self.insert_parameter(execution_id, scope,
                                                             f'{self.prefix}_{len(spellings) - index:02}', data_type))
            fixture.append(self.insert_parameter(execution_id, 32767, self.prefix + '_u', 'String'))
            fixture.append(self.insert_parameter(execution_id, -32768, self.prefix + '_v', 'Int32'))
            fence = self.rows(load_query('api-values-parameters-fence.sql'), (execution_id,))[0]['upper_id']
            later = [self.insert_parameter(execution_id, 20, self.prefix + '_0', 'String')]
            catalog = self.rows("""
SELECT object_type, parameter_data_type, parameter_name, execution_parameter_id FROM catalog.execution_parameter_values
WHERE execution_id = ? AND execution_parameter_id <= ?;
""", (execution_id, fence))
            names = {row['execution_parameter_id']: row['parameter_name'] for row in catalog}
            orders = {False: self.rows("""
SELECT execution_parameter_id FROM catalog.execution_parameter_values WHERE execution_id = ? AND execution_parameter_id <= ?
ORDER BY object_type, execution_parameter_id;
""", (execution_id, fence)), True: self.rows("""
SELECT execution_parameter_id FROM catalog.execution_parameter_values WHERE execution_id = ? AND execution_parameter_id <= ?
ORDER BY parameter_name, execution_parameter_id;
""", (execution_id, fence))}
            kinds = {row['execution_parameter_id']: (row['object_type'], row['parameter_data_type']) for row in catalog}
            # Each type bit alone (so two swapped bits fail), every non-empty scope mask with and without types, all
            # types (the unknown ones stay out), and an empty selection; each with its walk's limits.
            masks = [scopes for size in (1, 2, 3) for scopes in itertools.combinations((20, 30, 50), size)]
            selections = ([((None, (name,)), (1, 4)) for name in PARAMETER_TYPES]
                          + [((scopes, None), (4,)) for scopes in masks]
                          + [((scopes, ('Int32', 'String')), (1,)) for scopes in masks]
                          + [(((20, 30, 50), PARAMETER_TYPES), (4,)), (((20, 50), ('Byte', 'SByte', 'String')), (1, 4)),
                             (((30,), ('UInt64',)), (1,)), ((None, None), (4,))])
            for ((scopes, types), limits), by_name, descending in itertools.product(selections, (False, True), (False, True)):
                ascending = [row['execution_parameter_id'] for row in orders[by_name]
                             if (scopes is None or kinds[row['execution_parameter_id']][0] in scopes)
                             and (types is None or kinds[row['execution_parameter_id']][1] in types)]
                expected = ascending[::-1] if descending else ascending
                # Package UInt64 has no fixture row: empty unless the catalog's own execution has one.
                if (scopes, types) == ((30,), ('UInt64',)):
                    self.assertTrue(set(expected).isdisjoint(fixture))
                else:
                    self.assertTrue(expected)
                if types == ('Int32',) and scopes is None:
                    self.assertIn(-32768, {kinds[key][0] for key in expected})
                for limit in limits:
                    with self.subTest(scopes=scopes, types=types, by_name=by_name, descending=descending, limit=limit):
                        actual, last = [], None
                        for _ in range(len(expected) + 2):
                            rows = self.page(execution_id, limit, fence, last, by_name=by_name, descending=descending,
                                             scopes=scopes, types=types)
                            # Each page, look-ahead row included, is the next slice of the expected order.
                            self.assertEqual([row['execution_parameter_id'] for row in rows],
                                             expected[len(actual):len(actual) + limit + 1])
                            actual += [row['execution_parameter_id'] for row in rows[:limit]]
                            if len(rows) <= limit:
                                break
                            last = ((names[actual[-1]] if by_name else kinds[actual[-1]][0]), actual[-1])
                        else:
                            self.fail('Unbounded or non-progressing parameter cursor chain.')
                        self.assertEqual(actual, expected)
                        self.assertTrue(set(actual).isdisjoint(later))
                        if actual:
                            # A continuation from the last row finds nothing more.
                            final = ((names[actual[-1]] if by_name else kinds[actual[-1]][0]), actual[-1])
                            self.assertEqual(self.page(execution_id, limit, fence, final, by_name=by_name,
                                                       descending=descending, scopes=scopes, types=types), [])
                # A fence below every row gives each file's empty page whatever the catalog holds.
                self.assertEqual(self.page(execution_id, 4, 0, by_name=by_name, descending=descending,
                                           scopes=scopes, types=types), [])
        finally:
            self.cursor.execute('ROLLBACK TRANSACTION parameter_filters;')
        self.assertEqual(self.keys(execution_id, 2**63 - 1), baseline)

    def test_each_parameter_statement_shows_every_value_under_its_own_id_and_no_sensitive_one(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions
WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;
""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        self.cursor.execute('SAVE TRANSACTION parameter_values;')
        try:
            wanted = {}
            for scope, sensitive, value, shown in (
                    (20, 0, "N'first 影'", 'first 影'), (30, 0, "CONVERT(float, 0.1)", '1.0000000000000001e-001'),
                    (50, 0, "CONVERT(real, 1.5)", '1.5000000000000000e+000'), (30, 0, "CONVERT(bigint, 9223372036854775807)", '9223372036854775807'),
                    (20, 0, "CONVERT(datetime2(3), '2026-12-27T01:02:03.004')", '2026-12-27T01:02:03.004'),
                    (50, 0, "CONVERT(varbinary(4), 0x00FF10)", '0x00FF10'), (30, 0, "CONVERT(bit, 1)", '1'), (20, 0, "N''", ''),
                    (30, 0, "NULL", None), (20, 1, "N'synthetic, to be hidden'", None)):
                self.sequence += 1
                key = self.rows(f"""
SET NOCOUNT ON;
INSERT internal.execution_parameter_values
    (execution_id, object_type, parameter_data_type, parameter_name, parameter_value, sensitive, [required], value_set, runtime_override)
VALUES (?, ?, N'String', ?, CONVERT(sql_variant, {value}), ?, 0, 1, 0);
SELECT CONVERT(bigint, SCOPE_IDENTITY()) AS id;""", (execution_id, scope, f'{self.prefix}_{self.sequence}', sensitive))[0]['id']
                wanted[key] = shown
            fence = self.rows(load_query('api-values-parameters-fence.sql'), (execution_id,))[0]['upper_id']
            # One page takes every parameter of the execution, however many it had.
            limit = self.rows('SELECT COUNT(*) AS n FROM catalog.execution_parameter_values WHERE execution_id = ?;', (execution_id,))[0]['n']
            typed = self.rows(load_query('api-values-parameters-by-type-page.sql'), (execution_id, limit + 1, fence, None, None, None, None, 0))
            for name, rows in (('by scope', self.page(execution_id, limit, fence)), ('by name', self.page(execution_id, limit, fence, by_name=True)),
                               ('filtered', self.page(execution_id, limit, fence, types=('String',))), ('by type', typed)):
                with self.subTest(statement=name):
                    values = {row['execution_parameter_id']: row['value'] for row in rows}
                    self.assertEqual({key: values[key] for key in wanted}, wanted)
        finally:
            self.cursor.execute('ROLLBACK TRANSACTION parameter_values;')

    def test_parameter_pages_by_data_type_walk_both_directions_with_and_without_filters(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions
WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;
""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        baseline = self.keys(execution_id, 2**63 - 1)
        self.cursor.execute('SAVE TRANSACTION parameter_types;')
        try:
            # Case and a trailing space tie under the collation, so the ID orders those spellings.
            for round_ in range(2):
                for index, data_type in enumerate(('String', 'string', 'Int32', 'String ', *PARAMETER_TYPES, 'Object')):
                    self.insert_parameter(execution_id, (20, 30, 50, 32767)[(index + round_) % 4], data_type=data_type)
            fence = self.rows(load_query('api-values-parameters-fence.sql'), (execution_id,))[0]['upper_id']
            later = self.insert_parameter(execution_id, 20, data_type='Boolean')
            selections = ((None, None), ((30,), None), ((20, 50), None), (None, ('Int32', 'String')), ((20, 30, 50), PARAMETER_TYPES),
                          ((50,), ('String',)))
            for (scopes, types), descending in itertools.product(selections, (False, True)):
                order = 'DESC' if descending else 'ASC'
                expected = [row for row in self.rows(f"""
SELECT execution_parameter_id, object_type, parameter_data_type FROM catalog.execution_parameter_values
WHERE execution_id = ? AND execution_parameter_id <= ?
ORDER BY parameter_data_type {order}, execution_parameter_id {order};
""", (execution_id, fence)) if (scopes is None or row['object_type'] in scopes)
                            and (types is None or row['parameter_data_type'] in types)]
                self.assertTrue(expected)
                for limit in (1, 4):
                    with self.subTest(scopes=scopes, types=types, descending=descending, limit=limit):
                        actual, last = [], (None, None)
                        for _ in range(len(expected) + 2):
                            rows = self.rows(load_query('api-values-parameters-by-type-page.sql'),
                                             (execution_id, limit + 1, fence, *last,
                                              None if scopes is None else sum(self.SCOPE_BITS[code] for code in scopes),
                                              None if types is None else sum(1 << PARAMETER_TYPES.index(name) for name in types),
                                              int(descending)))
                            rows = [row for row in rows if not row['page_empty']]
                            actual += rows[:limit]
                            if len(rows) <= limit:
                                break
                            last = actual[-1]['sql_type'], actual[-1]['execution_parameter_id']
                        self.assertEqual([(row['execution_parameter_id'], row['sql_type']) for row in actual],
                                         [(row['execution_parameter_id'], row['parameter_data_type']) for row in expected])
                        self.assertNotIn(later, [row['execution_parameter_id'] for row in actual])
        finally:
            self.cursor.execute('ROLLBACK TRANSACTION parameter_types;')
        self.assertEqual(self.keys(execution_id, 2**63 - 1), baseline)

    SYNTHETIC = object()

    def insert_override(self, execution_id, path, sensitive=False, value=SYNTHETIC):
        self.sequence += 1
        # Distinct synthetic values by default; None stores SQL NULL; a sensitive row stores none in the clear.
        value = f'batch D override {self.sequence}' if value is self.SYNTHETIC else value
        return self.rows("""
SET NOCOUNT ON;
INSERT internal.execution_property_override_values
    (execution_id, property_path, property_value, sensitive_property_value, sensitive)
VALUES (?, ?, CASE WHEN ? = 0 THEN ? END, NULL, ?);
SELECT CONVERT(bigint, SCOPE_IDENTITY()) AS property_id;
""", (execution_id, path, int(sensitive), value, int(sensitive)))[0]['property_id']

    @staticmethod
    def bounded(value):
        # The page SQL's projection, computed here independently: the first 32,770 UTF-16 units, one fewer when the
        # cut would end on a high surrogate of a longer value (32,769 permitted units plus one marks truncation).
        if value is None:
            return None
        units = value.encode('utf-16-le')
        if len(units) <= 65540:
            return value
        cut = 32769 if 0xD800 <= int.from_bytes(units[65538:65540], 'little') <= 0xDBFF else 32770
        return units[:cut * 2].decode('utf-16-le')

    def override_page(self, execution_id, limit, upper, last=None, *, by_path=False, descending=False, show=True):
        rows = self.rows(load_query('api-values-overrides-page.sql'),
                         (execution_id, limit + 1, upper, last, int(show), int(by_path), int(descending)))
        self.assertLessEqual(len(rows), limit + 1)
        self.assertEqual({row['execution_id'] for row in rows}, {execution_id})
        self.assertEqual(len({row['anchor_missing'] for row in rows}), 1)
        if rows[0]['page_empty']:
            self.assertEqual(len(rows), 1)
            self.assertIsNone(rows[0]['property_id'])
            return [], bool(rows[0]['anchor_missing'])
        self.assertTrue(all(not row['page_empty'] and not row['anchor_missing'] for row in rows))
        self.assertTrue(all(row['value'] is None for row in rows if row['sensitive'] or not show))
        return rows, False

    def test_override_pages_by_id_and_path_walk_both_directions_and_report_a_vanished_anchor(self):
        executions = self.rows("""
SELECT TOP (1) execution_id FROM catalog.executions
WHERE status IN (3, 4, 6, 7, 9) ORDER BY execution_id DESC;
""")
        self.assertTrue(executions, 'The local SSISDB needs a completed visible execution for this test.')
        execution_id = executions[0]['execution_id']
        baseline = self.rows('SELECT property_id FROM catalog.execution_property_override_values WHERE execution_id = ?',
                             (execution_id,))
        self.cursor.execute('SAVE TRANSACTION override_paths;')
        try:
            # Case and trailing-space spellings tie under the collation and the ID orders them; accents do not tie
            # (CI_AS). A 4,000-character path is a valid anchor although no cursor could carry it.
            stem = '\\Package.Variables[User::' + self.prefix
            long_path = (stem + '_m')[:3000] + 'x' * (4000 - len((stem + '_m')[:3000]))
            # Values crossing the 32,770-unit bound: a surrogate pair split by the cut, and one just after it.
            split, whole = 'x' * 32769 + '😀' + 'tail', 'y' * 32770 + '😀'
            self.assertEqual(self.bounded(split), 'x' * 32769); self.assertEqual(self.bounded(whole), 'y' * 32770)
            auto = self.SYNTHETIC
            ids = [self.insert_override(execution_id, path, sensitive, value)
                   for path, sensitive, value in ((stem + '_b]', False, split), (stem.upper() + '_B]', True, auto),
                                                  (stem + '_a]', False, None), (stem + '_b] ', False, whole),
                                                  (long_path, False, auto), (stem + '_ä]', False, '影😀'),
                                                  (stem + '_A]', True, auto), ('影' + stem, False, ''),
                                                  (stem + '_b]', False, auto))]
            # A permitted SQL NULL stays NULL, distinct from ''.
            self.assertEqual(self.rows('SELECT property_value FROM catalog.execution_property_override_values WHERE property_id = ?',
                                       (ids[2],))[0]['property_value'], None)
            self.assertEqual(len(long_path), 4000)
            fence = self.rows(load_query('api-values-overrides-fence.sql'), (execution_id,))[0]['upper_id']
            self.assertEqual(fence, ids[-1])
            later = [self.insert_override(execution_id, stem + '_0]'), self.insert_override(execution_id, stem + '_b]')]
            for by_path, descending in itertools.product((True, False), (False, True)):
                order = 'DESC' if descending else 'ASC'
                keys = f'property_path {order}, property_id {order}' if by_path else f'property_id {order}'
                for limit, show in ((1, True), (2, False), (3, True)):
                    # Whole projected rows, look-ahead included: path, sensitivity and the value the policy permits.
                    expected = [(row['property_id'], row['property_path'], row['sensitive'], self.bounded(row['value']))
                                for row in self.rows(f"""
SELECT property_id, property_path, sensitive, CASE WHEN ? = 1 AND sensitive = 0 THEN property_value END AS value
FROM catalog.execution_property_override_values
WHERE execution_id = ? AND property_id <= ?
ORDER BY {keys};
""", (int(show), execution_id, fence))]
                    self.assertEqual(len(expected), len(baseline) + len(ids))
                    self.assertTrue(any(row[3] is not None for row in expected) == show)
                    with self.subTest(by_path=by_path, descending=descending, limit=limit):
                        actual, last = [], None
                        for _ in range(len(expected) + 2):
                            rows, missing = self.override_page(execution_id, limit, fence, last, by_path=by_path,
                                                               descending=descending, show=show)
                            self.assertFalse(missing)
                            self.assertEqual([(r['property_id'], r['property_path'], r['sensitive'], r['value']) for r in rows],
                                             expected[len(actual):len(actual) + limit + 1])
                            actual += [row['property_id'] for row in rows[:limit]]
                            if len(rows) <= limit:
                                break
                            last = actual[-1]
                        else:
                            self.fail('Unbounded or non-progressing override cursor chain.')
                        self.assertEqual(actual, [row[0] for row in expected])
                        self.assertTrue(set(actual).isdisjoint(later))
                        # The last row still exists: its continuation is an empty page, not a vanished anchor.
                        self.assertEqual(self.override_page(execution_id, limit, fence, actual[-1], by_path=by_path,
                                                            descending=descending, show=show), ([], False))
            # A path page whose last row is gone, or lies past the fence, cannot continue; the ID order needs no row.
            self.cursor.execute('DELETE internal.execution_property_override_values WHERE property_id = ?', ids[2])
            for last in (ids[2], later[0], 2**63 - 1):
                for descending in (False, True):
                    self.assertEqual(self.override_page(execution_id, 2, fence, last, by_path=True, descending=descending),
                                     ([], True))
            rows, missing = self.override_page(execution_id, 2, fence, ids[2])
            self.assertEqual(([row['property_id'] for row in rows], missing), (ids[3:6], False))
            rows, missing = self.override_page(execution_id, 2, fence, ids[2], descending=True)
            before = [row['property_id'] for row in self.rows("""
SELECT TOP (3) property_id FROM catalog.execution_property_override_values
WHERE execution_id = ? AND property_id < ? ORDER BY property_id DESC;
""", (execution_id, ids[2]))]
            self.assertEqual(([row['property_id'] for row in rows], missing), (before, False))
            self.assertEqual(before[:2], ids[1::-1])
        finally:
            self.cursor.execute('ROLLBACK TRANSACTION override_paths;')
        self.assertEqual(self.rows('SELECT property_id FROM catalog.execution_property_override_values WHERE execution_id = ?',
                                   (execution_id,)), baseline)
