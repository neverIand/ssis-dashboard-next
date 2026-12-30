import { badResponse } from './api.js';
import { formatId } from './display.js';
import { observationOrder, observationQuery, readObservationMeta, observationText as text, searchText } from './observation-page.js';
import { timestampTicks } from './selection.js';

// The executable orders, declared once: the query check and the header buttons. Started first, the
// initial order. Executable sorts by name; Duration counts only a recorded end at or after its start; Result by code.
export const executableSorts = [
  { key: 'started_at', header: true }, { key: 'statistics_id', header: true },
  { key: 'name', header: true }, { key: 'ended_at', header: true },
  { key: 'duration_seconds', header: true }, { key: 'result', header: true },
];
const sortKeys = executableSorts.map(item => item.key);
// Exact duration ticks from the two timestamps (JSON seconds can round distinct long durations together), or null
// without both or for an end before its start, as the server reports it.
function durationTicks(row) {
  if (row.started_at === null || row.ended_at === null) return null;
  const ticks = timestampTicks(row.ended_at) - timestampTicks(row.started_at);
  return ticks < 0n ? null : ticks;
}

// A result by its name, `none` for steps without one, and text in the name, the package or the path; null for all.
export function executableQuery(value, metadata) {
  const query = observationQuery(value, metadata, sortKeys), result = value.result ?? null, q = searchText(value.q, metadata);
  if (result !== null && result !== 'none' && !metadata.executable_results.some(item => item.name === result)) throw new TypeError();
  return { ...query, result, q };
}

export function readExecutablePage(response, executionId, query, metadata, display) {
  try {
    const { data, meta } = response;
    readObservationMeta(response, query, metadata, display);
    const ids = new Set(), sort = query.sort;
    const order = observationOrder(query.direction === 'desc', { collated: sort === 'name' });
    for (const row of data) {
      if (row.execution_id !== executionId || row.statistics_id === null || row.executable_id === null
          || ids.has(row.statistics_id)) throw new TypeError();
      formatId(row.statistics_id);
      formatId(row.executable_id);
      if (BigInt(row.statistics_id) > BigInt(meta.upper_id)) throw new TypeError();
      ids.add(row.statistics_id);
      const id = BigInt(row.statistics_id);
      display.timestamp(row.started_at);
      display.timestamp(row.ended_at);
      const ticks = durationTicks(row);
      // The seconds must be the ticks' value, rounded once as the server divides them (a decimal parse rounds once).
      if ((ticks === null) !== (row.duration_seconds === null)
          || ticks !== null && row.duration_seconds !== Number(`${ticks}e-7`)) throw new TypeError();
      order(id, sort === 'statistics_id' ? id : sort === 'result' ? row.result?.code ?? null
        : sort === 'duration_seconds' ? ticks : row[sort]);
      text(row.package_name, 260, true);
      text(row.name, 4000, true);
      text(row.package_path, 16384);
      text(row.execution_path, 16384);
      display.duration(row.duration_seconds);
      if (query.result && query.result !== (row.result?.name ?? 'none')) throw new TypeError();
      if (row.result !== null) {
        const result = row.result;
        const known = metadata.executable_results.find(item => item.code === result.code);
        if (!Number.isSafeInteger(result.code) || result.code < -32768 || result.code > 32767
            || result.name !== (known?.name ?? 'unknown')) throw new TypeError();
      }
    }
    return response;
  } catch { throw badResponse(response); }
}
