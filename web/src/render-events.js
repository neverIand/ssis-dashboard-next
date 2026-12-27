import { eventMessage, eventQuery } from './events.js';
import { clippedText } from './observation-page.js';
import { showReset } from './filter-picker.js';
import { mountSectionTable } from './section-table.js';
import { requireNodes } from './mount-parts.js';

export function mountEvents(root, { metadata, actions }) {
  const enabled = metadata.capabilities.events;
  return mountSectionTable(root, { metadata, actions }, {
    resource: 'events',
    columns: 3,
    identity: 'event_id',
    enabled,
    capability: true,
    controlNames: [
      'toggle',
      'retry',
      'previous',
      'next',
      'latest',
      'limit',
      'kind',
      'q',
      'apply',
      'reset',
      'all',
      'scroll'
    ],
    sorts: [{ key: 'message_time', header: true }]
  }, view => {
    const { get, controls, rows, display, element, text, listen, notice, status } = view;
    const { kind, q, apply, reset, all } = controls;
    const window = root.ownerDocument.defaultView;
    const clipboard = window.navigator?.clipboard;
    const copyStatus = get('copy-status');
    let copied = null, copyTimer = null, disposed = false;
    const resetCopy = () => {
      if (copyTimer !== null) window.clearTimeout(copyTimer);
      if (copied) copied.textContent = 'Copy';
      copied = copyTimer = null;
    };
    async function copyMessage(row) {
      let ok = true;
      try {
        await clipboard.writeText(row.copyText);
      } catch { ok = false; }
      // The row may have left the page, or the view been disposed, while the clipboard call was pending.
      if (disposed || !row.node.isConnected) return;
      resetCopy();
      copied = row.copy;
      copied.textContent = ok ? 'Copied' : 'Copy failed';
      copyStatus.textContent = ok ? 'Message copied.' : 'Message not copied.';
      copyTimer = window.setTimeout(resetCopy, 2000);
    }
    const form = get('filters');
    const step = get('step'), path = get('path');
    requireNodes('events filter', copyStatus, form, step, path);
    let applied = null;
    const literal = (value) => value === null ? '—' : value === '' ? '(empty)' : String(value);
    const label = (value) => value === 'all' ? 'All events' : value.charAt(0).toUpperCase() + value.slice(1).replaceAll('-', ' ');
    kind.replaceChildren(...metadata.event_kinds.map((value) => {
      const option = element('option', label(value));
      option.value = value;
      return option;
    }));
    q.value = '';
    kind.value = 'all';
    const showDraft = () => {
      apply.className = q.value !== (applied?.q ?? '') ? 'button-primary' : '';
    };
    const fields = [
      ['event_id', 'Event ID'],
      ['message_type', 'Message type'],
      ['package_name', 'Package'],
      ['package_path', 'Package path'],
      ['execution_path', 'Execution path'],
      ['source_name', 'Source'],
      ['source_type', 'Source type'],
      ['subcomponent_name', 'Subcomponent']
    ];
    function paintRow(item, row, executionStart) {
      if (!row) {
        const node = element('tr');
        node.dataset.eventId = item.event_id;
        const cells = Array.from({ length: 3 }, (_, i) => element('td', undefined, i === 0 ? 'time-cell' : ''));
        const time = element('time'), name = element('span'), source = element('span', undefined, 'event-source');
        cells[0].append(time);
        cells[1].className = 'event-name';
        cells[1].append(name, source);
        const preview = element('p', undefined, 'event-preview'), message = element('details', undefined, 'row-disclosure');
        const messageSummary = element('summary'), full = element('p', undefined, 'event-body bounded-detail');
        full.tabIndex = 0;
        full.setAttribute('role', 'region');
        full.setAttribute('aria-label', 'Event message');
        const truncated = element('p', undefined, 'cell-detail');
        messageSummary.append(element('span', 'View message', 'visually-hidden'));
        message.append(messageSummary, full);
        const copy = clipboard?.writeText ? element('button', 'Copy', 'copy-message') : null;
        cells[2].append(preview, message, truncated);
        if (copy) {
          copy.type = 'button';
          copy.addEventListener('click', () => { void copyMessage(row); });
          cells[2].append(copy);
        }
        const details = element('details', undefined, 'row-disclosure'), summary = element('summary');
        summary.append(element('span', 'Details', 'visually-hidden'));
        const list = element('dl', undefined, 'observation-paths bounded-detail'), values = {};
        list.tabIndex = 0;
        list.setAttribute('role', 'region');
        list.setAttribute('aria-label', 'Event source details');
        for (const [key, title] of fields) {
          values[key] = element('dd');
          list.append(element('dt', title), values[key]);
        }
        details.append(summary, list);
        cells[1].insertBefore(details, source);
        node.append(...cells);
        row = {
          node,
          time,
          name,
          source,
          preview,
          copy,
          copyText: '',
          message,
          full,
          truncated,
          values
        };
        rows.set(item.event_id, row);
      }
      text(row.time, display.tableTimestamp(item.message_time, executionStart));
      row.time.setAttribute('datetime', item.message_time);
      row.time.title = item.message_time;
      text(row.name, literal(item.event_name));
      row.node.dataset.severity = ['OnError',
        'OnTaskFailed'].includes(item.event_name) ? 'error' : item.event_name === 'OnWarning' ? 'warning' : 'none';
      const severity = row.node.dataset.severity;
      text(row.source, [item.source_name, item.subcomponent_name].filter(Boolean).join(' › '));
      row.source.hidden = !item.source_name && !item.subcomponent_name;
      // Error rows show the returned message in full inside a bounded, keyboard-scrollable region.
      const whole = severity === 'error', shown = eventMessage(item);
      const clipped = shown === null || whole ? null : clippedText(shown, 160);
      text(row.preview, clipped ?? literal(shown));
      row.preview.dataset.full = String(whole);
      for (const [key, value] of [['tabindex', '0'], ['role', 'region'], ['aria-label', 'Error message']]) {
        if (whole) row.preview.setAttribute(key, value); else row.preview.removeAttribute(key);
      }
      text(row.full, literal(shown));
      row.copyText = item.message ?? '';
      if (row.copy) row.copy.hidden = severity === 'none' || item.message === null;
      row.message.hidden = whole || (clipped === null && !item.truncated);
      if (row.message.hidden) row.message.open = false;
      row.truncated.hidden = !item.truncated;
      // The limit counts the recorded message, before the displayed text drops its "<source name>:" prefix.
      text(row.truncated, item.truncated ? `The server returned the first ${metadata.limits.max_text_characters
      } characters. Search includes the full message.` : '');
      for (const [key] of fields) text(row.values[key], literal(item[key]));
      return row;
    }
    listen(q, 'input', showDraft);
    listen(form, 'submit', (event) => {
      event.preventDefault();
      if (!view.state || !view.state.open || !enabled) return;
      try {
        const query = eventQuery({ ...view.state.query, q: q.value }, metadata);
        // The same text again, an empty field without a search included, changes nothing, unless its read failed.
        if (query.q === view.state.query.q && view.state.error === null) notice.textContent = view.state.notice;
        else actions.apply(query);
      } catch {
        notice.textContent = `Enter a supported category and valid search text of at most ${
          metadata.limits.max_search_characters} characters.`;
      }
    });
    listen(kind, 'change', () => {
      if (!view.state?.open || !enabled) return;
      try {
        actions.apply(eventQuery({ ...view.state.query, kind: kind.value }, metadata));
      } catch {
        kind.value = view.state.query.kind;
      }
    });
    listen(reset, 'click', () => {
      kind.value = 'all';
      q.value = '';
      actions.apply({ kind: 'all', q: null });
    });
    // The step chosen in the tree. Its button goes with it, so the focus moves on to the category.
    listen(all, 'click', () => {
      if (!view.state?.open || !enabled) return;
      kind.focus({ preventScroll: true });
      actions.apply({ path: null });
    });
    return {
      paintRow,
      disabled: [kind, q, apply, reset, all],
      loading: 'Loading events…',
      notLoaded: 'No events loaded.',
      previousPage: 'Previous event page shown.',
      emptyMessage: (page, number) => number > 1 ? 'No events remain on this page. Use Previous or First page.'
        : page.meta.has_unidentified_events ? 'Matching events were recorded, but none has an event ID, so none can be listed.'
        : page.meta.availability === 'not-recorded' ? 'No events recorded. Logging was disabled.'
          : page.meta.availability === 'unknown' ? 'No matching events. Some may not be recorded.' : 'No matching events.',
      filters(state) {
        kind.value = state.query.kind;
        if (!applied || applied.q !== state.query.q) q.value = state.query.q ?? '';
        applied = state.query;
        showReset(reset, kind, applied.kind !== 'all' || applied.q !== null);
        step.hidden = applied.path === null;
        text(path, applied.path ?? '');
        showDraft();
      },
      pageInfo(page, state) {
        const coverage = page.meta.availability === 'available' ? '' : page.meta.availability === 'not-recorded' ? ' · Not recorded'
          : ' · Some may not be recorded';
        return `Page ${display.count(state.pageNumber)} · ${display.count(page.data.length)} events`
          + (page.meta.has_unidentified_events ? ' · Some matching events have no event ID and are not listed' : '') + coverage;
      },
      clearStatus() {
        status.textContent = notice.textContent = q.value = status.title = path.textContent = '';
        step.hidden = true;
      },
      beforeDispose() {
        disposed = true;
        resetCopy();
        copyStatus.textContent = '';
      },
      dispose() {
        applied = null;
      }
    };
  });
}
