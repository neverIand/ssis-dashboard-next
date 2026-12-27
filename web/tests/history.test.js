import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.js';
import { createDetailLoader } from '../src/detail.js';
import { createDisplay } from '../src/display.js';
import { historyIdentity, historyQuery, historySorts, readHistoryPage } from '../src/history.js';
import { timestampTicks } from '../src/selection.js';
import { mountDetail } from '../src/render-detail.js';
import { deferred, wireTime, envelope, jsonResponse } from './fixtures.js';
import { detailDOM, detailResponse, runningDetailResponse } from './detail-fixture.js';
import { executablePage } from './executable-fixture.js';
import { childPage } from './child-fixture.js';
import { eventPage } from './event-fixture.js';
import { parameterPage } from './parameter-fixture.js';
import { overridePage } from './override-fixture.js';
import { historyMetadata, historyRow, historyPage, estimate, suggestionNodes, requestedRow, requestedMeta } from './history-fixture.js';
import { mountHistoryScreen } from '../src/history-screen.js';
import { Node } from './overview-dom.js';
import { historyScreen, openHistory } from './detail-screen-fixture.js';

const flush = () => new Promise(resolve=>setImmediate(resolve)), metadata = historyMetadata();
const query = {status:'2,7',sort:'execution_id',direction:'desc',limit:50}, identity = detailResponse().data;
const allQuery = {...query,status:'1,2,3,4,5,6,7,8,9'};
const display = createDisplay({timeZone:metadata.display_timezone});
const response = (resource,{params}={}) => resource==='history' ? historyPage() : resource.endsWith('/executables') ? executablePage()
  : resource.endsWith('/children') ? childPage() : resource.endsWith('/events') ? eventPage()
  : resource.endsWith('/values') ? (params.section==='parameters' ? parameterPage() : overridePage()) : detailResponse(resource.split('/')[1]);
function setup(t,get=async (...args)=>response(...args),options={}) {
  const calls=[],states=[];
  const owner=createDetailLoader({executionId:'17',metadata,autoRefresh:false,...options,
    api:{get(resource,options){calls.push({resource,...options});return get(resource,options);}},publish:state=>states.push(state)});
  t.after(owner.dispose);return {owner,calls,states,get state(){return states.at(-1);}};
}
function screen(t,get=async (...args)=>response(...args)) {
  const dom=detailDOM(),calls=[];
  const mounted=mountDetail(dom.root,{executionId:'17',metadata,appBase:'/ops/app/',
    api:{get(resource,options){calls.push({resource,...options});return get(resource,options);}}});
  t.after(mounted.dispose);return {...dom,mounted,calls};
}
const click=(dom,key)=>dom.get(key).dispatchEvent(new Event('click'));

test('history query canonicalizes known statuses and permits only its column orders without overview dates',()=>{
  assert.deepEqual(historyQuery({...query,status:'7,2'},metadata),query);
  assert.deepEqual(historySorts.map(item=>item.key),['execution_id','created_at','started_at','ended_at','duration_seconds','status']);
  for(const sort of historySorts.map(item=>item.key))for(const direction of ['asc','desc'])
    assert.deepEqual(historyQuery({...query,sort,direction},metadata),{...query,sort,direction});
  for(const changes of [{status:''},{status:'2,2'},{status:'0'},{status:'unknown'},{limit:201},{limit:1.1},{sort:'name'},
    {sort:'warning_count'},{sort:'CREATED_AT'},{sort:undefined},{direction:'bad'},{from:wireTime},{to:null}])
    assert.throws(()=>historyQuery({...query,...changes},metadata));
  assert.deepEqual(historyIdentity({...identity,folder_name:' all\r\n+%_ '}),{folder:' all\r\n+%_ ',project:'Project',package:'Main.dtsx'});
});

test('history pages are read in each column order: missing keys last, exact ticks, ties by ID in the order direction',()=>{
  const at=(value)=>value===null?null:`2026-10-17T16:${value.includes('.')?value:`${value}.0000000`}Z`;
  const row=(id,created,start,end,code=7)=>{
    const ticks=start===null||end===null?null:timestampTicks(at(end))-timestampTicks(at(start));
    const duration=ticks===null||ticks<0n?null:Number(`${ticks}e-7`);
    return historyRow(id,{created_at:at(created),started_at:at(start),ended_at:at(end),duration_seconds:duration,
      elapsed_seconds:start===null?null:duration??0,status:{code,name:metadata.execution_statuses[code-1].name}});
  };
  // Ties in every key, missing starts and ends, an end before its start, and long durations one tick apart.
  const rows=[row('1','00:00.0000001','01:00','02:00'),row('2','00:00.0000001','01:00','01:00',4),row('3','00:00',null,null,1),
    row('4','00:01','01:00',null,2),row('5','00:01','03:00','02:59.9999999',4),row('6','00:02','00:00','09:00',2),
    row('7','00:02','00:00','09:00.0000001'),row('8','00:00','01:00','02:00',9)];
  // Three centuries one tick apart, where JSON seconds tie: only exact ticks order them against their IDs.
  const far=(id,end)=>{
    const start='1726-10-17T16:00:00.0000000Z',seconds=Number(`${timestampTicks(end)-timestampTicks(start)}e-7`);
    return historyRow(id,{created_at:at('00:03'),started_at:start,ended_at:end,duration_seconds:seconds,elapsed_seconds:seconds,
      status:{code:7,name:metadata.execution_statuses[6].name}});
  };
  rows.push(far('9','2026-10-17T16:00:00.0000001Z'),far('10','2026-10-17T16:00:00.0000000Z'));
  assert.equal(rows[8].duration_seconds,rows[9].duration_seconds);
  const key=(item,sort)=>sort==='execution_id'?BigInt(item.execution_id):sort==='status'?item.status.code
    :sort==='duration_seconds'?(item.duration_seconds===null?null:timestampTicks(item.ended_at)-timestampTicks(item.started_at))
      :item[sort]===null?null:timestampTicks(item[sort]);
  for(const sort of historySorts.map(item=>item.key))for(const direction of ['asc','desc']){
    const sign=direction==='asc'?1:-1,expected=[...rows].sort((a,b)=>{
      const x=key(a,sort),y=key(b,sort);
      if((x===null)!==(y===null))return x===null?1:-1;
      if(x!==null&&x!==y)return (x<y?-1:1)*sign;
      return (BigInt(a.execution_id)<BigInt(b.execution_id)?-1:1)*sign;
    }),ordered={...query,status:'1,2,3,4,5,6,7,8,9',sort,direction};
    const page=historyPage(expected,{sort,direction});
    assert.equal(readHistoryPage(page,'17',ordered,metadata,display,identity),page,`${sort} ${direction}`);
    // Every order is strict, so any adjacent swap breaks it.
    for(let index=1;index<expected.length;index++){
      const swapped=[...expected];[swapped[index-1],swapped[index]]=[swapped[index],swapped[index-1]];
      assert.throws(()=>readHistoryPage(historyPage(swapped,{sort,direction}),'17',ordered,metadata,display,identity),
        undefined,`${sort} ${direction} ${index}`);
    }
  }
  // A duration must be reported exactly when the two times give one, and be their ticks' seconds.
  for(const changes of [{duration_seconds:null},{ended_at:'2026-10-17T16:00:59.0000000Z',duration_seconds:1},{duration_seconds:59},
    {duration_seconds:60.0000001}])
    assert.throws(()=>readHistoryPage(historyPage([{...rows[0],...changes}]),'17',query,metadata,display,identity));
});

