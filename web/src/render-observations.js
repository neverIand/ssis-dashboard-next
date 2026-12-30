import { formatCode, formatId } from './display.js';
import { childSorts } from './children.js';
import { executableQuery, executableSorts } from './executables.js';
import { coverageNote, mountSectionTable } from './section-table.js';
import { mountSearchForm } from './search-form.js';
import { stepEvents } from './step-events.js';

// A recorded step's result. A missing one means the step is still running only while the execution runs and the step has
// started without an end; otherwise no result was recorded (the logging level, or an end that was never seen).
export function resultBadge(document, badge, { result, started_at: started, ended_at: ended }, running) {
  const state = result !== null ? String(result.name === 'unknown' ? 'unknown' : result.code)
    : running && started !== null && ended === null ? 'running' : '';
  if (state === '') {
    if (badge.dataset.result !== '' || badge.textContent !== '—No result recorded') {
      const [dash, words] = ['—', 'No result recorded'].map(value => {
        const node = document.createElement('span');
        node.textContent = value;
        return node;
      });
      dash.setAttribute('aria-hidden', 'true');
      words.className = 'visually-hidden';
      badge.replaceChildren(dash, words);
    }
  } else {
    const label = state === 'running' ? 'Running' : formatCode(result);
    if (badge.textContent !== label) badge.textContent = label;
  }
  badge.dataset.result = state;
}

