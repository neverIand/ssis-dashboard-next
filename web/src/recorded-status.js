import { errorLabel, warningSign } from './display.js';
import { statusText } from './ui.js';

// What the views of the recorded steps say in their toolbar about the read behind them: how many rows there are, what is
// missing, and what the last read failed at. `view` names the view in these words; `extra` are notes of its own.
export function showRecordedStatus({ notice, partial, status }, display, { hidden, busy, state, page, calls, view, extra = [] }) {
  const count = display.quantity, error = hidden ? null : state.error, callsError = hidden || busy ? null : state.callsError;
  const problem = errorLabel(error), rows = page?.data.length ? count(page.data.length, 'row', 'rows') : '';
  notice.textContent = hidden ? '' : state.notice;
  const part = page?.meta.has_more
    ? `Partial data: only the first ${count(page.data.length, 'executable', 'executables')} are loaded.` : '';
  if (partial.textContent !== part) partial.textContent = part;
  partial.hidden = !part;
  // The page starts with those without a confirmed end, so only a page full of them can leave some out.
  const more = calls?.meta.has_more && `More package starts are recorded${calls.data.at(-1).state === 'incomplete'
    ? ', perhaps some without a confirmed end' : ''}`;
  const notes = [rows, ...extra, calls?.meta.has_unidentified_starts && 'Some package starts have no event ID and are not shown',
    callsError && `Package starts unavailable${calls ? '. Previous ones shown' : ''}`, more].filter(Boolean).join(' · ');
  // Without a page the view says that the read runs or failed.
  if (hidden) statusText(status, '');
  else if (!page) statusText(status, '', problem || `Loading the ${view}…`);
  else statusText(status, error ? `${warningSign} Request failed. Previous ${view} shown. ${notes}` : notes);
  const observed = page && `First page observed ${display.timestamp(page.meta.generated_at)}`;
  status.title = hidden ? '' : [observed, problem || errorLabel(callsError)].filter(Boolean).join(' · ');
  if (!hidden && (error || callsError || calls?.meta.has_unidentified_starts)) status.dataset.whole = '';
  else delete status.dataset.whole;
}

// What stands in the place of the view when nothing is recorded.
export const emptyRecording = (page, metadata) => page.meta.availability === 'not-recorded'
  ? 'No executables recorded. Logging was disabled.'
  : `No executables. Some may not be recorded.${metadata.capabilities.events ? ' The Events tab may show why.' : ''}`;
