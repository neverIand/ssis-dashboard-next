"""Contracts shared by the execution-detail collections (children, events and executables).

Each collection's test case sets the attributes below, builds its rows and answers its fence and page SQL; the tests
here then check the paging, cursor, visibility, input and SQL-ownership rules that the three routes have in common.
"""

import base64
from copy import deepcopy
from functools import cmp_to_key
import json
from unittest.mock import Mock, patch
from urllib.parse import quote

import pyodbc
from werkzeug.exceptions import NotFound

from dashboard.db import execute_query as real_execute_query
from dashboard import create_app, cursors
from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests import test_api_contract as contract_tests
from tests.test_db import ConnectionFixture
from tests.test_executions import execution


NOW = parse_timestamp('2026-10-16T12:00:00.1234567Z')


def ordered(rows, time_field, id_field, by_time, descending):
    """The rows in the API's order: optionally by time (NULLs last in either direction), then by ID."""
    def compare(a,b):
        for x,y in zip(([a[time_field]] if by_time else [])+[a[id_field]],
                       ([b[time_field]] if by_time else [])+[b[id_field]]):
            if x is None or y is None:
                result = (x is None)-(y is None)
            else:
                result = ((x>y)-(x<y))*(-1 if descending else 1)
            if result:
                return result
        return 0
    return sorted(rows,key=cmp_to_key(compare)), compare


def compare_keys(a, b, descending):
    """(key, id) pairs: a missing key last in either direction, then the key and the ID in the order's direction."""
    if (a[0] is None) != (b[0] is None):
        return 1 if a[0] is None else -1
    for x, y in ((a[0], b[0]), (a[1], b[1])):
        if x is not None and x != y:
            return (1 if x > y else -1) * (-1 if descending else 1)
    return 0