test('history DTO preserves ordered high IDs, exact identity/timestamps and estimates independent of actual timing',()=>{
  const rows=[historyRow('9223372036854775807',{estimate:estimate()}),historyRow('9007199254740993',{
    status:{code:2,name:'running'},ended_at:null,duration_seconds:null,estimate:estimate()})];
  const page=historyPage(rows);assert.equal(readHistoryPage(page,'17',query,metadata,display,identity),page);
  assert.equal(page.data[1].ended_at,null);assert.equal(page.data[0].estimate.ended_at,rows[0].started_at);
  assert.equal(page.data[0].estimate.duration_seconds,0.00000002);
  const asc=historyPage([...rows].reverse(),{direction:'asc'});
  assert.equal(readHistoryPage(asc,'17',{...query,direction:'asc'},metadata,display,identity),asc);
  assert.equal(readHistoryPage(historyPage([],{upper_id:null}),'17',query,metadata,display,identity).data.length,0);
});

// Review N-02: names match under the catalog collation. Since S5 a row keeps the status its page was selected by, so
// a status outside the requested set (N-01's live status) is malformed.
test('history accepts names that differ from the base execution and refuses a status outside the requested set',()=>{
  const moved=historyPage();moved.data[0].status={code:4,name:'failed'};
  assert.throws(()=>readHistoryPage(moved,'17',query,metadata,display),e=>e.kind==='invalid_response');
  assert.equal(readHistoryPage(moved,'17',{...query,status:'2,4,7'},metadata,display),moved);
  const renamed=historyPage();renamed.data[0].folder_name=renamed.data[0].folder_name.toUpperCase();
  renamed.data[0].package_name=renamed.data[0].package_name.toLowerCase()+' ';
  assert.equal(readHistoryPage(renamed,'17',query,metadata,display),renamed);
  // A code the selection cannot request (only known statuses are selectable).
  for(const code of [40,-2147483648,2147483647,-2147483649,2147483648,1.5]){const outside=historyPage();outside.data[0].status={code,name:'unknown'};
    assert.throws(()=>readHistoryPage(outside,'17',query,metadata,display),e=>e.kind==='invalid_response');}
});

test('history accepts a row at the fence and refuses one above it',()=>{
  const row='9007199254740993';
  const at=historyPage([historyRow(row)],{upper_id:row});
  assert.equal(readHistoryPage(at,'17',query,metadata,display),at);
  // One below: equal to the row's ID once rounded to a JSON number.
  const above=historyPage([historyRow(row)],{upper_id:'9007199254740992'});
  assert.throws(()=>readHistoryPage(above,'17',query,metadata,display),e=>e.kind==='invalid_response');
});

test('history rejects empty names, wrong order/status names, inherited bounds and malformed estimate semantics',()=>{
  const mutations=[p=>{p.meta.from=wireTime;},p=>{p.meta.sort='created_at';},p=>{p.data[0].folder_name='';},
    p=>{p.data[0].package_name='Main\0.dtsx';},p=>{p.data[0].execution_id='0';},p=>{p.meta.upper_id='0';},
    p=>{p.data.push(p.data[0]);},p=>{p.data[0].status={code:7,name:'failed'};},p=>{p.data[0].status={code:40,name:'failed'};},
    p=>{p.data[0].started_at=null;},p=>{p.data[0].estimate=undefined;},p=>{p.data[0].estimate=estimate({sample_count:0});},
    p=>{p.data[0].estimate=estimate({sample_count:6});},p=>{p.data[0].estimate=estimate({duration_seconds:0});},
    p=>{p.data[0].estimate=estimate({duration_seconds:Infinity});},p=>{p.data[0].estimate=estimate({method:'median'});},
    p=>{p.data[0].estimate=estimate({ended_at:'2026-10-17T15:00:00.1234567Z'});}];
  for(const mutate of mutations){const page=historyPage();mutate(page);assert.throws(()=>readHistoryPage(page,'17',query,metadata,display,identity),e=>e.kind==='invalid_response');}
});

test('lazy history requests exact detail identity without overview scope and shares a seven-read serial refresh',async t=>{
  const all=historyMetadata();Object.assign(all.capabilities,{events:true,values:true,override_values:true});let active=0,peak=0;
  const run=setup(t,async(resource,options)=>{peak=Math.max(peak,++active);await flush();active--;
    return resource==='history' ? historyPage([historyRow(options.params.cursor?'1':'2')],{has_more:!options.params.cursor,next_cursor:options.params.cursor?null:'history-next',limit:options.params.limit,direction:options.params.direction}) : response(resource,options);
  },{metadata:all});
  await run.owner.load();assert.equal(run.calls.length,1);await run.owner.section('history').select();await run.owner.section('history').next();
  assert.equal(run.state.history.pageNumber,2);assert.deepEqual(run.calls.at(-1).params,{...allQuery,...historyIdentity(identity),cursor:'history-next'});
  await run.owner.section('executables').select();await run.owner.section('children').select();await run.owner.section('events').select();await run.owner.section('parameters').select();await run.owner.section('overrides').select();
  const start=run.calls.length;await run.owner.refresh();assert.equal(run.calls.length-start,7);assert.equal(peak,1);
  assert.deepEqual(run.calls.slice(start).map(c=>c.params?.section??c.resource.split('/').at(-1)),['17','executables','children','events','parameters','overrides','history']);
  await run.owner.section('history').order({status:'7',direction:'asc',limit:8});assert.equal(run.state.history.pageNumber,1);
  assert.deepEqual(run.calls.at(-1).params,{...query,status:'7',direction:'asc',limit:8,...historyIdentity(identity)});
});

test('a changed exact package identity discards old history paths and rows even if its new page fails',async t=>{
  let changed=false;
  const run=setup(t,async(resource,options)=>{
    if(resource==='history'){if(changed)throw new ApiError('http',{status:503});return historyPage([historyRow('2')],{has_more:true,next_cursor:'old-identity'});}
    const page=response(resource,options);if(changed)page.data.package_name='Renamed.dtsx';return page;
  });
  await run.owner.load();await run.owner.section('history').select();changed=true;await run.owner.refresh();
  assert.equal(run.calls.at(-1).params.package,'Renamed.dtsx');assert.equal(run.calls.at(-1).params.cursor,undefined);
  assert.equal(run.state.history.page,null);assert.equal(run.state.history.stale,false);assert.equal(run.state.response.data.package_name,'Renamed.dtsx');
});

