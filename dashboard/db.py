"""SQL resources, parameter binding, and ownership of one query's resources."""

from importlib.resources import files
import re
from time import perf_counter

import pyodbc

from dashboard.observability import record_query


_BIGINT_MAX = 2 ** 63 - 1


def validate_timeouts(login_timeout, query_timeout):
    """Reject unbounded or invalid timeout settings before opening a connection."""
    for name, value in (
        ('DB_LOGIN_TIMEOUT_SECONDS', login_timeout),
        ('DB_QUERY_TIMEOUT_SECONDS', query_timeout),
    ):
        if type(value) is not int or not 1 <= value <= 2_147_483_647:
            raise ValueError(f'{name} must be a positive 32-bit integer in seconds.')


def load_query(query_file):
    """Read a flat, checked-in SQL resource, independent of the working directory."""
    if not isinstance(query_file, str) or not re.fullmatch(r'[A-Za-z0-9_-]+\.sql', query_file):
        raise ValueError('query_file must be a SQL resource basename.')
    return files('dashboard').joinpath('query', query_file).read_text(encoding='utf-8-sig')


def _close_resources(cursor, connection, *, operation_failed):
    """Attempt both closes; an operation failure takes precedence over cleanup."""
    first_error = None
    for resource in (cursor, connection):
        if resource is not None:
            try:
                resource.close()
            except BaseException as error:
                # Even cancellation during cursor cleanup must attempt the
                # connection close. Never replace an existing query failure.
                if first_error is None:
                    first_error = error
    if first_error is not None and not operation_failed:
        raise first_error
    return first_error is not None


def execute_query(query_file, parameters=(), *, connection_string, one_row=False, result_sets=False,
                  login_timeout, query_timeout, on_complete=None, typed_timestamps=False,
                  declared_parameters=False, autocommit=False):
    """Execute bound SQL and return legacy dictionaries, closing owned resources.

    Keep pyodbc's existing transaction defaults. An empty single-row result is
    {}, an empty multi-row result is [], and ODBC-returned values stay typed.
    result_sets returns every result of a batch, a list of rows for each.
    Each call owns its connection and cursor; no Flask context is required.
    An optional observer receives safe metadata after cleanup, never row values.
    typed_timestamps opts new API queries into exact datetimeoffset conversion;
    the default preserves the legacy driver values and formatted SQL shapes.
    declared_parameters requires SQL to DECLARE/CONVERT each parameter's type.
    It binds None with the driver's explicit NULL marker to avoid expensive
    SQLDescribeParam calls for complex batches. Non-NULL values stay unchanged.
    autocommit saves opening a transaction and rolling it back, for one read-only statement that runs often.
    """
    validate_timeouts(login_timeout, query_timeout)
    if type(typed_timestamps) is not bool:
        raise ValueError('typed_timestamps must be a Boolean.')
    if type(declared_parameters) is not bool:
        raise ValueError('declared_parameters must be a Boolean.')
    if type(autocommit) is not bool:
        raise ValueError('autocommit must be a Boolean.')
    if type(result_sets) is not bool or (result_sets and one_row):
        raise ValueError('result_sets must be a Boolean, and excludes one_row.')
    query = load_query(query_file)
    parameters = tuple(parameters)
    if declared_parameters:
        # BinaryNull carries SQL_NULL_DATA without type discovery. These batches
        # assign the NULL to an explicitly typed SQL variable before using it.
        parameters = tuple(pyodbc.BinaryNull if value is None else value for value in parameters)
    connection = None
    cursor = None
    operation_failed = False
    started = perf_counter()
    stage = 'connect'
    outcome = 'error'
    row_count = None
    cleanup_failed = False
    try:
        connection = pyodbc.connect(connection_string, timeout=login_timeout, autocommit=autocommit)
        stage = 'timeout_setup'
        connection.timeout = query_timeout
        if typed_timestamps:
            from dashboard.timestamps import SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset

            stage = 'converter_setup'
            connection.add_output_converter(SQL_SS_TIMESTAMPOFFSET, decode_datetimeoffset)
        stage = 'cursor'
        cursor = connection.cursor()
        stage = 'execute'
        cursor.execute(query, parameters)
        stage = 'fetch'
        if one_row:
            row = cursor.fetchone()
            stage = 'map'
            result = {} if row is None else dict(zip([column[0] for column in cursor.description], row))
            row_count = int(row is not None)
        else:
            results = []
            while True:
                rows = cursor.fetchall()
                stage = 'map'
                columns = [column[0] for column in cursor.description] if rows else ()
                results.append([dict(zip(columns, row)) for row in rows])
                stage = 'fetch'
                # An error later in the batch is raised here, not hidden behind the results before it.
                if not result_sets or not cursor.nextset():
                    break
            result = results if result_sets else results[0]
            row_count = sum(map(len, results))
        outcome = 'ok'
        return result
    except BaseException as error:
        operation_failed = True
        outcome = 'error' if isinstance(error, Exception) else 'cancelled'
        raise
    finally:
        try:
            cleanup_failed = _close_resources(cursor, connection, operation_failed=operation_failed)
        except BaseException as error:
            cleanup_failed = True
            stage = 'cleanup'
            outcome = 'error' if isinstance(error, Exception) else 'cancelled'
            raise
        finally:
            if on_complete is not None:
                report = {
                    'query': query_file,
                    'duration_ms': round(max(0.0, perf_counter() - started) * 1000, 3),
                    'outcome': outcome,
                    'rows': row_count if outcome == 'ok' else None,
                    'failure_stage': None if outcome == 'ok' else stage,
                    'cleanup_failed': cleanup_failed,
                }
                try:
                    on_complete(report)
                except BaseException as error:
                    # Preserve active query/cleanup failures. Ordinary observer
                    # errors are best effort; cancellation on success propagates.
                    if outcome == 'ok' and not isinstance(error, Exception):
                        raise


def catalog_query(config, *, declared_parameters=True, autocommit=False):
    """Bind API reads to the configured connection, timeouts, typed timestamps and query observer.

    The returned query(resource, parameters=(), *, one_row=False, result_sets=False) passes everything else to
    execute_query.
    """
    def query(resource, parameters=(), *, one_row=False, result_sets=False):
        return execute_query(resource, parameters, connection_string=config['CONNECTION_STRING']['main'],
                             one_row=one_row, result_sets=result_sets, login_timeout=config['DB_LOGIN_TIMEOUT_SECONDS'],
                             query_timeout=config['DB_QUERY_TIMEOUT_SECONDS'], typed_timestamps=True,
                             declared_parameters=declared_parameters, autocommit=autocommit, on_complete=record_query)
    return query


def tracked_xml(ids):
    """An ID-list parameter. Integers only, so the XML cannot carry markup from anywhere else."""
    if any(type(i) is not int or not 1 <= i <= _BIGINT_MAX for i in ids):
        raise ValueError('Tracked IDs must be positive BIGINT values.')
    return '<t>' + ''.join(f'<i>{i}</i>' for i in ids) + '</t>'
