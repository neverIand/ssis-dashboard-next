"""Scoped executable paging, nullable observations and query ownership contracts."""

from copy import deepcopy
import json
import unittest

from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests.detail_sections import SortedSectionTests, NOW, compare_keys


ORDERS = {'statistics_id': 0, 'started_at': 1, 'ended_at': 2, 'duration_seconds': 3, 'result': 4, 'name': 5}


def ticks(row):
    if row['started_at'] is None or row['ended_at'] is None:
        return None
    value = row['ended_at'].utc_ticks - row['started_at'].utc_ticks
    return None if value < 0 else value


# Each order's key as the SQL compares it; names approximate the catalog's case-insensitive collation, which also
# ignores trailing spaces. The native tests compare names under the real collation.
KEYS = {0: lambda r: r['statistics_id'], 1: lambda r: r['started_at'] and r['started_at'].utc_ticks,
        2: lambda r: r['ended_at'] and r['ended_at'].utc_ticks, 3: ticks, 4: lambda r: r['execution_result'],
        5: lambda r: None if r['name'] is None else r['name'].casefold().rstrip(' ')}


def observation(identifier=1, **changes):
    start = Timestamp(NOW.utc_ticks - 60*TICKS_PER_SECOND + identifier%5)
    return {'page_empty':0,'statistics_id':identifier,'execution_id':42,'executable_id':identifier%7+1,
            'package_name':'Probe.dtsx','package_path':r'\Package\Task','execution_path':r'\Probe\Task[1]',
            'name':'Task','started_at':start,'ended_at':Timestamp(start.utc_ticks+1),
            'execution_result':0,'anchor_missing':0,**changes}


