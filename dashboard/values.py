"""Bounded value sections with SQL and independent serializer redaction."""

from dashboard import api_validation as inputs, cursors, paging, serialization as wire
from dashboard.db import catalog_query
from dashboard.inspection import visible_execution
from dashboard.timestamps import utc_now
from dashboard.validation import InvalidInput


QUERY_PARAMETERS = ('limit', 'cursor', 'section', 'scope', 'sql_type', 'sort', 'direction')
SECTIONS = {'parameters': 'execution_parameter_id', 'overrides': 'property_id'}
# Parameters sort by scope (object type), name or data type, overrides by property ID or path; the ID breaks ties.
SORTS = {'parameters': ('object_type', 'name', 'sql_type'), 'overrides': ('property_id', 'property_path')}
PARAMETER_SCOPES = {name: code for code, name in wire.PARAMETER_OBJECT_TYPES.items()}
# The SQL's scope and type masks: one bit per known scope (by code) and per SSIS parameter data type (by name).
SCOPE_BITS = {20: 1, 30: 2, 50: 4}
PARAMETER_TYPES = ('Boolean', 'Byte', 'DateTime', 'Decimal', 'Double', 'Int16', 'Int32', 'Int64', 'SByte', 'Single',
                   'String', 'UInt32', 'UInt64')


def _selection(value, vocabulary, label):
    """A comma-separated set of known tokens, without spaces, duplicates or empty elements, in vocabulary order."""
    tokens = value.split(',') if isinstance(value, str) else []
    if not tokens or len(tokens) != len(set(tokens)) or any(token not in vocabulary for token in tokens):
        raise InvalidInput(f'Unsupported parameter {label}.')
    return tuple(token for token in vocabulary if token in tokens)


def _display(row, *, permitted):
    sensitive = wire.boolean(row['sensitive'])
    reason = 'sensitive' if sensitive else None if permitted else 'policy'
    # Do not inspect, validate or stringify a redacted value, even from a bad adapter.
    value = None if reason else wire.catalog_text(row['value'], 32770)
    return {'sensitive': sensitive, 'value': None if value is None else value[:16384],
            'truncated': value is not None and len(value) > 16384,
            'redacted': reason is not None, 'redaction_reason': reason}


def _serialize(row, section, upper, config):
    identity = SECTIONS[section]
    identifier = wire.bigint(row[identity])
    if row[identity] > upper:
        raise ValueError('Unexpected value identity.')
    permitted = section == 'parameters' or config['API_OVERRIDE_VALUES_ENABLED']
    result = {identity: identifier, **_display(row, permitted=permitted)}
    if section == 'parameters':
        name = wire.catalog_text(row['name'], 128, units=True, name=True)
        sql_type = wire.catalog_text(row['sql_type'], 128, units=True)
        if name is None or sql_type is None:
            raise ValueError('Missing parameter metadata.')
        result.update(object_type=wire.parameter_object_type(row['object_type']), name=name, sql_type=sql_type,
                      required=wire.boolean(row['required']), value_set=wire.boolean(row['value_set']),
                      runtime_override=wire.boolean(row['runtime_override']))
    else:
        path = wire.catalog_text(row['property_path'], 4000, units=True, name=True)
        if path is None:
            raise ValueError('Missing property path.')
        result['property_path'] = path
    return result


