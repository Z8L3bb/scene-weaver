"""Decision validation and isolated tour API checks; no provider calls."""
import base64
import io
import json
import math
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from PIL import Image
from api.tour_agent import TourError, decode_frame, validate_action, validate_state, validate_plan, validate_director, request_decision
from api.tour_entry import validate_profile, cache_identity, read_profile, write_profile
from api.tour_visit import validate_visit, request_visit, remember_visit, cached_visit

ACTION = {'action': 'move', 'observation': '窗户和两侧床铺可见。', 'reason': '轻微左转观察床铺。', 'delta_yaw_deg': 2, 'delta_pitch_deg': 0, 'right_ratio': 0, 'up_ratio': 0, 'forward_ratio': .01, 'duration_ms': 3000}
STATE = {'yaw': 0, 'pitch': 0, 'panX': 0, 'panY': 0, 'dolly': 0, 'zoom': 1}
PLAN = {'title': '走近可见层次', 'style': 'enter', 'focus': {'label': '窗边', 'u': .5, 'v': .4}, 'steps': [{**ACTION, 'primitive': 'approach'}, {**ACTION, 'primitive': 'look'}]}
DIRECTOR = {'directive': 'replace', 'observation': '窗边与近景家具可见。', 'reason': '通过前进展示层次。', 'plan': PLAN}
COVERAGE = {'background_fraction': .1, 'edge_background_fraction': .2, 'center_background_fraction': .01}
WALK = {'action': 'move', 'primitive': 'walk', 'observation': '近景和远景可见。', 'reason': '前进时看左侧。', 'body': {'heading_deg': 0, 'forward_ratio': .06, 'right_ratio': 0}, 'gaze': {'yaw_deg': 8, 'pitch_deg': 0}, 'duration_ms': 6000}

def frame():
    buffer = io.BytesIO()
    Image.new('RGB', (128, 96), (160, 100, 50)).save(buffer, 'JPEG')
    return 'data:image/jpeg;base64,' + base64.b64encode(buffer.getvalue()).decode()

