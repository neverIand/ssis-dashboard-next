import { envelope } from './fixtures.js';
import { historyMetadata } from './history-fixture.js';

export const packagesFrom = '2026-10-16T18:00:00.0000000Z', packagesTo = '2026-10-17T18:00:00.0000000Z';
export function packagesMetadata(events = true) {
  const value = historyMetadata();
  value.capabilities.events = events;
  return value;
}
const names = Object.fromEntries(historyMetadata().execution_statuses.map(item => [item.code, item.name]));
export const statusOf = code => ({ code, name: names[code] });
// A run that took a minute, or one in progress since a minute.
export function lastRun(id, code = 7, changes = {}) {
  const active = code === 2;
  return { execution_id: id, status: statusOf(code), created_at: '2026-10-17T12:00:00.0000000Z', started_at: '2026-10-17T12:00:01.0000000Z',
    ended_at: active ? null : '2026-10-17T12:01:01.0000000Z', duration_seconds: active ? null : 60, elapsed_seconds: 60, ...changes };
}
export function packageRow(id, code = 7, changes = {}) {
  const failed = code === 4 || code === 6;
  return { folder_name: 'Folder', project_name: 'Project', package_name: `Load ${id}.dtsx`, last_run: lastRun(id, code),
    run_count: 2, failed_count: failed ? 1 : 0, last_failed_run: failed ? { execution_id: id, created_at: '2026-10-17T12:00:00.0000000Z' } : null,
    ...changes };
}
const counts = rows => {
  const codes = rows.map(row => row.last_run.status.code);
  return { total: rows.length, by_status: historyMetadata().execution_statuses
    .map(item => ({ ...item, count: codes.filter(code => code === item.code).length })) };
};
export const packagePage = (rows = [packageRow('5')], meta = {}, data = {}) => ({
  ...envelope({ ...counts(rows), packages: rows, no_run_count: null, recent: null, ...data }),
  meta: { ...envelope().meta, from: packagesFrom, to: packagesTo, status_scope: 'all', run: 'period', limit: 50, page: 1, sort: 'status',
    direction: 'asc', has_more: false, consistency: 'live', ...meta } });
// A package of the No run list: its last run lies before the period.
export const idleRow = id => packageRow(id, 7, { run_count: 0, failed_count: 0, last_run: lastRun(id, 7, {
  created_at: '2026-10-10T12:00:00.0000000Z', started_at: '2026-10-10T12:00:01.0000000Z', ended_at: '2026-10-10T12:01:01.0000000Z' }) });
export const typical = (seconds, changes = {}) => ({ method: 'mean_last_5_successful', sample_count: 5, duration_seconds: seconds,
  ended_at: '2026-10-17T12:30:01.0000000Z', ...changes });
export const recentOf = (row, earlier = [], estimate = null) => ({ execution_id: row.last_run.execution_id, estimate,
  latest_runs: [...earlier.map(([id, code]) => ({ execution_id: id, status: statusOf(code) })),
    { execution_id: row.last_run.execution_id, status: row.last_run.status }] });
export const packageRecent = (recent, noRun = 3, meta = {}) => ({ ...envelope({ no_run_count: noRun, recent }),
  meta: { ...envelope().meta, from: packagesFrom, to: packagesTo, execution_limit: 20000, consistency: 'live', ...meta } });
export const firstError = (changes = {}) => ({ event_id: '900', message_time: '2026-10-17T12:00:30.0000000Z', source_name: 'Load rows',
  subcomponent_name: 'OLE DB Destination [96]', message: 'Load rows:Error: The insert failed.', truncated: false, ...changes });
export const packageErrors = items => envelope(items.map(([id, error]) => ({ execution_id: id, error })));

// The three reads, each answered by a function of its parameters; those left out answer for the rows of `rows`, and the No run
// list is empty.
export function packagesApi({ rows = [packageRow('5')], page, recent, errors } = {}) {
  const calls = [];
  return { calls, of: resource => calls.filter(call => call.resource === resource), api: { async get(resource, { params, signal }) {
    calls.push({ resource, params, signal });
    if (resource === 'metrics/packages') {
      const none = params.run === 'none';
      return page ? page(params) : packagePage(none ? [] : rows, { sort: params.sort, direction: params.direction, limit: params.limit,
        page: params.page, run: params.run, ...params.from ? { from: params.from, to: params.to } : {} },
      none ? { no_run_count: 3, recent: [] } : {});
    }
    const ids = params.executions?.split(',') ?? [];
    if (resource === 'metrics/packages/recent') {
      return recent ? recent(params) : packageRecent(rows.filter(row => ids.includes(row.last_run.execution_id)).map(row => recentOf(row)), 3,
        { from: params.from, to: params.to });
    }
    if (resource === 'metrics/packages/errors') return errors ? errors(params) : packageErrors(ids.map(id => [id, firstError()]));
    throw new Error(`Unexpected ${resource}`);
  } } };
}
