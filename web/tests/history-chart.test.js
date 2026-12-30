import assert from 'node:assert/strict';
import test from 'node:test';
import {ApiError} from '../src/api.js';
import {timestampTicks} from '../src/selection.js';
import {mountDetail} from '../src/render-detail.js';
import {deferred} from './fixtures.js';
import {detailDOM,detailResponse} from './detail-fixture.js';
import {historyMetadata,historyPage,historyRow,estimate} from './history-fixture.js';
import {executablePage} from './executable-fixture.js';
import { tabScreen as historyTabScreen, historyScreen, openHistory } from './detail-screen-fixture.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
function screen(t,get=async()=>historyPage()){
  const dom=detailDOM(),calls=[],view=mountDetail(dom.root,{executionId:'17',metadata:historyMetadata(),appBase:'/ops/app/',
    api:{get(resource,options){calls.push({resource,...options});return resource==='history'?get(options):Promise.resolve(resource.endsWith('/executables')?executablePage():detailResponse('17'));}}});
  t.after(view.dispose);return {...dom,calls,view};
}
const click=(dom,key)=>dom.get(key).dispatchEvent(new Event('click'));
const selected=dom=>groups(dom).find(node=>node.getAttribute('aria-selected')==='true')?.dataset.executionId??null;
const choose=(dom,id)=>{const event=new Event('click');Object.defineProperty(event,'target',{value:group(dom,id)});plot(dom).dispatchEvent(event);};
async function open(dom){await flush();click(dom,'history-toggle');await flush();click(dom,'history-chart-toggle');}
const plot=dom=>dom.get('history-chart-plot'),groups=dom=>plot(dom).children;
const group=(dom,id)=>groups(dom).find(node=>node.dataset.executionId===id);

