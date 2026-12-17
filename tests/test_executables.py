"""Scoped executable paging, nullable observations and query ownership contracts."""

from copy import deepcopy
from functools import cmp_to_key
import json
import unittest

from dashboard import cursors
from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests.detail_sections import DetailSectionTests, NOW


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


def compare(a, b, descending):
    """(key, id) pairs: a missing key last in either direction, then the key and the ID in the order's direction."""
    if (a[0] is None) != (b[0] is None):
        return 1 if a[0] is None else -1
    for x, y in ((a[0], b[0]), (a[1], b[1])):
        if x is not None and x != y:
            return (1 if x > y else -1) * (-1 if descending else 1)
    return 0


def executable_order(rows, order, descending):
    pair = lambda r: (KEYS[order](r) if order else None, r['statistics_id'])
    return sorted(rows, key=cmp_to_key(lambda a, b: compare(pair(a), pair(b), descending))), pair


def observation(identifier=1, **changes):
    start = Timestamp(NOW.utc_ticks - 60*TICKS_PER_SECOND + identifier%5)
    return {'page_empty':0,'statistics_id':identifier,'execution_id':42,'executable_id':identifier%7+1,
            'package_name':'Probe.dtsx','package_path':r'\Package\Task','execution_path':r'\Probe\Task[1]',
            'name':'Task','started_at':start,'ended_at':Timestamp(start.utc_ticks+1),
            'execution_result':0,'anchor_missing':0,**changes}


