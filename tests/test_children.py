"""Child invocation paging, conservative observations and SQL ownership contracts."""

from copy import deepcopy
from functools import cmp_to_key
import unittest

from dashboard import cursors
from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests.detail_sections import DetailSectionTests, NOW


ORDERS = {'observation_id': 0, 'started_at': 1, 'package_name': 2, 'ended_at': 3, 'duration_seconds': 4, 'state': 5}
# Each order's key as the SQL compares it (pairing gives an end only at or after its start); names approximate the
# catalog's case-insensitive collation, which also ignores trailing spaces. The native tests use the real collation.
KEYS = {0: lambda r: r['observation_id'], 1: lambda r: r['started_at'].utc_ticks,
        2: lambda r: None if r['package_name'] is None else r['package_name'].casefold().rstrip(' '),
        3: lambda r: r['ended_at'] and r['ended_at'].utc_ticks,
        4: lambda r: r['ended_at'] and r['ended_at'].utc_ticks - r['started_at'].utc_ticks,
        5: lambda r: int(r['ended_at'] is None)}


def compare(a, b, descending):
    """(key, id) pairs: a missing key last in either direction, then the key and the ID in the order's direction."""
    if (a[0] is None) != (b[0] is None):
        return 1 if a[0] is None else -1
    for x, y in ((a[0], b[0]), (a[1], b[1])):
        if x is not None and x != y:
            return (1 if x > y else -1) * (-1 if descending else 1)
    return 0


def child_order(rows, order, descending):
    pair = lambda r: (KEYS[order](r) if order else None, r['observation_id'])
    return sorted(rows, key=cmp_to_key(lambda a, b: compare(pair(a), pair(b), descending))), pair


def observation(identifier=1, **changes):
    start = Timestamp(NOW.utc_ticks - 60*TICKS_PER_SECOND + identifier%5)
    return {'page_empty':0,'observation_id':identifier,'execution_id':42,
            'package_name':'Probe.dtsx','package_path':r'\Package','execution_path':r'\Probe\Task[1]',
            'source_name':'Task','started_at':start,'ended_at':Timestamp(start.utc_ticks+1),
            'source_type':30,'anchor_missing':0,**changes}


