"""Synthetic Overview and one execution's Tree tab for the README screenshots: no SQL Server, a fictional
catalog and server name.

Replaces the API layer's data functions for these two with deterministic in-memory executions (seeded, timed
relative to now), so the real Flask shell, HTML and packaged browser assets are shown. The execution of the
Tree tab (TREE_ID) is not listed on the Overview. Other screens and tabs fail. pyodbc is always replaced by a
stub whose connect() raises, so no route can reach a database. It binds a free loopback port and prints
`listening PORT`. Run with the assets built:
    python -B .claude/skills/version-bump/preview.py
"""

import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO))
import types  # noqa: E402

_stub = types.ModuleType('pyodbc')  # replaces any installed pyodbc: the preview must never open a connection
_stub.Error = type('Error', (Exception,), {})
_stub.BinaryNull = object()


def _no_database(*args, **kwargs):
    raise RuntimeError('The synthetic preview has no database.')


_stub.connect = _no_database
sys.modules['pyodbc'] = _stub

from dashboard import create_app, api, api_validation as inputs, serialization as wire  # noqa: E402
from dashboard.timeline import bucket_bounds  # noqa: E402
from dashboard.timestamps import as_timestamp, utc_now  # noqa: E402

rng = random.Random(7)
NOW = datetime.now(timezone.utc).replace(microsecond=0)
STATUS = {c['code']: c['name'] for c in (wire.execution_status(i) for i in wire.EXECUTION_STATUSES)}

CATALOG = {
    'Finance': {'GeneralLedger': ['LoadJournals.dtsx', 'PostBalances.dtsx', 'Master.dtsx'],
                'Payroll': ['ImportTimesheets.dtsx', 'CalculateGross.dtsx']},
    'Sales': {'Orders': ['StageOrders.dtsx', 'Load_Fact_Sales_Order_Line_With_Very_Long_Package_Name.dtsx'],
              'CRM_Sync': ['PullAccounts.dtsx']},
    'Operations': {'Warehouse': ['InventorySnapshot.dtsx', 'Master.dtsx']},
}
TYPICAL = {}
EXECUTIONS = []


def ts(dt):
    return None if dt is None else wire.utc_timestamp(dt)


def make_execution(eid, created, folder, project, package, status):
    typical = TYPICAL.setdefault(package, rng.choice([45, 120, 600, 1800, 5400]))
    started = None if status in (1, 5) else created + timedelta(seconds=rng.randint(1, 40))
    ended = duration = elapsed = None
    if status in (2, 8):
        elapsed = (NOW - started).total_seconds() if started else None
    elif started is not None:
        duration = round(typical * rng.uniform(0.6, 1.6) + rng.random(), 3)
        if status == 4:
            duration = round(duration * rng.uniform(0.05, 0.5), 3)
        ended = started + timedelta(seconds=duration)
    warn = rng.choice([0, 0, 0, 1, 3, 12]) if status != 1 else 0
    err = (rng.randint(1, 6) if status == 4 else 0)
    return {
        'execution_id': str(eid), 'folder_name': folder, 'project_name': project, 'package_name': package,
        'project_lsn': str(rng.randint(10, 400)),
        'environment': ({'folder_name': folder, 'name': rng.choice(['PROD', 'UAT'])} if rng.random() < .7
                        else {'folder_name': None, 'name': None}),
        'status': {'code': status, 'name': STATUS[status]},
        'logging_level': {'code': 1, 'name': 'basic'},
        '_created': created, 'created_at': ts(created), 'started_at': ts(started), 'ended_at': ts(ended),
        'duration_seconds': duration, 'elapsed_seconds': elapsed, 'warning_count': warn, 'error_count': err,
    }


eid = 48000
t = NOW - timedelta(days=20)
while t < NOW - timedelta(minutes=30):
    folder = rng.choice(list(CATALOG))
    project = rng.choice(list(CATALOG[folder]))
    package = rng.choice(CATALOG[folder][project])
    status = rng.choices([7, 4, 3, 6, 9], [85, 8, 3, 1, 3])[0]
    EXECUTIONS.append(make_execution(eid, t, folder, project, package, status))
    eid += 1
    t += timedelta(minutes=rng.randint(8, 70))
