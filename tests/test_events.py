"""Event capability, category/search paging, bounded text and SQL ownership contracts."""

from copy import deepcopy
import json
import unittest

from dashboard.timestamps import Timestamp, TICKS_PER_SECOND, parse_timestamp
from tests.detail_sections import DetailSectionTests, NOW


def event(identifier=1, **changes):
    stamp = Timestamp(NOW.utc_ticks - 60*TICKS_PER_SECOND + identifier%5)
    return {'page_empty':0,'event_id':identifier,'execution_id':42,'message_time':stamp,
            'event_name':'OnWarning','message_type':110,'source_type':30,'message':'duplicate ordinary',
            'package_name':'Probe.dtsx','package_path':r'\Package','execution_path':r'\Probe\Task[1]',
            'source_name':'Task','subcomponent_name':None,**changes}


class EventTests(DetailSectionTests, unittest.TestCase):
    route, schema = 'events', 'EventsResponse'
    id_field, time_field, flag = 'event_id', 'message_time', 'has_unidentified_events'
    config = {'API_EVENTS_ENABLED':True}
    default_parameters = (42,51,251,None,None,1,0,0,None,None)
    cursor_changes = ({'kind':'warnings'},{'q':'secret'})
    other_resources = ('v1/executions','v1/children','v1/executables')
    invalid_extra = {'kind':'invalid'}
    malformed = ({'event_id':True},{'execution_id':43},{'source_type':True},{'source_type':32768},
                        {'message_type':None},{'message_type':-32769},{'message_type':True},{'message_time':None},
                        {'source_name':'x'*4001},{'source_name':'😀'*2001},{'package_name':''},{'event_name':'x'*1025},
                        {'package_path':'x'*16385},{'execution_path':'x'*16385},{'source_name':'\ud800'},
                        {'message':'x'*32771},{'message':123},{'page_empty':2},{'has_unidentified_events':None})
    row = staticmethod(event)

    def initial_rows(self):
        return [event(i) for i in range(1,252)]

    def query_fixture(self,resource,parameters,**settings):
        identifier = parameters[0]
        kind,pattern,path = parameters[1:4] if resource.endswith('fence.sql') else parameters[-3:]
        text = pattern
        source=[]
        for r in self.rows:
            if r['execution_id']!=identifier:
                continue
            name,message = r['event_name'],r['message']
            match = (kind==0 or kind==1 and name=='OnError' and r['message_type']==120 or kind==2 and name=='OnWarning'
                     or kind==3 and name=='OnWarning' and message is not None and 'duplicate' in message.lower()
                     or kind==4 and name=='OnInformation' and message is not None and 'memory allocation' in message.lower())
            place = r['execution_path']
            match = match and (path is None or place is not None
                               and (place==path or place.startswith((path+'\\',path+'['))))
            if match and (text is None or message is not None and text.lower() in message.lower()):
                source.append(r)
        if resource=='api-events-fence.sql':
            return {'upper_id':max((r['event_id'] for r in source),default=None),'has_unidentified_events':self.unidentified}
        _,take,upper,last,last_time,by_time,descending,_,_,_ = parameters
        candidates,compare = self.ordered([r for r in source if r['event_id']<=upper],by_time,descending)
        if last is not None:
            boundary = {'event_id':last,'message_time':parse_timestamp(last_time) if last_time else None}
            candidates = [r for r in candidates if compare(r,boundary)>0]
        result=[]
        for r in deepcopy(candidates[:take]):
            r['has_unidentified_events']=self.unidentified
            if r['message'] is not None:r['message']=r['message'][:32770]
            result.append(r)
        return result or [{'execution_id':identifier,'event_id':None,'page_empty':1,'has_unidentified_events':self.unidentified}]

    def test_nullable_metadata_and_bounded_unicode_messages(self):
        for message,expected,truncated in ((None,None,False),('', '',False),('😀'*16384,'😀'*16384,False),
                                          ('😀'*20000,'😀'*16384,True),('a'+'😀'*20000,'a'+'😀'*16383,True)):
            self.rows=[event(message=message,event_name=None,source_type=None,package_name=None,package_path=None,
                             execution_path=None,source_name=None,subcomponent_name=None)]
            row=self.page()['data'][0]
            self.assertEqual((row['message'],row['truncated']),(expected,truncated))
            self.assertTrue(all(row[k] is None for k in ('event_name','source_type','package_name','package_path',
                             'execution_path','source_name','subcomponent_name')))

    def test_wide_unicode_paths_names_and_bigint_ids_remain_exact(self):
        identifier=9223372036854775807
        self.rows=[event(identifier,execution_id=9007199254740993,package_name='😀'*130,package_path='😀'*16384,
                         execution_path='x'*16384,source_name='😀'*2000,subcomponent_name='😀'*2000,message_type=-32768,source_type=32767)]
        row=self.page(identifier='9007199254740993')['data'][0]
        self.assertEqual(row['event_id'],str(identifier))
        self.assertEqual(row['package_path'],'😀'*16384)
        self.assertEqual(row['execution_id'],'9007199254740993')
        self.assertEqual((row['message_type'],row['source_type']),(-32768,32767))

    def test_unidentified_events_are_explicit_and_never_labelled_not_recorded(self):
        self.unidentified = True
        for rows in ([],[event()]):
            for level in (None,{'code':0,'name':'none'},{'code':1,'name':'basic'}):
                self.rows = rows
                self.visible.return_value = {'logging_level':level}
                page = self.page()
                self.assertTrue(page['meta']['has_unidentified_events'])
                self.assertEqual(page['meta']['availability'],'unknown')
                self.assertEqual(len(page['data']),len(rows))

    def test_authorized_message_is_json_text_and_never_enters_logs_or_cursor(self):
        text='<script>private-message-canary</script>'
        self.rows=[event(1,message=text,execution_value='private-value-canary'),event(2,message=text)]
        with self.assertLogs(self.app.logger,level='INFO') as logged:
            page=self.page({'limit':'1','q':'private-message-canary'})
        self.assertEqual(page['data'][0]['message'],text)
        self.assertNotIn('private-', '\n'.join(logged.output))
        self.assertNotIn('private-',json.dumps(self.payload(page)))
        self.assertNotIn('private-value-canary',str(page))

    def test_denied_capability_precedes_visibility_and_allows_no_sql(self):
        self.app.config['API_EVENTS_ENABLED']=False
        for identifier in ('42','43','01'):
            for method in ('GET','HEAD','OPTIONS'):
                response=self.client.open('/api/v1/executions/'+identifier+'/events',method=method)
                self.assertEqual(response.status_code,403)
                self.assertEqual(response.headers['Cache-Control'],'no-store')
        self.visible.assert_not_called()
        self.query.assert_not_called()

    def test_categories_search_full_text_and_literal_character_binding(self):
        self.rows=[event(1,event_name='OnError',message_type=120,message='error'),event(2,message='warning'),
                   event(3,message='DUPLICATE warning'),event(4,event_name='OnInformation',message='memory allocation'),
                   event(5,event_name=None,message=None)]
        for kind,expected in (('all',['1','2','3','4','5']),('errors',['1']),('warnings',['2','3']),
                              ('duplicate-warnings',['3']),('memory-warnings',['4'])):
            rows=self.page({'kind':kind,'sort':'event_id'})['data']
            self.assertEqual([r['event_id'] for r in rows],expected)
        self.rows=[event(1,message='x'*20000+' needle%_[~+*東京'),event(2,message='other')]
        page=self.page({'q':'needle%_[~+*東京'})
        self.assertEqual([r['event_id'] for r in page['data']],['1'])
        self.assertTrue(page['data'][0]['truncated'])
        self.assertEqual(page['data'][0]['message'],'x'*16384)
        self.assertEqual(self.query.call_args.args[1][-2:],('needle%_[~+*東京',None))

    def test_a_path_narrows_the_page_and_reaches_sql_as_it_was_sent(self):
        step = '\\Main\\Load 東京 '
        self.rows=[event(i,execution_path=path,event_name='OnError',message_type=120) for i,path in
                   enumerate((step,step+'[2]\\Copy','\\Main',None),start=1)]
        self.rows.append(event(5,execution_path=step,event_name='OnError',message_type=110))
        page = self.page({'path':step,'kind':'errors','sort':'event_id','limit':'1'})
        self.assertEqual([r['event_id'] for r in page['data']],['1'])
        for name,position in (('fence',(1,3)),('page',(7,9))):
            call = next(c.args for c in reversed(self.query.call_args_list) if c.args[0]==f'api-events-{name}.sql')
            self.assertEqual((call[1][position[0]],call[1][position[1]]),(1,step))
        follow = {'kind':'errors','sort':'event_id','limit':'1','cursor':page['meta']['next_cursor']}
        self.assertEqual([r['event_id'] for r in self.page({**follow,'path':step})['data']],['2'])
        for other in ({},{'path':'\\Main'},{'path':step+'[2]'}):
            self.invalid_cursor({**follow,**other})

    def test_a_path_goes_with_every_kind_and_as_long_as_sql_holds_it(self):
        self.rows=[event(1,execution_path='x'*4000,event_name='OnError',message_type=120),
                   event(2,execution_path='x'*4000,event_name='OnWarning',message='duplicate')]
        for kind,ids in (({},['1','2']),({'kind':'errors'},['1']),({'kind':'warnings'},['2']),
                         ({'kind':'duplicate-warnings'},['2']),({'kind':'memory-warnings'},[])):
            page = self.page({'path':'x'*4000,'sort':'event_id',**kind})
            self.assertEqual([r['event_id'] for r in page['data']],ids)
            self.assertEqual(self.page({'path':'\\Other',**kind})['data'],[])
        self.assertEqual(len(self.page({'path':'x'*4000,'kind':'errors'})['data']),1)
        self.visible.reset_mock(); self.query.reset_mock()
        for path in ('x'*4001,'😀'*2001,''):
            self.assertEqual(self.get({'path':path}).status_code,400)
        self.visible.assert_not_called()
        self.query.assert_not_called()

    def test_search_size_unicode_and_cursor_mismatch_fail_without_sql(self):
        for text in ('x'*513,'😀'*513):
            self.assertEqual(self.get({'q':text}).status_code,400)
        self.visible.assert_not_called()
        self.rows=[event(1,message='😀'*512)]
        self.assertEqual(len(self.page({'q':'😀'*512})['data']),1)
        self.rows=[event(1),event(2)]
        first=self.page({'limit':'1','kind':'warnings','q':'duplicate'})
        for change in ({'kind':'all'},{'q':'Duplicate'},{'q':'other'}):
            self.invalid_cursor({'limit':'1','kind':'warnings','q':'duplicate','cursor':first['meta']['next_cursor'],**change})