test('history errors remain scoped including global 404, while invalid cursor fallback clears old results',async t=>{
  for(const status of [503,403,404]){let fail=false;const run=setup(t,async(resource,options)=>{if(fail&&resource==='history')throw new ApiError('http',{status});return response(resource,options);});
    await run.owner.load();await run.owner.section('history').select();fail=true;await run.owner.refresh();
    assert.ok(run.state.response);assert.equal(run.state.history.page!==null,status===503);
  }
  let expired = false;
  const run = setup(t, async (resource, options) => {
    if (resource !== 'history') return response(resource, options);
    const { cursor } = options.params;
    if (expired) {
      if (cursor) throw new ApiError('http', { status: 400, code: 'cursor_expired' });
      throw new ApiError('http', { status: 503 });
    }
    return cursor ? historyPage([historyRow('1')])
      : historyPage([historyRow('2')], { has_more: true, next_cursor: 'page-two' });
  });
  await run.owner.load(); await run.owner.section('history').select(); await run.owner.section('history').next();
  assert.equal(run.state.history.pageNumber, 2);
  assert.equal(run.state.history.page.data[0].execution_id, '1');
  expired = true;
  await run.owner.refresh();
  assert.deepEqual(run.calls.slice(3).map(call => [call.resource, call.params?.cursor]),
    [['executions/17', undefined], ['history', 'page-two'], ['history', undefined]]);
  assert.equal(run.state.history.pageNumber, 1);
  assert.equal(run.state.history.page, null);
  assert.equal(run.state.history.stale, false);
  assert.ok(run.state.response);
});

test('closing pending history preserves queued value reads and late history cannot invalidate the execution',async t=>{
  const wait=deferred(),all=historyMetadata();all.capabilities.values=true;
  const run=setup(t,(resource,options)=>resource==='history'?wait.promise:Promise.resolve(response(resource,options)),{metadata:all});
  await run.owner.load();const opening=run.owner.section('history').select();await run.owner.section('parameters').select();await run.owner.section('history').select();await flush();
  assert.ok(run.state.parameters.page);wait.reject(new ApiError('http',{status:404}));await opening;
  assert.equal(run.state.history.open,false);assert.ok(run.state.response);
});

test('history generation, deadlines and disposal reject late responses after A to B to A',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});const pending=[];
  const run=setup(t,(resource,options)=>{if(resource!=='history')return Promise.resolve(response(resource,options));const wait=deferred();pending.push({...wait,signal:options.signal});return wait.promise;},{timeoutMs:20});
  await run.owner.load();const a=run.owner.section('history').select();await flush();const b=run.owner.select('18');await flush();const again=run.owner.select('17');await flush();
  pending[0].reject(new ApiError('http',{status:403}));pending[1].resolve(historyPage([historyRow('2')]));pending[2].resolve(historyPage([historyRow('3')]));await Promise.all([a,b,again]);
  assert.equal(run.state.history.page.data[0].execution_id,'3');const refreshing=run.owner.refresh();await flush();t.mock.timers.tick(20);assert.ok(pending[3].signal.aborted);
  pending[3].reject(new Error('abort'));await refreshing;assert.equal(run.state.history.error.kind,'timeout');
  const retry=run.owner.section('history').retry();await flush();const state=run.state;run.owner.dispose();pending[4].resolve(historyPage());await retry;assert.equal(run.state,state);
});

test('history UI keeps actual and estimated timing separate, preserves lexical identity and links only valid selection',async t=>{
  const rows=[historyRow('3',{status:{code:2,name:'running'},ended_at:null,duration_seconds:null,estimate:estimate()}),historyRow('2'),historyRow('1',{estimate:estimate({sample_count:1,duration_seconds:10,ended_at:'2026-10-17T16:00:10.1234567Z'})})];
  const dom=screen(t,async(resource,options)=>resource==='history'?historyPage(rows):response(resource,options));await flush();click(dom,'history-toggle');await flush();
  const first=dom.historyBody.children[0];assert.equal(first.children.length,7);assert.match(first.children[4].textContent,/^\S.* elapsed$/);assert.doesNotMatch(first.children[4].textContent,/—/);
  assert.equal(first.children[3].textContent,'—');assert.match(first.children[5].textContent,/ends\s.* · avg\sof\s5$/);
  assert.equal(first.children[5].children[1].children[0].getAttribute('datetime'),wireTime);assert.equal(first.children[0].children[0].href,'/ops/app/executions/3');
  assert.equal(dom.historyBody.children[1].children[5].children[0].textContent,'Unavailable');assert.equal(dom.get('history-custom').getAttribute('aria-pressed'),'false');
  assert.equal(dom.get('history-status').textContent,'Page 1 · 3 executions');
});

test('a history row shows signs of running only in progress, also when only its status changes', async t => {
  const end = '2026-10-17T16:00:07.0000000Z';
  let status = { code: 2, name: 'running' };
  const dom = screen(t, async resource => resource === 'history' ? historyPage([historyRow('4', { status, ended_at: null,
    duration_seconds: null, elapsed_seconds: 65, estimate: estimate({ duration_seconds: 7, ended_at: end }) })]) : response(resource));
  await flush(); click(dom, 'history-toggle'); await flush();
  for (const [code, name] of [[2, 'running'], [4, 'failed'], [8, 'stopping'], [6, 'halted'], [2, 'running'], [7, 'succeeded']]) {
    status = { code, name };
    click(dom, 'detail-refresh'); await flush();
    const row = dom.historyBody.children[0], active = [2, 8].includes(code);
    assert.equal(row.dataset.status, String(code));
    assert.equal(row.dataset.overrun, active ? '' : undefined, name);
    assert.equal(row.children[4].textContent, active ? '1\u00a0min\u00a005\u00a0s elapsed' : '— · elapsed\u00a01\u00a0min\u00a005\u00a0s', name);
    assert.match(row.children[5].textContent, active ? /^7\ss · ends\s17:00:07 · avg\sof\s5$/ : /^7\ss · avg\sof\s5$/, name);
  }
});

test('history estimate titles contain the additional estimated end and disappear when it is visible or unavailable', async t => {
  const end = '2026-10-17T16:00:07.0000000Z', nextDay = '2026-10-18T16:00:07.0000000Z';
  const live = { status: { code: 2, name: 'running' }, ended_at: null, duration_seconds: null, elapsed_seconds: 65 };
  const rows = [
    historyRow('4', { ended_at: '2026-10-17T16:01:05.1234567Z', duration_seconds: 65, estimate: estimate({ duration_seconds: 65 / 9.25, ended_at: end }) }),
    historyRow('3', { ...live, estimate: estimate({ duration_seconds: 80, ended_at: end }) }),
    historyRow('2', { ...live, estimate: estimate({ duration_seconds: 86407, ended_at: nextDay }) }),
    historyRow('1'),
  ];
  const dom = screen(t, async resource => resource === 'history' ? historyPage(rows) : response(resource));
  await flush(); click(dom, 'history-toggle'); await flush();
  const [ended, running, crossDay, unavailable] = dom.historyBody.children.map(row => row.children[5]);
  assert.equal(ended.textContent, '7\u00a0s · avg\u00a0of\u00a05 · +825%');
  assert.equal(ended.getAttribute('title'), 'Estimated end 2026-10-17 17:00:07');
  assert.equal(ended.children.at(-1).getAttribute('title'), null);
  assert.equal(ended.children.at(-1).title, undefined);
  assert.equal(running.getAttribute('title'), 'Estimated end 2026-10-17 17:00:07');
  const duration = dom.historyBody.children[1].children[4];
  assert.equal(duration.textContent, '1\u00a0min\u00a005\u00a0s elapsed');
  assert.equal(duration.getAttribute('title'), null, 'the elapsed text needs no title');
  assert.equal(duration.title, undefined);
  const endedDuration = dom.historyBody.children[0].children[4];
  assert.equal(endedDuration.getAttribute('title'), null, 'nor does an ended row');
  assert.equal(endedDuration.title, undefined);
  assert.match(crossDay.textContent, /ends\s2026-10-18 17:00:07/);
  assert.equal(crossDay.getAttribute('title'), null);
  assert.equal(unavailable.children[0].textContent, 'Unavailable');
  assert.equal(unavailable.getAttribute('title'), null);
});

