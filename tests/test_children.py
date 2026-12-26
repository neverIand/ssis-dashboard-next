"""Child invocation paging, conservative observations and SQL ownership contracts."""

from copy import deepcopy
import unittest

from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests.detail_sections import SortedSectionTests, NOW, compare_keys


ORDERS = {'observation_id': 0, 'started_at': 1, 'package_name': 2, 'ended_at': 3, 'duration_seconds': 4, 'state': 5}
# Each order's key as the SQL compares it (pairing gives an end only at or after its start); names approximate the
# catalog's case-insensitive collation, which also ignores trailing spaces. The native tests use the real collation.
KEYS = {0: lambda r: r['observation_id'], 1: lambda r: r['started_at'].utc_ticks,
        2: lambda r: None if r['package_name'] is None else r['package_name'].casefold().rstrip(' '),
        3: lambda r: r['ended_at'] and r['ended_at'].utc_ticks,
        4: lambda r: r['ended_at'] and r['ended_at'].utc_ticks - r['started_at'].utc_ticks,
        5: lambda r: int(r['ended_at'] is None)}


def observation(identifier=1, **changes):
    start = Timestamp(NOW.utc_ticks - 60*TICKS_PER_SECOND + identifier%5)
    return {'page_empty':0,'observation_id':identifier,'execution_id':42,
            'package_name':'Probe.dtsx','package_path':r'\Package','execution_path':r'\Probe\Task[1]',
            'source_name':'Task','started_at':start,'ended_at':Timestamp(start.utc_ticks+1),
            'source_type':30,'anchor_missing':0,**changes}


class ChildTests(SortedSectionTests, unittest.TestCase):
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
    orders, keys = ORDERS, KEYS
    name_sort, null_sorts = 'package_name', ('duration_seconds','ended_at')
    # A name cursor carries the last ID, never a NULL; a state and a start are never missing.
    malformed_keys = {'duration_seconds':[([v],[False]) for v in ('-1','9223372036854775808','01','1.5',12,'-0',None)],
                      'state':[([v],[False]) for v in ('Complete','0',0,'',None)]+[([None],[True])],
                      'ended_at':[([v],[False]) for v in ('nonsense',12)],
                      'package_name':[(['2'],[False]),([None],[True]),(['x'],[False])],
                      'started_at':[([None],[True])]}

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
        candidates,pair = self.sorted_rows(fenced,order,descending)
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
            candidates = [] if missing else [r for r in candidates if compare_keys(pair(r),boundary,descending)>0]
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

    def key_cases(self,start):
        rows = [observation(1,started_at=start,ended_at=Timestamp(start.utc_ticks+12345671),package_name='A'+'😀'*129),
                observation(2,started_at=start,ended_at=Timestamp(start.utc_ticks+12345672)),
                observation(3,started_at=start,ended_at=None,package_name=None),
                observation(4,started_at=start,ended_at=None,package_name=None)]
        return rows,{'duration_seconds':(['12345671'],[False],(None,12345671,0)),
                     'state':(['complete'],[False],(None,0,0)),
                     'ended_at':([Timestamp(start.utc_ticks+12345671).isoformat()],[False],None),
                     'package_name':(['1'],[False],(None,None,0)),'observation_id':(['1'],[False],(None,None,0))}

    def test_the_state_order_has_no_null_segment(self):
        self.rows,_ = self.key_cases(Timestamp(NOW.utc_ticks-60*TICKS_PER_SECOND+3))
        ids,payloads = self.walk({'sort':'state','limit':'1'})
        self.assertEqual((ids,payloads[-1]['sort_key']),(['1','2','3','4'],['incomplete']))
        self.assertEqual(self.sql_orders[-1][3:],(None,1,0))