for package, folder, project, status in (('Master.dtsx', 'Finance', 'GeneralLedger', 2),
                                         ('StageOrders.dtsx', 'Sales', 'Orders', 2),
                                         ('PullAccounts.dtsx', 'Sales', 'CRM_Sync', 1)):
    EXECUTIONS.append(make_execution(eid, NOW - timedelta(minutes=rng.randint(3, 25)), folder, project, package, status))
    eid += 1
BY_ID = {e['execution_id']: e for e in EXECUTIONS}


def public(row):
    return {k: v for k, v in row.items() if not k.startswith('_')}


def page(rows, values, *, default_sort, default_direction, extra=None, keymap=None):
    limit = inputs.integer(values['limit']) if 'limit' in values else 50
    sort = values.get('sort', default_sort)
    direction = values.get('direction', default_direction)
    key = (keymap or {}).get(sort, lambda r: r.get(sort))

    def sort_key(r):
        v = key(r)
        if isinstance(v, dict):
            v = v.get('code', v.get('name'))
        row_id = next((r[name] for name in ('statistics_id', 'observation_id') if name in r), 0)
        return (v is None, v if v is not None else 0, int(row_id))  # equal values go by ID, in the same direction
    rows = sorted(rows, key=sort_key, reverse=(direction == 'desc'))
    offset = int(values['cursor'][1:]) if values.get('cursor', '').startswith('o') else 0
    chunk = rows[offset:offset + limit]
    more = offset + limit < len(rows)
    return [public(r) for r in chunk], {
        'from': None, 'to': None, 'limit': limit, 'sort': sort, 'direction': direction,
        'as_of': ts(NOW), 'upper_id': '9007199254740993', 'next_cursor': f'o{offset + limit}' if more else None,
        'has_more': more, 'consistency': 'live', **(extra or {})}


def cohort(values):
    selection, start, end = inputs.execution_cohort(values, api.current_app.config, now=utc_now(), fixed_to=None)
    lo, hi = start.utc_ticks, end.utc_ticks

    def match(e):
        if selection['folder'] and e['folder_name'] != selection['folder']:
            return False
        if selection['project'] and e['project_name'] != selection['project']:
            return False
        return lo <= as_timestamp(e['_created']).utc_ticks < hi
    rows = [e for e in EXECUTIONS if match(e)]
    return selection, start, end, rows


def fake_execution_page(values, config, fixed_to=None, estimate_cache=None):
    selection, start, end, rows = cohort(values)
    if selection['status']:
        rows = [e for e in rows if e['status']['code'] in selection['status']]
    data, meta = page(rows, values, default_sort='execution_id', default_direction='desc',
                      keymap={'execution_id': lambda r: int(r['execution_id'])})
    meta.update({'from': selection['from'], 'to': selection['to']})
    # The History estimate for started, unfinished rows (the capability is on here).
    for row in data:
        row['estimate'] = (estimate_for(row) if config['API_ACTIVE_ESTIMATES_ENABLED'] and row['started_at']
                           and row['ended_at'] is None else None)
    return data, meta


def fake_summary(values, config, fixed_to=None):
    selection, start, end, rows = cohort(values)
    counts = {c: 0 for c in STATUS}
    for e in rows:
        counts[e['status']['code']] += 1
    return ({'total': len(rows), 'by_status': [{'code': c, 'name': STATUS[c], 'count': n} for c, n in counts.items()]},
            {'from': selection['from'], 'to': selection['to'], 'status_scope': 'all'})


