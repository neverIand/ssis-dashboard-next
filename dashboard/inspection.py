"""Read one visible execution before querying its recorded observations."""

from werkzeug.exceptions import NotFound

from dashboard import api_validation as inputs, serialization as wire
from dashboard.db import catalog_query
from dashboard.executions import output_name, serialize_execution
from dashboard.estimates import MISSING, detail_estimate
from dashboard.timestamps import utc_now


def _query(resource, identifier, config):
    return catalog_query(config, declared_parameters=False)(resource, (identifier,), one_row=True)


def visible_execution(value, config, *, as_of):
    """Validate one visible execution before any scoped follow-up query."""
    identifier = inputs.identifier(value)
    row = _query('api-execution.sql', identifier, config)
    if not row:
        raise NotFound()
    if (wire.bigint(row['execution_id']) != value or type(row['logging_rows']) is not int
            or row['logging_rows'] not in (0, 1)
            or (row['logging_rows'] == 0 and row['logging_level'] is not None)):
        raise ValueError('Unexpected execution metadata.')
    data = serialize_execution({**row, 'warning_count': 0, 'error_count': 0}, as_of=as_of)
    # An account name: read for one execution only, never for a list.
    data['caller_name'] = output_name(row['caller_name'], nullable=True)
    return data


def execution_detail(value, config, *, estimate_cache):
    data = visible_execution(value, config, as_of=utc_now())
    recorded = _query('api-execution-event-counts.sql', int(data['execution_id']), config)
    if not recorded:
        # The second connection can observe retention or revoked visibility.
        raise NotFound()
    counts = {name: wire.count(recorded[name]) for name in (
        'all', 'errors', 'warnings', 'duplicate_warnings', 'memory_warnings')}
    if (counts['duplicate_warnings'] > counts['warnings']
            or counts['errors'] + counts['warnings'] + counts['memory_warnings'] > counts['all']):
        raise ValueError('Inconsistent recorded event counts.')
    data.update(warning_count=counts['warnings'], error_count=counts['errors'], event_counts=counts)
    # Opt-in History estimate while active (UX batch C3); the read rechecks visibility.
    estimate = detail_estimate(data, lambda resource, identifier: _query(resource, identifier, config),
                               config, estimate_cache)
    if estimate is MISSING:
        raise NotFound()
    data['estimate'] = estimate
    return data