class ChildTests(DetailSectionTests, unittest.TestCase):
    route, schema = 'children', 'ChildrenResponse'
    id_field, time_field, flag = 'observation_id', 'started_at', 'has_unidentified_starts'
    default_parameters = (42,51,251,None,None,None,None,1,0)
    other_resources = ('v1/executions','v1/folders','v1/executables')
    invalid_extra = {'q':'private-canary'}
    malformed = ({'observation_id':True},{'execution_id':43},{'source_type':True},{'source_type':32768},
                        {'source_name':'x'*4001},{'source_name':'😀'*2001},{'package_name':''},
                        {'package_path':None},{'package_path':r'\Package\Task'},{'execution_path':None},
                        {'execution_path':'x'*16385},{'execution_path':r'\Root'},{'source_name':'\ud800'},
                        {'started_at':None},{'ended_at':Timestamp(NOW.utc_ticks-100*TICKS_PER_SECOND)},
                        {'page_empty':2},{'has_unidentified_starts':None})
    row = staticmethod(observation)

    def setUp(self):
        self.sql_orders = []
        super().setUp()

    def initial_rows(self):
        return [observation(i,ended_at=None if i%7==0 else observation(i)['ended_at']) for i in range(1,252)]

    def query_fixture(self,resource,parameters,**settings):
        identifier = parameters[0]
        source = [r for r in self.rows if r['execution_id']==identifier]
        if resource=='api-children-fence.sql':
            return {'upper_id':max((r['observation_id'] for r in source),default=None),'has_unidentified_starts':self.unidentified}
        _,take,upper,last,last_time,last_number,last_null,order,descending = parameters
        self.sql_orders.append((order,descending,last,last_time,last_number,last_null))
        fenced = [r for r in source if r['observation_id']<=upper]
        candidates,pair = child_order(fenced,order,descending)
        missing = 0
        if last is not None:
            if order==2:
                anchor = [r for r in fenced if r['observation_id']==last]
                missing = int(not anchor)
                boundary = pair(anchor[0]) if anchor else None
            else:
                key = (None if order==0 or last_null else parse_timestamp(last_time).utc_ticks if order in (1,3)
                       else last_number)
                boundary = (key,last)
            candidates = [] if missing else [r for r in candidates if compare(pair(r),boundary,descending)>0]
        marks = {'has_unidentified_starts':self.unidentified,'anchor_missing':missing}
        return ([{**r,**marks} for r in deepcopy(candidates[:take])]
                or [{'execution_id':identifier,'observation_id':None,'page_empty':1,**marks}])

    def test_incomplete_states_nullable_source_and_exact_duration(self):
        self.rows = [observation(),observation(2,package_name=None,source_name=None,source_type=None,ended_at=None)]
        rows = self.page()['data']
        by_id = {r['observation_id']:r for r in rows}
        self.assertEqual((by_id['1']['state'],by_id['1']['duration_seconds']),('complete',0.0000001))
        self.assertEqual(by_id['2']['state'],'incomplete')
        self.assertTrue(all(by_id['2'][k] is None for k in ('package_name','source_name','source_type','ended_at','duration_seconds')))
        self.assertTrue(all(r['execution_id']=='42' for r in rows))

    def test_wide_unicode_paths_names_and_bigint_ids_remain_exact(self):
        identifier = 9223372036854775807
        path = '\\P\\'+'😀'*16380
        self.rows = [observation(identifier,execution_id=9007199254740993,package_name='😀'*130,
                                 execution_path=path,source_name='😀'*2000,source_type=-32768)]
        row = self.page(identifier='9007199254740993')['data'][0]
        self.assertEqual(row['observation_id'],str(identifier))
        self.assertEqual(row['execution_path'],path)
        self.assertEqual(row['execution_id'],'9007199254740993')
        self.assertEqual(row['source_type'],-32768)

    def test_unidentified_starts_are_explicit_and_never_labelled_not_recorded(self):
        self.unidentified = True
        for rows in ([],[observation()]):
            for level in (None,{'code':0,'name':'none'},{'code':1,'name':'basic'}):
                self.rows = rows
                self.visible.return_value = {'logging_level':level}
                page = self.page()
                self.assertTrue(page['meta']['has_unidentified_starts'])
                self.assertEqual(page['meta']['availability'],'unknown')
                self.assertEqual(len(page['data']),len(rows))

    def test_extra_private_fields_are_never_returned_or_logged(self):
        self.rows = [observation(execution_value='private-value-canary',message='private-message-canary',
                                 message_source_id='private-source-canary')]
        with self.assertLogs(self.app.logger,level='INFO') as logged:
            page = self.page()
        self.assertNotIn('private-',str(page)+'\n'.join(logged.output))

    # S4: every column's order in both directions, cursor keys and the name order's anchor.

    def named_rows(self):
        names = ['Child.dtsx','child.DTSX','Child.dtsx ','Load.dtsx','Ä.dtsx','a.dtsx','Extract.dtsx','load.dtsx ']
        start = NOW.utc_ticks-3600*TICKS_PER_SECOND
        rows = []
        for i in range(1,31):
            started = Timestamp(start+(i*7919)%50*TICKS_PER_SECOND)
            ended = None if i%7==0 or i%4==0 else Timestamp(started.utc_ticks+(i*104729)%17*TICKS_PER_SECOND+i%3)
            rows.append(observation(i,package_name=None if i%9==0 and ended is None else names[i%len(names)],
                                    started_at=started,ended_at=ended))
        return rows

    def walk(self,values):
        page = self.page(values)
        rows,cursors_seen = list(page['data']),[]
        while page['meta']['has_more']:
            # A cursor that does not advance fails here instead of looping.
            self.assertLessEqual(len(cursors_seen),len(self.rows),'Non-progressing child cursor chain.')
            cursors_seen.append(self.payload(page))
            page = self.page({**values,'cursor':page['meta']['next_cursor']})
            rows += page['data']
        return [r['observation_id'] for r in rows],cursors_seen

    def test_every_order_both_directions_and_limits_walk_like_one_sort(self):
        for rows in (self.initial_rows(),self.named_rows()):
            self.rows = rows
            for sort,order in ORDERS.items():
                for direction in ('asc','desc'):
                    expected,_ = child_order(rows,order,direction=='desc')
                    for limit in (('1','2','200') if len(rows)<100 else ('7','200')):
                        with self.subTest(sort=sort,direction=direction,limit=limit,rows=len(rows)):
                            ids,_ = self.walk({'sort':sort,'direction':direction,'limit':limit})
                            self.assertEqual(ids,[str(r['observation_id']) for r in expected])
                            page = self.page({'sort':sort,'direction':direction,'limit':limit})
                            self.assertEqual((page['meta']['sort'],page['meta']['direction']),(sort,direction))

    def test_cursor_keys_are_exact_database_keys_bound_to_their_order(self):
        start = Timestamp(NOW.utc_ticks-60*TICKS_PER_SECOND+3)
        self.rows = [observation(1,started_at=start,ended_at=Timestamp(start.utc_ticks+12345671),package_name='A'+'😀'*129),
                     observation(2,started_at=start,ended_at=Timestamp(start.utc_ticks+12345672)),
                     observation(3,started_at=start,ended_at=None,package_name=None),
                     observation(4,started_at=start,ended_at=None,package_name=None)]
        expected = {'duration_seconds':(['12345671'],[False],(None,12345671,0)),
                    'state':(['complete'],[False],(None,0,0)),
                    'ended_at':([Timestamp(start.utc_ticks+12345671).isoformat()],[False],None),
                    'package_name':(['1'],[False],(None,None,0)),'observation_id':(['1'],[False],(None,None,0))}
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
                for change in ({'sort':'started_at'},{'direction':'desc'},
                               {'sort':'observation_id' if sort!='observation_id' else 'package_name'}):
                    self.invalid_cursor({'sort':sort,'limit':'1',**change,'cursor':first['meta']['next_cursor']})
        # A missing end or duration continues in the NULL segment with no key value; state has no NULL segment.
        for sort in ('duration_seconds','ended_at'):
            with self.subTest(null=sort):
                ids,payloads = self.walk({'sort':sort,'limit':'1'})
                self.assertEqual(ids,['1','2','3','4'])
                self.assertEqual((payloads[-1]['sort_key'],payloads[-1]['sort_nulls']),([None],[True]))
                self.assertEqual(self.sql_orders[-1][3:],(None,None,1))
        ids,payloads = self.walk({'sort':'state','limit':'1'})
        self.assertEqual((ids,payloads[-1]['sort_key']),(['1','2','3','4'],['incomplete']))
        self.assertEqual(self.sql_orders[-1][3:],(None,1,0))

    def test_authenticated_malformed_keys_of_the_new_orders_fail_before_sql(self):
        # (key, nulls) pairs; a name cursor carries the last ID, never a NULL; a state is never missing.
        bad = {'duration_seconds':[([v],[False]) for v in ('-1','9223372036854775808','01','1.5',12,'-0',None)],
               'state':[([v],[False]) for v in ('Complete','0',0,'',None)]+[([None],[True])],
               'ended_at':[([v],[False]) for v in ('nonsense',12)],
               'package_name':[(['2'],[False]),([None],[True]),(['x'],[False])]}
        self.rows = [observation(1),observation(2)]
        for sort,cases in bad.items():
            payload = self.payload(self.page({'sort':sort,'limit':'1'}))
            for key,nulls in cases:
                with self.subTest(sort=sort,key=key):
                    self.invalid_cursor({'sort':sort,'limit':'1',
                                         'cursor':cursors.seal({**payload,'sort_key':key,'sort_nulls':nulls})})
        payload = self.payload(self.page({'sort':'started_at','limit':'1'}))
        self.invalid_cursor({'sort':'started_at','limit':'1','cursor':cursors.seal({**payload,'sort_key':[None],'sort_nulls':[True]})})

    def test_cursors_issued_before_s4_continue(self):
        # Built as the pre-S4 code sealed them, not from a page of this version.
        rows = self.initial_rows()
        for sort,key,last in (('started_at',rows[0]['started_at'].isoformat(),'1'),('observation_id','1','1')):
            with self.subTest(sort=sort):
                token = cursors.seal({'v':2,'resource':'v1/children','as_of':NOW.isoformat(),'upper_id':'251',
                                      'last_id':last,'sort_key':[key],'sort_nulls':[False],
                                      'selection':cursors.digest({'execution_id':'42','limit':1,'sort':sort,'direction':'asc'}),
                                      'scope':cursors.scope_digest(self.app.config)})
                expected = [r['observation_id'] for r in child_order(rows,ORDERS[sort],False)[0]]
                page = self.page({'sort':sort,'limit':'1','cursor':token})
                self.assertEqual(page['data'][0]['observation_id'],str(expected[expected.index(1)+1]))

    def test_a_name_page_whose_last_row_vanished_reports_an_expired_cursor(self):
        self.rows = self.named_rows()
        first = self.page({'sort':'package_name','limit':'1'})
        last = int(first['data'][0]['observation_id'])
        self.rows = [r for r in self.rows if r['observation_id']!=last]
        response = self.get({'sort':'package_name','limit':'1','cursor':first['meta']['next_cursor']})
        self.assertEqual((response.status_code,response.json['code']),(400,'cursor_expired'))
        # Orders that carry their key continue past a vanished row.
        for sort in ('observation_id','started_at','ended_at','duration_seconds','state'):
            with self.subTest(sort=sort):
                self.rows = self.named_rows()
                first = self.page({'sort':sort,'limit':'1'})
                gone = first['data'][0]['observation_id']
                self.rows = [r for r in self.rows if str(r['observation_id'])!=gone]
                expected,_ = child_order(self.rows,ORDERS[sort],False)
                page = self.page({'sort':sort,'limit':'1','cursor':first['meta']['next_cursor']})
                self.assertEqual(page['data'][0]['observation_id'],str(expected[0]['observation_id']))

    def test_anchor_reports_the_request_cannot_cause_are_server_errors(self):
        self.rows = self.named_rows()
        tokens = {sort:self.page({'sort':sort,'limit':'1'})['meta']['next_cursor'] for sort in ('package_name','started_at')}
        original = self.query.side_effect
        for sort,values,keep in (('package_name',{},False),('package_name',{'cursor':tokens['package_name']},True),
                                 ('started_at',{'cursor':tokens['started_at']},False)):
            def report(resource,parameters,*a,**kw):
                rows = original(resource,parameters,*a,**kw)
                if resource=='api-children-page.sql':
                    rows = [{**r,'anchor_missing':1} for r in (rows if keep else
                            [{'execution_id':42,'observation_id':None,'page_empty':1,'has_unidentified_starts':False}])]
                return rows
            with self.subTest(sort=sort,values=values,keep=keep):
                self.query.side_effect = report
                with self.assertLogs(self.app.logger,level='ERROR'):
                    self.assertEqual(self.get({'sort':sort,'limit':'1',**values}).status_code,500)
        # Every row carries the same report; one that differs is a malformed page.
        def split(resource,parameters,*a,**kw):
            rows = original(resource,parameters,*a,**kw)
            if resource=='api-children-page.sql':
                rows = [{**r,'anchor_missing':int(n==len(rows)-1)} for n,r in enumerate(rows)]
            return rows
        self.query.side_effect = split
        with self.assertLogs(self.app.logger,level='ERROR'):
            self.assertEqual(self.get({'sort':'started_at','limit':'2'}).status_code,500)
        self.query.side_effect = original