test('history status drafts survive order changes and refresh; Apply validates nonempty scope without inheriting dates',async t=>{
  const dom=screen(t,async(resource,options)=>resource==='history'?historyPage([],{direction:options.params.direction,limit:options.params.limit}):response(resource,options));await flush();click(dom,'history-toggle');await flush();
  click(dom,'history-custom');const inputs=dom.get('history-choices').children.map(label=>label.children[0]);for(const input of inputs)input.checked=['2','4','7'].includes(input.value);
  dom.get('history-header-execution_id').dispatchEvent(new Event('click'));await flush();assert.ok(inputs[3].checked);assert.equal(dom.calls.at(-1).params.status,allQuery.status);
  dom.get('history-filters').dispatchEvent(new Event('submit'));await flush();assert.equal(dom.calls.at(-1).params.status,'2,4,7');
  assert.equal(dom.document.activeElement, dom.get('history-custom'));
  click(dom,'history-custom');for(const input of inputs)input.checked=false;const count=dom.calls.length;dom.get('history-filters').dispatchEvent(new Event('submit'));assert.equal(dom.calls.length,count);assert.match(dom.get('history-notice').textContent,/Choose at least one/);
});

test('live estimate loss clears previous estimate text while keyed link focus and scroll survive refresh',async t=>{
  let changed=false;const dom=screen(t,async(resource,options)=>resource==='history'?historyPage([historyRow('1',{estimate:changed?null:estimate()})]):response(resource,options));
  await flush();click(dom,'history-toggle');await flush();const row=dom.historyBody.children[0],link=row.children[0].children[0];dom.get('history-scroll').scrollLeft=120;
  changed=true;click(dom,'detail-refresh');link.focus();await flush();assert.equal(dom.historyBody.children[0],row);assert.equal(dom.document.activeElement,link);
  assert.equal(row.children[5].getAttribute('title'), null);
  assert.equal(dom.get('history-scroll').scrollLeft,120);assert.doesNotMatch(row.children[5].textContent,/Mean of|Estimated duration/);assert.equal(row.children[5].children[1].textContent,'');assert.equal(row.children[5].children[1].hidden,true);
});

test('history navigation preserves only the validated overview selection, and busy inputs cannot mislabel applied order',async t=>{
  const wait=deferred(),dom=detailDOM();dom.window.location.search='?overview=%3Ffolder%3DFold%252B%2B%252F%26limit%3D5';let slow=false;
  const calls=[],mounted=mountDetail(dom.root,{metadata,executionId:'17',appBase:'/ops/app/',api:{get(resource,options){calls.push({resource,...options});return resource==='history'&&slow?wait.promise:Promise.resolve(response(resource,options));}}});
  t.after(mounted.dispose);await flush();click(dom,'history-toggle');await flush();
  assert.equal(dom.historyBody.children[0].children[0].children[0].href,'/ops/app/executions/1?overview=%3Ffolder%3DFold%252B%2B%252F%26limit%3D5');
  slow=true;click(dom,'detail-refresh');await flush();const count=calls.length;click(dom,'detail-refresh');
  dom.get('history-header-execution_id').dispatchEvent(new Event('click'));
  dom.get('history-limit').value='8';dom.get('history-limit').dispatchEvent(new Event('change'));assert.equal(dom.get('history-header-execution_id').parentElement.getAttribute('aria-sort'),'descending');assert.equal(dom.get('history-limit').value,'50');assert.equal(calls.length,count);
  dom.get('legacy-detail-link').focus();wait.resolve(historyPage());await flush();assert.equal(dom.document.activeElement,dom.get('legacy-detail-link'));
  mounted.dispose();const closed=calls.length;click(dom,'history-toggle');assert.equal(calls.length,closed);assert.equal(dom.historyBody.textContent,'');
});

test('an end before its start is accepted with a NULL duration',()=>{
  const page=historyPage([historyRow('9',{ended_at:'2026-01-01T00:00:00.0000000Z',duration_seconds:null,elapsed_seconds:0})]);
  assert.equal(readHistoryPage(page,'17',query,metadata,display,identity),page);
  assert.ok(page.data[0].ended_at<page.data[0].started_at);
});

const rowsMetadata = historyMetadata();
const settle = () => new Promise(resolve => setImmediate(resolve));
const scoped = '?match=exact&folder=Folder&project=Project&package=Main.dtsx';
function rowsScreen(t, search, rows = () => [historyRow('5')], storage = null) {
  const dom = detailDOM(), extra = new Map(), calls = [];
  suggestionNodes(Node, dom.document, extra);
  const node = (key, tag = 'div') => { const value = new Node(dom.document, tag); extra.set(`[data-${key}]`, value); return value; };
  const form = node('history-scope-form', 'form'), inputs = {};
  for (const key of ['match', 'folder', 'project', 'package']) inputs[key] = new Node(dom.document, key === 'match' ? 'select' : 'input');
  form.elements = { namedItem: key => inputs[key] };
  for (const key of ['history-scope', 'history-scope-notice', 'history-poll-status', 'history-results', 'history-mode-note']) node(key);
  for (const key of ['history-refresh', 'history-poll-toggle', 'history-load']) node(key, 'button');
  extra.get('[data-history-results]').setAttribute('data-idle', '');
  const query = dom.root.querySelector;
  dom.root.querySelector = selector => extra.get(selector) ?? query(selector);
  Object.assign(dom.window.location, { pathname: '/ops/app/history', search, assign: href => dom.opened.push(href) });
  dom.window.history.pushState = (state, title, href) => dom.window.history.replaceState(state, title, href);
  if (storage) dom.window.localStorage = storage;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname + url.search);
    if (url.pathname.endsWith('/meta')) return jsonResponse(envelope(rowsMetadata));
    if (url.pathname.endsWith('/server')) return jsonResponse(envelope({ server_name: 'Server' }));
    const params = Object.fromEntries(url.searchParams);
    return jsonResponse(historyPage(rows(params), { direction: params.direction, limit: Number(params.limit) }));
  });
  dom.opened = [];
  const mounted = mountHistoryScreen(dom.root);
  t.after(mounted.dispose);
  const get = key => extra.get(`[data-${key}]`) ?? dom.get(key);
  return { ...dom, inputs, form, calls, get, history: () => calls.filter(call => call.includes('/history')) };
}

