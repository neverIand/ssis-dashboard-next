import { formatCode, formatId } from './display.js';
import { childSorts } from './children.js';
import { executableSorts } from './executables.js';
import { mountSectionTable } from './section-table.js';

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
    : { count: 6, name: 1, started_at: 2, ended_at: 3, duration: 4, state: 5 };
  const mounted = mountSectionTable(root, { metadata, actions }, {
    resource,
    columns: columns.count,
    identity: idKey,
    pagingBusy: true,
    focusMode: 'moved',
    controlNames: ['toggle', 'retry', 'limit', 'previous', 'next', 'latest', 'scroll'],
    sorts: child ? childSorts : executableSorts
  }, view => {
    const { rows, display, element, text } = view;
    const literal = (value) => value === null ? '—' : value === '' ? '(empty)' : value;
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
        summary.append(element('span', child ? 'Details' : 'Paths', 'visually-hidden'));
        const pathFields = element('dl', undefined, 'observation-paths bounded-detail');
        pathFields.tabIndex = 0;
        pathFields.setAttribute('role', 'region');
        pathFields.setAttribute('aria-label', child ? 'Package call details' : 'Executable paths');
        const packagePath = element('dd'), executionPath = element('dd');
        const executableId = child ? null : element('dd'), packageField = child ? null : element('dd');
        if (child) pathFields.append(element('dt', 'Observation ID'), id, element('dt', 'Event source'), source,
          element('dt', 'Source type'), sourceType);
        else pathFields.append(element('dt', 'Package'), packageField, element('dt', 'Executable ID'), executableId);
        pathFields.append(element('dt', 'Package path'), packagePath, element('dt', 'Execution path'), executionPath);
        paths.append(summary, pathFields);
        // The closed disclosure arrow follows the name; the secondary line comes after it.
        if (child) cells[0].append(paths, callPath);
        else cells[1].append(paths, packageName);
        const times = { started_at: cells[columns.started_at], ended_at: cells[columns.ended_at] };
        cells[columns.state].append(element('span', undefined, child ? '' : 'result-badge'));
        row.append(...cells);
        record = {
          node: row,
          cells,
          times,
          name,
          packageName,
          id,
          source,
          sourceType,
          executableId,
          packageField,
          callPath,
          packagePath,
          executionPath,
          item: null
        };
        rows.set(item[idKey], record);
      }
      text(record.name, literal(child ? item.package_name : item.name));
      if (child) {
        // A readable path projection, not a reconstructed package graph. Keep the raw path below.
        const path = item.execution_path.startsWith('\\') ? item.execution_path.slice(1) : item.execution_path;
        text(record.callPath, `Call path: ${path.replaceAll('\\', ' › ')}`);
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
      if (child) text(record.cells[columns.state].firstChild, item.state === 'complete' ? 'Start/end recorded' : 'End unconfirmed');
      record.item = item;
      if (!child) paintResult(record);
      record.executionStart = executionStart;
      return record;
    }
    return {
      paintRow,
      loading: `Loading ${singular} observations…`,
      notLoaded: 'No observations loaded.',
      previousPage: 'Previous observation page shown.',
      emptyMessage: (page, number) => number > 1 ? 'No observations remain on this page. Use Previous or First page.'
        : page.meta.availability === 'not-recorded' ? `No ${singular} observations recorded. Logging was disabled.`
          : page.meta.availability === 'unknown' ? `No ${singular} observations. Recording coverage is unknown.`
            : `No ${singular} observations.`,
      pageInfo(page, state) {
        // Normal coverage needs no note; only incomplete or unknown recording is called out.
        const coverage = page.meta.availability === 'available' ? ''
          : page.meta.availability === 'not-recorded' ? ' · Not recorded' : ' · Recording coverage unknown';
        return `Page ${display.count(state.pageNumber)} · ${display.count(page.data.length)} `
          + `${child ? 'calls on this page' : 'executables'}${coverage}`
          + (child && page.meta.has_unidentified_starts
            ? ' · Some starts have no public numeric ID and cannot be paged. Coverage is unknown.' : '');
      }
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