class DetailSectionTests:
    """Mixed into a `unittest.TestCase` that defines:

    route, schema: the URL segment (also the `dashboard` module and SQL prefix) and the response schema name;
    id_field, time_field: the row ID and the time sort key;
    flag: the fence's unidentified-rows marker, or None;
    default_parameters: the page SQL's parameters for the default request;
    cursor_changes: request changes besides limit, sort and direction that a cursor must be bound to;
    other_resources: other collections' cursor resources this route must refuse;
    invalid_extra: one more query value this route must reject;
    malformed: row changes that must fail the response;
    row(identifier, **changes): a static row builder; initial_rows(), query_fixture(resource, parameters).
    """

    config = {}
    flag = None
    cursor_changes = ()

    @classmethod
    def setUpClass(cls):
        contract_tests.APIContractTests.setUpClass()
        cls.contract = contract_tests.APIContractTests()

    def setUp(self):
        self.connect = self.enterContext(patch('pyodbc.connect',side_effect=AssertionError('Unexpected SQL')))
        self.clock = self.enterContext(patch(f'dashboard.{self.route}.utc_now',return_value=NOW))
        self.visible = self.enterContext(patch(f'dashboard.{self.route}.visible_execution',return_value={
            'logging_level':{'code':1,'name':'basic'}}))
        self.query = self.enterContext(patch('dashboard.db.execute_query',side_effect=self.query_fixture))
        self.app = create_app({'TESTING':True,'LOG_LEVEL':'ERROR','EXECUTION_COUNT':1,**self.config,
                               'CONNECTION_STRING':{'main':'private-connection-canary'}})
        self.client = self.app.test_client()
        self.unidentified = False
        self.rows = self.initial_rows()
        self.rows.append(self.row(3000,execution_id=43))

    def ordered(self, rows, by_time, descending):
        return ordered(rows,self.time_field,self.id_field,by_time,descending)

    def marked(self, record, value=False):
        """The record with the fence's unidentified-rows marker, where the route has one."""
        return {**record,self.flag:value} if self.flag else record

    def get(self,values=None,identifier='42',**kwargs):
        return self.client.get('/api/v1/executions/'+quote(identifier,safe='')+'/'+self.route,
                               query_string=values or {},**kwargs)

    def page(self,values=None,identifier='42'):
        response = self.get(values,identifier)
        self.assertEqual(response.status_code,200,response.json)
        self.contract.validator(self.schema).validate(response.json)
        self.assertEqual(response.headers['Cache-Control'],'no-store')
        self.assertEqual(response.headers['X-Request-ID'],response.json['meta']['request_id'])
        self.assertIsNone(response.json['meta']['from'])
        self.assertIsNone(response.json['meta']['to'])
        return response.json

    def payload(self,page):
        return json.loads(base64.urlsafe_b64decode(page['meta']['next_cursor'].split('.')[0]+'=='))

    def invalid_cursor(self,values,identifier='42'):
        before = self.query.call_count,self.visible.call_count
        response = self.get(values,identifier)
        self.assertEqual(response.status_code,400,response.json)
        self.assertIn(response.json['code'],('invalid_cursor','cursor_expired'))
        self.assertEqual((self.query.call_count,self.visible.call_count),before)

    def test_default_page_is_bounded_and_independent_of_overview_and_capabilities(self):
        self.app.config.update(AS_OF_DATE='2000-01-01T00:00:00Z',HOUR_SPAN=1)
        page = self.page()
        self.assertEqual((len(page['data']),page['meta']['upper_id'],page['meta']['sort'],page['meta']['direction']),
                         (50,'251',self.time_field,'asc'))
        self.assertEqual(page['meta']['availability'],'available')
        self.assertEqual(page['meta']['as_of'],NOW.isoformat())
        self.assertEqual(self.query.call_args.args[1],self.default_parameters)
        self.assertEqual(self.query.call_count,2)
        self.visible.assert_called_once_with('42',self.app.config,as_of=NOW)
        self.assertEqual(self.app.config['API_EVENTS_ENABLED'],self.route=='events')
        self.assertFalse(self.app.config['API_VALUES_ENABLED'])
        self.connect.assert_not_called()

    def test_global_orders_both_directions_ties_and_200_limit(self):
        for sort in (self.time_field,self.id_field):
            for direction in ('asc','desc'):
                with self.subTest(sort=sort,direction=direction):
                    values = {'sort':sort,'direction':direction,'limit':'200'}
                    first = current = self.page(values)
                    rows = list(current['data'])
                    while current['meta']['has_more']:
                        current = self.page({**values,'cursor':current['meta']['next_cursor']})
                        self.assertEqual(current['meta']['as_of'],first['meta']['as_of'])
                        rows += current['data']
                    expected,_ = self.ordered(self.rows[:-1],sort==self.time_field,direction=='desc')
                    self.assertEqual([r[self.id_field] for r in rows],[str(r[self.id_field]) for r in expected])
                    self.assertEqual((len(first['data']),len(current['data'])),(200,51))
                    self.assertEqual(self.query.call_args.args[1][1],201)

    def test_empty_availability_requires_positive_logging_evidence(self):
        self.rows = []
        for logging,availability in ((None,'unknown'),({'code':0,'name':'none'},'not-recorded'),
                                     ({'code':1,'name':'basic'},'unknown'),({'code':32767,'name':'unknown'},'unknown')):
            self.visible.return_value = {'logging_level':logging}
            self.query.reset_mock()
            page = self.page()
            self.assertEqual((page['data'],page['meta']['upper_id'],page['meta']['has_more']),( [],None,False))
            self.assertEqual(page['meta']['availability'],availability)
            self.query.assert_called_once()
        self.rows = [self.row()]
        self.visible.return_value = {'logging_level':{'code':0,'name':'none'}}
        self.assertEqual(self.page()['meta']['availability'],'available')

    def test_visibility_and_revocation_short_circuit_without_leaking_existence(self):
        self.visible.side_effect = NotFound()
        first = self.get()
        self.assertEqual(first.status_code,404)
        self.query.assert_not_called()
        self.visible.side_effect = None
        self.query.side_effect = lambda *a,**kw:{}
        second = self.get()
        self.assertEqual(second.status_code,404)
        self.assertEqual({k:v for k,v in first.json.items() if k!='request_id'},
                         {k:v for k,v in second.json.items() if k!='request_id'})
        self.query.side_effect = lambda resource,*a,**kw:(self.marked({'upper_id':1}) if resource.endswith('fence.sql') else [])
        self.assertEqual(self.get().status_code,404)

    def test_continuation_fixes_fence_and_survives_last_row_retention(self):
        values = {'sort':self.id_field,'limit':'2'}
        first = self.page(values)
        self.rows = [r for r in self.rows if r[self.id_field]!=2]+[self.row(900)]
        self.query.reset_mock()
        second = self.page({**values,'cursor':first['meta']['next_cursor']})
        self.assertEqual([r[self.id_field] for r in second['data']],['3','4'])
        self.assertEqual(second['meta']['upper_id'],'251')
        self.query.assert_called_once()
        self.rows = []
        empty = self.page({**values,'cursor':second['meta']['next_cursor']})
        self.assertEqual(empty['data'],[])
        self.assertFalse(empty['meta']['has_more'])
        self.assertEqual(empty['meta']['availability'],'unknown')

    def test_cursor_binds_target_order_limit_policy_and_resource_without_sql(self):
        token = self.page({'limit':'1'})['meta']['next_cursor']
        for change in ({'limit':'2'},{'sort':self.id_field},{'direction':'desc'},*self.cursor_changes):
            self.invalid_cursor({'limit':'1','cursor':token,**change})
        self.invalid_cursor({'limit':'1','cursor':token},identifier='43')
        self.app.config['API_VALUES_ENABLED'] = True
        self.invalid_cursor({'limit':'1','cursor':token})
        self.app.config['API_VALUES_ENABLED'] = False
        payload = self.payload(self.page({'limit':'1'}))
        for resource in self.other_resources:
            self.invalid_cursor({'limit':'1','cursor':cursors.seal({**payload,'resource':resource})})

    def test_cursor_tampering_expiry_and_restart_fail_without_sql(self):
        token = self.page({'limit':'1'})['meta']['next_cursor']
        self.invalid_cursor({'limit':'1','cursor':token[:-1]+('A' if token[-1]!='A' else 'B')})
        with patch('dashboard.cursors._KEY',b'another-server-owned-secret'):
            self.invalid_cursor({'limit':'1','cursor':token})
        self.clock.return_value = Timestamp(NOW.utc_ticks+1800*TICKS_PER_SECOND)
        self.invalid_cursor({'limit':'1','cursor':token})

    def test_authenticated_malformed_keys_and_fences_fail_before_visibility(self):
        for sort in (self.time_field,self.id_field):
            page = self.page({'sort':sort,'limit':'1'})
            payload = self.payload(page)
            for changes in ({'upper_id':'0'},{'last_id':'9223372036854775807'},{'sort_key':[]},
                            {'sort_nulls':[0]},{'sort_nulls':[True]},{'sort_key':[True]},
                            {'sort_key':['nonsense']},{'sort_key':[None],'sort_nulls':[False]}):
                self.invalid_cursor({'sort':sort,'limit':'1','cursor':cursors.seal({**payload,**changes})})

    def test_invalid_ids_inputs_methods_and_bodies_do_no_catalog_work(self):
        for identifier in ('0','01','-1','+1','1.0','1e3',' 1','١','9223372036854775808',"1' OR 1=1"):
            self.assertEqual(self.get(identifier=identifier).status_code,400)
        for values in ({'limit':'201'},{'limit':'0'},{'limit':'-1'},{'limit':'1.5'},{'sort':'Name'},{'sort':''},
                       {'sort':'execution_id'},{'direction':'ASC'},{'from':'bad'},{'status':'2'},self.invalid_extra):
            self.assertEqual(self.get(values).status_code,400)
        self.assertEqual(self.get(data='private-canary').status_code,400)
        path = '/api/v1/executions/42/'+self.route
        self.assertEqual(self.client.post(path).status_code,405)
        self.assertEqual(self.client.open(path,method='OPTIONS').status_code,200)
        self.visible.assert_not_called()
        self.query.assert_not_called()
        response = self.client.head(path)
        self.assertEqual((response.status_code,response.data),(200,b''))

    def test_malformed_rows_markers_and_duplicates_are_safe_errors(self):
        self.query.side_effect = lambda resource,*a,**kw:(self.marked({'upper_id':1})
            if resource.endswith('fence.sql') else deepcopy(self.rows))
        for changes in self.malformed:
            with self.subTest(changes=list(changes)):
                self.rows = [self.row(**{**self.marked({}),**changes})]
                with self.assertLogs(self.app.logger,level='ERROR'):
                    self.assertEqual(self.get().status_code,500)
        self.rows = [self.row(**self.marked({})),self.row(**self.marked({}))]
        with self.assertLogs(self.app.logger,level='ERROR'):
            self.assertEqual(self.get().status_code,500)

    def test_native_boundary_binds_typed_ids_and_time_and_closes_three_connections(self):
        execute_query = real_execute_query
        from dashboard.inspection import visible_execution
        self.visible.side_effect = visible_execution
        self.query.side_effect = execute_query
        records = [execution(42,logging_rows=1),self.marked({'upper_id':1}),self.row(**self.marked({}))]
        connections,cursors_used = [],[]
        for record in records:
            cursor = Mock()
            cursor.description = [(key,) for key in record]
            cursor.fetchone.return_value = tuple(record.values())
            cursor.fetchall.return_value = [tuple(record.values())]
            connections.append(ConnectionFixture(cursor,[]))
            cursors_used.append(cursor)
        self.connect.side_effect = connections
        self.page()
        for connection,cursor in zip(connections,cursors_used):
            sql,parameters = cursor.execute.call_args.args
            self.assertEqual(sql.count('?'),len(parameters))
            self.assertEqual(parameters[0],42)
            self.assertNotIn('execution_value',sql)
            connection.add_output_converter.assert_called_once()
            cursor.close.assert_called_once()
            connection.close.assert_called_once()

    def test_database_errors_keep_safe_status_and_short_circuit(self):
        for resource,state,status in ((f'api-{self.route}-fence.sql','08001',503),
                                      (f'api-{self.route}-page.sql','HYT00',504)):
            def fail(name,*args,**kwargs):
                if name==resource:
                    raise pyodbc.OperationalError(state,'private-diagnostic-canary')
                return self.query_fixture(name,*args,**kwargs)
            self.query.side_effect = fail
            with self.assertLogs(self.app.logger,level='ERROR') as logged:
                response = self.get()
            self.assertEqual(response.status_code,status)
            self.assertNotIn('private-',response.get_data(as_text=True)+'\n'.join(logged.output))