test('ended rows show the deviation from the estimate; running rows keep the expected end', async t => {
  const dom = rowsScreen(t, scoped, () => [
    historyRow('7', { ended_at: '2026-10-17T16:00:30.1234567Z', duration_seconds: 30, estimate: estimate({ duration_seconds: 10 }) }),
    historyRow('6', { ended_at: '2026-10-17T16:00:08.1234567Z', duration_seconds: 8, estimate: estimate({ duration_seconds: 10 }) }),
    historyRow('5', { status: { code: 2, name: 'running' }, ended_at: null, duration_seconds: null, elapsed_seconds: 3,
      estimate: estimate({ duration_seconds: 10 }) })]);
  await settle();
  const [slow, fast, running] = dom.historyBody.children.map(row => row.children[5]);
  assert.match(slow.textContent, /^10\ss · avg\sof\s5 · \+200%$/);
  assert.equal(slow.children[3].dataset.level, 'warning');
  assert.match(fast.textContent, /^10\ss · avg\sof\s5 · −20%$/);
  assert.equal(fast.children[3].dataset.level, 'quiet', 'faster runs are not coloured as better');
  assert.match(running.textContent, /^10\ss · ends\s.* · avg\sof\s5$/);
  assert.equal(running.children[3].hidden, true);
  assert.deepEqual(dom.historyBody.children.map(row => row.dataset.overrun), [undefined, undefined, undefined],
    'an ended run and one within its estimate are not marked');
  assert.equal(dom.historyBody.children[2].dataset.status, '2');
});

const clickNode=node=>node.dispatchEvent(new Event('click'));
const all='1,2,3,4,5,6,7,8,9';
const preset=(dom,key)=>dom.get('history-presets').children.find(node=>node.dataset.historyPreset===key);

test('History explicitly requests every known status and visibly marks a failed current execution',async t=>{
  const rows=[historyRow('17',{status:{code:4,name:'failed'}}),historyRow('16'),historyRow('15',{status:{code:4,name:'failed'}})];
  const dom=historyScreen(t,rows);await openHistory(dom);
  assert.equal(dom.calls.at(-1).params.status,all);assert.equal(dom.historyBody.children.length,3);
  const current=dom.historyBody.children[0];assert.equal(current.dataset.current,'true');
  assert.equal(current.children[0].firstChild.getAttribute('aria-current'),'page');
  assert.equal(current.children[0].textContent, '17 · current');
  assert.equal(current.children[6].textContent, 'Failed');
  assert.equal(current.children[6].firstChild.dataset.status, '4');
  assert.equal(current.children[0].children.at(-1).textContent, ' · current', 'the separator is in the accessible text once');
  assert.equal(dom.historyBody.children[1].dataset.current,'false');
  assert.equal(dom.historyBody.children[1].children[0].textContent, '16');
  assert.equal(!dom.get('history-status-options').matches(':popover-open'),true);assert.equal(preset(dom,'all').getAttribute('aria-pressed'),'true');
  current.children[0].firstChild.focus();clickNode(dom.get('detail-refresh'));await flush();
  assert.equal(dom.historyBody.children[0],current);assert.equal(dom.document.activeElement,current.children[0].firstChild);
});

test('history presets apply once, reset checkbox drafts, and leave estimates to the returned server page',async t=>{
  const rows=[historyRow('17',{status:{code:4,name:'failed'},estimate:estimate({duration_seconds:12})}),historyRow('16'),
    historyRow('15',{status:{code:2,name:'running'},ended_at:null,duration_seconds:null})];
  const dom=historyScreen(t,rows);await openHistory(dom);const choices=dom.get('history-choices').children.map(label=>label.firstChild);
  for(const [key,status] of [['succeeded','7'],['failed','4,6'],['running','2'],['all',all]]){
    for(const input of choices)input.checked=false;
    const count=dom.calls.length;clickNode(preset(dom,key));await flush();
    assert.equal(dom.calls.length,count+1);assert.equal(dom.calls.at(-1).params.status,status);
    assert.equal(preset(dom,key).getAttribute('aria-pressed'),'true');
    assert.deepEqual(choices.filter(input=>input.checked).map(input=>input.value),status.split(','));
    if(key==='failed')assert.match(dom.historyBody.children[0].children[5].textContent,/^12\ss · avg\sof\s5 · [+−]?\d+%$/);
    clickNode(preset(dom,key));await flush();assert.equal(dom.calls.length,count+1,'Reapplying the same preset adds no read');
  }
});

test('busy history presets cannot send reads or change applied status and retain keyboard focus',async t=>{
  const wait=deferred();let slow=false;
  const dom=historyScreen(t,[],{get:()=>slow?wait.promise:historyPage()});await openHistory(dom);
  const button=preset(dom,'failed');button.focus();slow=true;clickNode(dom.get('detail-refresh'));await flush();
  const count=dom.calls.length;clickNode(button);clickNode(button);
  assert.equal(dom.calls.length,count);assert.equal(button.getAttribute('aria-disabled'),'true');
  assert.equal(preset(dom,'all').getAttribute('aria-pressed'),'true');
  wait.resolve(historyPage());await flush();assert.equal(dom.document.activeElement,button);
});

function dispatch(node, type, target, key) {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, 'target', { value: target });
  if (key) Object.defineProperty(event, 'key', { value: key });
  node.dispatchEvent(event); return event;
}
// By default a History read answers as the server would: a row in the first requested status, in the requested order
// and page size.
const requestedPage = (resource, options) => resource === 'history'
  ? historyPage([requestedRow('1', options.params)], requestedMeta(options.params)) : historyPage();
