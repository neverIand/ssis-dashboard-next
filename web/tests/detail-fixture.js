import { envelope, installHistory, wireTime } from './fixtures.js';
import { Node } from './overview-dom.js';
import { installPopover } from './popover-dom.js';

export function detailResponse(executionId = '9223372036854775807') {
  return envelope({
    execution_id: executionId, folder_name: 'Folder 影狼', project_name: 'Project', package_name: 'Main.dtsx',
    project_lsn: '0', environment: { folder_name: null, name: null }, caller_name: 'OFFICE\\operator',
    status: { code: 7, name: 'succeeded' }, logging_level: { code: 0, name: 'none' },
    created_at: wireTime, started_at: wireTime, ended_at: wireTime,
    duration_seconds: 0, elapsed_seconds: 0, warning_count: 1, error_count: 0,
    event_counts: { all: 3, warnings: 1, errors: 0, duplicate_warnings: 1, memory_warnings: 1 }, estimate: null,
  });
}

export function runningDetailResponse(executionId = '9223372036854775807') {
  const response = detailResponse(executionId);
  Object.assign(response.data, { status: { code: 2, name: 'running' }, ended_at: null, duration_seconds: null });
  return response;
}

// DOM double for mounted startup/render behavior; no browser/layout claims.
export function detailDOM() {
  const window = Object.assign(new EventTarget(), { innerHeight: 900, getComputedStyle: node => ({ position: node.style.position || 'static' }),
    scrollX: 0, scrollY: 0, scrollTo(x, y) {
      this.scrollX = typeof x === 'object' ? x.left : x;
      this.scrollY = typeof x === 'object' ? x.top : y;
    } });
  installHistory(window, 'https://example.test/ops/app/executions/17');
  const document = Object.assign(new EventTarget(), { location: window.location, defaultView: window,
    visibilityState: 'visible', activeElement: null, documentElement: { clientWidth: 1280, clientHeight: 720 } });
  document.createElement = tag => new Node(document, tag);
  document.createElementNS = (_namespace,tag) => new Node(document,tag);
  document.createTextNode = value => new Node(document, '#text', value);
  const root = new Node(document, 'root'), main = new Node(document, 'main');
  document.body = new Node(document, 'body');
  document.activeElement = document.body;
  const nodes = new Map();
  for (const key of ['app-status', 'retry', 'request-id', 'display-timezone', 'server-name', 'execution-detail',
    'active-elapsed', 'active-estimate', 'detail-id', 'tab-notes', 'legacy-errors', 'first-error', 'first-error-link', 'first-error-message',
    'detail-refresh', 'detail-poll-toggle', 'detail-poll-status', 'detail-unavailable', 'overview-link', 'legacy-detail-link',
    'overview-return-notice', 'ended-unexpectedly', 'history-return', 'parameters-unavailable', 'overrides-unavailable', 'overrides-policy', ...['toggle','panel','plot','selected','scale','empty','x-axis','y-axis','mixed'].map(key=>`history-chart-${key}`), ...['filters','choices','apply','custom','reset','presets','status-options'].map(key => `history-${key}`), ...['custom','apply','reset','filter-options','filters','scope-choices','type-choices','types-all','types-none'].map(key => `parameters-${key}`), ...['filters','apply','reset','result','q'].map(key => `executables-${key}`), ...['unavailable','filters','apply','reset','kind','q','copy-status','step','path','all'].map(key => `events-${key}`), ...['toggle','panel','status','notice','retry','failed','collapse','expand','partial','scroll','diagram','current','source','to-time','to-file'].map(key => `tree-${key}`), ...['panel','status','diagram','current','scroll','collapse','expand','source','retry','notice','partial','whole','step','in','out','to-recorded','to-file'].map(key => `time-${key}`), ...['panel','status','diagram','current','scroll','open','input','call','collapse','expand','source','to-recorded','to-time'].map(key => `file-${key}`), ...['toggle', 'panel', 'status', 'notice', 'retry',
      'limit', 'previous', 'next', 'latest', 'scroll', 'table', 'order-label'].flatMap(name => ['executables', 'children', 'events', 'parameters', 'overrides', 'history'].map(section => `${section}-${name}`))]) {
    const node = new Node(document, /-(limit|direction|kind)$/.test(key) || key === 'executables-result' ? 'select' : key.endsWith('-q') ? 'input'
      : key.includes('retry') || /toggle|previous|next|latest|refresh$/.test(key) ? 'button' : 'div');
    nodes.set(`[data-${key}]`, node);
    root.append(node);
  }
  const get = key => nodes.get(`[data-${key}]`);
  nodes.set('[data-detail-status]', get('detail-poll-status'));
  const fields = ['folder', 'project', 'package', 'lsn', 'environment-folder', 'environment', 'status', 'logging',
    'created', 'started', 'ended', 'duration', 'elapsed', 'estimate', 'all', 'warnings', 'errors', 'duplicate_warnings', 'memory_warnings']
    .map(key => Object.assign(new Node(document, 'dd'), { dataset: { detailField: key } }));
  // Package/status live in the visible page heading, outside the hideable detail body.
  root.append(...fields.filter(node => ['package', 'status'].includes(node.dataset.detailField)));
  get('execution-detail').append(...fields.filter(node => !['package', 'status'].includes(node.dataset.detailField)));
  for (const key of ['folder', 'project']) {
    const item = new Node(document, 'li'), node = new Node(document, 'a');
    nodes.set(`[data-detail-breadcrumb="${key}"]`, node); item.append(node); root.append(item);
  }
  const countLinks = fields.filter(node => ['all','warnings','errors','duplicate_warnings','memory_warnings'].includes(node.dataset.detailField));
  for (const node of countLinks) { node.tag = 'a'; node.dataset.eventCountLink = node.dataset.detailField.replaceAll('_','-'); }
  for (const key of ['errors', 'warnings']) {
    const label = new Node(document, 'span', key);
    nodes.set(`[data-event-count-label="${key}"]`, label); get('execution-detail').append(label);
  }
  const bodies = {}, eventColumn = [new Node(document, 'col'), new Node(document, 'th')];
  for (const section of ['executables', 'children', 'events', 'parameters', 'overrides', 'history']) {
    const panel = new Node(document, 'section');
    nodes.set(`[data-detail-tab-panel="${section}"]`, panel);
    get('execution-detail').append(get(`${section}-toggle`), panel); panel.append(get(`${section}-panel`));
    const toolbar = new Node(document, 'div');
    nodes.set(`[data-${section}-toolbar]`, toolbar);
    get(`${section}-panel`).append(toolbar, get(`${section}-scroll`));
    get(`${section}-panel`).querySelector = selector => selector === '.table-toolbar' ? toolbar : null;
    toolbar.append(...['status', 'notice', 'retry', 'limit',
      'previous', 'next', 'latest'].map(key => get(`${section}-${key}`)));
    get(`${section}-scroll`).append(get(`${section}-table`));
    const body = new Node(document, 'tbody');
    bodies[section] = body;
    get(`${section}-table`).append(body);
    const head = new Node(document, 'thead');
    const headerKeys = { executables: ['statistics_id', 'name', 'started_at', 'ended_at', 'duration_seconds', 'result'], children: ['package_name', 'started_at', 'ended_at', 'duration_seconds', 'state'], events: ['message_time'],
      parameters: ['name', 'object_type', 'sql_type'], overrides: ['property_path'],
      history: ['execution_id', 'created_at', 'started_at', 'ended_at', 'duration_seconds', 'status'] }[section];
    for (const key of headerKeys) {
      const cell = new Node(document, 'th'), button = new Node(document, 'button');
      nodes.set(`[data-${section}-header-${key}]`, button); head.append(cell);
      // Recording's button shares a label span with its tip, as in the template.
      if (key === 'state') { const label = new Node(document, 'span'); label.append(button); cell.append(label); } else cell.append(button);
    }
    get(`${section}-table`).append(head);
    get(`${section}-table`).querySelector = selector => selector === 'tbody' ? body : selector === 'thead' ? head : null;
    get(`${section}-retry`).hidden = get(`${section}-panel`).hidden = true;
  }
  const treePanel = new Node(document, 'section');
  nodes.set('[data-detail-tab-panel="tree"]', treePanel);
  get('execution-detail').append(get('tree-toggle'), treePanel);
  treePanel.append(get('tree-panel'));
  const failedLabel = new Node(document, 'label');
  failedLabel.append(get('tree-failed')); get('tree-panel').append(failedLabel);
  get('tree-panel').append(...['collapse', 'notice', 'status', 'retry', 'expand', 'partial', 'current', 'scroll'].map(key => get(`tree-${key}`)));
  get('tree-scroll').append(get('tree-diagram'));
  get('tree-panel').append(get('tree-source'), get('tree-to-time'), get('tree-to-file'));
  treePanel.append(get('time-panel'));
  get('time-panel').append(...['source', 'to-recorded', 'to-file', 'whole', 'step', 'out', 'in', 'collapse', 'notice', 'status', 'retry', 'expand', 'partial', 'current', 'scroll'].map(key => get(`time-${key}`)));
  get('time-scroll').append(get('time-diagram'));
  get('time-panel').hidden = true;
  treePanel.append(get('file-panel'));
  get('file-panel').append(...['source', 'to-recorded', 'to-time', 'open', 'input', 'collapse', 'status', 'expand', 'current', 'scroll'].map(key => get(`file-${key}`)));
  get('file-scroll').append(get('file-diagram'));
  const callLabel = new Node(document, 'label');
  callLabel.append(get('file-call')); get('file-panel').append(callLabel);
  get('file-panel').hidden = true;
  get('tree-panel').hidden = get('tree-retry').hidden = failedLabel.hidden = get('tree-collapse').hidden = get('tree-expand').hidden = true;
  get('events-panel').append(get('events-filters'));
  get('executables-panel').append(get('executables-filters'));
  get('executables-filters').append(...['result','q','apply','reset'].map(key => get(`executables-${key}`)));
  get('events-panel').append(get('events-step')); get('events-step').append(get('events-path'), get('events-all'));
  get('events-step').hidden = true;
  get('events-filters').append(...['kind','q','apply','reset'].map(key => get(`events-${key}`)));
  for (const scope of ['all', 'project', 'package', 'system']) {
    const button = new Node(document, 'button');
    nodes.set(`[data-parameters-scope-${scope}]`, button);
    get('parameters-toolbar').append(button);
  }
  get('parameters-toolbar').append(get('parameters-custom'), get('parameters-reset'));
  get('parameters-panel').append(get('parameters-filter-options'));
  get('parameters-filter-options').append(get('parameters-filters'));
  get('parameters-filters').append(get('parameters-scope-choices'), get('parameters-type-choices'), get('parameters-types-all'),
    get('parameters-types-none'), get('parameters-apply'));
  installPopover(get('parameters-filter-options'), get('parameters-custom'), () => get('parameters-scope-choices').firstChild?.firstChild);
  get('history-panel').append(get('history-presets'),get('history-custom'),get('history-reset'),get('history-status-options'));
  get('history-status-options').append(get('history-filters'));
  installPopover(get('history-status-options'), get('history-custom'), () => get('history-choices').firstChild?.firstChild);
  get('history-filters').append(get('history-choices'),get('history-apply'));
  get('history-panel').append(get('history-chart-toggle'),get('history-chart-panel'));
  get('history-chart-panel').append(...['plot','selected','scale','empty','x-axis','y-axis'].map(key=>get(`history-chart-${key}`)));
  const body = bodies.executables;
  document.getElementById = id => id === 'main-content' ? main : {
    textContent: JSON.stringify({ app_base: '/ops/app/', api_base: '/ops/api/v1/',
      execution_base: '/ops/execution/', execution_id: '9223372036854775807' }) };
  get('executables-retry').hidden = get('executables-panel').hidden = true;
  root.querySelector = selector => { if (!nodes.has(selector)) throw new Error(`Missing detail fixture node: ${selector}`); return nodes.get(selector); };
  root.querySelectorAll = selector => {
    if (selector === '[data-detail-field]') return fields;
    if (selector === '[data-event-count-link]') return countLinks;
    if (selector === '[data-executables-events]') return eventColumn;
    throw new Error(`Unexpected selector: ${selector}`);
  };
  return { root, document, window, main, eventColumn, body, childBody: bodies.children, eventBody: bodies.events, parameterBody: bodies.parameters, overrideBody: bodies.overrides, historyBody: bodies.history, treeDiagram: get('tree-diagram'), get,
    field: key => fields.find(node => node.dataset.detailField === key) };
}