class SortedSectionTests(DetailSectionTests):
    """For a collection whose page SQL takes the order as a number (children and executables). Its test case also defines:

    orders: each sort's number in the page SQL; keys: by that number, a row's key as the SQL compares it;
    name_sort: the order by name, whose cursor carries no name and looks its last row up by ID;
    null_sorts: the orders whose NULL segment at the end is walked row by row over the rows of `key_cases`;
    malformed_keys: by sort, the (sort_key, sort_nulls) pairs a sealed cursor must be refused for;
    named_rows(): rows with equal, differently spelled and missing names and with missing times;
    key_cases(start): four rows, and by sort the first page's sort_key and sort_nulls with the time, number and NULL
    marker its cursor binds; None in place of these where the bound time is checked as an instant instead, the first
    row's end.
    `query_fixture` appends each page's order, direction and cursor parameters to `sql_orders`.
    """

    def setUp(self):
        self.sql_orders = []
        super().setUp()

    def sorted_rows(self, rows, order, descending):
        """The rows as the page SQL orders them, and the (key, ID) pair it compares for a row."""
        pair = lambda r: (self.keys[order](r) if order else None, r[self.id_field])
        return sorted(rows, key=cmp_to_key(lambda a, b: compare_keys(pair(a), pair(b), descending))), pair

    def walk(self,values):
        page = self.page(values)
        rows,cursors_seen = list(page['data']),[]
        while page['meta']['has_more']:
            # A cursor that does not advance fails here instead of looping.
            self.assertLessEqual(len(cursors_seen),len(self.rows),f'Non-progressing {self.route} cursor chain.')
            cursors_seen.append(self.payload(page))
            page = self.page({**values,'cursor':page['meta']['next_cursor']})
            rows += page['data']
        return [r[self.id_field] for r in rows],cursors_seen

    def test_every_order_both_directions_and_limits_walk_like_one_sort(self):
        for rows in (self.initial_rows(),self.named_rows()):
            self.rows = rows
            for sort,order in self.orders.items():
                for direction in ('asc','desc'):
                    expected,_ = self.sorted_rows(rows,order,direction=='desc')
                    for limit in (('1','2','200') if len(rows)<100 else ('7','200')):
                        with self.subTest(sort=sort,direction=direction,limit=limit,rows=len(rows)):
                            ids,_ = self.walk({'sort':sort,'direction':direction,'limit':limit})
                            self.assertEqual(ids,[str(r[self.id_field]) for r in expected])
                            page = self.page({'sort':sort,'direction':direction,'limit':limit})
                            self.assertEqual((page['meta']['sort'],page['meta']['direction']),(sort,direction))

    def test_cursor_keys_are_exact_database_keys_bound_to_their_order(self):
        start = Timestamp(NOW.utc_ticks-60*TICKS_PER_SECOND+3)
        self.rows,expected = self.key_cases(start)
        for sort,(key,nulls,binds) in expected.items():
            with self.subTest(sort=sort):
                first = self.page({'sort':sort,'limit':'1'})
                payload = self.payload(first)
                self.assertEqual((payload['sort_key'],payload['sort_nulls'],payload['last_id']),(key,nulls,'1'))
                self.assertLess(len(first['meta']['next_cursor']),1024)
                self.page({'sort':sort,'limit':'1','cursor':first['meta']['next_cursor']})
                order,descending,last,last_time,last_number,last_null = self.sql_orders[-1]
                self.assertEqual((order,descending,last),(self.orders[sort],0,1))
                if binds:
                    self.assertEqual((last_time,last_number,last_null),binds)
                else:
                    self.assertEqual((last_number,last_null),(None,0))
                    self.assertEqual(parse_timestamp(last_time).utc_ticks,start.utc_ticks+12345671)
                for change in ({'sort':'started_at'},{'direction':'desc'},
                               {'sort':self.id_field if sort!=self.id_field else self.name_sort}):
                    self.invalid_cursor({'sort':sort,'limit':'1',**change,'cursor':first['meta']['next_cursor']})
        # A missing key continues in the NULL segment with no key value.
        for sort in self.null_sorts:
            with self.subTest(null=sort):
                ids,payloads = self.walk({'sort':sort,'limit':'1'})
                self.assertEqual(ids,['1','2','3','4'])
                self.assertEqual((payloads[-1]['sort_key'],payloads[-1]['sort_nulls']),([None],[True]))
                self.assertEqual(self.sql_orders[-1][3:],(None,None,1))

    def test_authenticated_malformed_sort_keys_fail_before_sql(self):
        self.rows = self.initial_rows()[:2]
        for sort,cases in self.malformed_keys.items():
            payload = self.payload(self.page({'sort':sort,'limit':'1'}))
            for key,nulls in cases:
                with self.subTest(sort=sort,key=key):
                    self.invalid_cursor({'sort':sort,'limit':'1',
                                         'cursor':cursors.seal({**payload,'sort_key':key,'sort_nulls':nulls})})

    def test_cursors_issued_before_the_column_sorts_continue(self):
        # Built as the code before the column sorts sealed them, not from a page of this version.
        rows = self.initial_rows()
        for sort,key,last in (('started_at',rows[0]['started_at'].isoformat(),'1'),(self.id_field,'1','1')):
            with self.subTest(sort=sort):
                token = cursors.seal({'v':2,'resource':f'v1/{self.route}','as_of':NOW.isoformat(),'upper_id':'251',
                                      'last_id':last,'sort_key':[key],'sort_nulls':[False],
                                      'selection':cursors.digest({'execution_id':'42','limit':1,'sort':sort,'direction':'asc'}),
                                      'scope':cursors.scope_digest(self.app.config)})
                expected = [r[self.id_field] for r in self.sorted_rows(rows,self.orders[sort],False)[0]]
                page = self.page({'sort':sort,'limit':'1','cursor':token})
                self.assertEqual(page['data'][0][self.id_field],str(expected[expected.index(1)+1]))

    def test_a_name_page_whose_last_row_vanished_reports_an_expired_cursor(self):
        self.rows = self.named_rows()
        first = self.page({'sort':self.name_sort,'limit':'1'})
        last = int(first['data'][0][self.id_field])
        self.rows = [r for r in self.rows if r[self.id_field]!=last]
        response = self.get({'sort':self.name_sort,'limit':'1','cursor':first['meta']['next_cursor']})
        self.assertEqual((response.status_code,response.json['code']),(400,'cursor_expired'))
        # Orders that carry their key continue past a vanished row.
        for sort in self.orders:
            if sort==self.name_sort:
                continue
            with self.subTest(sort=sort):
                self.rows = self.named_rows()
                first = self.page({'sort':sort,'limit':'1'})
                gone = first['data'][0][self.id_field]
                self.rows = [r for r in self.rows if str(r[self.id_field])!=gone]
                expected,_ = self.sorted_rows(self.rows,self.orders[sort],False)
                page = self.page({'sort':sort,'limit':'1','cursor':first['meta']['next_cursor']})
                self.assertEqual(page['data'][0][self.id_field],str(expected[0][self.id_field]))

    def test_anchor_reports_the_request_cannot_cause_are_server_errors(self):
        self.rows = self.named_rows()
        page_sql = f'api-{self.route}-page.sql'
        tokens = {sort:self.page({'sort':sort,'limit':'1'})['meta']['next_cursor'] for sort in (self.name_sort,'started_at')}
        original = self.query.side_effect
        for sort,values,keep in ((self.name_sort,{},False),(self.name_sort,{'cursor':tokens[self.name_sort]},True),
                                 ('started_at',{'cursor':tokens['started_at']},False)):
            def report(resource,parameters,*a,**kw):
                rows = original(resource,parameters,*a,**kw)
                if resource==page_sql:
                    rows = [{**r,'anchor_missing':1} for r in (rows if keep else
                            [self.marked({'execution_id':42,self.id_field:None,'page_empty':1})])]
                return rows
            with self.subTest(sort=sort,values=values,keep=keep):
                self.query.side_effect = report
                with self.assertLogs(self.app.logger,level='ERROR'):
                    self.assertEqual(self.get({'sort':sort,'limit':'1',**values}).status_code,500)
        # Every row carries the same report; one that differs is a malformed page.
        def split(resource,parameters,*a,**kw):
            rows = original(resource,parameters,*a,**kw)
            if resource==page_sql:
                rows = [{**r,'anchor_missing':int(n==len(rows)-1)} for n,r in enumerate(rows)]
            return rows
        self.query.side_effect = split
        with self.assertLogs(self.app.logger,level='ERROR'):
            self.assertEqual(self.get({'sort':'started_at','limit':'2'}).status_code,500)
        self.query.side_effect = original