const loaded = dom => assert.match(dom.get('history-status').textContent, /^Page 1 · 1 execution/);
function historyTabScreen(t, { tab = 'history', read = requestedPage, response = () => detailResponse('17') } = {}) {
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
const chooseStatuses = (dom, codes) => {
  for (const label of dom.get('history-choices').children) label.firstChild.checked = codes.includes(label.firstChild.value);
};

test('Custom status popover applies exactly once on close; Escape cancels and restores the applied checks', async t => {
  const dom = historyTabScreen(t); await flush(); const count = dom.calls.length;
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4', '7']);
  assert.equal(String(dom.get('history-status-options').matches(':popover-open')), 'true');
  assert.equal(dom.calls.length, count);
  dom.get('history-status-options').hidePopover(); await flush();
  assert.equal(dom.calls.length, count + 1);
  assert.equal(dom.calls.at(-1).params.status, '4,7'); loaded(dom);
  assert.equal(dom.get('history-custom').getAttribute('aria-pressed'), 'true');
  assert.equal(dom.document.activeElement, dom.get('history-custom'));
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  // Escape reaches the document from wherever the focus is (this DOM double does not bubble).
  const event = dispatch(dom.document, 'keydown', dom.document.activeElement, 'Escape');
  assert.equal(event.defaultPrevented, true); assert.equal(dom.calls.length, count + 1);
  assert.equal(!dom.get('history-status-options').matches(':popover-open'), true);
  assert.equal(dom.document.activeElement, dom.get('history-custom'));
  assert.deepEqual(dom.get('history-choices').children.filter(label => label.firstChild.checked).map(label => label.firstChild.value), ['4', '7']);
  // With the focus moved back to Custom and the popover still open, Escape still discards the draft.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']); dom.get('history-custom').focus();
  assert.equal(dom.get('history-status-options').matches(':popover-open'), true);
  assert.equal(dispatch(dom.document, 'keydown', dom.get('history-custom'), 'Escape').defaultPrevented, true); await flush();
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
  assert.equal(dom.calls.length, count + 1);
  assert.deepEqual(dom.get('history-choices').children.filter(label => label.firstChild.checked).map(label => label.firstChild.value), ['4', '7']);
});

test('Reset shows while other statuses than a preset\'s are applied, and brings all of them back', async t => {
  const dom = historyTabScreen(t); await flush();
  const reset = dom.get('history-reset'), custom = dom.get('history-custom'), popover = dom.get('history-status-options');
  const all = dom.calls.at(-1).params.status, checked = () => dom.get('history-choices').children.filter(label => label.firstChild.checked).length;
  assert.equal(reset.hidden, true);
  clickNode(dom.get('history-presets').children[1]); await flush(); assert.equal(reset.hidden, true, 'a preset is not a custom filter');
  clickNode(custom); chooseStatuses(dom, ['4', '7']); popover.hidePopover(); await flush();
  assert.equal(reset.hidden, false);
  // Pressed over an open draft, as a preset: the draft is not sent.
  clickNode(custom); chooseStatuses(dom, ['2']); const count = dom.calls.length;
  dispatch(dom.document, 'pointerdown', reset); popover.hidePopover(); clickNode(reset); dispatch(dom.document, 'click', reset); await flush();
  assert.equal(dom.calls.length, count + 1); assert.equal(dom.calls.at(-1).params.status, all); loaded(dom);
  assert.deepEqual([reset.hidden, dom.document.activeElement === custom, checked()], [true, true, dom.get('history-choices').children.length]);
  assert.deepEqual([custom, dom.get('history-presets').children[0]].map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
});

test('Reset pressed after a header press that never clicked drops the held draft', async t => {
  const dom = historyTabScreen(t); await flush();
  const reset = dom.get('history-reset'), popover = dom.get('history-status-options'), all = dom.calls.at(-1).params.status;
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4', '7']); popover.hidePopover(); await flush();
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  dispatch(dom.document, 'pointerdown', dom.get('history-header-status')); popover.hidePopover(); await flush();
  const count = dom.calls.length;
  dispatch(dom.document, 'pointerdown', reset); await flush(); assert.deepEqual([dom.calls.length, reset.hidden], [count, false]);
  clickNode(reset); dispatch(dom.document, 'click', reset); await flush();
  assert.deepEqual([dom.calls.length, dom.calls.at(-1).params.status], [count + 1, all]);
  // The same for a preset that already applies: nothing is sent, and the boxes show it.
  const [preset] = dom.get('history-presets').children, boxes = dom.get('history-choices').children;
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  dispatch(dom.document, 'pointerdown', dom.get('history-header-status')); popover.hidePopover();
  dispatch(dom.document, 'pointerdown', preset); clickNode(preset); dispatch(dom.document, 'click', preset); await flush();
  assert.deepEqual([dom.calls.length, boxes.filter(label => label.firstChild.checked).length], [count + 1, boxes.length]);
});

test('Reset waits for a read to end, as the presets do', async t => {
  let hold = null;
  const dom = historyTabScreen(t, { read: (resource, options) => hold ? hold.promise : requestedPage(resource, options) }); await flush();
  const reset = dom.get('history-reset');
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4', '7']); dom.get('history-status-options').hidePopover(); await flush();
  hold = deferred(); clickNode(dom.get('detail-refresh')); await flush();
  const count = dom.calls.length; clickNode(reset); await flush();
  assert.deepEqual([dom.calls.length, reset.hidden, reset.getAttribute('aria-disabled')], [count, false, 'true']);
  // Pressed over an open draft, it opens the draft again, as a popover of Custom.
  hold.resolve(requestedPage('history', { params: dom.calls.at(-1).params })); hold = null; await flush();
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  hold = deferred(); clickNode(dom.get('detail-refresh')); await flush();
  const popover = dom.get('history-status-options'), show = popover.showPopover, options = [];
  popover.showPopover = value => { options.push(value); show(value); };
  dispatch(dom.document, 'pointerdown', reset); popover.hidePopover(); clickNode(reset);
  assert.deepEqual([popover.matches(':popover-open'), options.length, options[0]?.source === dom.get('history-custom')], [true, 1, true]);
  assert.deepEqual(dom.get('history-choices').children.filter(label => label.firstChild.checked).map(label => label.firstChild.value), ['2']);
});

test('Custom commits on focus leaving, ignores unchanged closes, and rejects an empty selection locally', async t => {
  const dom = historyTabScreen(t); await flush(); let count = dom.calls.length;
  clickNode(dom.get('history-custom'));
  dispatch(dom.document, 'focusin', dom.get('history-limit')); await flush();
  assert.equal(dom.calls.length, count);
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
  dispatch(dom.document, 'focusin', dom.get('history-limit')); await flush();
  assert.equal(dom.calls.length, ++count); assert.equal(dom.calls.at(-1).params.status, '4'); loaded(dom);
  clickNode(dom.get('history-custom')); chooseStatuses(dom, []);
  dom.get('history-filters').dispatchEvent(new Event('submit')); await flush();
  assert.equal(dom.calls.length, count); assert.match(dom.get('history-notice').textContent, /at least one/);
  assert.equal(!dom.get('history-status-options').matches(':popover-open'), true);
});

test('a preset consumes an open Custom draft without an intermediate request', async t => {
  const dom = historyTabScreen(t); await flush(); const count = dom.calls.length;
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4', '7']);
  const running = dom.get('history-presets').children.find(button => button.dataset.historyPreset === 'running');
  assert.equal(dispatch(dom.document, 'pointerdown', running).defaultPrevented, false);
  dom.get('history-status-options').hidePopover();
  assert.equal(dom.calls.length, count, 'Native dismissal before preset activation cannot send an intermediate read');
  clickNode(running); dispatch(dom.document, 'click', running); await flush();
  assert.equal(dom.calls.length, count + 1); assert.equal(dom.calls.at(-1).params.status, '2'); loaded(dom);
  assert.equal(dom.document.activeElement, running); assert.equal(!dom.get('history-status-options').matches(':popover-open'), true);
});

test('a refresh that drops earlier History rows keeps focus on a remaining row link', async t => {
  let ids = ['3', '2', '1'];
  const dom = historyTabScreen(t, { read: () => historyPage(ids.map(id => historyRow(id))) }); await flush();
  const link = dom.get('history-table').querySelector('tbody').children[1].children[0].children[0];
  assert.equal(link.textContent, '2');
  link.focus(); ids = ['2', '1'];
  clickNode(dom.get('detail-refresh')); await flush(); await flush();
  assert.deepEqual(dom.get('history-table').querySelector('tbody').children.map(row => row.children[0].children[0].textContent), ['2', '1']);
  assert.equal(dom.document.activeElement, link);
});

test('every column header pressed with a Custom draft open sends the draft with that header\'s order', async t => {
  const dom = historyTabScreen(t); await flush();
  for (const [key, direction, status] of [['status', 'asc', '4'], ['duration_seconds', 'desc', '2,7'], ['created_at', 'desc', '7']]) {
    const count = dom.calls.length, header = dom.get(`history-header-${key}`);
    clickNode(dom.get('history-custom')); chooseStatuses(dom, status.split(','));
    dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); await flush();
    assert.equal(dom.calls.length, count, `${key}: nothing is sent before the header's click`);
    clickNode(header); dispatch(dom.document, 'click', header); await flush();
    assert.equal(dom.calls.length, count + 1);
    assert.deepEqual(['status', 'sort', 'direction'].map(name => dom.calls.at(-1).params[name]), [status, key, direction]);
    loaded(dom);
  }
});

test('a sort header pressed with a Custom draft open sends the draft and the new order as one request', async t => {
  const dom = historyTabScreen(t); await flush(); const count = dom.calls.length;
  const header = dom.get('history-header-execution_id');
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4', '7']);
  dispatch(dom.document, 'pointerdown', header); dispatch(dom.document, 'focusin', header);
  assert.equal(dom.calls.length, count, 'Focus moving to the header does not commit the draft on its own');
  dom.get('history-status-options').hidePopover(); await flush();
  assert.equal(dom.calls.length, count, 'Native dismissal before the header click sends nothing');
  clickNode(header); dispatch(dom.document, 'click', header); await flush();
  assert.equal(dom.calls.length, count + 1);
  assert.deepEqual([dom.calls.at(-1).params.status, dom.calls.at(-1).params.direction], ['4,7', 'asc']); loaded(dom);
  // A press dragged off the header still sends the draft, alone.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); await flush();
  dispatch(dom.document, 'click', dom.get('history-table')); await flush();
  assert.equal(dom.calls.length, count + 2);
  assert.deepEqual([dom.calls.at(-1).params.status, dom.calls.at(-1).params.direction], ['2', 'asc']);
  // An unchanged draft leaves the header's order alone.
  clickNode(dom.get('history-custom'));
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover();
  clickNode(header); dispatch(dom.document, 'click', header); await flush();
  assert.equal(dom.calls.length, count + 3);
  assert.deepEqual([dom.calls.at(-1).params.status, dom.calls.at(-1).params.direction], ['2', 'desc']);
  // A middle press on the header does not hold the draft: closing sends it at once, and a later Rows change
  // carries only the status now applied.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
  const middle = new Event('pointerdown'); Object.defineProperties(middle, { target: { value: header }, button: { value: 1 } });
  dom.document.dispatchEvent(middle); dom.get('history-status-options').hidePopover(); await flush();
  assert.equal(dom.calls.length, count + 4);
  assert.equal(dom.calls.at(-1).params.status, '4');
  dom.get('history-limit').value = '25'; dom.get('history-limit').dispatchEvent(new Event('change')); await flush();
  assert.deepEqual([dom.calls.at(-1).params.status, dom.calls.at(-1).params.limit], ['4', 25]); loaded(dom);
  // A held draft goes only with a header's order: a Rows change in between drops it and restores the boxes.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['7']);
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); await flush();
  dom.get('history-limit').value = '50'; dom.get('history-limit').dispatchEvent(new Event('change')); await flush();
  assert.deepEqual([dom.calls.at(-1).params.status, dom.calls.at(-1).params.limit], ['4', 50]); loaded(dom);
  dispatch(dom.document, 'click', dom.get('history-table')); await flush();
  assert.equal(dom.calls.length, count + 6, 'the dropped draft is not sent later');
  assert.deepEqual(dom.get('history-choices').children.map(label => label.firstChild).filter(input => input.checked)
    .map(input => input.value), ['4']);
  // A press that never clicks holds the draft only until the next press, which sends it alone first.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); await flush();
  dispatch(dom.document, 'pointerdown', dom.get('history-table')); await flush();
  assert.equal(dom.calls.length, count + 7);
  assert.equal(dom.calls.at(-1).params.status, '2');
  clickNode(header); await flush();
  assert.deepEqual([dom.calls.at(-1).params.status, dom.calls.at(-1).params.direction], ['2', 'asc']);
  // A press that leaves Custom open ends with its click: keyboard focus elsewhere closes the popover again.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
  dispatch(dom.document, 'pointerdown', header); dispatch(dom.document, 'click', dom.get('history-table'));
  dispatch(dom.document, 'focusin', dom.get('history-limit')); await flush();
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
  // A press that ends in auxclick or pointercancel sends its draft alone.
  for (const [end, code] of [['auxclick', '7'], ['pointercancel', '2']]) {
    const before = dom.calls.length;
    clickNode(dom.get('history-custom')); chooseStatuses(dom, [code]);
    dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); await flush();
    dispatch(dom.document, end, dom.get('history-table')); await flush();
    assert.equal(dom.calls.length, before + 1, end);
    assert.equal(dom.calls.at(-1).params.status, code, end);
  }
  // With no click at all, a key ends the press: Tab away closes Custom and sends the draft.
  const before = dom.calls.length;
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
  dispatch(dom.document, 'pointerdown', header);
  dispatch(dom.document, 'keydown', header, 'Tab'); dispatch(dom.document, 'focusin', dom.get('history-limit')); await flush();
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
  assert.equal(dom.calls.length, before + 1);
  assert.equal(dom.calls.at(-1).params.status, '4');
  // An abandoned press on a preset ends with the next key too: Tab away closes Custom.
  clickNode(dom.get('history-custom'));
  dispatch(dom.document, 'pointerdown', preset(dom, 'failed'));
  dispatch(dom.document, 'keydown', header, 'Tab'); dispatch(dom.document, 'focusin', dom.get('history-limit')); await flush();
  assert.equal(dom.get('history-status-options').matches(':popover-open'), false);
  // A draft held after native dismissal goes out alone on the next key.
  const held = dom.calls.length;
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['7']);
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); await flush();
  assert.equal(dom.calls.length, held);
  dispatch(dom.document, 'keydown', header, 'Tab'); await flush();
  assert.equal(dom.calls.length, held + 1);
  assert.equal(dom.calls.at(-1).params.status, '7');
});

