import { metadata, envelope, wireTime } from './fixtures.js';
import { detailResponse } from './detail-fixture.js';

export function historyMetadata() {
  const value = metadata();
  value.execution_statuses = ['created','running','cancelled','failed','pending','halted','succeeded','stopping','completed'].map((name,index)=>({code:index+1,name}));
  return value;
}
// The reader requires a duration to be its times' exact difference, so a duration a test sets without an end moves the
// end to match it (from a UTC start), and the elapsed time with it unless the test sets that too (the server reports a
// finished run's elapsed time as its duration).
function endAfter(start, seconds) {
  const ticks = Number.isInteger(seconds) ? BigInt(seconds) * 10000000n : BigInt(Math.round(seconds * 1e7));
  if (!start.endsWith('Z') || Number(`${ticks}e-7`) !== seconds) throw new Error(`no end for a ${seconds} s duration`);
  const [whole, fraction = ''] = start.slice(0, -1).split('.');
  const total = BigInt(Date.parse(`${whole}Z`)) * 10000n + BigInt(fraction.padEnd(7, '0')) + ticks;
  // Floor division, so times before 1970 (negative ticks) keep a fraction in 0..9999999.
  const second = total >= 0n ? total / 10000000n : -((-total + 9999999n) / 10000000n), rest = total - second * 10000000n;
  return `${new Date(Number(second) * 1000).toISOString().slice(0, 19)}.${String(rest).padStart(7, '0')}Z`;
}
export const historyRow = (id = '1', changes = {}) => {
  const {event_counts,...row} = detailResponse(id).data;
  const value = {...row,estimate:null,...changes};
  if (changes.duration_seconds != null && !('ended_at' in changes)) {
    value.ended_at = endAfter(value.started_at, changes.duration_seconds);
    if (!('elapsed_seconds' in changes)) value.elapsed_seconds = changes.duration_seconds;
  }
  return value;
};
// A row as the server would answer a History request: in the first requested status (a running one without an end).
export function requestedRow(id, params) {
  const code = Number(String(params.status ?? '7').split(',')[0]);
  const name = historyMetadata().execution_statuses[code - 1].name;
  return historyRow(id, { status: { code, name }, ...(code === 2 ? { ended_at: null, duration_seconds: null } : {}) });
}
// The metadata of a page answering a History request: its order and size.
export const requestedMeta = params => ({ sort: params.sort ?? 'execution_id', direction: params.direction ?? 'desc',
  limit: Number(params.limit ?? 50) });
export const historyPage = (data = [historyRow()], meta = {}) => ({...envelope(data),meta:{...envelope().meta,
  from:null,to:null,limit:50,sort:'execution_id',direction:'desc',as_of:wireTime,upper_id:'9223372036854775807',
  has_more:false,next_cursor:null,consistency:'live',...meta}});
export const estimate = (changes = {}) => ({method:'mean_last_5_successful',sample_count:5,duration_seconds:0.00000002,ended_at:wireTime,...changes});

// The Exact-mode suggestion panels and clear (×) buttons of the standalone History form and the way back to the Overview above
// it, for screen doubles built on `Node`.
export function suggestionNodes(Node, document, extra) {
  const panels = {}, back = new Node(document, 'a');
  new Node(document, 'nav').append(back);
  extra.set('[data-history-overview]', back);
  for (const key of ['folder', 'project', 'package']) {
    const panel = new Node(document, 'div'), list = new Node(document, 'ul');
    const status = new Node(document, 'p'), more = new Node(document, 'button');
    list.id = `history-${key}-suggestions`; panel.hidden = true; more.hidden = true;
    panel.append(list, status, more);
    const parts = { '[data-suggestion-list]': list, '[data-suggestion-status]': status, '[data-suggestion-more]': more };
    panel.querySelector = selector => parts[selector];
    extra.set(`[data-history-suggestions="${key}"]`, panel);
    const clear = new Node(document, 'button');
    clear.hidden = true;
    extra.set(`[data-history-clear="${key}"]`, clear);
    panels[key] = { panel, list, status, more, clear };
  }
  return panels;
}
