// The detail screen mounted with answers of its own for each test file.
import { mountDetail } from '../src/render-detail.js';
import { childPage } from './child-fixture.js';
import { detailDOM, detailResponse } from './detail-fixture.js';
import { eventMetadata, eventPage, eventRow } from './event-fixture.js';
import { executablePage } from './executable-fixture.js';
import { metadata } from './fixtures.js';
import { historyMetadata, historyPage } from './history-fixture.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const clickNode = node => node.dispatchEvent(new Event('click'));

// A failed execution with its error events.
export const failed = (errors = 2) => {
  const response = detailResponse('17');
  response.data.status = { code: 4, name: 'failed' };
  response.data.error_count = errors;
  response.data.event_counts = { ...response.data.event_counts, all: 3 + errors, errors };
  return response;
};
export const errorRow = (id, changes = {}) => eventRow(id, { event_name: 'OnError', message_type: 120,
  source_name: 'Data Flow Task', subcomponent_name: 'OLE DB Destination',
  message: `Error ${id}: ${'x'.repeat(300)} TAIL-${id}`, ...changes });
export function mountedFailure(t, { metadata = eventMetadata(), hash = '', legacy = '/ops/execution/17', detail = failed(),
  events = params => eventPage([errorRow('1'), errorRow('2')], params), prepare = () => {} } = {}) {
  const dom = detailDOM(), calls = [];
  dom.window.location.hash = hash;
  if (legacy !== null) dom.get('legacy-detail-link').setAttribute('href', legacy);
  prepare(dom);
  const screen = mountDetail(dom.root, { metadata, executionId: '17', appBase: '/ops/app/', api: {
    async get(resource, { params = {} } = {}) {
      calls.push({ resource, params });
      return resource.endsWith('/events') ? events(params) : resource.endsWith('/executables') ? executablePage()
        : resource.endsWith('/children') ? childPage() : detail;
    } } });
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; screen.dispose(); } };
  t.after(dispose);
  return { ...dom, calls, dispose };
}

// One tab; History and Events answer with `read`, everything else with `response`.
export function tabScreen(t, { tab = 'history', read = () => historyPage(), response = () => detailResponse('17') } = {}) {
  const dom = detailDOM(), calls = [], metadata = historyMetadata();
  metadata.capabilities.events = true;
  metadata.event_kinds = ['all', 'errors', 'warnings'];
  dom.window.location.hash = `#${tab}`;
  const view = mountDetail(dom.root, { metadata, executionId: '17', appBase: '/app/', api: {
    async get(resource, options) {
      calls.push({ resource, ...options });
      return resource === 'history' || resource.endsWith('/events') ? read(resource, options) : response();
    },
  } });
  t.after(view.dispose);
  return { ...dom, calls, view };
}

// A failed execution and its package history, filtered by the statuses that are asked for.
export function historyScreen(t,rows,{get}={}){
  const dom=detailDOM(),calls=[],metadata=historyMetadata();
  const view=mountDetail(dom.root,{metadata,executionId:'17',appBase:'/app/',api:{async get(resource,options){
    calls.push({resource,...options});
    if(resource==='history')return get?get(options):historyPage(rows.filter(row=>options.params.status.split(',').includes(String(row.status.code))),{limit:options.params.limit,direction:options.params.direction});
    if(resource.endsWith('/executables'))return executablePage();
    const response=detailResponse('17');response.data.status={code:4,name:'failed'};return response;
  }}});t.after(view.dispose);return {...dom,calls,view};
}
export async function openHistory(dom,chart=false){await flush();clickNode(dom.get('history-toggle'));await flush();if(chart)clickNode(dom.get('history-chart-toggle'));}

// The Executables tab over the given execution.
export function detail(t, response, executables = () => executablePage()) {
  const dom = detailDOM();
  dom.window.location.hash = '#executables';
  const view = mountDetail(dom.root, { metadata: metadata(), executionId: '17', appBase: '/app/', api: {
    async get(resource) {
      return resource.endsWith('/executables') ? executables() : resource.endsWith('/children') ? childPage() : response;
    } } });
  t.after(view.dispose);
  return dom;
}
