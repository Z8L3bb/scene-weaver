"""Visual review gates and fail-closed behaviour, without external requests."""
import copy
import json
import unittest
from unittest.mock import patch
from api.tour_opening import request_opening
from api.tour_visit import request_visit, validate_visit
from api.tour_review import review_visual, reviewed_visit
from scripts.test_scene_openings import PROFILE

ENV={'api_key':'test','model':'test','base_url':'https://test.invalid'}
STEP={'mode':'look','focus':{'label':'窗户','u':.5,'v':.4},'body':{'forward_ratio':.03,'right_ratio':0},'gaze':{'yaw_deg':0,'pitch_deg':0},'zoom_ratio':1,'duration_ms':3500}
REVIEW={'movement_allowed':False,'targets':[{'target_id':0,'label':'窗户','approved':True,'evidence':'图中可辨窗户'}],'reason':'没有可通行证据'}

class Response:
    def __init__(self,value):self.value=value
    def __enter__(self):return self
    def __exit__(self,*args):pass
    def read(self):return json.dumps({'id':'test-response','choices':[{'message':{'content':json.dumps(self.value)}}]}).encode()

class TourReviewTests(unittest.TestCase):
    def test_lake_opening_is_reviewed_and_cannot_advance(self):
        candidate=copy.deepcopy(PROFILE)
        candidate['reason']='沿湖面靠近小舟'
        review={**REVIEW,'targets':[REVIEW['targets'][0],{**REVIEW['targets'][0],'target_id':1,'label':'近景'}]}
        with patch('api.tour_opening.ai_env',return_value=ENV),patch('urllib.request.urlopen',side_effect=[Response(candidate),Response(review)]) as provider:
            result=request_opening({'frame':'source'})
        self.assertEqual(result['profile']['arrival']['forward_ratio'],0)
        self.assertEqual(result['profile']['arrival']['right_ratio'],0)
        self.assertEqual(provider.call_count,2)
        for call in provider.call_args_list:
            body=json.loads(call.args[0].data)
            self.assertIs(body['enable_thinking'],False)
            self.assertNotIn('chat_template_kwargs',body)
        self.assertNotEqual(json.loads(provider.call_args_list[0].args[0].data)['messages'][0],json.loads(provider.call_args_list[1].args[0].data)['messages'][0])

    def test_opening_unknown_targets_and_missing_review_fail_closed(self):
        for reply in [Response({**REVIEW,'targets':[{'target_id':0,'label':'窗户','approved':False,'evidence':'不能确认'},{'target_id':1,'label':'近景','approved':False,'evidence':'不能确认'}]}),TimeoutError()]:
            replies=[Response(PROFILE),reply]+([reply] if isinstance(reply,Exception) else [])
            with self.subTest(reply=reply),patch('api.tour_opening.ai_env',return_value=ENV),patch('urllib.request.urlopen',side_effect=replies):
                from api.tour_agent import TourError
                with self.assertRaises(TourError):request_opening({'frame':'source'})

    def visit(self,review,steps=None):
        responses=[Response({'reason':'观察窗户','steps':steps or [STEP]}),review]
        if isinstance(review,Exception):responses.append(review)
        with patch('api.tour_visit.ai_env',return_value=ENV),patch('urllib.request.urlopen',side_effect=responses):
            return request_visit('live',{'remaining_ms':20000,'completed_observations':[{'label':'书桌','u':.4,'v':.6}]},{'frame':'source','metadata':{'input_sha256':'source-hash'}})

    def test_transient_review_timeout_recovers_within_remaining_budget(self):
        elapsed=[0]
        def respond(request,timeout):
            if elapsed[0]==0:
                elapsed[0]+=timeout
                raise TimeoutError('private provider response')
            return Response(REVIEW)
        with patch('api.tour_review.time.monotonic',side_effect=lambda:elapsed[0]),patch('urllib.request.urlopen',side_effect=respond) as provider:
            result=review_visual(ENV,'visit',{'reason':'看窗户','steps':[STEP]},'source','live',timeout=18)
        self.assertTrue(result['targets'][0]['approved'])
        self.assertEqual([call.kwargs['timeout'] for call in provider.call_args_list],[12,6])
        self.assertIsNot(provider.call_args_list[0].args[0],provider.call_args_list[1].args[0])

    def test_review_stops_retrying_when_time_is_spent(self):
        elapsed=[0]
        def timeout_response(request,timeout):
            elapsed[0]+=timeout
            raise TimeoutError()
        with patch('api.tour_review.time.monotonic',side_effect=lambda:elapsed[0]),patch('urllib.request.urlopen',side_effect=timeout_response) as provider:
            with self.assertRaises(TimeoutError):
                review_visual(ENV,'visit',{'reason':'看窗户','steps':[STEP]},'source','live',timeout=10)
        self.assertEqual(provider.call_count,1)
        self.assertEqual(elapsed[0],10)

    def test_review_does_not_retry_rejected_credentials_or_invalid_verdicts(self):
        import io
        import urllib.error
        rejected=urllib.error.HTTPError('https://test.invalid',403,'private',{},io.BytesIO())
        with patch('urllib.request.urlopen',side_effect=rejected) as provider:
            with self.assertRaises(urllib.error.HTTPError):
                review_visual(ENV,'visit',{'reason':'看窗户','steps':[STEP]},'source','live',timeout=20)
        self.assertEqual(provider.call_count,1)
        with patch('urllib.request.urlopen',return_value=Response({**REVIEW,'targets':[]})) as provider:
            with self.assertRaises(ValueError):
                review_visual(ENV,'visit',{'reason':'看窗户','steps':[STEP]},'source','live',timeout=20)
        self.assertEqual(provider.call_count,1)

    def test_unverified_movement_holds_current_pose(self):
        result=self.visit(Response(REVIEW))
        self.assertTrue(result['steps'][0]['hold_body'])
        self.assertEqual(result['steps'][0]['body']['forward_ratio'],0)

    def test_bad_or_repeated_targets_are_removed_and_all_rejected_stops(self):
        review={**REVIEW,'targets':[{**REVIEW['targets'][0],'approved':False,'evidence':'已观察或图像不支持'},{**REVIEW['targets'][0],'target_id':1,'label':'床'}]}
        result=self.visit(Response(review),[STEP,{**STEP,'focus':{'label':'床','u':.8,'v':.5}}])
        self.assertEqual([s['focus']['label'] for s in result['steps']],['床'])
        result=self.visit(Response({**REVIEW,'targets':review['targets'][:1]}))
        self.assertEqual(result['directive'],'stop')

    def test_review_unavailable_or_malformed_never_executes_candidate(self):
        for response in [TimeoutError(),Response({**REVIEW,'targets':[]}),Response({**REVIEW,'movement_allowed':'false'}),Response({**REVIEW,'targets':[{**REVIEW['targets'][0],'label':'另一目标'}]})]:
            with self.subTest(response=response):self.assertEqual(self.visit(response)['directive'],'stop')

    def test_local_completed_target_guard_survives_an_incorrect_model_approval(self):
        result=reviewed_visit({'reason':'再看窗户细节','steps':[STEP]},REVIEW,live=True,
                              completed=[{'label':'另一名称','u':.51,'v':.4}])
        self.assertEqual(result['directive'],'stop')

    def test_protocol_stop_and_fixed_lens_walk(self):
        self.assertEqual(validate_visit({'directive':'stop','reason':'没有可辨目标'})['directive'],'stop')
        with self.assertRaises(ValueError):validate_visit({'reason':'边走边缩放','steps':[{**STEP,'mode':'walk','zoom_ratio':1.1}]})

    def test_review_sees_images_candidate_and_completed_targets_in_separate_context(self):
        with patch('urllib.request.urlopen',return_value=Response(REVIEW)) as provider:
            review_visual(ENV,'visit',{'reason':'看窗户','steps':[STEP]},'source','live',{'completed_observations':[{'label':'床','u':.8,'v':.5}]})
        content=json.loads(provider.call_args.args[0].data)['messages'][1]['content']
        self.assertEqual([x['image_url']['url'] for x in content if x['type']=='image_url'],['source','live'])
        self.assertEqual(json.loads(content[0]['text'])['completed_observations'][0]['label'],'床')

if __name__=='__main__':unittest.main()