export function mountObservationTable(root, { metadata, actions, resource = 'executables' }) {
  let entryPackage = null, running = false, repaintResults = () => {};
  const child = resource === 'children', singular = child ? 'package call' : 'executable';
  const idKey = child ? 'observation_id' : 'statistics_id';
  const columns = child ? { count: 5, name: 0, started_at: 1, ended_at: 2, duration: 3, state: 4 }
    : { count: 7, name: 1, started_at: 2, ended_at: 3, duration: 4, events: 5, state: 6 };
  // Without the right to events the column that leads to them is not there.
  const events = !child && metadata.capabilities.events;
  if (!child) for (const node of root.querySelectorAll('[data-executables-events]')) node.hidden = !events;
  const mounted = mountSectionTable(root, { metadata, actions }, {
    resource,
    columns: columns.count - (child || events ? 0 : 1),
    identity: idKey,
    pagingBusy: true,
    focusMode: 'moved',
    controlNames: ['toggle', 'retry', 'limit', 'previous', 'next', 'latest', 'scroll',
      ...child ? [] : ['result', 'q', 'apply', 'reset']],
    sorts: child ? childSorts : executableSorts
  }, view => {
    const { rows, display, element, text } = view;
    const literal = (value) => value === null ? '—' : value === '' ? '(empty)' : value;
    const search = child ? null : mountSearchForm(view, { key: 'result', apply: actions.filter,
      query: value => executableQuery(value, metadata),
      choices: [[null, 'All results'], ...metadata.executable_results.map(item => [item.name, formatCode(item)]),
        ['none', 'No result']],
      refusal: `Enter valid search text of at most ${metadata.limits.max_search_characters} characters.` });
    let filtered = false;
    const paintResult = record => resultBadge(root.ownerDocument, record.cells[columns.state].firstChild, record.item, running);
    repaintResults = () => { if (!child) for (const record of rows.values()) if (record.item) paintResult(record); };
    function paintRow(item, record, executionStart) {
      if (!record) {
        const row = element('tr');
        row.dataset[child ? 'observationId' : 'statisticsId'] = item[idKey];
        const cells = Array.from({ length: columns.count }, (_, i) => element('td', undefined,
          i === columns.started_at || i === columns.ended_at ? 'time-cell'
            : i === columns.duration ? 'number-cell' : !child && i === 0 ? 'id-cell' : ''));
        const name = element('span', undefined, child ? 'package-call-name' : '');
        const packageName = element('span', undefined, 'cell-detail');
        const id = child ? element('dd') : null;
        const source = element('dd'), sourceType = element('dd'), callPath = element('span', undefined, 'cell-detail call-path');
        cells[columns.name].className = 'observation-name';
        cells[columns.name].append(name);
        const paths = element('details', undefined, 'row-disclosure'), summary = element('summary');
        const label = element('span', undefined, 'visually-hidden');
        summary.append(label);
        const pathFields = element('dl', undefined, 'observation-paths bounded-detail');
        pathFields.tabIndex = 0;
        pathFields.setAttribute('role', 'region');
        pathFields.setAttribute('aria-label', child ? 'Package call details' : 'Executable paths');
        const packagePath = element('dd'), executionPath = element('dd');
        const executableId = child ? null : element('dd'), packageField = child ? null : element('dd');
        if (child) pathFields.append(element('dt', 'Event ID'), id, element('dt', 'Event source'), source,
          element('dt', 'Source type'), sourceType);
        else pathFields.append(element('dt', 'Package'), packageField, element('dt', 'Executable ID'), executableId);
        pathFields.append(element('dt', 'Package path'), packagePath, element('dt', 'Execution path'), executionPath);
        paths.append(summary, pathFields);
        // The closed disclosure arrow follows the name; the secondary line comes after it.
        if (child) cells[0].append(paths, callPath);
        else cells[1].append(paths, packageName);
        const times = { started_at: cells[columns.started_at], ended_at: cells[columns.ended_at] };
        cells[columns.state].append(element('span', undefined, child ? '' : 'result-badge'));
        // The messages of the step in Events, or its errors if it failed.
        const messages = child ? null : element('button', undefined, 'cell-link'), kind = element('span');
        const whose = element('span', undefined, 'visually-hidden');
        if (messages) {
          messages.type = 'button';
          messages.append(kind, whose);
          messages.addEventListener('click', () => actions.events(record.leads));
          cells[columns.events].hidden = !events;
          cells[columns.events].append(messages);
        }
        row.append(...cells);
        record = {
          node: row,
          cells,
          times,
          name,
          label,
          packageName,
          id,
          source,
          sourceType,
          executableId,
          packageField,
          callPath,
          packagePath,
          executionPath,
          messages,
          kind,
          whose,
          leads: null,
          item: null
        };
        rows.set(item[idKey], record);
      }
      text(record.name, literal(child ? item.package_name : item.name));
      if (child) {
        text(record.label, `Details of ${record.name.textContent}, event ${formatId(item.observation_id)}`);
        // A readable path projection, not a reconstructed package graph. Keep the raw path below.
        const path = item.execution_path.startsWith('\\') ? item.execution_path.slice(1) : item.execution_path;
        text(record.callPath, path.replaceAll('\\', ' › '));
        text(record.id, formatId(item.observation_id));
        text(record.source, literal(item.source_name));
        text(record.sourceType, item.source_type === null ? '—' : String(item.source_type));
      } else {
        text(record.cells[0], formatId(item.statistics_id));
        // One secondary line naming where the step runs (its parent container), and the package only for
        // a child package. IDs and full paths stay in Paths.
        const segments = (item.execution_path ?? '').split('\\').filter(Boolean);
        const parent = segments.length > 1 ? segments.at(-2) : '';
        const other = entryPackage !== null && item.package_name !== entryPackage ? literal(item.package_name) : '';
        text(record.packageName, [parent && `in ${parent}`, other && `package ${other}`].filter(Boolean).join(' · '));
        text(record.packageField, literal(item.package_name));
        text(record.executableId, formatId(item.executable_id));
        record.leads = stepEvents(metadata, item.execution_path, item.result?.code === 1);
        record.messages.hidden = record.leads === null;
        text(record.kind, record.leads?.kind === 'errors' ? 'Errors' : 'Messages');
        const whose = ` of ${record.name.textContent}${parent && ` in ${parent}`}, ID ${formatId(item.statistics_id)}`;
        text(record.label, `Paths${whose}`);
        text(record.whose, whose);
      }
      text(record.packagePath, literal(item.package_path));
      text(record.executionPath, literal(item.execution_path));
      for (const key of ['started_at', 'ended_at']) {
        if (!record.item || record.item[key] !== item[key] || record.executionStart !== executionStart) {
          if (item[key] === null) record.times[key].textContent = '—';
          else {
            const time = element('time', display.tableTimestamp(item[key], executionStart));
            time.setAttribute('datetime', item[key]);
            time.title = item[key];
            record.times[key].replaceChildren(time);
          }
        }
      }
      text(record.cells[columns.duration], display.duration(item.duration_seconds));
      if (child) text(record.cells[columns.state].firstChild, item.state === 'complete' ? '' : 'End unconfirmed');
      record.item = item;
      if (!child) paintResult(record);
      record.executionStart = executionStart;
      return record;
    }
    return {
      paintRow,
      ...search && {
        disabled: search.disabled,
        filters(state) { search.render(state); filtered = state.query.result !== null || state.query.q !== null; },
        clear: search.clear,
        dispose: search.dispose,
      },
      loading: `Loading ${singular}s…`,
      notLoaded: `No ${singular}s loaded.`,
      previousPage: `Previous ${singular} page shown.`,
      emptyMessage: (page, number) => number > 1 ? `No ${singular}s remain on this page. Use Previous or First page.`
        : child && page.meta.has_unidentified_starts ? 'Package calls were recorded, but none has an event ID, so none can be listed.'
        : page.meta.availability === 'not-recorded' ? `No ${singular}s recorded. Logging was disabled.`
          : filtered ? `No matching ${singular}s.${page.meta.availability === 'unknown' ? ' Some may not be recorded.' : ''}`
          : page.meta.availability === 'unknown' ? `No ${singular}s. Some may not be recorded.`
            : `No ${singular}s.`,
      pageInfo: (page, state) => `Page ${display.count(state.pageNumber)} · `
        + display.quantity(page.data.length, child ? 'call' : 'executable'),
      notes: page => [child && page.meta.has_unidentified_starts && 'Some calls have no event ID and are not listed',
        coverageNote(page)].filter(Boolean)
    };
  });
  // Lets rows say "package X" only for child packages; the detail screen knows the entry package.
  mounted.setEntryPackage = name => { entryPackage = name ?? null; };
  // The execution's own status decides whether an unfinished step is shown as running; rows on view follow it.
  mounted.setExecutionRunning = value => {
    if (running === value) return;
    running = value;
    repaintResults();
  };
  return mounted;
}
