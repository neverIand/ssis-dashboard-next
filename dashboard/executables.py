"""Page one visible execution's observations before retrieving paths/names."""

from dashboard import api_validation as inputs, cursors, paging, serialization as wire
from dashboard.db import catalog_query
from dashboard.inspection import visible_execution
from dashboard.observability import observed_duration
from dashboard.timestamps import utc_now
from dashboard.validation import InvalidInput


QUERY_PARAMETERS = ('limit', 'cursor', 'sort', 'direction', 'result', 'q')
# The page SQL's @order for each wire sort. Names reach 4,000 characters, so a name cursor keeps only the last ID
# (the SQL reads that row's name); the other orders carry their key.
ORDERS = {'statistics_id': 0, 'started_at': 1, 'ended_at': 2, 'duration_seconds': 3, 'result': 4, 'name': 5}
# The results that select rows: a name of the vocabulary, or none for a row without one (running, or never recorded).
RESULTS = {name: code for code, name in wire.EXECUTABLE_RESULTS.items()} | {'none': None}
_IDENTITIES = ('statistics_id', 'name')
_NUMBERS = {'duration_seconds': paging.TICKS, 'result': (-32768, 32767)}


def _seek(state, sort):
    return paging.seek_key(state, sort, identities=_IDENTITIES, numbers=_NUMBERS)


def _key(row, item, sort):
    """The last row's exact database key."""
    if sort in _IDENTITIES:
        return item['statistics_id']
    if sort == 'duration_seconds':
        return paging.duration_key(row)
    if sort == 'result':
        return None if row['execution_result'] is None else str(row['execution_result'])
    return item[sort]


def _serialize(row, identifier, upper):
    if wire.bigint(row['execution_id']) != identifier or not 0 < row['statistics_id'] <= upper:
        raise ValueError('Unexpected executable identity.')
    return {
        'statistics_id': wire.bigint(row['statistics_id']), 'execution_id': identifier,
        'executable_id': wire.bigint(row['executable_id']),
        'package_name': wire.catalog_text(row['package_name'], 260, units=True, name=True),
        'package_path': wire.catalog_text(row['package_path'], 16384),
        'execution_path': wire.catalog_text(row['execution_path'], 16384),
        'name': wire.catalog_text(row['name'], 4000, units=True),
        'started_at': wire.utc_timestamp(row['started_at']), 'ended_at': wire.utc_timestamp(row['ended_at']),
        'duration_seconds': observed_duration(row['started_at'], row['ended_at']),
        'result': wire.executable_result(row['execution_result']),
    }


def executable_page(value, values, config):
    now = utc_now()
    with paging.cursor_inputs(values):
        identifier = inputs.identifier(value)
        selection = {'execution_id': value, 'limit': inputs.integer(values['limit']) if 'limit' in values else 50,
                     'sort': values.get('sort', 'started_at'), 'direction': values.get('direction', 'asc')}
        if selection['sort'] not in ORDERS or selection['direction'] not in ('asc', 'desc'):
            raise InvalidInput('Unsupported executable order.')
        result, search = values.get('result'), inputs.search_text(values.get('q'))
        if result is not None and result not in RESULTS:
            raise InvalidInput('Unsupported executable result.')
        # Only a filter that is there belongs to the selection, so cursors from before the filters continue.
        selection.update({key: value for key, value in (('result', result), ('q', search)) if value is not None})
        selection_digest, scope = cursors.digest(selection), cursors.scope_digest(config)
        state, upper, last, as_of = paging.continuation(values, resource='v1/executables', selection=selection_digest,
                                                        scope=scope, now=now)
        last_time, last_number, last_null = _seek(state, selection['sort'])

    execution = visible_execution(value, config, as_of=now)
    query = catalog_query(config)
    if state is None:
        upper, _ = paging.fence(query, 'api-executables-fence.sql', (identifier,), scoped=True)
    rows = []
    if upper is not None:
        rows, anchor_missing = paging.observation_rows(
            query('api-executables-page.sql', (identifier, selection['limit'] + 1, upper, last, last_time, last_number,
                  last_null, ORDERS[selection['sort']], int(selection['direction'] == 'desc'), RESULTS.get(result),
                  int(result == 'none'), search)),
            limit=selection['limit'], execution_id=value, identity='statistics_id', label='executable',
            flag='anchor_missing')
        if anchor_missing:
            # Only a name continuation looks its anchor up; a vanished row restarts the order.
            if state is None or selection['sort'] != 'name' or rows:
                raise ValueError('Unexpected executable anchor.')
            raise cursors.InvalidCursor(expired=True)
        if any(row['statistics_id'] is None for row in rows):
            raise ValueError('Missing executable statistics ID.')
    serialized = paging.unique([_serialize(row, value, upper) for row in rows], 'statistics_id',
                               'Duplicate executable statistics ID.')
    has_more = len(serialized) > selection['limit']
    data = serialized[:selection['limit']]
    token = None
    if has_more:
        key = _key(rows[selection['limit'] - 1], data[-1], selection['sort'])
        try:
            _seek({'sort_key': [key], 'sort_nulls': [key is None], 'last_id': data[-1]['statistics_id']}, selection['sort'])
        except cursors.InvalidCursor:
            raise ValueError('Invalid executable sort key.') from None
        token = paging.next_cursor(resource='v1/executables', selection=selection_digest, scope=scope, as_of=as_of,
                                   upper=upper, last_id=data[-1]['statistics_id'], key=[key], nulls=[key is None])
    logging = execution['logging_level']
    availability = ('available' if data else 'not-recorded' if logging is not None and logging['code'] == 0 else 'unknown')
    return data, paging.page_meta(limit=selection['limit'], sort=selection['sort'], direction=selection['direction'],
                                  as_of=as_of, upper=upper, token=token, has_more=has_more, availability=availability)