class TourTests(unittest.TestCase):
    def test_human_observation_route_separates_body_gaze_and_optional_detail(self):
        step={'mode':'look','focus':{'label':'树冠','u':.6,'v':.2},'body':{'forward_ratio':0,'right_ratio':0},'gaze':{'yaw_deg':-4,'pitch_deg':6},'zoom_ratio':1,'duration_ms':3500}
        plan={'reason':'抬头后看近景','steps':[step,{**step,'mode':'walk','body':{'forward_ratio':.04,'right_ratio':.025},'gaze':{'yaw_deg':3,'pitch_deg':-4}}]}
        self.assertEqual(validate_visit(plan),plan)
        self.assertEqual(validate_visit({**plan,'steps':[step]})['steps'],[step])
        self.assertEqual(validate_visit({**plan,'steps':[{**step,'duration_ms':8000}]})['steps'][0]['duration_ms'],8000)
        for steps in ([],[step]*4):
            with self.assertRaises(ValueError):validate_visit({**plan,'steps':steps})
        for change in [{'body':{'forward_ratio':0,'right_ratio':.06}},{'gaze':{'yaw_deg':True,'pitch_deg':0}},{'gaze':{'yaw_deg':0,'pitch_deg':11}},{'zoom_ratio':1.2},{'duration_ms':11000}]:
            with self.assertRaises(ValueError):validate_visit({**plan,'steps':[{**step,**change},step]})

    def test_live_scene_fallback_is_explicit_and_invalidates_on_geometry_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp);(path/'scene.ply').write_bytes(b'original geometry')
            scene={'_path':path,'camera':{'disparity':[.1,.5]}}
            source={'metadata':{'asset_sha256':'original-image'}}
            decision={'mode':'detail','focus':{'label':'物体','u':.5,'v':.5},'forward_ratio':0,'zoom_ratio':1.2,'reason':'观察细节','provider_id':'real-test-id','model':'test','input_kind':'source-and-live-render'}
            remember_visit(path/'cache',scene,source,decision)
            restored=cached_visit(path/'cache',scene,source)
            self.assertTrue(restored['cached']);self.assertEqual(restored['input_kind'],'cached-render-decision')
            self.assertEqual(restored['provider_id'],'real-test-id')
            self.assertIsNone(cached_visit(path/'cache',scene,{'metadata':{'asset_sha256':'new-image'}}))
            (path/'scene.ply').write_bytes(b'new geometry')
            self.assertIsNone(cached_visit(path/'cache',scene,source))
    def test_live_visit_uses_distinct_source_and_render_inputs_and_validates_object_focus(self):
        decision={'mode':'detail','focus':{'label':'窗帘','u':.5,'v':.4},'forward_ratio':.04,'zoom_ratio':1.2,'reason':'观察窗边细节'}
        self.assertEqual(validate_visit(decision),decision)
        for change in [{'forward_ratio':.09},{'zoom_ratio':1.5},{'mode':'observe'},{'focus':{'label':'点','u':True,'v':.5}}]:
            with self.assertRaises(ValueError):validate_visit({**decision,**change})
        seen=[]
        class Response:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self):return json.dumps({'id':'actual-test-response','choices':[{'message':{'content':json.dumps(decision)}}]}).encode()
        def opener(request,timeout):
            body=json.loads(request.data);seen.append(body)
            if '独立视觉审核员' in body['messages'][0]['content']:
                response=Response()
                response.read=lambda:json.dumps({'id':'review-test','choices':[{'message':{'content':json.dumps({'movement_allowed':True,'targets':[{'target_id':0,'label':'窗帘','approved':True,'evidence':'窗帘清楚可见'}],'reason':'图像支持'})}}]}).encode()
                return response
            return Response()
        context={'phase':'inside','state':STATE,'input_sha256':'live-frame-hash'}
        source={'frame':frame(),'metadata':{'input_sha256':'source-hash'}}
        with patch('api.tour_visit.ai_env',return_value={'api_key':'test-only','model':'test','base_url':'https://test.invalid/v1'}),patch('api.tour_visit.urllib.request.urlopen',side_effect=opener):
            result=request_visit(frame(),context,source)
        content=seen[0]['messages'][1]['content']
        self.assertEqual(len([item for item in content if item['type']=='image_url']),2)
        self.assertNotIn('data:image/',content[0]['text'])
        self.assertEqual(result['input_sha256'],'live-frame-hash');self.assertEqual(result['source_sha256'],'source-hash')
        with patch('api.tour_visit.ai_env',return_value={'api_key':'test-only','model':'test','base_url':'https://test.invalid/v1'}),patch('api.tour_visit.urllib.request.urlopen',side_effect=opener):
            prepared=request_visit(None,{'phase':'source-preparation'},source)
        content=seen[-1]['messages'][1]['content']
        self.assertEqual(len([item for item in content if item['type']=='image_url']),1)
        self.assertIsNone(prepared['input_sha256']);self.assertEqual(prepared['input_kind'],'source-preparation')
        previous=decision
        decision={'directive':'continue','reason':'当前观察路线适合画面'}
        with patch('api.tour_visit.ai_env',return_value={'api_key':'test-only','model':'test','base_url':'https://test.invalid/v1'}),patch('api.tour_visit.urllib.request.urlopen',side_effect=opener):
            confirmed=request_visit(frame(),{**context,'previous_decision':previous,'current_step':1},source)
            self.assertEqual(confirmed['directive'],'continue')
            with self.assertRaises(TourError):request_visit(frame(),context,source)
        self.assertIn('current_step',seen[-2]['messages'][1]['content'][0]['text'])

    def test_provider_account_restriction_is_explicit_and_uses_local_fallback_status(self):
        from urllib.error import HTTPError
        source={'frame':frame(),'metadata':{'input_sha256':'source-hash'}}
        with patch('api.tour_visit.ai_env',return_value={'api_key':'test-only','model':'test','base_url':'https://test.invalid/v1'}),patch('api.tour_visit.urllib.request.urlopen',side_effect=HTTPError('https://test.invalid/v1/chat/completions',403,'Forbidden',{},None)):
            with self.assertRaises(TourError) as raised:
                request_visit(None,{'phase':'source-preparation'},source)
        self.assertEqual(raised.exception.status,503)
        self.assertIn('账号访问受限',raised.exception.message)
        self.assertIn('本地导览',raised.exception.message)

    def test_cached_opening_depends_on_source_geometry_and_validated_agent_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp);(path/'scene.ply').write_bytes(b'geometry-one')
            scene={'_path':path,'camera':{'disparity':[.1,.5]}}
            source={'metadata':{'asset_sha256':'original-image'}}
            key=cache_identity(scene,source)
            profile={'forward_ratio':.06,'yaw_deg':-4,'focus':{'label':'右侧','u':.7,'v':.5},'reason':'观察右侧层次'}
            write_profile(path/'cache',key,profile,model='test',provider_id='actual-test-request',source_sha256='jpeg-hash',origin='source-image-analysis')
            self.assertEqual(read_profile(path/'cache',key)['profile'],profile)
            self.assertNotEqual(cache_identity(scene,{'metadata':{'asset_sha256':'different-image'}}),key)
            (path/'scene.ply').write_bytes(b'different-geometry')
            self.assertIsNone(read_profile(path/'cache',cache_identity(scene,source)))
            for change in [{'forward_ratio':.11},{'yaw_deg':True},{'focus':{'label':'点','u':2,'v':.5}}]:
                with self.assertRaises(ValueError):validate_profile({**profile,**change})

    def test_outside_entry_requires_first_round_and_the_selected_rendered_candidate(self):
        plan = {**PLAN, 'style': 'walk', 'entry': 'far', 'steps': [WALK, WALK, WALK]}
        decision = {**DIRECTOR, 'plan': plan}
        context = {'allow_entry': True, 'experience': {'entry_candidates': [{'name': 'near'}, {'name': 'far'}]}}
        self.assertEqual(validate_director(decision, context)['plan']['entry'], 'far')
        for invalid in [{}, {**context, 'allow_entry': False}, {**context, 'current_plan': {'complete': True}}, {**context, 'experience': {'entry_candidates': [{'name': 'near'}]}}]:
            with self.assertRaises(ValueError): validate_director(decision, invalid)
        missing_entry = {key: value for key, value in plan.items() if key != 'entry'}
        with self.assertRaises(ValueError): validate_director({**decision, 'plan': missing_entry}, context)
        with self.assertRaises(ValueError): validate_plan({**plan, 'entry': 'door-outside'})
        with self.assertRaises(ValueError): validate_plan({**PLAN, 'entry': 'far'})
        self.assertEqual(validate_director({**decision, 'plan': {**plan, 'entry': 'source'}}, {})['plan']['entry'], 'source')
    def test_first_person_body_and_gaze_schema_and_progress_survive_validation(self):
        self.assertEqual(validate_action(WALK), WALK)
        plan = {**PLAN, 'style': 'walk', 'steps': [WALK, {**WALK, 'gaze': {'yaw_deg': -8, 'pitch_deg': 0}}, {**WALK, 'gaze': {'yaw_deg': 0, 'pitch_deg': 0}}]}
        self.assertEqual(validate_plan(plan), plan)
        for invalid in [{**WALK, 'body': {**WALK['body'], 'forward_ratio': .09}}, {**WALK, 'gaze': {**WALK['gaze'], 'yaw_deg': True}}, {**WALK, 'duration_ms': 12000}, {**WALK, 'primitive': 'pause'}]:
            with self.assertRaises(ValueError): validate_action(invalid)
        with self.assertRaises(ValueError): validate_plan({**plan, 'steps': [WALK, PLAN['steps'][0]]})
        result = validate_director({'directive': 'continue', 'observation': '身体在前进，视线看右侧。', 'reason': '继续当前路线。', 'plan': None}, {'current_plan': {'complete': False}, 'current_motion': {'action': WALK}})
        self.assertEqual(result['action']['body']['heading_deg'], 0)
        self.assertEqual(result['action']['gaze']['yaw_deg'], 8)
    def test_director_validates_focus_steps_and_requires_an_active_route_to_continue(self):
        result = validate_director(DIRECTOR, {})
        self.assertEqual(result['plan']['steps'][0]['primitive'], 'approach')
        self.assertEqual(result['action']['observation'], DIRECTOR['observation'])
        for invalid in [{**PLAN, 'focus': {**PLAN['focus'], 'u': True}}, {**PLAN, 'steps': []}, {**PLAN, 'steps': [{**ACTION, 'primitive': 'slide'}, PLAN['steps'][1]]}]:
            with self.assertRaises(ValueError): validate_plan(invalid)
        continuation = {'directive': 'continue', 'observation': '层次仍然清楚。', 'reason': '保持路线。', 'plan': None}
        with self.assertRaises(ValueError): validate_director(continuation, {})
        context = {'current_plan': {'complete': False}, 'current_motion': {'action': ACTION}}
        self.assertEqual(validate_director(continuation, context)['directive'], 'continue')
        context['current_plan']['complete'] = True
        with self.assertRaises(ValueError): validate_director(continuation, context)

    def test_provider_receives_labeled_source_live_and_probe_images_and_no_private_json(self):
        seen = []
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return json.dumps({'choices': [{'message': {'content': json.dumps(DIRECTOR)}}]}).encode()
        def opener(request, timeout):
            seen.append(json.loads(request.data)); return Response()
        context = {'state': STATE, '_source_frame': frame(), '_probe_frames': [{'name': 'left', 'frame': frame()}, {'name': 'forward', 'frame': frame()}], '_entry_frames': [{'name': 'near', 'frame': frame()}, {'name': 'far', 'frame': frame()}]}
        with patch('api.tour_agent.ai_env', return_value={'model': 'test-only', 'base_url': 'https://test.invalid/v1', 'api_key': 'test-only'}), patch('api.tour_agent.urllib.request.urlopen', side_effect=opener):
            result = request_decision(frame(), context)
        content = seen[0]['messages'][1]['content']
        self.assertEqual(len([item for item in content if item['type'] == 'image_url']), 6)
        self.assertNotIn('_source_frame', content[0]['text'])
        self.assertNotIn('_entry_frames', content[0]['text'])
        self.assertTrue(any('进入候选：far' in item.get('text', '') for item in content))
        self.assertIn('源图', content[1]['text'])
        self.assertEqual(result['directive'], 'replace')

    def test_actions_reject_nonfinite_excessive_and_contradictory_motion(self):
        self.assertEqual(validate_action(ACTION), ACTION)
        for key, value in [('delta_yaw_deg', 5), ('duration_ms', 0), ('forward_ratio', math.inf), ('up_ratio', True), ('delta_pitch_deg', '1')]:
            with self.subTest(key=key), self.assertRaises(ValueError): validate_action({**ACTION, key: value})
        with self.assertRaises(ValueError): validate_action({**ACTION, 'action': 'hold'})
        with self.assertRaises(ValueError): validate_action({**ACTION, 'reason': ''})

    def test_camera_and_image_validation(self):
        self.assertEqual(validate_state(STATE, 2), STATE)
        for change in [{'zoom': 3}, {'panX': 3}, {'dolly': math.nan}, {'yaw': True}]:
            with self.assertRaises(ValueError): validate_state({**STATE, **change}, 2)
        raw, size = decode_frame(frame())
        self.assertEqual(size, (128, 96)); self.assertGreater(len(raw), 100)
        for image in ['http://localhost/image.jpg', 'data:image/jpeg;base64,invalid!', 'data:image/png;base64,AAAA']:
            with self.assertRaises(ValueError): decode_frame(image)

if __name__ == '__main__': unittest.main()