def fake_timeline(values, config, fixed_to=None):
    selection, start, end, rows = cohort(values)
    if selection['status']:
        rows = [e for e in rows if e['status']['code'] in selection['status']]
    bucket = values.get('bucket', 'day')
    bounds = bucket_bounds(start, end, timezone_name=config['DISPLAY_TIMEZONE'], bucket=bucket,
                           limit=config['API_MAX_TIMELINE_BUCKETS'])
    data = []
    for left, right in bounds:
        inside = [e for e in rows if left.utc_ticks <= as_timestamp(e['_created']).utc_ticks < right.utc_ticks]
        data.append({'start': left.isoformat(), 'end': right.isoformat(), 'created_count': len(inside),
                     'started_count': sum(e['started_at'] is not None for e in inside),
                     'succeeded_count': sum(e['status']['code'] == 7 for e in inside),
                     'failed_count': sum(e['status']['code'] == 4 for e in inside),
                     'halted_count': sum(e['status']['code'] == 6 for e in inside)})
    return data, {'from': selection['from'], 'to': selection['to'], 'timezone': config['DISPLAY_TIMEZONE'],
                  'bucket': bucket, 'selected_statuses': list(selection['status'])}


def fake_navigation(kind, values, config):
    if kind == 'folders':
        rows = [{'folder_id': str(i + 1), 'name': f, 'description': None} for i, f in enumerate(CATALOG)]
    else:
        folder = values.get('folder')
        rows = [{'project_id': str(10 + i), 'folder_id': '1', 'folder_name': f, 'name': p, 'description': None}
                for i, (f, p) in enumerate((f, p) for f in CATALOG for p in CATALOG[f]) if not folder or f == folder]
    return page(rows, values, default_sort='name', default_direction='asc')


def estimate_for(row):
    prior = [p for p in sorted(EXECUTIONS, key=lambda x: x['_created']) if p['package_name'] == row['package_name']
             and p['status']['code'] == 7 and p['_created'] < BY_ID[row['execution_id']]['_created']][-5:]
    if not prior or not row['started_at']:
        return None
    mean = sum(p['duration_seconds'] for p in prior) / len(prior)
    end = datetime.fromisoformat(row['started_at'][:19]).replace(tzinfo=timezone.utc) + timedelta(seconds=mean)
    return {'method': 'mean_last_5_successful', 'sample_count': len(prior), 'duration_seconds': round(mean, 3),
            'ended_at': ts(end)}


# The execution of the Tree tab: a parent package that calls others, with a loop in which one iteration fails.
# It is made after all others and older than the Overview's range, so the Overview's rows stay as they are.
TREE_ID, TREE_START = '47999', NOW.replace(hour=2, minute=0, second=4) - timedelta(days=21)


def tree_observations():
    """Executables in the order they end, and the package starts among them."""
    rows, starts, ids, clock = [], [], {}, [TREE_START]

    def add(path, own, package, begin, code):
        executable_id = ids.setdefault((package, *own), str(1 + len(ids)))  # a step keeps its ID in every iteration
        rows.append({'statistics_id': str(700001 + len(rows)), 'execution_id': TREE_ID, 'executable_id': executable_id,
                     'package_name': f'{package}.dtsx', 'package_path': '\\'.join(['\\Package', *own]), 'execution_path': path,
                     'name': path.rsplit('\\', 1)[1], 'started_at': ts(begin), 'ended_at': ts(clock[0]),
                     'duration_seconds': (clock[0] - begin).total_seconds(), 'result': wire.executable_result(code)})

    def step(path, own, package, seconds, code=0):
        begin = clock[0]
        clock[0] += timedelta(seconds=seconds)
        add(f'{path}\\{own[-1]}', own, package, begin, code)

    def call(path, own, package, child, steps):
        begin, inside = clock[0], f'{path}\\{own[-1]}\\{child}'
        for name, seconds in steps:
            step(inside, [name], child, seconds)
        add(inside, [], child, begin, 0)
        add(f'{path}\\{own[-1]}', own, package, begin, 0)
        starts.append({'observation_id': str(900001 + len(starts)), 'execution_id': TREE_ID, 'package_name': f'{child}.dtsx',
                       'package_path': '\\Package', 'execution_path': inside, 'source_name': child, 'source_type': 30,
                       'started_at': ts(begin), 'ended_at': ts(clock[0]),
                       'duration_seconds': (clock[0] - begin).total_seconds(), 'state': 'complete'})

    times = random.Random(3)
    step('\\Master', ['Truncate staging'], 'Master', 2)
    call('\\Master', ['Run LoadJournals'], 'Master', 'LoadJournals',
         [('Extract journals', 48), ('Look up accounts', 11), ('Merge into ledger', 26)])
    loop = clock[0]
    for n in range(1, 25):
        at, bad = f'\\Master\\Load each day[{n}]', n == 17
        step(at, ['Load each day', 'Extract rates'], 'Master', times.randint(4, 16))
        step(at, ['Load each day', 'Update balances'], 'Master', times.randint(3, 22), int(bad))
    add('\\Master\\Load each day', ['Load each day'], 'Master', loop, 1)
    call('\\Master', ['Run PostBalances'], 'Master', 'PostBalances',
         [('Lock period', 1), ('Post balances', 37), ('Refresh reports', 14)])
    add('\\Master', [], 'Master', TREE_START, 1)
    return rows, starts


