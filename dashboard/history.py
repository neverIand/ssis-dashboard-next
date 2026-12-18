"""Bounded exact/LIKE history; estimates stay within each visible package."""

import re

from dashboard import api_validation as inputs, cursors, paging, serialization as wire
from dashboard.db import catalog_query
from dashboard.estimates import serialize_estimate
from dashboard.executions import serialize_execution
from dashboard.timestamps import as_timestamp, sql_timestamp, utc_now
from dashboard.validation import InvalidInput


QUERY_PARAMETERS = ('folder', 'project', 'package', 'match', 'status', 'limit', 'cursor', 'sort', 'direction')
# The page SQL's @order for each wire sort. Each order is followed by the execution ID in the same direction; an ID
# cursor keeps only the last ID, the others carry their key.
ORDERS = {'execution_id': 0, 'created_at': 1, 'started_at': 2, 'ended_at': 3, 'duration_seconds': 4, 'status': 5}
_NUMBER_RANGES = {'duration_seconds': (0, 2**63 - 1), 'status': (-2**31, 2**31 - 1)}
# Every execution has a creation time and a status.
_REQUIRED = frozenset(('execution_id', 'created_at', 'status'))


def _seek(state, sort, statuses):
    """Authenticated cursor state as (time, number, NULL flag) binds, never NULL: the batches bind no NULL. A status key
    is one of the selected statuses, since each row keeps the status its page was selected by."""
    if state is None:
        return '', 0, 0
    key, nulls = state['sort_key'], state['sort_nulls']
    if (type(key) is not list or len(key) != 1 or type(nulls) is not list or len(nulls) != 1
            or type(nulls[0]) is not bool or nulls[0] != (key[0] is None) or (nulls[0] and sort in _REQUIRED)):
        raise cursors.InvalidCursor()
    if sort == 'execution_id':
        if key[0] != state['last_id']:
            raise cursors.InvalidCursor()
        return '', 0, 0
    if key[0] is None:
        return '', 0, 1
    if sort in _NUMBER_RANGES:
        low, high = _NUMBER_RANGES[sort]
        if (not isinstance(key[0], str) or re.fullmatch(r'0|-?[1-9][0-9]{0,18}', key[0]) is None
                or not low <= int(key[0]) <= high or sort == 'status' and int(key[0]) not in statuses):
            raise cursors.InvalidCursor()
        return '', int(key[0]), 0
    return sql_timestamp(inputs.timestamp(key[0])), 0, 0


def _key(row, item, sort):
    """The last row's exact database key: duration in 100-ns ticks, not JSON's rounded seconds."""
    if sort == 'execution_id':
        return item['execution_id']
    if sort == 'duration_seconds':
        if row['started_at'] is None or row['ended_at'] is None:
            return None
        ticks = as_timestamp(row['ended_at']).utc_ticks - as_timestamp(row['started_at']).utc_ticks
        return None if ticks < 0 else str(ticks)
    if sort == 'status':
        return str(row['status'])
    return item[sort]


def history_page(values, config):
    now = utc_now()
    with paging.cursor_inputs(values):
        if not {'folder', 'project', 'package'} <= values.keys():
            raise InvalidInput('A complete history scope is required.')
        matching = values.get('match', 'exact')
        if matching not in ('exact', 'like'):
            raise InvalidInput('Unsupported history matching mode.')
        selection = {name: inputs.catalog_name(values[name], utf16_units=512 if matching == 'like'
                                               else 260 if name == 'package' else 128)
                     for name in ('folder', 'project', 'package')}
        if matching == 'like':
            selection = {name: value.replace('*', '%') for name, value in selection.items()}
            selection['match'] = 'like'
        selection.update(status=inputs.statuses(values['status']) if 'status' in values else (2, 7),
                         limit=inputs.integer(values['limit']) if 'limit' in values else 50,
                         sort=values.get('sort', 'execution_id'), direction=values.get('direction', 'desc'))
        if selection['sort'] not in ORDERS or selection['direction'] not in ('asc', 'desc'):
            raise InvalidInput('Unsupported history order.')
        digest, scope = cursors.digest(selection), cursors.scope_digest(config)
        state, upper, last, as_of = paging.continuation(values, resource='v1/history', selection=digest,
                                                        scope=scope, now=now)
        last_time, last_number, last_null = _seek(state, selection['sort'], selection['status'])

    # These batches bind no NULL: an unused status slot repeats an included status (below).
    query = catalog_query(config, declared_parameters=False)
    status = selection['status']
    resource = 'api-history-pattern' if matching == 'like' else 'api-history'
    # Duplicate an included status rather than binding unused NULLs: identical
    # IN membership without pyodbc's per-NULL parameter-type descriptions.
    parameters = (selection['folder'], selection['project'], selection['package'], *status, *([status[0]] * (9 - len(status))))
    if state is None:
        upper, _ = paging.fence(query, resource + '-fence.sql', parameters)
    rows = [] if upper is None else query(resource + '-page.sql', (
        *parameters, selection['limit'] + 1, upper, 0 if last is None else last, int(selection['direction'] == 'desc'),
        ORDERS[selection['sort']], last_time, last_number, last_null))
    if len(rows) > selection['limit'] + 1:
        raise ValueError('Unexpected history page size.')
    serialized = []
    for row in rows:
        wire.bigint(row['execution_id'])
        # Each row keeps the status its page was selected by (the batch returns it, not a later read).
        if (row['execution_id'] > upper or row['status'] not in status
                or type(row['logging_rows']) is not int or row['logging_rows'] not in (0, 1)
                or (row['logging_rows'] == 0 and row['logging_level'] is not None)):
            raise ValueError('Unexpected history metadata.')
        serialized.append({**serialize_execution(row, as_of=now), 'estimate': serialize_estimate(row)})
    paging.unique(serialized, 'execution_id', 'Duplicate history execution ID.')
    has_more = len(serialized) > selection['limit']
    data = serialized[:selection['limit']]
    token = None
    if has_more:
        last_id = data[-1]['execution_id']
        key = _key(rows[selection['limit'] - 1], data[-1], selection['sort'])
        try:
            _seek({'sort_key': [key], 'sort_nulls': [key is None], 'last_id': last_id}, selection['sort'],
                  selection['status'])
        except cursors.InvalidCursor:
            raise ValueError('Invalid history sort key.') from None
        token = paging.next_cursor(resource='v1/history', selection=digest, scope=scope, as_of=as_of,
                                   upper=upper, last_id=last_id, key=[key], nulls=[key is None])
    return data, paging.page_meta(limit=selection['limit'], sort=selection['sort'], direction=selection['direction'],
                                  as_of=as_of, upper=upper, token=token, has_more=has_more)
