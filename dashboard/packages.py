"""The packages that ran in the creation cohort, one row each: the Packages view of the Overview.

Three reads, since each costs something else, so that the rows never wait for the rest:

- package_page: the rows and the counts by status, from the executions of the period alone. With run=none it pages the
  packages that have an earlier run but none in the period, and then holds what recent_runs gives as well.
- recent_runs: for the rows on a page, the latest runs and the typical duration, and how many packages have no run in the
  period. All of it needs runs from before the period, so it reads the newest RECENT_EXECUTIONS and always the whole period.
- first_errors: the first error of a few failed runs, whose time follows the length of their logs.

A package is one folder, project and package name; its last run is the visible execution with the highest ID.
"""

from dashboard import api_validation as inputs, paging, serialization as wire
from dashboard.db import catalog_query, tracked_xml
from dashboard.estimates import serialize_estimate
from dashboard.executions import output_name
from dashboard.metrics import status_counts
from dashboard.observability import observed_duration
from dashboard.timestamps import sql_timestamp, utc_now
from dashboard.validation import InvalidInput


SORTS = ('status', 'package_name', 'last_run', 'duration_seconds', 'run_count', 'failed_count')
RECENT_EXECUTIONS = 20000
LATEST_RUNS = 10
ERROR_EXECUTIONS = 20
MAX_PAGE = 1_000_000
MAX_MESSAGE = 1300   # UTF-16 units
_SCOPE = tuple(name for name in inputs.COHORT_PARAMETERS if name != 'status')
QUERY_PARAMETERS = (*inputs.COHORT_PARAMETERS, 'run', 'limit', 'page', 'sort', 'direction')
RECENT_PARAMETERS = (*_SCOPE, 'executions')


def _cohort(selection, start, end):
    status = selection['status']
    return (sql_timestamp(start), sql_timestamp(end), selection['folder'], selection['project'], selection['package'],
            selection['folder_pattern'], selection['project_pattern'], *status, *([None] * (9 - len(status))))


def _package(row, *, as_of):
    """The names and the last run of one row."""
    return {
        'folder_name': output_name(row['folder_name']), 'project_name': output_name(row['project_name']),
        'package_name': output_name(row['package_name'], 260),
        'last_run': {
            'execution_id': wire.bigint(row['last_id']), 'status': wire.execution_status(row['status']),
            'created_at': wire.utc_timestamp(row['created_at']), 'started_at': wire.utc_timestamp(row['started_at']),
            'ended_at': wire.utc_timestamp(row['ended_at']),
            'duration_seconds': observed_duration(row['started_at'], row['ended_at']),
            'elapsed_seconds': wire.elapsed_seconds(row['started_at'], row['ended_at'], as_of=as_of),
        },
    }


def _counted(row):
    """What the period holds of the package. The last failed run has no time, and is left out, when it is gone by now."""
    runs, failed = wire.count(row['run_count']), wire.count(row['failed_count'])
    if not 0 <= failed <= runs or runs == 0 or (failed == 0) != (row['last_failed_id'] is None):
        raise ValueError('Unexpected package counts.')
    created = wire.utc_timestamp(row['last_failed_created_at'])
    return {'run_count': runs, 'failed_count': failed, 'last_failed_run': None if created is None else {
        'execution_id': wire.bigint(row['last_failed_id']), 'created_at': created}}


def _recent(counts, rows, runs):
    """(number of packages without a run in the period, the other count rows, the latest runs and estimate of each row)."""
    none = [row for row in counts if row['status_code'] is None]
    if len(none) > 1:
        raise ValueError('Duplicate package group.')
    latest = {row['last_id']: [] for row in rows}
    for run in runs:
        latest[run['last_id']].append({'execution_id': wire.bigint(run['execution_id']),
                                       'status': wire.execution_status(run['status'])})
    if any(not 1 <= len(items) <= LATEST_RUNS for items in latest.values()):
        raise ValueError('Unexpected number of latest runs.')
    return (wire.count(none[0]['package_count']) if none else 0, [row for row in counts if row['status_code'] is not None],
            [{'execution_id': wire.bigint(row['last_id']), 'latest_runs': latest[row['last_id']],
              'estimate': serialize_estimate(row)} for row in rows])