class ExecutableTests(DetailSectionTests, unittest.TestCase):
    route, schema = 'executables', 'ExecutablesResponse'
    id_field, time_field = 'statistics_id', 'started_at'
    default_parameters = (42,51,251,None,None,None,None,1,0)
    other_resources = ('v1/executions','v1/folders','v1/children')
    invalid_extra = {'q':'private-canary'}
    malformed = ({'statistics_id':True},{'executable_id':0},{'execution_id':43},{'execution_result':True},
                        {'execution_result':32768},{'name':'x'*4001},{'name':'😀'*2001},{'package_name':''},
                        {'package_path':'x'*16385},{'execution_path':'😀'*16385},{'name':'\ud800'},{'page_empty':2})
    row = staticmethod(observation)

    def setUp(self):
        self.sql_orders = []
        super().setUp()

    def initial_rows(self):
        return [observation(i,started_at=None if i%11==0 else observation(i)['started_at'],
                                 ended_at=None if i%11==0 or i%7==0 else observation(i)['ended_at'],
                                 execution_result=None if i%7==0 else (32767 if i==5 else i%4)) for i in range(1,252)]

    def query_fixture(self,resource,parameters,**settings):
        identifier = parameters[0]
        source = [r for r in self.rows if r['execution_id']==identifier]
        if resource=='api-executables-fence.sql':
            return {'upper_id':max((r['statistics_id'] for r in source),default=None)}
        _,take,upper,last,last_time,last_number,last_null,order,descending = parameters
        self.sql_orders.append((order,descending,last,last_time,last_number,last_null))
        fenced = [r for r in source if r['statistics_id']<=upper]
        candidates,pair = executable_order(fenced,order,descending)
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
            candidates = [] if missing else [r for r in candidates if compare(pair(r),boundary,descending)>0]
        rows = [{**r,'anchor_missing':missing} for r in deepcopy(candidates[:take])]
        return rows or [{'execution_id':identifier,'statistics_id':None,'page_empty':1,'anchor_missing':missing}]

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

    # S3: every column's order in both directions, cursor keys and the name order's anchor.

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

    def walk(self,values):
        page = self.page(values)
        rows,cursors_seen = list(page['data']),[]
        while page['meta']['has_more']:
            # A cursor that does not advance fails here instead of looping.
            self.assertLessEqual(len(cursors_seen),len(self.rows),'Non-progressing executable cursor chain.')
            cursors_seen.append(self.payload(page))
            page = self.page({**values,'cursor':page['meta']['next_cursor']})
            rows += page['data']
        return [r['statistics_id'] for r in rows],cursors_seen

    def test_every_order_both_directions_and_limits_walk_like_one_sort(self):
        for rows in (self.initial_rows(),self.named_rows()):
            self.rows = rows
            for sort,order in ORDERS.items():
                for direction in ('asc','desc'):
                    expected,_ = executable_order(rows,order,direction=='desc')
                    for limit in (('1','2','200') if len(rows)<100 else ('7','200')):
                        with self.subTest(sort=sort,direction=direction,limit=limit,rows=len(rows)):
                            ids,_ = self.walk({'sort':sort,'direction':direction,'limit':limit})
                            self.assertEqual(ids,[str(r['statistics_id']) for r in expected])
                            page = self.page({'sort':sort,'direction':direction,'limit':limit})
                            self.assertEqual((page['meta']['sort'],page['meta']['direction']),(sort,direction))

    def test_cursor_keys_are_exact_database_keys_bound_to_their_order(self):
        start = Timestamp(NOW.utc_ticks-60*TICKS_PER_SECOND+3)
        self.rows = [observation(1,started_at=start,ended_at=Timestamp(start.utc_ticks+12345671),execution_result=-32768,
                                 name='A'+'😀'*1999),
                     observation(2,started_at=start,ended_at=Timestamp(start.utc_ticks+12345672),execution_result=32767),
                     observation(3,started_at=None,ended_at=None,execution_result=None,name=None),
                     observation(4,started_at=None,ended_at=None,execution_result=None,name=None)]
        expected = {'duration_seconds':(['12345671'],[False],(None,12345671,0)),
                    'result':(['-32768'],[False],(None,-32768,0)),
                    'ended_at':([Timestamp(start.utc_ticks+12345671).isoformat()],[False],None),
                    'name':(['1'],[False],(None,None,0)),'statistics_id':(['1'],[False],(None,None,0))}
        for sort,(key,nulls,binds) in expected.items():
            with self.subTest(sort=sort):
                first = self.page({'sort':sort,'limit':'1'})
                payload = self.payload(first)
                self.assertEqual((payload['sort_key'],payload['sort_nulls'],payload['last_id']),(key,nulls,'1'))
                self.assertLess(len(first['meta']['next_cursor']),1024)
                self.page({'sort':sort,'limit':'1','cursor':first['meta']['next_cursor']})
                order,descending,last,last_time,last_number,last_null = self.sql_orders[-1]
                self.assertEqual((order,descending,last),(ORDERS[sort],0,1))
                if binds:
                    self.assertEqual((last_time,last_number,last_null),binds)
                else:
                    self.assertEqual((last_number,last_null),(None,0))
                    self.assertEqual(parse_timestamp(last_time).utc_ticks,start.utc_ticks+12345671)
                for change in ({'sort':'started_at'},{'direction':'desc'},{'sort':'statistics_id' if sort!='statistics_id' else 'name'}):
                    self.invalid_cursor({'sort':sort,'limit':'1',**change,'cursor':first['meta']['next_cursor']})
        # A missing key continues in the NULL segment with no key value.
        for sort in ('duration_seconds','result','ended_at'):
            with self.subTest(null=sort):
                ids,payloads = self.walk({'sort':sort,'limit':'1'})
                self.assertEqual(ids,['1','2','3','4'])
                self.assertEqual((payloads[-1]['sort_key'],payloads[-1]['sort_nulls']),([None],[True]))
                self.assertEqual(self.sql_orders[-1][3:],(None,None,1))

    def test_authenticated_malformed_keys_of_the_new_orders_fail_before_sql(self):
        # (key, nulls) pairs; a name cursor carries the last ID, never a NULL.
        bad = {'duration_seconds':[([v],[False]) for v in ('-1','9223372036854775808','01','1.5',12,'-0',None)],
               'result':[([v],[False]) for v in ('32768','-32769','1e3',1,'')],
               'ended_at':[([v],[False]) for v in ('nonsense',12)],
               'name':[(['2'],[False]),([None],[True]),(['x'],[False])]}
        for sort,cases in bad.items():
            payload = self.payload(self.page({'sort':sort,'limit':'1'}))
            for key,nulls in cases:
                with self.subTest(sort=sort,key=key):
                    self.invalid_cursor({'sort':sort,'limit':'1',
                                         'cursor':cursors.seal({**payload,'sort_key':key,'sort_nulls':nulls})})

    def test_cursors_issued_before_s3_continue(self):
        # Built as the pre-S3 code sealed them, not from a page of this version.
        rows = self.initial_rows()
        for sort,key,last in (('started_at',rows[0]['started_at'].isoformat(),'1'),('statistics_id','1','1')):
            with self.subTest(sort=sort):
                token = cursors.seal({'v':2,'resource':'v1/executables','as_of':NOW.isoformat(),'upper_id':'251',
                                      'last_id':last,'sort_key':[key],'sort_nulls':[False],
                                      'selection':cursors.digest({'execution_id':'42','limit':1,'sort':sort,'direction':'asc'}),
                                      'scope':cursors.scope_digest(self.app.config)})
                expected = [r['statistics_id'] for r in executable_order(rows,ORDERS[sort],False)[0]]
                page = self.page({'sort':sort,'limit':'1','cursor':token})
                self.assertEqual(page['data'][0]['statistics_id'],str(expected[expected.index(1)+1]))

    def test_a_name_page_whose_last_row_vanished_reports_an_expired_cursor(self):
        self.rows = self.named_rows()
        first = self.page({'sort':'name','limit':'1'})
        last = int(first['data'][0]['statistics_id'])
        self.rows = [r for r in self.rows if r['statistics_id']!=last]
        response = self.get({'sort':'name','limit':'1','cursor':first['meta']['next_cursor']})
        self.assertEqual((response.status_code,response.json['code']),(400,'cursor_expired'))
        # Orders that carry their key continue past a vanished row.
        for sort in ('statistics_id','started_at','ended_at','duration_seconds','result'):
            with self.subTest(sort=sort):
                self.rows = self.named_rows()
                first = self.page({'sort':sort,'limit':'1'})
                gone = first['data'][0]['statistics_id']
                expected,_ = executable_order([r for r in self.rows if str(r['statistics_id'])!=gone],ORDERS[sort],False)
                self.rows = [r for r in self.rows if str(r['statistics_id'])!=gone]
                page = self.page({'sort':sort,'limit':'1','cursor':first['meta']['next_cursor']})
                self.assertEqual(page['data'][0]['statistics_id'],str(expected[0]['statistics_id']))

    def test_anchor_reports_the_request_cannot_cause_are_server_errors(self):
        self.rows = self.named_rows()
        tokens = {sort:self.page({'sort':sort,'limit':'1'})['meta']['next_cursor'] for sort in ('name','started_at')}
        original = self.query.side_effect
        for sort,values,keep in (('name',{},False),('name',{'cursor':tokens['name']},True),
                                 ('started_at',{'cursor':tokens['started_at']},False)):
            def report(resource,parameters,*a,**kw):
                rows = original(resource,parameters,*a,**kw)
                if resource=='api-executables-page.sql':
                    rows = [{**r,'anchor_missing':1} for r in (rows if keep else
                            [{'execution_id':42,'statistics_id':None,'page_empty':1}])]
                return rows
            with self.subTest(sort=sort,values=values,keep=keep):
                self.query.side_effect = report
                with self.assertLogs(self.app.logger,level='ERROR'):
                    self.assertEqual(self.get({'sort':sort,'limit':'1',**values}).status_code,500)
        self.query.side_effect = original
