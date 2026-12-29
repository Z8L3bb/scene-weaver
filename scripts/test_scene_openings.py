"""Opening caching, immutable bindings, concurrency, and image-ready hook."""
import json,sys,tempfile,threading,time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
import unittest
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from PIL import Image
from fastapi.testclient import TestClient
from api import main
from api.tour_opening import OpeningPlans,validate_opening

PROFILE={'reason':'从右侧远看窗户层次','start':{'side_ratio':.2,'back_ratio':1.1,'height_ratio':.02,'zoom_ratio':1,'look_at':{'label':'窗户','u':.6,'v':.4}},'arrival':{'right_ratio':.03,'forward_ratio':.02,'look_at':{'label':'近景','u':.55,'v':.5}}}

class OpeningTests(unittest.TestCase):
    def setup_scene(self,root):
        job=root/'jobs'/'room';target=job/'versions'/'scene';source=job/'versions'/'source';new=job/'versions'/'new'
        for p in (target,source,new):p.mkdir(parents=True)
        Image.new('RGB',(128,96),(220,30,40)).save(source/'image.png')
        Image.new('RGB',(128,96),(20,30,220)).save(new/'image.png')
        (target/'image.png').write_bytes((source/'image.png').read_bytes());(target/'scene.ply').write_bytes(b'geometry')
        camera=json.loads((ROOT/'scripts/fixtures/scene-camera.json').read_text());(target/'scene_camera.json').write_text(json.dumps(camera))
        (job/'project.json').write_text(json.dumps({'name':'房间','versions':[{'version_id':'source','kind':'image','image_ready':True},{'version_id':'new','kind':'image','image_ready':True},{'version_id':'scene','kind':'scene','scene_ready':True,'image_ready':True,'source_image_version':'source'}],'current_image_version':'new','current_scene_version':'scene'}))
        spec={'job_id':'room','source_version_id':'source','scene_id':'room:scene','camera':camera,'_path':target,'_image_path':target/'image.png'}
        return job,spec

    def test_cache_binds_frozen_source_geometry_and_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);job,spec=self.setup_scene(root);calls=[]
            def provider(source):calls.append(source);return {'profile':PROFILE,'provider_id':'unit-model-response','model':'unit'}
            service=OpeningPlans(root/'tour',provider)
            first=service.ensure(spec,background=False);second=service.ensure(spec,background=False)
            self.assertEqual(len(calls),1);self.assertEqual(first['scene_key'],second['scene_key']);self.assertEqual(first['profile'],PROFILE)
            changed={**spec,'camera':{**spec['camera'],'disparity':[.1,.6]}}
            rebound=service.ensure(changed,background=False)
            self.assertNotEqual(rebound['scene_key'],first['scene_key']);self.assertEqual(len(calls),1)
            (spec['_path']/'scene.ply').write_bytes(b'changed geometry')
            self.assertNotEqual(service.ensure(spec,background=False)['scene_key'],first['scene_key'])
            (spec['_image_path']).write_bytes((job/'versions'/'new'/'image.png').read_bytes())
            self.assertNotEqual(service.ensure(spec,background=False)['key'],first['key']);self.assertEqual(len(calls),2)
            with patch('api.tour_opening.ai_env',return_value={'model':'different-model'}):
                self.assertNotEqual(service.ensure(spec,background=False)['key'],second['key'])
            self.assertEqual(len(calls),3)
            service.pool.shutdown()

    def test_routes_reuse_opening_without_touching_project_or_assets(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);job,spec=self.setup_scene(root);seen=[]
            def provider(source):seen.append(source);return {'profile':PROFILE,'provider_id':'unit-only','model':'unit'}
            service=OpeningPlans(root/'tour',provider);service.ensure(spec,background=False)
            before={str(p):p.read_bytes() for p in job.rglob('*') if p.is_file()}
            with patch.object(main,'DATA_DIR',root/'jobs'),patch.object(main,'scene_openings',service):
                client=TestClient(main.app)
                for i in range(2):
                    r=client.post('/jobs/room/versions/scene/tour/opening',json={})
                    self.assertEqual(r.status_code,200);self.assertEqual(r.json()['scene_binding']['scene_id'],'room:scene')
                    self.assertEqual(r.json()['source_binding']['source_version_id'],'source')
                info=client.get('/jobs/room/scene_info?version=scene')
                self.assertEqual(info.status_code,200);self.assertEqual(info.json()['opening']['profile'],PROFILE)
                self.assertEqual(client.post('/jobs/room/versions/missing/tour/opening',json={}).status_code,404)
                self.assertEqual(client.post('/jobs/room/versions/scene/tour/opening',json={},headers={'Origin':'https://invalid.example'}).status_code,403)
            self.assertEqual(len(seen),1)
            self.assertEqual(before,{str(p):p.read_bytes() for p in job.rglob('*') if p.is_file()})
            service.pool.shutdown()

    def test_concurrent_requests_generate_one_real_decision(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);_,spec=self.setup_scene(root);seen=[]
            def provider(source):seen.append(source);time.sleep(.06);return {'profile':PROFILE,'provider_id':'unit-only'}
            service=OpeningPlans(root/'tour',provider)
            with ThreadPoolExecutor(max_workers=2) as workers:
                records=list(workers.map(lambda _:service.ensure(spec,background=False),range(2)))
            self.assertEqual(len(seen),1);self.assertEqual(records[0]['scene_key'],records[1]['scene_key']);service.pool.shutdown()

    def test_invalid_model_plan_is_not_cached(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);_,spec=self.setup_scene(root)
            service=OpeningPlans(root/'tour',lambda source:{'profile':{**PROFILE,'start':{**PROFILE['start'],'back_ratio':20}},'provider_id':'unit-only'})
            with self.assertRaises(ValueError):service.ensure(spec,background=False)
            self.assertEqual(list(service.directory.glob('images/*.json')),[]);service.pool.shutdown()

    def test_image_checkpoint_starts_preanalysis_after_image_is_complete(self):
        from api.task_operations import execute_task
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);job=root/'room';target=job/'versions'/'image';target.mkdir(parents=True)
            (job/'project.json').write_text(json.dumps({'name':'房间','versions':[{'version_id':'image','kind':'image','image_ready':False,'source_image_version':'image'}]}))
            def generate(*args,**kwargs):Image.new('RGB',(128,96)).save(target/'image.png');return {'status':'image_ready'}
            def schedule(data,job_id,version_id):self.assertTrue((target/'image.png').is_file());self.assertTrue(json.loads((job/'project.json').read_text())['versions'][0]['image_ready'])
            with patch('api.task_operations.generate_image_for_job',side_effect=generate),patch('api.task_operations.require_prompt_fit'),patch('api.task_operations.prepare_progress'),patch('api.tour_opening.schedule_image_opening',side_effect=schedule) as hook:
                execute_task('room','image',{'_version':'image','prompt':'room'},root)
                hook.assert_called_once_with(root,'room','image')

if __name__=='__main__':unittest.main()
