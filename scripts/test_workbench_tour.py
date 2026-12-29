"""Production version/source binding and vision tour route checks (mock provider)."""
import sys,json,tempfile,uuid,hashlib,io
from pathlib import Path
from unittest.mock import patch
import unittest
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from fastapi.testclient import TestClient
from PIL import Image
from api import main
from api.tour_session import VisitSessions
from api.tour_visit import remember_visit
from scripts.test_agent_tour import frame,STATE

class WorkbenchTourTests(unittest.TestCase):
    def test_preparation_overlaps_reconstruction_and_live_frames_bind_to_selected_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);job=root/'jobs'/'tour-job';versions=job/'versions'
            for version in ('source','new-image','scene','pending'):(versions/version).mkdir(parents=True)
            Image.new('RGB',(128,96),(220,30,40)).save(versions/'source'/'image.png')
            Image.new('RGB',(128,96),(20,30,220)).save(versions/'new-image'/'image.png')
            source=(versions/'source'/'image.png').read_bytes()
            (versions/'scene'/'image.png').write_bytes(source)
            (versions/'scene'/'scene.ply').write_bytes(b'unit geometry identity')
            camera=json.loads((ROOT/'scripts/fixtures/scene-camera.json').read_text())
            (versions/'scene'/'scene_camera.json').write_text(json.dumps(camera))
            records=[{'version_id':'source','kind':'image','image_ready':True},{'version_id':'new-image','kind':'image','image_ready':True},{'version_id':'scene','kind':'scene','scene_ready':True,'source_image_version':'source'},{'version_id':'pending','kind':'scene','status':'running','scene_ready':False,'source_image_version':'source'}]
            (job/'project.json').write_text(json.dumps({'name':'所选空间','versions':records,'current_image_version':'new-image','current_scene_version':'scene'}))
            seen=[]
            step={'mode':'look','focus':{'label':'源图可见物体','u':.5,'v':.5},'body':{'forward_ratio':0,'right_ratio':0},'gaze':{'yaw_deg':0,'pitch_deg':0},'zoom_ratio':1,'duration_ms':3500}
            def provider(image,context,source):
                seen.append((image,context,source))
                return {'steps':[step,step],'reason':'根据所选源图观察','provider_id':'unit-only','model':'unit-only','input_sha256':context.get('input_sha256'),'source_sha256':source['metadata']['input_sha256']}
            service=VisitSessions(root/'tour',provider)
            with patch.object(main,'DATA_DIR',root/'jobs'),patch.object(main,'visit_sessions',service):
                client=TestClient(main.app)
                pending={'scene_id':'tour-job:pending','session_id':str(uuid.uuid4())}
                response=client.post('/jobs/tour-job/versions/pending/tour/prepare',json=pending)
                self.assertEqual(response.status_code,200);self.assertIsNone(seen[0][0])
                self.assertEqual(seen[0][2]['metadata']['asset_sha256'],hashlib.sha256(source).hexdigest())
                base='/jobs/tour-job/versions/scene/tour/'
                session=str(uuid.uuid4());body={'scene_id':'tour-job:scene','session_id':session}
                self.assertEqual(client.post(base+'prepare',json={**body,'scene_id':'tour-job:other'}).status_code,400)
                prepared=client.post(base+'prepare',json=body)
                self.assertEqual(prepared.status_code,200);self.assertEqual(client.post(base+'prepare',json=body).status_code,409)
                depth={'columns':8,'rows':6,'depth_ratio_grid':[1.5]*48,'sample_count':48,'near_ratio':1,'median_ratio':1.5,'far_ratio':2}
                payload={**body,'frame_id':1,'frame':frame(),'phase':'entering','elapsed_ms':6000,'state':{**STATE,'dolly':-2,'zoom':1.7},'entry_anchor':STATE,'depth':depth,'previous_decision':prepared.json(),'current_step':None}
                decision=client.post(base+'decide',json=payload)
                self.assertEqual(decision.status_code,200)
                self.assertEqual(decision.json()['input_sha256'],seen[-1][1]['input_sha256'])
                self.assertEqual(seen[-1][2]['metadata']['asset_sha256'],hashlib.sha256(source).hexdigest())
                self.assertEqual(len(service.attempts[session]['frames']),2)
                self.assertEqual(client.post(base+'decide',json=payload).status_code,409)
                self.assertEqual(client.post('/jobs/tour-job/versions/pending/tour/decide',json={**payload,**pending}).status_code,404)
                self.assertEqual(client.post(base+'prepare',json={**body,'session_id':str(uuid.uuid4())},headers={'Origin':'https://invalid.example'}).status_code,403)
                # Even a valid old decision must never replace a new model call.
                bound=main._visit_scene('tour-job','scene')
                remember_visit(root/'tour'/'visit-cache',bound,service.source(bound),decision.json())
                restored=client.post(base+'prepare',json={**body,'session_id':str(uuid.uuid4())})
                self.assertFalse(restored.json().get('cached',False));self.assertEqual(len(seen),4)
                self.assertNotEqual(seen[1][1]['session_id'],seen[-1][1]['session_id'])
                self.assertEqual(seen[-1][1]['remaining_ms'],120000)
                late={**payload,'frame_id':8,'phase':'inside','state':STATE,'elapsed_ms':85000,'entry_mode':'inside','exploration_start_ms':1000,'current_step':1,'current_step_progress':.6,'completed_observations':[{'mode':'look','label':'窗户','u':.5,'v':.4}]}
                self.assertEqual(client.post(base+'decide',json={**late,'current_step_progress':2}).status_code,400)
                self.assertEqual(client.post(base+'decide',json=late).status_code,200)
                self.assertEqual(seen[-1][1]['remaining_ms'],35000)
                self.assertEqual(seen[-1][1]['completed_observations'],late['completed_observations'])
                self.assertEqual(seen[-1][1]['current_step_progress'],.6)
            logs=''.join(p.read_text() for p in (root/'tour').rglob('events.jsonl'))
            self.assertNotIn('data:image/',logs)
            self.assertTrue((root/'tour'/'visit-sessions'/session/'frame-1.jpg').is_file())

if __name__=='__main__':unittest.main()