def package_page(values, config, *, fixed_to):
    now = utc_now()
    selection, start, end = inputs.execution_cohort(values, config, now=now, fixed_to=fixed_to)
    run, sort, direction = values.get('run', 'period'), values.get('sort', 'status'), values.get('direction', 'asc')
    if run not in ('period', 'none') or sort not in SORTS or direction not in ('asc', 'desc'):
        raise InvalidInput('Unsupported package selection.')
    limit = inputs.integer(values['limit']) if 'limit' in values else 50
    page = inputs.integer(values['page'], maximum=MAX_PAGE) if 'page' in values else 1
    parameters = (*_cohort(selection, start, end), limit + 1, (page - 1) * limit, sort, int(direction == 'desc'))
    query, missing, recent = catalog_query(config), None, None
    if run == 'period':
        counts, rows = query('api-metrics-packages.sql', parameters, result_sets=True)
    else:
        counts, rows, runs = query('api-metrics-packages-recent.sql', (*parameters, None, RECENT_EXECUTIONS), result_sets=True)
        missing, counts, recent = _recent(counts, rows, runs)
        recent = recent[:limit]
    if len(rows) > limit + 1:
        raise ValueError('Unexpected package page size.')
    nothing = {'run_count': 0, 'failed_count': 0, 'last_failed_run': None}
    data = [{**_package(row, as_of=now), **(_counted(row) if run == 'period' else nothing)} for row in rows[:limit]]
    paging.unique([item['last_run'] for item in data], 'execution_id', 'Duplicate package row.')
    return ({**status_counts(counts, 'package_count'), 'packages': data, 'no_run_count': missing, 'recent': recent},
            {'from': selection['from'], 'to': selection['to'], 'status_scope': 'all', 'run': run, 'limit': limit, 'page': page,
             'sort': sort, 'direction': direction, 'has_more': len(rows) > limit, 'consistency': 'live'})


def recent_runs(values, config, *, fixed_to):
    selection, start, end = inputs.execution_cohort(values, config, now=utc_now(), fixed_to=fixed_to)
    # Without rows only the packages without a run are counted: an empty list, where NULL would ask for a page of them.
    targets = inputs.identifiers(values['executions'], maximum=200) if 'executions' in values else ()
    counts, rows, runs = catalog_query(config)('api-metrics-packages-recent.sql', (
        *_cohort(selection, start, end), 0, 0, 'status', 0, tracked_xml(targets), RECENT_EXECUTIONS), result_sets=True)
    if not {row['last_id'] for row in rows} <= set(targets):
        raise ValueError('Unexpected package row.')
    missing, _, recent = _recent(counts, rows, runs)
    return ({'no_run_count': missing, 'recent': recent},
            {'from': selection['from'], 'to': selection['to'], 'execution_limit': RECENT_EXECUTIONS, 'consistency': 'live'})


def _error(row):
    if row['event_id'] is None:
        return None
    if row['message_time'] is None:
        raise ValueError('Missing event time.')
    return {'event_id': wire.bigint(row['event_id']), 'message_time': wire.utc_timestamp(row['message_time']),
            'source_name': wire.catalog_text(row['source_name'], 4000, units=True),
            'subcomponent_name': wire.catalog_text(row['subcomponent_name'], 4000, units=True),
            'message': wire.catalog_text(row['message'], MAX_MESSAGE, units=True), 'truncated': wire.boolean(row['truncated'])}


def first_errors(values, config):
    """NULL for an execution without an error; one that is not visible has no row."""
    if 'executions' not in values:
        raise InvalidInput('The failed runs are required.')
    targets = inputs.identifiers(values['executions'], maximum=ERROR_EXECUTIONS)
    rows = catalog_query(config)('api-metrics-packages-errors.sql', (tracked_xml(sorted(targets)),))
    if not {row['execution_id'] for row in rows} <= set(targets):
        raise ValueError('Unexpected execution.')
    return paging.unique([{'execution_id': wire.bigint(row['execution_id']), 'error': _error(row)} for row in rows],
                         'execution_id', 'Duplicate execution.')