def value_page(value, values, config):
    now = utc_now()
    section = values.get('section', 'parameters')
    for name, label in (('scope', 'scope'), ('sql_type', 'type')):
        if name in values and section != 'parameters':
            raise InvalidInput(f'Unsupported parameter {label}.')
    scopes = _selection(values['scope'], tuple(PARAMETER_SCOPES), 'scope') if 'scope' in values else ()
    types = _selection(values['sql_type'], PARAMETER_TYPES, 'type') if 'sql_type' in values else ()
    scope_codes = {PARAMETER_SCOPES[scope] for scope in scopes}
    with paging.cursor_inputs(values):
        identifier = inputs.identifier(value)
        if section not in SECTIONS:
            raise InvalidInput('Unsupported value section.')
        default_sort = SORTS[section][0]
        sort, direction = values.get('sort', default_sort), values.get('direction', 'asc')
        if sort not in SORTS[section] or direction not in ('asc', 'desc'):
            raise InvalidInput('Unsupported value order.')
        limit = inputs.integer(values['limit']) if 'limit' in values else 50
        bound_selection = {'execution_id': value, 'section': section, 'limit': limit}
        if section == 'parameters':
            bound_selection['order'] = [sort, 'execution_parameter_id']
            # The default order keeps the selection earlier versions bound, so their cursors still continue.
            if (sort, direction) != ('object_type', 'asc'):
                bound_selection['direction'] = direction
            # One scope binds its token as earlier versions did, so their cursors still continue.
            if scopes:
                bound_selection['scope'] = ','.join(scopes)
            if types:
                bound_selection['sql_type'] = ','.join(types)
        elif (sort, direction) != (default_sort, 'asc'):
            # Overrides bound no order before their sorts; the default keeps that selection, so its cursors continue.
            bound_selection.update(order=[sort, 'property_id'], direction=direction)
        selection = cursors.digest(bound_selection)
        scope = cursors.scope_digest(config)
        state, upper, last, as_of = paging.continuation(values, resource='v1/values', selection=selection,
                                                        scope=scope, now=now)
        last_type = last_name = last_data_type = None
        if state is not None:
            key, nulls = state['sort_key'], state['sort_nulls']
            width = 2 if section == 'parameters' else 1
            if (type(key) is not list or len(key) != width or key[-1] != state['last_id']
                    or type(nulls) is not list or len(nulls) != width or any(flag is not False for flag in nulls)):
                raise cursors.InvalidCursor()
            if section == 'parameters' and sort == 'object_type':
                last_type = key[0]
                if (type(last_type) is not int or not -32768 <= last_type <= 32767
                        or scope_codes and last_type not in scope_codes):
                    raise cursors.InvalidCursor()
            elif section == 'parameters' and sort == 'sql_type':
                last_data_type = key[0]
                try:
                    known = wire.catalog_text(last_data_type, 128, units=True) is not None
                except ValueError:
                    known = False
                if not known or types and last_data_type not in types:
                    raise cursors.InvalidCursor()
            elif section == 'parameters':
                last_name = key[0]
                try:
                    inputs.catalog_name(last_name)
                except InvalidInput:
                    raise cursors.InvalidCursor() from None

    visible_execution(value, config, as_of=now)
    query = catalog_query(config)
    if state is None:
        upper, _ = paging.fence(query, 'api-values-' + section + '-fence.sql', (identifier,), scoped=True)
    rows = []
    identity = SECTIONS[section]
    if upper is not None:
        parameters = (identifier, limit + 1, upper)
        page = section
        if section == 'parameters':
            scope_mask = sum(SCOPE_BITS[code] for code in scope_codes) if scopes else None
            type_mask = sum(1 << PARAMETER_TYPES.index(name) for name in types) if types else None
            # The type order and a type selection have their own statements, so the other pages keep their covered seeks.
            if sort == 'sql_type':
                page += '-by-type'
                parameters += (last_data_type, last, scope_mask, type_mask, int(direction == 'desc'))
            else:
                parameters += (last_type, last_name, last, scope_mask, int(sort == 'name'), int(direction == 'desc'))
                if types:
                    page += '-typed'
                    parameters += (type_mask,)
        if section == 'overrides':
            parameters += (last, int(config['API_OVERRIDE_VALUES_ENABLED']), int(sort == 'property_path'),
                           int(direction == 'desc'))
        # A path page continues from the last row's path, which the SQL reads by its ID (paths stay out of cursors).
        rows, anchor_missing = paging.observation_rows(
            query('api-values-' + page + '-page.sql', parameters),
            limit=limit, execution_id=value,
            identity=identity, label='values', flag='anchor_missing' if section == 'overrides' else None)
        if anchor_missing:
            if state is None or sort != 'property_path' or rows:
                raise ValueError('Unexpected override anchor.')
            raise cursors.InvalidCursor(expired=True)
    if scopes and any(row['object_type'] not in scope_codes for row in rows):
        raise ValueError('Unexpected parameter scope.')
    if types and any(row['sql_type'] not in types for row in rows):
        raise ValueError('Unexpected parameter type.')
    serialized = paging.unique([_serialize(row, section, upper, config) for row in rows], identity,
                               'Duplicate value ID.')
    has_more = len(serialized) > limit
    data = serialized[:limit]
    token = None
    if has_more:
        last_id = data[-1][identity]
        key = ([data[-1]['object_type']['code'] if sort == 'object_type' else data[-1][sort], last_id]
               if section == 'parameters' else [last_id])
        token = paging.next_cursor(resource='v1/values', selection=selection, scope=scope, as_of=as_of,
                                   upper=upper, last_id=last_id, key=key, nulls=[False] * len(key))
    return data, paging.page_meta(limit=limit, sort=sort, direction=direction, as_of=as_of, upper=upper, token=token,
                                  has_more=has_more, section=section)