TREE_ROWS, TREE_STARTS = tree_observations()
TREE_EXECUTION = {
    'execution_id': TREE_ID, 'folder_name': 'Finance', 'project_name': 'GeneralLedger', 'package_name': 'Master.dtsx',
    'project_lsn': '212', 'environment': {'folder_name': 'Finance', 'name': 'PROD'},
    'status': {'code': 4, 'name': STATUS[4]}, 'logging_level': {'code': 1, 'name': 'basic'},
    'created_at': ts(TREE_START - timedelta(seconds=4)), 'started_at': ts(TREE_START), 'ended_at': TREE_ROWS[-1]['ended_at'],
    'duration_seconds': TREE_ROWS[-1]['duration_seconds'], 'elapsed_seconds': TREE_ROWS[-1]['duration_seconds'],
    'warning_count': 0, 'error_count': 1, 'caller_name': 'OFFICE\\svc-agent',
    'event_counts': {'all': 214, 'errors': 1, 'warnings': 0, 'duplicate_warnings': 0, 'memory_warnings': 0},
    'estimate': None,
}


def of_tree(id):
    if id != TREE_ID:
        raise RuntimeError(f'The synthetic preview has no execution {id}.')


def fake_detail(id, config, estimate_cache=None):
    of_tree(id)
    return TREE_EXECUTION


def fake_executables(id, values, config):
    of_tree(id)
    return page(TREE_ROWS, values, default_sort='started_at', default_direction='asc',
                extra={'availability': 'available', 'upper_id': TREE_ROWS[-1]['statistics_id']})


def fake_children(id, values, config):
    of_tree(id)
    return page(TREE_STARTS, values, default_sort='started_at', default_direction='asc',
                extra={'availability': 'available', 'has_unidentified_starts': False,
                       'upper_id': TREE_STARTS[-1]['observation_id']})


def fake_query(name, *a, **k):
    if name == 'api-server.sql':
        return {'server_name': 'OFFICE-SQL01\\SSIS'}
    if name == 'api-readiness.sql':
        return {'ready': True}
    raise RuntimeError(name)


api.execution_page, api.execution_summary, api.execution_timeline = fake_execution_page, fake_summary, fake_timeline
api.navigation_page, api.execute_query = fake_navigation, fake_query
api.execution_detail, api.executable_page, api.child_page = fake_detail, fake_executables, fake_children

app = create_app({'API_EVENTS_ENABLED': True, 'API_VALUES_ENABLED': True, 'API_OVERRIDE_VALUES_ENABLED': True,
                  'API_ACTIVE_ESTIMATES_ENABLED': True, 'TRUSTED_HOSTS': ['localhost', '127.0.0.1']})
if __name__ == '__main__':
    from werkzeug.serving import make_server
    server = make_server('127.0.0.1', 0, app, threaded=True)
    print('listening', server.port, flush=True)
    server.serve_forever()
