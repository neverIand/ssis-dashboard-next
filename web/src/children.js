import { badResponse } from './api.js';
import { formatId } from './display.js';
import { observationOrder, observationQuery, readObservationMeta, observationText } from './observation-page.js';
import { timestampTicks } from './selection.js';

// The package-call orders, declared once: the query check, the Sort select and the header buttons. Started first,
// the initial order. Package sorts by package name; Ended, Duration and Recording use the rows' own pairing
// (Recording: start/end recorded before end unconfirmed, ascending). Observation ID has no column of its own.
export const childSorts = [
  { key: 'started_at', label: 'Started', header: true }, { key: 'observation_id', label: 'Observation ID' },
  { key: 'package_name', label: 'Package', header: true }, { key: 'ended_at', label: 'Ended', header: true },
  { key: 'duration_seconds', label: 'Duration', header: true }, { key: 'state', label: 'Recording', header: true },
];
const sortKeys = childSorts.map(item => item.key);

export const childQuery = (value, metadata) => observationQuery(value, metadata, sortKeys);

export function readChildPage(response, executionId, query, metadata, display) {
  try {
    readObservationMeta(response, query, metadata, display);
    const { data, meta } = response;
    if (typeof meta.has_unidentified_starts !== 'boolean'
        || (meta.has_unidentified_starts && meta.availability !== 'unknown')) throw new TypeError();
    const ids = new Set(), sort = query.sort;
    const order = observationOrder(query.direction === 'desc', { collated: sort === 'package_name' });
    for (const row of data) {
      if (row.execution_id !== executionId || row.observation_id === null || ids.has(row.observation_id)) throw new TypeError();
      formatId(row.observation_id);
      if (BigInt(row.observation_id) > BigInt(meta.upper_id)) throw new TypeError();
      ids.add(row.observation_id);
      observationText(row.package_name, 260, true);
      observationText(row.source_name, 4000, true);
      observationText(row.execution_path, 16384);
      if (row.package_name === '' || row.package_path !== '\\Package' || typeof row.execution_path !== 'string'
          || !row.execution_path.slice(1).includes('\\') || row.started_at === null) throw new TypeError();
      if (row.source_type !== null && (!Number.isSafeInteger(row.source_type)
          || row.source_type < -32768 || row.source_type > 32767)) throw new TypeError();
      display.timestamp(row.started_at);
      display.timestamp(row.ended_at);
      display.duration(row.duration_seconds);
      if (row.state === 'incomplete') {
        if (row.ended_at !== null || row.duration_seconds !== null) throw new TypeError();
      } else if (row.state === 'complete') {
        if (row.ended_at === null || row.duration_seconds === null || row.ended_at < row.started_at
            || row.package_name === null) throw new TypeError();
      } else throw new TypeError();
      // Exact ticks from the two timestamps (JSON seconds can round distinct long durations together); the seconds
      // must be their value, rounded once as the server divides them (a decimal parse rounds once).
      const ticks = row.ended_at === null ? null : timestampTicks(row.ended_at) - timestampTicks(row.started_at);
      if (ticks !== null && (ticks < 0n || row.duration_seconds !== Number(`${ticks}e-7`))) throw new TypeError();
      const id = BigInt(row.observation_id);
      order(id, sort === 'observation_id' ? id : sort === 'duration_seconds' ? ticks
        : sort === 'state' ? Number(row.state === 'incomplete') : row[sort]);
    }
    return response;
  } catch { throw badResponse(response); }
}