class ExecutableTests(SortedSectionTests, unittest.TestCase):
    route, schema = 'executables', 'ExecutablesResponse'
    id_field, time_field = 'statistics_id', 'started_at'
    default_parameters = (42,51,251,None,None,None,None,1,0,None,0,None)
    other_resources = ('v1/executions','v1/folders','v1/children')
    invalid_extra = {'result':'Failure'}
    malformed = ({'statistics_id':True},{'executable_id':0},{'execution_id':43},{'execution_result':True},
                        {'execution_result':32768},{'name':'x'*4001},{'name':'😀'*2001},{'package_name':''},
                        {'package_path':'x'*16385},{'execution_path':'😀'*16385},{'name':'\ud800'},{'page_empty':2})
    row = staticmethod(observation)
    orders, keys = ORDERS, KEYS
    name_sort, null_sorts = 'name', ('duration_seconds','result','ended_at')
    # A name cursor carries the last ID, never a NULL.
    malformed_keys = {'duration_seconds':[([v],[False]) for v in ('-1','9223372036854775808','01','1.5',12,'-0',None)],
                      'result':[([v],[False]) for v in ('32768','-32769','1e3',1,'')],
                      'ended_at':[([v],[False]) for v in ('nonsense',12)],
                      'name':[(['2'],[False]),([None],[True]),(['x'],[False])]}

    def initial_rows(self):
        return [observation(i,started_at=None if i%11==0 else observation(i)['started_at'],
                                 ended_at=None if i%11==0 or i%7==0 else observation(i)['ended_at'],
                                 execution_result=None if i%7==0 else (32767 if i==5 else i%4)) for i in range(1,252)]

    def query_fixture(self,resource,parameters,**settings):
        identifier = parameters[0]
        source = [r for r in self.rows if r['execution_id']==identifier]
        if resource=='api-executables-fence.sql':
            return {'upper_id':max((r['statistics_id'] for r in source),default=None)}
        _,take,upper,last,last_time,last_number,last_null,order,descending,result,unrecorded,q = parameters
        self.sql_orders.append((order,descending,last,last_time,last_number,last_null))
        fenced = [r for r in source if r['statistics_id']<=upper]
        wanted = [r for r in fenced if (result is None or r['execution_result']==result)
                  and not (unrecorded and r['execution_result'] is not None)
                  and (q is None or any(q.casefold() in (r[k] or '').casefold() for k in ('name','package_name','execution_path')))]
        candidates,pair = self.sorted_rows(wanted,order,descending)
        missing = 0
        if last is not None:
            if order==5:
                anchor = [r for r in fenced if r['statistics_id']==last]
                missing = int(not anchor)
                boundary = pair(anchor[0]) if anchor else None
            else:
                key = (None if order==0 or last_null else parse_timestamp(last_time).utc_ticks if order in (1,2)
                       else last_number)
                boundary = (key,last)
            candidates = [] if missing else [r for r in candidates if compare_keys(pair(r),boundary,descending)>0]
        rows = [{**r,'anchor_missing':missing} for r in deepcopy(candidates[:take])]
        return rows or [{'execution_id':identifier,'statistics_id':None,'page_empty':1,'anchor_missing':missing}]

    def test_filters_select_by_result_and_text_and_belong_to_the_cursor(self):
        self.rows = [observation(1,execution_result=1),observation(2,execution_result=None,name='Load 東京'),
                     observation(3,execution_result=1,execution_path='\\Main\\LOAD[2]',name=None),observation(4,package_name='load.dtsx')]
        def ids(**values):
            return [r['statistics_id'] for r in self.page({'sort':'statistics_id',**values})['data']]
        self.assertEqual(ids(),['1','2','3','4'])
        for values,expected in (({'result':'failure'},['1','3']),({'result':'none'},['2']),({'result':'success'},['4']),
                                ({'result':'cancelled'},[]),({'q':'load'},['2','3','4']),({'q':'load','result':'failure'},['3'])):
            self.assertEqual(ids(**values),expected)
        for result,sent in (('success',(0,0)),('completion',(2,0)),('none',(None,1))):
            self.page({'result':result,'q':' % '})
            self.assertEqual(self.query.call_args.args[1][-3:],(*sent,' % '))
        first = {'sort':'statistics_id','result':'failure','q':'t','limit':'1'}
        follow = {**first,'cursor':self.page(first)['meta']['next_cursor']}
        self.assertEqual([r['statistics_id'] for r in self.page(follow)['data']],['3'])
        for changes in ({'result':'none'},{'q':'T'}):
            self.invalid_cursor({**follow,**changes})
        del follow['q']
        self.invalid_cursor(follow)
        self.query.reset_mock()
        for values in ({'result':''},{'result':'all'},{'result':'1'},{'result':'unknown'},{'q':''},{'q':'x'*513},{'q':'x\0'}):
            self.assertEqual(self.get(values).status_code,400)
        self.query.assert_not_called()

    def test_nullable_observations_unknown_result_codes_and_exact_duration(self):
        for result,name in ((0,'success'),(1,'failure'),(2,'completion'),(3,'cancelled'),(-32768,'unknown'),(32767,'unknown')):
            self.rows = [observation(execution_result=result)]
            row = self.page()['data'][0]
            self.assertEqual(row['result'],{'code':result,'name':name})
            self.assertEqual(row['duration_seconds'],0.0000001)
        self.rows = [observation(package_name=None,package_path=None,execution_path=None,name=None,
                                 started_at=None,ended_at=None,execution_result=None)]
        row = self.page()['data'][0]
        self.assertTrue(all(row[k] is None for k in ('package_name','package_path','execution_path','name','started_at',
                         'ended_at','duration_seconds','result')))

    def test_an_end_before_its_start_keeps_the_row_with_a_null_duration_and_one_warning(self):
        start = Timestamp(NOW.utc_ticks-60*TICKS_PER_SECOND)
        self.rows = [observation(1,started_at=start,ended_at=Timestamp(start.utc_ticks-1)),
                     observation(2,started_at=start,ended_at=Timestamp(start.utc_ticks-100*TICKS_PER_SECOND)),
                     observation(3)]
        with self.assertLogs(self.app.logger,level='WARNING') as logged:
            rows = {row['statistics_id']:row for row in self.page()['data']}
        self.assertEqual([rows[key]['duration_seconds'] for key in '123'],[None,None,0.0000001])
        self.assertTrue(all(rows[key]['ended_at'] < rows[key]['started_at'] for key in '12'))
        record, = [json.loads(item.getMessage()) for item in logged.records]
        self.assertEqual((record['event'],record['status'],record['reversed_timings'],logged.records[0].levelname),
                         ('request_completed',200,2,'WARNING'))

    def test_wide_unicode_paths_names_and_bigint_ids_remain_exact(self):
        identifier = 9223372036854775807
        self.rows = [observation(identifier,execution_id=9007199254740993,executable_id=identifier,
                                 package_name='😀'*130,package_path='😀'*16384,execution_path='x'*16384,name='😀'*2000)]
        row = self.page(identifier='9007199254740993')['data'][0]
        self.assertEqual(row['statistics_id'],str(identifier))
        self.assertEqual(row['executable_id'],str(identifier))
        self.assertEqual(row['package_path'],'😀'*16384)
        self.assertEqual(row['execution_id'],'9007199254740993')

    def test_null_start_segment_can_continue_in_both_directions(self):
        self.rows = [observation(1,started_at=None,ended_at=None),observation(2,started_at=None,ended_at=None),
                     observation(3),observation(4)]
        for direction in ('asc','desc'):
            values = {'limit':'1','direction':direction}
            page = self.page(values)
            result = list(page['data'])
            saw_null_key = False
            while page['meta']['has_more']:
                saw_null_key |= self.payload(page)['sort_nulls']==[True]
                page = self.page({**values,'cursor':page['meta']['next_cursor']})
                result += page['data']
            expected,_ = self.ordered(self.rows,True,direction=='desc')
            self.assertEqual([r['statistics_id'] for r in result],[str(r['statistics_id']) for r in expected])
            self.assertTrue(saw_null_key)

    def test_extra_private_fields_are_never_returned_or_logged(self):
        self.rows = [observation(execution_value='private-value-canary',message='private-message-canary')]
        with self.assertLogs(self.app.logger,level='INFO') as logged:
            page = self.page()
        self.assertNotIn('private-',str(page)+'\n'.join(logged.output))

    def named_rows(self):
        names = ['Task','task','Task ','Script',None,'Ä Sequence','a','Data Flow','script ',None]
        start = NOW.utc_ticks-3600*TICKS_PER_SECOND
        rows = []
        for i in range(1,31):
            started = None if i%9==0 else Timestamp(start+(i*7919)%50*TICKS_PER_SECOND)
            ended = (None if i%7==0 or started is None else Timestamp(started.utc_ticks-5) if i%8==0
                     else Timestamp(started.utc_ticks+(i*104729)%17*TICKS_PER_SECOND+i%3))
            rows.append(observation(i,name=names[i%len(names)],started_at=started,ended_at=ended,
                                    execution_result=None if i%6==0 else i%5-1))
        return rows

    def key_cases(self,start):
        rows = [observation(1,started_at=start,ended_at=Timestamp(start.utc_ticks+12345671),execution_result=-32768,
                            name='A'+'😀'*1999),
                observation(2,started_at=start,ended_at=Timestamp(start.utc_ticks+12345672),execution_result=32767),
                observation(3,started_at=None,ended_at=None,execution_result=None,name=None),
                observation(4,started_at=None,ended_at=None,execution_result=None,name=None)]
        return rows,{'duration_seconds':(['12345671'],[False],(None,12345671,0)),
                     'result':(['-32768'],[False],(None,-32768,0)),
                     'ended_at':([Timestamp(start.utc_ticks+12345671).isoformat()],[False],None),
                     'name':(['1'],[False],(None,None,0)),'statistics_id':(['1'],[False],(None,None,0))}