test('busy refresh preserves icon names/focus, and closing Custom cannot dispatch while busy', async t => {
  const wait = deferred(); let slow = false;
  const dom = historyTabScreen(t, { response: () => runningDetailResponse('17'), read: () => slow ? wait.promise : historyPage() }); await flush();
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
  const refresh = dom.get('detail-refresh'); refresh.focus(); slow = true; clickNode(refresh); await flush();
  const count = dom.calls.length;
  assert.equal(refresh.getAttribute('aria-disabled'), 'true'); assert.equal(dom.document.activeElement, refresh);
  assert.equal(dom.get('detail-poll-toggle').getAttribute('aria-label'), 'Pause auto refresh');
  dom.get('history-status-options').hidePopover(); clickNode(dom.get('history-custom'));
  assert.equal(dom.calls.length, count); assert.equal(!dom.get('history-status-options').matches(':popover-open'), true);
  wait.resolve(historyPage()); await flush();
  assert.equal(refresh.getAttribute('aria-disabled'), 'false');
  clickNode(dom.get('detail-poll-toggle'));
  assert.equal(dom.get('detail-poll-toggle').getAttribute('aria-label'), 'Resume auto refresh');
  assert.equal(dom.get('detail-poll-toggle').title, 'Resume auto refresh');
});

