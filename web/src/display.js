import { repeatedTimeOffset } from './time-range.js';

const missing = '—';
// U+FE0E asks for the text form: some systems draw the bare sign as a coloured emoji.
export const warningSign = '⚠\uFE0E';
export const plural = (value, one, many = `${one}s`) => value === 1 ? one : many;

// Running or stopping, with a start and no end. A run with another status and no recorded end is not "in progress",
// however long ago it started.
export const inProgress = item => item.ended_at === null && item.elapsed_seconds !== null && [2, 8].includes(item.status?.code);
// Past the typical duration of earlier successful runs.
export const overrun = item => inProgress(item) && Boolean(item.estimate) && item.elapsed_seconds > item.estimate.duration_seconds;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/;

export function formatId(value) {
  if (value === null) return missing;
  if (typeof value !== 'string' || value.length > 19 || !/^[1-9]\d*$/.test(value)
      || BigInt(value) > 9223372036854775807n) {
    throw new TypeError('Invalid execution ID.');
  }
  return value;
}

export function formatText(value) {
  if (value === null) return missing;
  if (typeof value !== 'string') throw new TypeError('Invalid text.');
  return value;
}

export function formatBoolean(value) {
  if (value === null) return missing;
  if (typeof value !== 'boolean') throw new TypeError('Invalid boolean.');
  return value ? 'Yes' : 'No';
}

export function formatCode(value) {
  if (value === null) return missing;
  if (!Number.isSafeInteger(value?.code) || typeof value.name !== 'string' || !value.name) {
    throw new TypeError('Invalid catalog code.');
  }
  if (value.name === 'unknown') return `Unknown (${value.code})`;
  // SSISDB status 6, the API's 'halted': SSMS and the catalog documentation call it this.
  if (value.name === 'halted') return 'Ended unexpectedly';
  const name = value.name.replaceAll(/[_-]/g, ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function createDisplay({ timeZone } = {}) {
  if (typeof timeZone !== 'string' || !timeZone) throw new TypeError('A display timezone is required.');
  const counts = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
  const timestamps = new Intl.DateTimeFormat('en-GB', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
  });
  function parts(value) {
    if (typeof value !== 'string' || !timestampPattern.test(value)) throw new TypeError('Invalid wire timestamp.');
    // Date/Intl is a display-only projection. Callers retain all seven wire digits.
    const date = new Date(value.slice(0, 23) + 'Z');
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) {
      throw new TypeError('Invalid wire timestamp.');
    }
    const p = Object.fromEntries(timestamps.formatToParts(date).map(part => [part.type, part.value]));
    const day = `${p.year.padStart(4, '0')}-${p.month}-${p.day}`, clock = `${p.hour}:${p.minute}:${p.second}`;
    const offset = repeatedTimeOffset(value, timeZone, {date:day, time:clock});
    return { day, clock, milliseconds: p.fractionalSecond,
      suffix: offset ? ` (${offset})` : '' };
  }
  function count(value) {
    if (value === null) return missing;
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('Invalid count.');
    return counts.format(value);
  }
  return {
    count,
    quantity: (value, one, many) => `${count(value)} ${plural(value, one, many)}`,
    duration(value) {
      if (value === null) return missing;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new TypeError('Invalid duration.');
      }
      if (value > 0 && value < 0.001) return '<1 ms';
      // The server gives units of 100 ns; without them 0.5005 s times 1000 is 500.49999999999994 ms.
      const rounded = number => Math.round(Number(number.toFixed(4)));
      const milliseconds = rounded(value * 1000);
      if (milliseconds < 1000) return `${milliseconds} ms`;
      const seconds = rounded(value * 10) / 10;
      if (seconds < 60) return `${seconds} s`;
      const whole = Math.round(value);
      if (whole < 3600) return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, '0')} s`;
      return `${Math.floor(whole / 3600)} h ${String(Math.floor(whole / 60) % 60).padStart(2, '0')} min`;
    },
    timestamp(value) {
      if (value === null) return missing;
      const p = parts(value);
      return `${p.day} ${p.clock}${p.suffix}`;
    },
    clock(value) {
      if (value === null) return missing;
      const p = parts(value);
      return `${p.clock}${p.suffix}`;
    },
    tableTimestamp(value, executionStart) {
      if (value === null) return missing;
      const p = parts(value), sameDay = executionStart != null && parts(executionStart).day === p.day;
      // Whole seconds drop ".000"; any nonzero fraction, even below a millisecond, keeps the order-preserving digits.
      const whole = /T\d\d:\d\d:\d\d(?:\.0+)?(?:Z|[+-])/.test(value);
      return `${sameDay ? '' : p.day + ' '}${p.clock}${whole ? '' : `.${p.milliseconds}`}${p.suffix}`;
    },
  };
}

export function errorLabel(error, separator = ' ') {
  return error ? `${error.message}${error.requestId ? `${separator}Request ID: ${error.requestId}` : ''}` : '';
}

export function observationTitle(display, generatedAt) {
  return generatedAt ? `Observed ${display.timestamp(generatedAt)}` : '';
}

// A page's refresh state for its status line (P5.3e): one word, the tone of its dot (live, polling, waiting, stopped
// or idle) and a detail for its title; the page adds when it was observed. An ended execution has nothing to resume. A
// stopped, paused or hidden page and a failed refresh name their own state, since such a page takes no frames;
// otherwise the change stream's state names it, or Polling without live updates. Polling with live updates off is the
// configured, healthy state (green); Polling after live updates failed is a fallback (amber).
export function refreshStatus(poll, ended = false) {
  if (ended) return { word: 'Ended', tone: 'idle', detail: 'Execution ended' };
  if (poll.mode === 'blocked') return { word: 'Stopped', tone: 'stopped', detail: 'Auto refresh stopped; use Refresh' };
  if (poll.mode === 'paused') return { word: 'Paused', tone: 'idle', detail: 'Auto refresh paused' };
  if (poll.mode === 'hidden') return { word: 'Paused', tone: 'idle', detail: 'Auto refresh paused (tab hidden)' };
  if (poll.failures) {
    return { word: 'Retrying', tone: 'waiting',
      detail: `Refresh failed; ${poll.mode === 'updating' ? 'retrying now' : 'retry scheduled'}` };
  }
  return streamStatus(poll.stream) ?? { word: 'Polling', tone: 'polling', detail: 'Auto refresh on' };
}

const streamReasons = { timeout: 'Live updates did not answer within 10 s', closed: 'Live updates closed',
  stale: 'Live updates are not ready', invalid: 'Live updates sent an unexpected message',
  forbidden: 'Live updates are not permitted',
  unsupported: 'Live updates are unavailable in this browser or connection' };

// The change stream's state for a status line (P5.3e), or null without a stream to show.
export function streamStatus(stream) {
  if (!stream || ['off', 'hidden'].includes(stream.phase)) return null;
  if (stream.phase === 'live' && stream.covered) return { word: 'Live', tone: 'live', detail: 'Live' };
  if (stream.phase === 'polling') {
    return { word: 'Polling', tone: 'waiting', detail: `${streamReasons[stream.reason] ?? 'Live updates unavailable'}; `
      + `refreshing on a timer${stream.stopped ? '' : ', trying live updates again later'}` };
  }
  return { word: stream.phase === 'reconnecting' ? 'Reconnecting' : 'Connecting', tone: 'waiting',
    detail: 'Live updates connecting' };
}
