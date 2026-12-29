"""Immutable expansion versions, retries and the camera-to-image binding."""
import copy,json,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from fastapi.testclient import TestClient
from PIL import Image
import numpy as np
import api.main as main
from api import projects
from api.image_geometry import camera_for_image,read_image_camera,make_canvas,preserve_center,expanded_camera,digest
from api.storage import atomic_json
from scripts.test_projects import wait_task

class Expansion(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.calls=[];self.fail=False
        self.patches=[patch.object(main,'DATA_DIR',self.root),patch('api.task_operations.generate_image_for_job',side_effect=self.image),patch('api.task_operations.expand_image_for_job',side_effect=self.expand)]
        for p in self.patches:p.start()
        self.client=TestClient(main.app).__enter__();self.job=self.client.post('/projects',json={}).json()['job_id']
        task=self.client.post(f'/jobs/{self.job}/image',json={'prompt':'wooden tea room','generation':{'aspect':'wide','seed_mode':'fixed','seed':9}}).json()
        self.assertEqual(wait_task(self.client,task)['status'],'succeeded')
        self.original=task['version_id'];self.original_path=self.root/self.job/'versions'/self.original
    def tearDown(self):
        self.client.__exit__(None,None,None)
        for p in reversed(self.patches):p.stop()
        self.temp.cleanup()
    def image(self,job_id,prompt,**kw):
        p=kw['data_dir']/job_id;params=kw['params'];w,h=params['width'],params['height']
        yy,xx=np.indices((h,w));rgb=np.stack([xx%256,yy%256,(xx+yy)%256],axis=-1).astype('uint8')
        Image.fromarray(rgb).save(p/'image.png');atomic_json(p/'image_camera.json',camera_for_image(p/'image.png'))
        atomic_json(p/'image_evidence.json',params)
        return {'status':'image_ready'}
    def expand(self,job_id,prompt,**kw):
        params=kw['params'];self.calls.append(copy.deepcopy(params));p=kw['data_dir']/job_id
        if self.fail:self.fail=False;return {'status':'failed','result':{'error':'fixture fill failure'}}
        source=Image.open(p/'source_image.png').convert('RGB');canvas,mask,g=make_canvas(source,params['expansion']['percent'])
        final,metrics=preserve_center(source,Image.new('RGB',canvas.size,'teal'),g);final.save(p/'image.png')
        camera=read_image_camera(p/'source_image.png',p/'source_camera.json');atomic_json(p/'image_camera.json',expanded_camera(camera,g,p/'image.png'))
        atomic_json(p/'image_evidence.json',{**params,**metrics});atomic_json(p/'expansion_geometry.json',g)
        return {'status':'image_ready'}
    def submit(self,body=None):
        response=self.client.post(f'/jobs/{self.job}/expand',json=body or {'image_version':self.original,'expansion':{'percent':20}})
        self.assertEqual(response.status_code,202,response.text);return response.json()
    def test_expansion_keeps_original_and_publishes_a_new_unconfirmed_source(self):
        before=digest(self.original_path/'image.png');task=self.submit();self.assertEqual(wait_task(self.client,task)['status'],'succeeded')
        state=self.client.get(f'/jobs/{self.job}/state').json();v=state['versions'][-1]
        self.assertEqual(v['parent_image_version'],self.original);self.assertEqual(v['kind'],'image')
        self.assertEqual(state['current_image_version'],task['version_id']);self.assertIsNone(state['confirmed_image_version'])
        self.assertEqual(digest(self.original_path/'image.png'),before)
        child=self.root/self.job/'versions'/task['version_id'];g=json.loads((child/'expansion_geometry.json').read_text())
        a=np.asarray(Image.open(self.original_path/'image.png'));b=np.asarray(Image.open(child/'image.png'))
        l,t,r,bottom=g['protected_rectangle'];sl,sr,st,sb=g['blend_edges']
        self.assertTrue(np.array_equal(b[t:bottom,l:r],a[st:a.shape[0]-sb,sl:a.shape[1]-sr]))
        c=read_image_camera(child/'image.png');o=read_image_camera(self.original_path/'image.png')
        self.assertEqual(c['intrinsic'][0][0],o['intrinsic'][0][0]);self.assertEqual(c['intrinsic'][0][2],o['intrinsic'][0][2]+g['padding']['left'])
        payload={'image_version':task['version_id']}
        scene_id=projects.prepare_version(self.root/self.job,'freeze-scene','scene',payload)
        frozen=self.root/self.job/'versions'/scene_id
        self.assertEqual(read_image_camera(frozen/'image.png'),c)
    def test_retry_reuses_seed_padding_and_frozen_source(self):
        self.fail=True
        with self.assertLogs('api.tasks',level='ERROR'):task=self.submit();self.assertEqual(wait_task(self.client,task)['status'],'failed')
        before=digest(self.root/self.job/'versions'/task['version_id']/'source_image.png')
        retry=self.client.post('/tasks/'+task['task_id']+'/retry').json();self.assertEqual(wait_task(self.client,retry)['status'],'succeeded')
        self.assertEqual(self.calls[0],self.calls[1]);self.assertEqual(task['version_id'],retry['version_id'])
        self.assertEqual(digest(self.root/self.job/'versions'/retry['version_id']/'source_image.png'),before)
    def test_invalid_settings_and_camera_mismatch_create_no_versions(self):
        for value in [{'percent':0},{'percent':31},{'percent':True},{'left':15}]:
            response=self.client.post(f'/jobs/{self.job}/expand',json={'expansion':value});self.assertEqual(response.status_code,400,response.text)
        camera=json.loads((self.original_path/'image_camera.json').read_text());camera['image_sha256']='stale';atomic_json(self.original_path/'image_camera.json',camera)
        response=self.client.post(f'/jobs/{self.job}/expand',json={'image_version':self.original,'expansion':{'percent':20}})
        self.assertEqual(response.status_code,400,response.text)
        self.assertEqual(len(self.client.get(f'/jobs/{self.job}/state').json()['versions']),1)
    def test_idempotent_submission_cannot_be_reused_with_different_extent(self):
        body={'image_version':self.original,'expansion':{'percent':15},'request_id':'same-expansion'}
        first=self.submit(body);self.assertEqual(wait_task(self.client,first)['status'],'succeeded')
        self.assertEqual(self.submit(body)['task_id'],first['task_id'])
        response=self.client.post(f'/jobs/{self.job}/expand',json={**body,'expansion':{'percent':20}})
        self.assertEqual(response.status_code,400,response.text);self.assertEqual(len(self.calls),1)
    def test_client_cannot_inject_internal_model_settings(self):
        response=self.client.post(f'/jobs/{self.job}/expand',json={'_image_params':{'steps':999},'expansion':{'percent':15}})
        self.assertEqual(response.status_code,400);self.assertEqual(self.calls,[])

    def test_explicit_seed_supports_reproducible_expansion_and_rejects_invalid_values(self):
        task=self.submit({'image_version':self.original,'expansion':{'percent':30},'seed':195397204})
        self.assertEqual(wait_task(self.client,task)['status'],'succeeded')
        self.assertEqual(self.calls[-1]['seed'],195397204)
        for seed in [True,-1,2**32,'42']:
            response=self.client.post(f'/jobs/{self.job}/expand',json={'image_version':self.original,'expansion':{'percent':30},'seed':seed})
            self.assertEqual(response.status_code,400,response.text)

    def test_outpainting_uses_source_semantics_for_both_landscapes_and_interiors(self):
        from api.image_backend import fill_prompts
        landscape='high angle view of a grand waterfall, purple mist, forested mountains'
        clip,t5=fill_prompts(landscape,'text, watermark')
        self.assertEqual(clip,landscape);self.assertIn(landscape,t5);self.assertIn('text, watermark',t5)
        for invented in ['walls','floor','windows','furniture','room']:
            self.assertNotIn(invented,t5)
        interior='a tea room with shoji doors and a low oak table'
        clip,t5=fill_prompts(interior)
        self.assertEqual(clip,interior);self.assertIn(interior,t5)

if __name__=='__main__':unittest.main(verbosity=2)