test('a Custom draft that is left during a read is sent once when the read ends, unless Escape drops it', async t => {
  for (const escape of [false, true]) {
    const wait = deferred(); let slow = false;
    const dom = historyTabScreen(t, { response: () => runningDetailResponse('17'), read: (...args) => slow ? wait.promise : requestedPage(...args) }); await flush();
    clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
    slow = true; clickNode(dom.get('detail-refresh')); await flush();
    const count = dom.calls.length;
    dispatch(dom.document, 'keydown', dom.get('history-custom'), 'Tab'); dispatch(dom.document, 'focusin', dom.get('history-limit')); await flush();
    dispatch(dom.document, 'click', dom.get('history-table')); await flush();
    assert.deepEqual([dom.get('history-status-options').matches(':popover-open'), dom.calls.length], [false, count]);
    if (escape) dispatch(dom.document, 'keydown', dom.get('history-limit'), 'Escape');
    slow = false; wait.resolve(requestedPage('history', { params: dom.calls.at(-1).params })); await flush(); await flush();
    assert.equal(dom.calls.length, count + (escape ? 0 : 1));
    assert.equal(dom.calls.at(-1).params.status === '4', !escape);
    const checked = dom.get('history-choices').children.filter(label => label.firstChild.checked).length;
    assert.equal(checked === 1, !escape);
  }
});

test('a draft held by a press on a header waits for its click when a read ends in between', async t => {
  let wait = deferred(), slow = false;
  const dom = historyTabScreen(t, { response: () => runningDetailResponse('17'), read: (...args) => slow ? wait.promise : requestedPage(...args) }); await flush();
  const header = dom.get('history-header-execution_id');
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['4']);
  slow = true; clickNode(dom.get('detail-refresh')); await flush();
  const count = dom.calls.length;
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover();
  slow = false; wait.resolve(requestedPage('history', { params: dom.calls.at(-1).params })); await flush(); await flush();
  assert.equal(dom.calls.length, count);
  clickNode(header); dispatch(dom.document, 'click', header); await flush();
  assert.deepEqual([dom.calls.length, dom.calls.at(-1).params.status, dom.calls.at(-1).params.direction], [count + 1, '4', 'asc']);
  // A press that ended before the read holds it no longer.
  clickNode(dom.get('history-custom')); chooseStatuses(dom, ['2']);
  wait = deferred(); slow = true; clickNode(dom.get('detail-refresh')); await flush();
  dispatch(dom.document, 'pointerdown', header); dom.get('history-status-options').hidePopover(); dispatch(dom.document, 'click', dom.get('history-table'));
  slow = false; wait.resolve(requestedPage('history', { params: dom.calls.at(-1).params })); await flush(); await flush();
  assert.equal(dom.calls.at(-1).params.status, '2');
});

test('Apply does nothing while a read runs, a valid Apply clears a refusal note, and Escape returns a held draft to Custom', async t => {
  const wait = deferred(); let slow = false;
  const dom = historyTabScreen(t, { response: () => runningDetailResponse('17'), read: () => slow ? wait.promise : historyPage() }); await flush();
  const popover = dom.get('history-status-options'), custom = dom.get('history-custom');
  const checked = () => dom.get('history-choices').children.filter(label => label.firstChild.checked).map(label => label.firstChild.value);
  const applied = checked();
  clickNode(custom); chooseStatuses(dom, ['4']);
  slow = true; clickNode(dom.get('detail-refresh')); await flush();
  const count = dom.calls.length;
  dom.get('history-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.equal(popover.matches(':popover-open'), true, 'busy Apply keeps the popover and its draft');
  assert.deepEqual(checked(), ['4']); assert.equal(dom.calls.length, count);
  wait.resolve(historyPage()); await flush(); slow = false;
  // A refusal, then an unchanged valid choice: the note goes and nothing is sent.
  chooseStatuses(dom, []); dom.get('history-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.match(dom.get('history-notice').textContent, /at least one/);
  clickNode(custom); dom.get('history-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.equal(dom.get('history-notice').textContent, ''); assert.equal(dom.calls.length, count);
  // A draft held for a header press: Escape drops it and the focus returns to Custom.
  const header = dom.get('history-header-execution_id');
  clickNode(custom); chooseStatuses(dom, ['4']);
  dispatch(dom.document, 'pointerdown', header); popover.hidePopover(); await flush();
  header.focus(); dispatch(dom.document, 'keydown', header, 'Escape'); await flush();
  assert.equal(dom.document.activeElement, custom); assert.deepEqual(checked(), applied);
  dispatch(dom.document, 'click', dom.get('history-table')); await flush();
  assert.equal(dom.calls.length, count, 'a later click sends nothing');
});

test('during a read, Custom and a refused preset keep the open draft; Apply sends it after the read', async t => {
  let wait = deferred(), slow = false;
  const dom = historyTabScreen(t, { response: () => runningDetailResponse('17'), read: () => slow ? wait.promise : historyPage() }); await flush();
  const popover = dom.get('history-status-options'), custom = dom.get('history-custom');
  const checked = () => dom.get('history-choices').children.filter(label => label.firstChild.checked).map(label => label.firstChild.value);
  const press = node => node.dispatchEvent(new Event('click', { cancelable: true }));
  clickNode(custom); chooseStatuses(dom, ['4']);
  slow = true; clickNode(dom.get('detail-refresh')); await flush();
  const count = dom.calls.length;
  press(custom); await flush();
  assert.equal(popover.matches(':popover-open'), true, 'Custom during a read leaves the popover open');
  assert.deepEqual(checked(), ['4']);
  const running = dom.get('history-presets').children.find(button => button.dataset.historyPreset === 'running');
  dispatch(dom.document, 'pointerdown', running); popover.hidePopover();
  clickNode(running); dispatch(dom.document, 'click', running); await flush();
  assert.equal(popover.matches(':popover-open'), true, 'the refused preset reopens the popover with its draft');
  assert.deepEqual(checked(), ['4']); assert.equal(dom.calls.length, count);
  // The reopened draft itself goes out with Apply once the read ends.
  wait.resolve(historyPage()); await flush(); slow = false;
  assert.equal(popover.matches(':popover-open'), true); assert.deepEqual(checked(), ['4']);
  dom.get('history-filters').dispatchEvent(new Event('submit', { cancelable: true })); await flush();
  assert.equal(dom.calls.length, count + 1); assert.equal(dom.calls.at(-1).params.status, '4');
  // A preset press that never clicks (dragged away) gives the boxes back their applied statuses.
  wait = deferred(); slow = true;
  clickNode(custom); chooseStatuses(dom, ['6']);
  clickNode(dom.get('detail-refresh')); await flush();
  dispatch(dom.document, 'pointerdown', running); popover.hidePopover();
  dispatch(dom.document, 'pointercancel', running); await flush();
  assert.equal(popover.matches(':popover-open'), false); assert.deepEqual(checked(), ['4']);
  wait.resolve(historyPage()); await flush();
});