test('a hidden duration chart keeps its nodes; a refresh while hidden repaints them on reopen and a denial clears them',async t=>{
  let rows=[historyRow('3',{duration_seconds:5}),historyRow('2',{duration_seconds:7})],denied=false;
  const dom=screen(t,async()=>{if(denied)throw new ApiError('http',{status:403});return historyPage(rows);});await open(dom);
  choose(dom,'2');const kept=group(dom,'2');click(dom,'history-chart-toggle');assert.equal(dom.get('history-chart-panel').hidden,true);
  rows=[historyRow('4',{duration_seconds:9}),historyRow('3',{duration_seconds:5}),historyRow('2',{duration_seconds:11})];
  click(dom,'detail-refresh');await flush();assert.equal(groups(dom).length,2);
  click(dom,'history-chart-toggle');assert.equal(groups(dom).length,3);assert.equal(group(dom,'2'),kept);
  assert.match(dom.get('history-chart-selected').textContent,/#2 · .* · 11 s/);
  click(dom,'history-chart-toggle');denied=true;click(dom,'detail-refresh');await flush();
  assert.equal(groups(dom).length,0);assert.equal(dom.get('history-chart-selected').textContent,'');
});

test('duration chart uses only the loaded history page; opening, selecting and closing add no request and keep the drawing',async t=>{
  const dom=screen(t,async()=>historyPage([historyRow('3'),historyRow('2')]));await flush();assert.equal(dom.calls.length,2);
  assert.equal(dom.get('history-chart-toggle').disabled,true);click(dom,'history-toggle');await flush();assert.equal(dom.calls.length,3);
  assert.equal(groups(dom).length,0);click(dom,'history-chart-toggle');assert.equal(groups(dom).length,2);
  choose(dom,'2');assert.match(dom.get('history-chart-selected').textContent,/#2 ·/);
  assert.match(dom.get('history-status').textContent,/Page 1 · 2 executions/);
  group(dom,selected(dom)).focus();click(dom,'history-chart-toggle');assert.equal(dom.get('history-chart-panel').hidden,true);
  const kept=[...groups(dom)];assert.equal(kept.length,2);click(dom,'history-chart-toggle');
  assert.deepEqual([...groups(dom)],kept);assert.match(dom.get('history-chart-selected').textContent,/#2 ·/);click(dom,'history-chart-toggle');
  assert.equal(dom.document.activeElement,dom.get('history-chart-toggle'));assert.equal(dom.calls.length,3);
});

test('missing actual duration never becomes observed elapsed or estimate, while actual zero has an explicit marker',async t=>{
  const rows=[historyRow('3',{duration_seconds:0}),historyRow('2',{status:{code:2,name:'running'},ended_at:null,duration_seconds:null,elapsed_seconds:123,estimate:estimate({sample_count:1,duration_seconds:10})}),
    historyRow('1',{started_at:null,ended_at:null,duration_seconds:null,elapsed_seconds:null})];
  const dom=screen(t,async()=>historyPage(rows));await open(dom);
  assert.equal(group(dom,'3').children[1].getAttribute('height'),'0');assert.equal(group(dom,'3').children[3].getAttribute('display'),'inline');
  assert.equal(group(dom,'2').children[1].getAttribute('display'),'none');assert.equal(group(dom,'2').children[3].getAttribute('display'),'none');
  choose(dom,'2');
  assert.equal(group(dom,'2').firstChild.textContent, '#2 · 2026-10-17 17:00:00 · Running · 2 min 03 s elapsed (estimate 10 s)');
  assert.equal(dom.get('history-chart-selected').textContent, group(dom,'2').firstChild.textContent);
  choose(dom,'1');
  assert.equal(dom.get('history-chart-selected').textContent, '#1 · 2026-10-17 17:00:00 · Succeeded · Unavailable');
});

test('failed and unexpectedly ended runs have a mark of one size under the baseline, whatever their duration',async t=>{
  const status=(code,name)=>({status:{code,name}});
  let rows=[historyRow('9',{...status(4,'failed'),duration_seconds:100}),historyRow('8',{...status(6,'halted'),duration_seconds:0.001}),
    historyRow('7',{...status(4,'failed'),duration_seconds:0}),historyRow('6',{...status(6,'halted'),ended_at:null,duration_seconds:null,elapsed_seconds:5}),
    historyRow('5',{...status(7,'succeeded')}),historyRow('4',{...status(3,'cancelled')}),
    historyRow('3',{...status(2,'running'),ended_at:null,duration_seconds:null,elapsed_seconds:5}),historyRow('2',{...status(9,'completed')})];
  const dom=screen(t,async()=>historyPage(rows));await open(dom);
  const mark=id=>group(dom,id).children.find(node=>node.dataset.failed),marked=()=>groups(dom).filter(node=>mark(node.dataset.executionId)
    .getAttribute('display')==='inline').map(node=>node.dataset.executionId).sort();
  assert.deepEqual(marked(),['6','7','8','9']);
  for(const id of marked()){
    assert.deepEqual(['y','height','width'].map(key=>mark(id).getAttribute(key)),['163.5','5',group(dom,id).children[1].getAttribute('width')]);
    assert.equal(mark(id).getAttribute('x'),group(dom,id).children[1].getAttribute('x'));
  }
  assert.ok(groups(dom).every(node=>node.children.at(-1).dataset.chartHit),'the hit area stays on top');
  assert.match(group(dom,'6').getAttribute('aria-label'),/ · Ended unexpectedly · 5 s elapsed$/);
  // A refresh that changes the status moves the mark.
  rows=rows.map(row=>row.execution_id==='9'?{...row,...status(7,'succeeded')}:row.execution_id==='5'?{...row,...status(4,'failed')}:row);
  click(dom,'detail-refresh');await flush();
  assert.deepEqual(marked(),['5','6','7','8']);
});

test('finite huge and sub-millisecond durations keep finite plot geometry and separate exact returned estimates',async t=>{
  // The longest duration the times allow (about 3.2e11 s), also as an estimate (a mean of such durations).
  const longest=Number(`${timestampTicks('9999-12-31T23:59:59.9999999Z')-timestampTicks('0001-01-01T00:00:00.0000000Z')}e-7`);
  const dom=screen(t,async()=>historyPage([historyRow('3',{started_at:'0001-01-01T00:00:00.0000000Z',ended_at:'9999-12-31T23:59:59.9999999Z',
    duration_seconds:longest,estimate:estimate({duration_seconds:longest})}),
    historyRow('2',{duration_seconds:0.0000001,estimate:estimate()}),historyRow('1',{duration_seconds:10})]));await open(dom);
  for(const row of groups(dom)){
    for(const key of ['x','y','height','width'])assert.ok(Number.isFinite(Number(row.children[1].getAttribute(key))));
    for(const key of ['x1','x2','y1','y2'])assert.ok(Number.isFinite(Number(row.children[2].getAttribute(key))));
  }
  assert.equal(group(dom,'3').children[1].getAttribute('height'),'150');choose(dom,'2');
  assert.equal(dom.get('history-chart-selected').textContent, '#2 · 2026-10-17 17:00:00 · Succeeded · <1 ms (estimate <1 ms)');
  assert.equal(group(dom,'2').children[3].getAttribute('display'),'none');
});

test('a page without durations says so without invented zero observations',async t=>{
  const dom=screen(t,async()=>historyPage([historyRow('1',{started_at:null,ended_at:null,duration_seconds:null,elapsed_seconds:null})]));await open(dom);
  assert.equal(dom.get('history-chart-empty').hidden,false);assert.equal(dom.get('history-chart-scale').textContent,'');
  assert.equal(dom.get('history-chart-empty').textContent,'No durations or estimates on this page.');
  assert.equal(plot(dom).getAttribute('data-empty'),'true');
});

test('a page without executions shows no chart; its button keeps the choice and the focus, and the next rows bring the chart back',async t=>{
  let rows=[historyRow('1')];const dom=screen(t,async()=>historyPage(rows,{upper_id:rows[0]?.execution_id??null}));await open(dom);
  const toggle=dom.get('history-chart-toggle'),panel=dom.get('history-chart-panel');
  const look=()=>[panel.hidden,toggle.getAttribute('aria-expanded'),toggle.getAttribute('aria-disabled'),toggle.disabled,toggle.title];
  assert.deepEqual(look(),[false,'true','false',false,'']);
  group(dom,'1').focus();rows=[];click(dom,'detail-refresh');await flush();
  assert.deepEqual(look(),[true,'false','true',false,'No executions on this page']);
  assert.equal(dom.document.activeElement,toggle);assert.equal(groups(dom).length,0);assert.equal(dom.get('history-chart-empty').hidden,true);
  click(dom,'history-chart-toggle');assert.equal(panel.hidden,true,'a press changes nothing');
  rows=[historyRow('2')];click(dom,'detail-refresh');await flush();
  assert.deepEqual(look(),[false,'true','false',false,'']);assert.equal(groups(dom).length,1);assert.equal(dom.document.activeElement,toggle);
});

test('a page without any durations still shows the marks of failed runs, with the notice and without a time scale',async t=>{
  const missing=(id,code,name,more)=>historyRow(id,{status:{code,name},duration_seconds:null,estimate:null,...more});
  let rows=[];const dom=screen(t,async()=>historyPage(rows));
  const shown=()=>groups(dom).filter(node=>node.children.find(part=>part.dataset.failed).getAttribute('display')==='inline').map(node=>node.dataset.executionId);
  const check=(expected,empty)=>{
    assert.deepEqual(shown(),expected);assert.equal(plot(dom).getAttribute('data-empty'),String(empty));
    assert.equal(dom.get('history-chart-empty').hidden,false);assert.match(dom.get('history-chart-empty').textContent,/^No durations or estimates on this page\.$/);
    assert.equal(dom.get('history-chart-scale').textContent,'');assert.equal(dom.get('history-chart-y-axis').children.length,0);
  };
  rows=[missing('1',6,'halted',{ended_at:null,elapsed_seconds:30})];await open(dom);check(['1'],false);
  assert.match(dom.get('history-chart-selected').textContent,/ · Ended unexpectedly · 30 s elapsed$/);
  assert.ok(groups(dom)[0].children.slice(1,5).every(part=>part.dataset.failed||part.getAttribute('display')==='none'),'no bar, estimate or zero dot');
  rows=[missing('2',4,'failed',{started_at:null,elapsed_seconds:null}),missing('1',7,'succeeded',{started_at:null,ended_at:null,elapsed_seconds:null})];
  click(dom,'detail-refresh');await flush();check(['2'],false);
  rows=[missing('1',7,'succeeded',{started_at:null,ended_at:null,elapsed_seconds:null})];click(dom,'detail-refresh');await flush();check([],true);
  // A duration on the page brings the time scale back.
  rows=[missing('2',4,'failed',{started_at:null,elapsed_seconds:null}),historyRow('1',{duration_seconds:10})];click(dom,'detail-refresh');await flush();
  assert.equal(dom.get('history-chart-empty').hidden,true);assert.equal(dom.get('history-chart-y-axis').children.length,3);assert.deepEqual(shown(),['2']);
});

test('live estimate removal updates keyed chart values while current choice, table scroll and moved focus survive',async t=>{
  let changed=false;const dom=screen(t,async()=>historyPage([historyRow('2',{estimate:changed?null:estimate({duration_seconds:10})}),historyRow('1')]));await open(dom);
  choose(dom,'2');const selectedGroup=group(dom,'2');group(dom,selected(dom)).focus();dom.get('history-scroll').scrollLeft=120;
  changed=true;click(dom,'detail-refresh');await flush();assert.equal(group(dom,'2'),selectedGroup);assert.equal(selected(dom),'2');
  assert.equal(dom.document.activeElement,group(dom,selected(dom)));assert.equal(dom.get('history-scroll').scrollLeft,120);
  assert.equal(dom.get('history-chart-selected').textContent, '#2 · 2026-10-17 17:00:00 · Succeeded · 0 ms');
  assert.equal(selectedGroup.children[2].getAttribute('display'),'none');assert.equal(selectedGroup.children[2].getAttribute('y1'),'160');
  dom.get('legacy-detail-link').focus();click(dom,'detail-refresh');await flush();assert.equal(dom.document.activeElement,dom.get('legacy-detail-link'));
  assert.equal(dom.calls.length,7);
});

test('paging plots only the returned bounded page and chooses a valid execution after a selected ID disappears',async t=>{
  const dom=screen(t,async({params})=>params.cursor?historyPage([historyRow('1')]):historyPage([historyRow('3'),historyRow('2')],{has_more:true,next_cursor:'next'}));await open(dom);
  choose(dom,'2');click(dom,'history-next');await flush();assert.equal(groups(dom).length,1);assert.equal(selected(dom),'1');
  assert.match(dom.get('history-status').textContent,/Page 2 · 1 execution/);assert.equal(dom.calls.length,4);
});

test('transient history errors label a retained chart; denial and malformed data remove plot values and selected anchors',async t=>{
  for(const failure of ['transient','denied','invalid']){
    let failed=false;const dom=screen(t,async()=>{if(failed&&failure!=='invalid')throw new ApiError('http',{status:failure==='denied'?403:503});
      return historyPage([historyRow('2',{estimate:estimate(),...(failed?{package_name:''}:{})}),historyRow('1')]);});
    await open(dom);choose(dom,'1');
    failed=true;group(dom,selected(dom)).focus();click(dom,'detail-refresh');await flush();
    if(failure==='transient'){
      assert.equal(groups(dom).length,2);assert.equal(selected(dom),'1');
      assert.match(dom.get('history-status').textContent,/Previous history page shown/);
    }else{
      assert.equal(groups(dom).length,0);assert.equal(dom.get('history-chart-selected').textContent,'');
      assert.equal(dom.document.activeElement,dom.get('history-chart-toggle'));
      failed=false;click(dom,'history-retry');await flush();
      assert.equal(selected(dom),'2');
    }
  }
});

test('maximum history page renders all 200 execution pairs; disposal and late closed history cannot repopulate it',async t=>{
  const rows=Array.from({length:200},(_,index)=>historyRow(String(200-index),{duration_seconds:index,estimate:estimate()}));
  const wait=deferred();let slow=false;
  const dom=screen(t,({params})=>slow?wait.promise:Promise.resolve(historyPage(rows.slice(0,params.limit),{limit:params.limit})));await open(dom);
  assert.equal(groups(dom).length,50);
  dom.get('history-limit').value='200';dom.get('history-limit').dispatchEvent(new Event('change'));await flush();
  // Oldest first: the bar and the estimate of each execution, and a dot for the one that took no time.
  assert.deepEqual(groups(dom).map(node=>node.dataset.executionId),rows.map(row=>row.execution_id).reverse());
  const marks=groups(dom).map(node=>node.children.filter(mark=>mark.getAttribute('display')==='inline').map(mark=>mark.tag).join(' '));
  assert.deepEqual([...new Set(marks.slice(0,-1))],['rect line']);assert.equal(marks.at(-1),'rect line circle');
  choose(dom,'1');assert.match(dom.get('history-chart-selected').textContent,/#1 ·/);slow=true;click(dom,'detail-refresh');await flush();
  click(dom,'executables-toggle');assert.equal(groups(dom).length,0);wait.resolve(historyPage(rows,{limit:200}));await flush();assert.equal(groups(dom).length,0);
  dom.view.dispose();const count=dom.calls.length;click(dom,'history-chart-toggle');assert.equal(dom.calls.length,count);assert.equal(dom.get('history-chart-panel').hidden,true);
});

test('base execution denial clears chart data and selection together with the whole detail',async t=>{
  const dom=detailDOM();let denied=false;
  const view=mountDetail(dom.root,{executionId:'17',metadata:historyMetadata(),appBase:'/ops/app/',api:{async get(resource){
    if(resource==='history')return historyPage([historyRow('2',{estimate:estimate()}),historyRow('1')]);
    if(denied)throw new ApiError('http',{status:403});return detailResponse('17');
  }}});t.after(view.dispose);await open(dom);choose(dom,'1');assert.equal(selected(dom),'1');
  denied=true;click(dom,'detail-refresh');await flush();
  assert.equal(groups(dom).length,0);assert.equal(dom.get('history-chart-panel').hidden,true);
  assert.equal(dom.get('history-chart-selected').textContent,'');
  denied=false;click(dom,'detail-refresh');await flush();assert.equal(selected(dom),'2');
});

const clickNode=node=>node.dispatchEvent(new Event('click'));
const stamp=day=>`2026-10-${String(day).padStart(2,'0')}T00:00:00.0000000Z`;
function interaction(svg,type,target,key){
  const event=new Event(type,{cancelable:true});Object.defineProperty(event,'target',{value:target});
  if(key!==undefined)Object.defineProperty(event,'key',{value:key});
  svg.dispatchEvent(event);return event;
}

test('history plots chronological creation order independently of table order, with labels, status and estimate markers',async t=>{
  const rows=[historyRow('19',{created_at:stamp(16),duration_seconds:10,status:{code:4,name:'failed'},estimate:estimate({duration_seconds:20})}),
    historyRow('17',{created_at:stamp(15),duration_seconds:0}),historyRow('16',{created_at:stamp(17),duration_seconds:40})];
  const dom=historyScreen(t,rows);await openHistory(dom,true);const plot=dom.get('history-chart-plot'),groups=plot.children;
  assert.deepEqual(groups.map(row=>row.dataset.executionId),['17','19','16']);
  assert.deepEqual(dom.historyBody.children.map(row=>row.dataset.historyId),['19','17','16']);
  assert.equal(selected(dom),'16');assert.equal(groups[1].getAttribute('data-status'),'4');
  const marker=groups[1].children[2];assert.equal(marker.tag,'line');assert.equal(marker.getAttribute('y1'),'85');assert.equal(marker.getAttribute('y2'),'85');
  assert.equal(groups[1].children[1].getAttribute('height'),'37.5');assert.equal(groups[0].children[3].getAttribute('display'),'inline');
  assert.deepEqual(dom.get('history-chart-y-axis').children.map(node=>node.textContent),['40 s','20 s','0 ms']);
  // Short projections use compact ID labels; each label's title keeps the full creation time.
  assert.deepEqual(dom.get('history-chart-x-axis').children.map(node=>node.textContent),['#17','#19','#16']);
  assert.equal(dom.get('history-chart-x-axis').children[0].title, '2026-10-15 01:00:00 · #17');
  assert.equal(groups[1].firstChild.textContent, '#19 · 2026-10-16 01:00:00 · Failed · 10 s (estimate 20 s)');
  assert.equal(groups[1].getAttribute('aria-label'), groups[1].firstChild.textContent);
  assert.equal(dom.get('history-chart-scale').textContent,'Duration');
  assert.equal(groups.filter(row=>row.getAttribute('tabindex')==='0').length,1);
});

test('a status 6 history row reads Ended unexpectedly in the table and the chart',async t=>{
  const rows=[historyRow('19',{status:{code:6,name:'halted'},duration_seconds:10})];
  const dom=historyScreen(t,rows);await openHistory(dom,true);
  const row=dom.historyBody.children[0],group=dom.get('history-chart-plot').children[0];
  assert.ok(row.children.some(cell=>cell.textContent.includes('Ended unexpectedly')));
  assert.match(group.firstChild.textContent,/ · Ended unexpectedly · /);
  assert.equal(group.getAttribute('aria-label'),group.firstChild.textContent);
  assert.equal(group.getAttribute('data-status'),'6');
});

test('history chart x labels show creation dates once seven executions give the axis room',async t=>{
  const rows=Array.from({length:7},(_,index)=>historyRow(String(30-index),{created_at:stamp(10+index),duration_seconds:index+1}));
  const dom=historyScreen(t,rows);await openHistory(dom,true);
  assert.match(dom.get('history-chart-x-axis').textContent,/2026-10-10.*#30.*2026-10-16.*#24/s);
});

test('history click and keyboard expose values without requests; keyed plot focus survives refresh and removal falls back',async t=>{
  let rows=[historyRow('18',{duration_seconds:20}),historyRow('17',{duration_seconds:5})];
  const dom=historyScreen(t,rows,{get:()=>historyPage(rows)});await openHistory(dom,true);
  const plot=dom.get('history-chart-plot'),count=dom.calls.length,first=plot.children[0],last=plot.children[1];
  interaction(plot,'click',first.children[1]);assert.equal(selected(dom),'17');
  interaction(plot,'mouseover',last.children[1]);assert.equal(selected(dom),'17'); // hover does not replace a selection
  assert.equal(dom.get('history-chart-selected').textContent, '#17 · 2026-10-17 17:00:00 · Succeeded · 5 s');
  first.focus();interaction(plot,'focusin',first);assert.equal(first.getAttribute('aria-selected'),'true');
  assert.equal(interaction(plot,'keydown',first,'ArrowRight').defaultPrevented,true);
  assert.equal(dom.document.activeElement,last);assert.equal(selected(dom),'18');
  interaction(plot,'keydown',last,'Home');assert.equal(dom.document.activeElement,first);
  interaction(plot,'keydown',first,'End');assert.equal(dom.document.activeElement,last);
  const opened=[];dom.window.location.assign=href=>opened.push(href);
  interaction(plot,'keydown',last,'Enter');assert.equal(dom.calls.length,count);
  assert.deepEqual(opened,[dom.historyBody.children.find(row=>row.dataset.historyId==='18').firstChild.firstChild.getAttribute('href')]);
  clickNode(dom.get('detail-refresh'));await flush();assert.equal(plot.children[1],last);assert.equal(dom.document.activeElement,last);
  rows=[rows[1]];clickNode(dom.get('detail-refresh'));await flush();
  assert.equal(selected(dom),'17');assert.equal(dom.document.activeElement,plot.children[0]);
  // One that only moves, as a newer one takes the place of the oldest, keeps the focus.
  const at=(...ids)=>ids.map(id=>historyRow(id));
  rows=at('19','18','17');clickNode(dom.get('detail-refresh'));await flush();
  const middle=plot.children[1];middle.focus();interaction(plot,'focusin',middle);
  rows=at('20','19','18');clickNode(dom.get('detail-refresh'));await flush();
  assert.ok(plot.children[0]===middle);assert.ok(dom.document.activeElement===middle);assert.equal(selected(dom),'18');
});

test('history keeps exact high IDs for chronological ties, and missing actuals remain absent beside estimate markers',async t=>{
  const rows = [historyRow('9223372036854775807', { ended_at: null, duration_seconds: null, elapsed_seconds: null,
    status: { code: 2, name: 'running' }, estimate: estimate({ duration_seconds: 20 }) }), historyRow('9007199254740993')];
  const dom=historyScreen(t,rows);await openHistory(dom,true);const groups=dom.get('history-chart-plot').children;
  assert.deepEqual(groups.map(row=>row.dataset.executionId),['9007199254740993','9223372036854775807']);
  assert.equal(selected(dom),'9223372036854775807');
  assert.equal(groups[1].children[1].getAttribute('display'),'none');assert.equal(groups[1].children[2].getAttribute('display'),'inline');
  assert.equal(groups[1].getAttribute('aria-label'), '#9223372036854775807 · 2026-10-17 17:00:00 · Running · Unavailable (estimate 20 s)');
});

for (const count of [1, 2]) test(`history caps the centered bar projection for ${count} execution(s)`, async t => {
  const dom = historyTabScreen(t, { read: () => historyPage(Array.from({ length: count }, (_, i) => historyRow(String(count - i)))) });
  await flush(); const toggle = dom.get('history-chart-toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-pressed'), null);
  clickNode(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(toggle.getAttribute('aria-pressed'), null);
  assert.equal(dom.get('history-chart-plot').style.maxWidth, `${count * 48}px`);
  assert.equal(dom.get('history-chart-x-axis').style.maxWidth, `${count * 48}px`);
  assert.equal(dom.get('history-chart-plot').children.filter(node => node.getAttribute('tabindex') === '0').length, 1);
  assert.equal(dom.calls.length, 2);
  clickNode(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-pressed'), null);
  assert.equal(dom.calls.length, 2);
});
