import { badResponse } from './api.js';
import { formatCode, formatId } from './display.js';
import { observationOrder, observationText, readObservationMeta } from './observation-page.js';
import { timestampTicks } from './selection.js';

// History method estimate (API Estimate schema); shared by History rows and execution detail.
export function readEstimate(estimate, startedAt, display) {
  if (startedAt === null || estimate.method !== 'mean_last_5_successful'
      || !Number.isSafeInteger(estimate.sample_count) || estimate.sample_count < 1 || estimate.sample_count > 5
      || !(estimate.duration_seconds > 0) || estimate.ended_at === null) throw new TypeError();
  display.duration(estimate.duration_seconds); display.timestamp(estimate.ended_at);
  if (timestampTicks(estimate.ended_at) < timestampTicks(startedAt)) throw new TypeError();
}

// The History orders, declared once: the query check and the header buttons (no Sort select: every order has a
// column). As on the Overview, times and durations start newest or longest first and status ascends by code.
export const historySorts = [
  { key: 'execution_id', label: 'Execution ID', header: true, initialDirection: 'desc' },
  { key: 'created_at', label: 'Created', header: true, initialDirection: 'desc' },
  { key: 'started_at', label: 'Started', header: true, initialDirection: 'desc' },
  { key: 'ended_at', label: 'Ended', header: true, initialDirection: 'desc' },
  { key: 'duration_seconds', label: 'Duration', header: true, initialDirection: 'desc' },
  { key: 'status', label: 'Status', header: true },
];

export const allHistoryStatuses = metadata => metadata.execution_statuses.map(item => item.code).sort((a,b) => a-b).join(',');

export function historyQuery(value, metadata) {
  const codes = typeof value.status === 'string' ? value.status.split(',') : [];
  if (!codes.length || new Set(codes).size !== codes.length || codes.some(code => !/^[1-9]$/.test(code)
      || !metadata.execution_statuses.some(item => item.code === Number(code)))
      || !historySorts.some(item => item.key === value.sort) || !['asc', 'desc'].includes(value.direction)
      || !Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > metadata.limits.max_limit
      || value.from !== undefined || value.to !== undefined) throw new TypeError('Invalid history scope or order.');
  return { status: codes.sort().join(','), sort: value.sort, direction: value.direction, limit: value.limit };
}

export const historyIdentity = value => Object.fromEntries(['folder', 'project', 'package'].map(key => [key, value[`${key}_name`]]));
export const sameHistoryIdentity = (left, right) => ['folder_name', 'project_name', 'package_name'].every(key => left[key] === right[key]);

export function readHistoryPage(response, _executionId, query, metadata, display) {
  try {
    readObservationMeta(response, query, metadata, display, { availability: false });
    // Each order is followed by the ID in its direction, missing keys last; times compare as exact instants.
    const sort = query.sort, order = observationOrder(query.direction === 'desc'), ids = new Set();
    const requested = new Set(query.status.split(',').map(Number));
    for (const row of response.data) {
      if (row.execution_id === null || ids.has(row.execution_id)) throw new TypeError();
      formatId(row.execution_id);
      ids.add(row.execution_id);
      const id = BigInt(row.execution_id);
      if (id > BigInt(response.meta.upper_id)) throw new TypeError();
      for (const [key, width] of [['folder_name',128], ['project_name',128], ['package_name',260]]) {
        observationText(row[key], width, true);
        // The server matches names under the catalog collation (case, accents, trailing spaces): no equality test here.
        if (!row[key] || row[key].includes('\0')) throw new TypeError();
      }
      // Each row carries the status its page was selected by, so it is one of the requested statuses.
      formatCode(row.status);
      const known = metadata.execution_statuses.find(item => item.code === row.status.code);
      if (!requested.has(row.status.code) || row.status.name !== known?.name) throw new TypeError();
      if (row.created_at === null) throw new TypeError();
      for (const key of ['created_at', 'started_at', 'ended_at']) display.timestamp(row[key]);
      display.duration(row.duration_seconds); display.duration(row.elapsed_seconds);
      if ((row.started_at === null && (row.duration_seconds !== null || row.elapsed_seconds !== null))
          || (row.ended_at === null && row.duration_seconds !== null)) throw new TypeError();
      // Exact ticks from the two timestamps (JSON seconds can round distinct long durations together), or null without
      // both or for an end before its start, as the server reports it.
      const ticks = row.started_at === null || row.ended_at === null ? null
        : timestampTicks(row.ended_at) - timestampTicks(row.started_at);
      const duration = ticks === null || ticks < 0n ? null : ticks;
      // The seconds must be the ticks' value, rounded once as the server divides them (a decimal parse rounds once).
      if ((duration === null) !== (row.duration_seconds === null)
          || duration !== null && row.duration_seconds !== Number(`${duration}e-7`)) throw new TypeError();
      order(id, sort === 'execution_id' ? id : sort === 'status' ? row.status.code : sort === 'duration_seconds' ? duration
        : row[sort] === null ? null : timestampTicks(row[sort]));
      if (row.estimate !== null) readEstimate(row.estimate, row.started_at, display);
    }
    return response;
  } catch { throw badResponse(response); }
}
