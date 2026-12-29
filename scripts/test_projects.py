"""Version lineage, preservation, recovery and project management regressions.

Model output is substituted; preparation, validation, queue and API are real.
"""
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api.entrypoints import EntryApp
import api.main as main
from api import projects
from api.assets import FIELDS
from api.pipeline import prepare_viewer_for_job, verify_scene_for_job


def write_scene(target):
    target.mkdir(parents=True, exist_ok=True)
    vertices = np.zeros((37, 14), dtype='<f4')
    vertices[:, 2] = 10
    vertices[:, 7:10] = -2
    vertices[:, 10] = 1
    header = 'ply\nformat binary_little_endian 1.0\nelement vertex 37\n' + ''.join(f'property float {field}\n' for field in FIELDS) + 'end_header\n'
    (target / 'scene.ply').write_bytes(header.encode() + vertices.tobytes())
    camera = {"intrinsic": [[400, 0, 256], [0, 400, 256], [0, 0, 1]], "extrinsic": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], "image_size": [512, 512], "color_space": 0}
    (target / 'scene_camera.json').write_text(json.dumps(camera))


def wait_task(client, task):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        result = client.get(f'/tasks/{task["task_id"]}').json()
        # A failed status can be observed while the worker still records the
        # failed version under the project lock. Wait for its completion marker.
        if result['status'] not in {'queued', 'running'} and result.get('finished_at'):
            return result
        time.sleep(.01)
    raise AssertionError('task did not finish')


class Projects(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.generation = 0
        self.source_bytes = []
        self.patches = [patch.object(main, 'DATA_DIR', self.root), patch('api.task_operations.generate_image_for_job', side_effect=self.image), patch('api.task_operations.run_scene_for_job', side_effect=self.scene)]
        for item in self.patches: item.start()
        self.client = TestClient(EntryApp(main.app,'admin'))
        self.client.__enter__()
        self.job_id = self.client.post('/projects', json={'name': '湖畔木屋'}).json()['job_id']

    def tearDown(self):
        self.client.__exit__(None, None, None)
        for item in reversed(self.patches): item.stop()
        self.temp.cleanup()

    def image(self, job_id, prompt, **kwargs):
        target = kwargs['data_dir'] / job_id
        self.generation += 1
        Image.new('RGB', (16, 16), (self.generation, 50, 100)).save(target / 'image.png')
        (target / 'request.json').write_text(json.dumps({'params': {'seed': 42, 'prompt': prompt}}))
        if prompt == 'failure':
            # A failed model may have written a file; it must never become current.
            return {'status': 'failed', 'result': {'error': 'model failed after partial output'}}
        return {'status': 'image_ready', 'stage': 'image_ready'}

    def scene(self, job_id, **kwargs):
        target = kwargs['data_dir'] / job_id
        self.source_bytes.append((target / 'image.png').read_bytes())
        write_scene(target)
        return {'status': 'scene_ready', 'stage': 'preparing_viewer'}

    def submit(self, operation, body=None, job=None):
        response = self.client.post(f'/jobs/{job or self.job_id}/{operation}', json=body or {})
        self.assertEqual(response.status_code, 202, response.text)
        return wait_task(self.client, response.json())

    def saved(self):
        return self.client.get(f'/jobs/{self.job_id}/state').json()

    def test_versions_are_preserved_and_scene_uses_selected_source(self):
        first = self.submit('image', {'prompt': 'first', 'request_id': 'idempotent'})
        self.assertEqual(first['status'], 'succeeded')
        image_one = first['version_id']
        saved = self.saved()
        one_url = saved['versions'][0]['image_url']
        one_bytes = self.client.get(one_url).content
        scene = self.submit('reconstruct', {'image_version': image_one, 'particle_budget': 0})
        self.assertEqual(scene['status'], 'succeeded')
        info = self.client.get(f'/jobs/{self.job_id}/scene_info').json()
        self.assertEqual(info['source_image_version'], image_one)
        self.assertEqual(self.client.get(info['image_url']).content, one_bytes)
        self.assertEqual(self.source_bytes, [one_bytes])
        second = self.submit('image', {'prompt': 'second'})
        saved = self.saved()
        self.assertNotEqual(second['version_id'], image_one)
        self.assertTrue(saved['scene_stale'])
        self.assertEqual(saved['current_scene_version'], scene['version_id'])
        self.assertEqual(self.client.get(one_url).content, one_bytes)
        self.assertNotEqual(self.client.get(f'/jobs/{self.job_id}/assets/image.png').content, one_bytes)
        # An already opened independent window stays pinned to its own source.
        pinned = self.client.get(f'/jobs/{self.job_id}/scene_info?version={scene["version_id"]}').json()
        self.assertEqual(pinned['image_url'], info['image_url'])
        self.assertEqual(self.client.get(pinned['image_url']).content, one_bytes)
        selected = self.client.post(f'/jobs/{self.job_id}/project', json={'image_version': image_one}).json()
        self.assertEqual(selected['confirmed_image_version'], image_one)
        self.assertFalse(selected['scene_stale'])
        duplicate = self.client.post(f'/jobs/{self.job_id}/image', json={'prompt': 'first', 'request_id': 'idempotent'}).json()
        self.assertEqual(duplicate['task_id'], first['task_id'])
        self.assertEqual(len(self.saved()['versions']), 3)

    def test_adopt_scene_restores_matching_source_without_losing_history(self):
        image = self.submit('image', {'prompt': 'first'})['version_id']
        scene = self.submit('reconstruct', {'image_version': image, 'particle_budget': 0})['version_id']
        newer = self.submit('image', {'prompt': 'second'})['version_id']
        endpoint = f'/jobs/{self.job_id}/project'
        before = self.saved()
        self.assertEqual(self.client.post(endpoint, json={'scene_version': newer}).status_code, 400)
        self.assertEqual(self.saved()['current_image_version'], newer)
        response = self.client.post(endpoint, json={'scene_version': scene})
        self.assertEqual(response.status_code, 200)
        saved = response.json()
        self.assertEqual(saved['current_scene_version'], scene)
        self.assertEqual(saved['current_image_version'], image)
        self.assertEqual(saved['confirmed_image_version'], image)
        self.assertFalse(saved['scene_stale'])
        self.assertEqual(len(saved['versions']), len(before['versions']))
        self.assertEqual(self.saved()['current_image_version'], image)

    def test_failure_preserves_current_results_and_retry_reuses_scene(self):
        image = self.submit('image', {'prompt': 'success'})
        with self.assertLogs('api.tasks', level='ERROR'):
            failed = self.submit('image', {'prompt': 'failure'})
        self.assertEqual(failed['status'], 'failed')
        self.assertEqual(self.saved()['current_image_version'], image['version_id'])
        calls = []
        def verify(job_id, **kwargs):
            calls.append(job_id)
            if len(calls) == 1:
                return {'status': 'failed', 'result': {'error': 'validation interrupted'}}
            return verify_scene_for_job(job_id, **kwargs)
        with patch('api.task_operations.verify_scene_for_job', side_effect=verify):
            with self.assertLogs('api.tasks', level='ERROR'):
                scene = self.submit('reconstruct', {'image_version': image['version_id']})
            self.assertEqual(scene['stage'], 'validating')
            self.assertFalse(self.saved()['scene_ready'])
            response = self.client.post(f'/tasks/{scene["task_id"]}/retry')
            self.assertEqual(response.status_code, 202)
            retry = wait_task(self.client, response.json())
        self.assertEqual(retry['status'], 'succeeded')
        self.assertEqual(retry['version_id'], scene['version_id'])
        self.assertEqual(len(self.source_bytes), 1)
        self.assertEqual(len(calls), 2)
        self.assertTrue(self.saved()['scene_ready'])
        self.assertEqual(len(self.saved()['versions']), 3)

    def test_only_favorite_ready_scenes_enter_showcase(self):
        self.submit('image', {'prompt': 'source'})
        self.submit('reconstruct', {})
        with patch('api.previews.showcase_quality', return_value={'coverage': .8, 'contrast': .2, 'depth_spread': .4}):
            self.assertEqual(self.client.get('/jobs?showcase=true').json()['jobs'], [])
            self.client.post(f'/jobs/{self.job_id}/project', json={'favorite': True})
            self.assertEqual([x['job_id'] for x in self.client.get('/jobs?showcase=true').json()['jobs']], [self.job_id])
            self.client.post(f'/jobs/{self.job_id}/project', json={'favorite': False})
            self.assertEqual(self.client.get('/jobs?showcase=true').json()['jobs'], [])
            self.assertEqual(len(self.client.get('/jobs').json()['jobs']), 1)

    def test_showcase_order_is_saved_and_rejects_stale_lists(self):
        other=self.client.post('/projects',json={'name':'另一个收藏','favorite':True}).json()['job_id']
        self.client.post(f'/jobs/{self.job_id}/project',json={'favorite':True})
        ids=[other,self.job_id]
        self.assertEqual(self.client.post('/projects/showcase-order',json={'job_ids':ids}).status_code,200)
        self.assertEqual(json.loads((self.root/'.showcase-order.json').read_text()),ids)
        positions={x['job_id']:x['showcase_position'] for x in self.client.get('/jobs').json()['jobs']}
        self.assertEqual(positions[other],1)
        self.assertEqual(self.client.post('/projects/showcase-order',json={'job_ids':[other]}).status_code,409)
        self.assertEqual(self.client.post('/projects/showcase-order',json={'job_ids':[other,other]}).status_code,400)
        self.client.post(f'/jobs/{other}/project',json={'name':'改名不改排序'})
        self.assertEqual(json.loads((self.root/'.showcase-order.json').read_text()),ids)
        self.assertEqual(self.client.get('/jobs').json()['jobs'][0]['showcase_status']['code'],'no_scene')

    def test_favorite_is_explicit_persistent_and_survives_trash(self):
        self.assertFalse(self.saved()['favorite'])
        endpoint = f'/jobs/{self.job_id}/project'
        for bad in ['true', 1, None, []]:
            self.assertEqual(self.client.post(endpoint, json={'favorite': bad}).status_code, 400)
        self.assertEqual(self.client.post(endpoint, json={'favorite': True}).status_code, 200)
        self.assertTrue(self.client.get('/jobs').json()['jobs'][0]['favorite'])
        trash_id = self.client.post(f'/jobs/{self.job_id}/delete').json()['trash_id']
        self.assertTrue(self.client.post(f'/trash/{trash_id}/restore').json()['favorite'])
        self.client.post(endpoint, json={'favorite': False})
        self.assertFalse(self.saved()['favorite'])

    def test_metadata_history_delete_restore_and_space_cleanup(self):
        image = self.submit('image', {'prompt': 'source'})
        history = [{'role': 'user', 'content': '木屋'}, {'role': 'assistant', 'content': '靠湖的木屋'}]
        (self.root / self.job_id / 'chat_history.json').write_text(json.dumps(history))
        draft = {'prompt': 'changed draft', 'negative_prompt': 'blurry'}
        response = self.client.post(f'/jobs/{self.job_id}/project', json={'name': '我的场景', 'draft': draft})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.saved()['draft'], draft)
        self.assertEqual(self.saved()['chat_history'], history)
        self.assertEqual(self.client.get(f'/jobs/{self.job_id}/chat/prompt').json()['prompt'], draft['prompt'])
        item = self.client.get('/jobs').json()['jobs'][0]
        self.assertEqual(item['name'], '我的场景')
        self.assertEqual(self.client.get(item['thumbnail_url']).headers['content-type'], 'image/jpeg')
        other = self.client.post('/projects', json={'name': '另一个项目'}).json()['job_id']
        response = self.client.post(f'/jobs/{self.job_id}/delete')
        self.assertEqual(response.status_code, 200)
        trash_id = response.json()['trash_id']
        self.assertEqual(self.client.get(f'/jobs/{self.job_id}/state').status_code, 404)
        self.assertEqual(self.client.post(f'/jobs/{self.job_id}/image', json={'prompt': 'must not recreate'}).status_code, 404)
        self.assertEqual(self.client.get('/trash').json()['projects'][0]['job_id'], self.job_id)
        self.assertEqual(self.client.post(f'/trash/{trash_id}/restore').status_code, 200)
        self.assertEqual(self.saved()['chat_history'], history)
        self.assertEqual(self.saved()['draft'], draft)
        trash_id = self.client.post(f'/jobs/{self.job_id}/delete').json()['trash_id']
        self.assertEqual(self.client.post(f'/trash/{trash_id}/purge').status_code, 200)
        self.assertFalse((self.root / '.trash' / trash_id).exists())
        self.assertEqual(self.client.get(f'/tasks/{image["task_id"]}').status_code, 404)
        self.assertEqual(self.client.get(f'/jobs/{other}/state').status_code, 200)

    def test_active_job_cannot_be_renamed_selected_or_deleted(self):
        entered, release = threading.Event(), threading.Event()
        def image(*args, **kwargs):
            entered.set(); self.assertTrue(release.wait(10))
            return self.image(*args, **kwargs)
        with patch('api.task_operations.generate_image_for_job', side_effect=image):
            response = self.client.post(f'/jobs/{self.job_id}/image', json={'prompt': 'working'})
            self.assertTrue(entered.wait(10))
            try:
                for route, body in [('delete', {}), ('project', {'name': 'conflict'}), ('project', {'favorite': True}), ('project', {'image_version': 'legacy'})]:
                    self.assertEqual(self.client.post(f'/jobs/{self.job_id}/{route}', json=body).status_code, 409)
                self.assertEqual(self.client.get('/health').status_code, 200)
            finally: release.set()
            self.assertEqual(wait_task(self.client, response.json())['status'], 'succeeded')

    def test_legacy_migration_copies_originals_and_marks_unknown_lineage(self):
        path = self.root / 'legacy-job'; path.mkdir()
        Image.new('RGB', (16, 16), 'green').save(path / 'image.png')
        write_scene(path)
        prepare_viewer_for_job('legacy-job', data_dir=self.root)
        verify_scene_for_job('legacy-job', data_dir=self.root)
        original_image = (path / 'image.png').read_bytes()
        original_scene = (path / 'scene.ply').read_bytes()
        saved = self.client.get('/jobs/legacy-job/state').json()
        self.assertEqual(saved['versions'][0]['source_association'], 'legacy_unverified')
        self.assertFalse((path / 'project.json').exists())
        task = self.submit('image', {'prompt': 'new'}, 'legacy-job')
        self.assertEqual(task['status'], 'succeeded')
        self.assertEqual((path / 'image.png').read_bytes(), original_image)
        self.assertEqual((path / 'scene.ply').read_bytes(), original_scene)
        self.assertEqual((path / 'versions/legacy/image.png').read_bytes(), original_image)
        saved = self.client.get('/jobs/legacy-job/state').json()
        self.assertTrue(saved['scene_stale'])
        self.assertEqual(self.client.get('/jobs/legacy-job/scene_info?version=legacy').status_code, 200)

    def test_external_source_is_frozen_at_submission_and_invalid_input_is_rejected(self):
        image_path = self.root / 'source.png'
        Image.new('RGB', (16, 16), 'blue').save(image_path)
        original = image_path.read_bytes()
        entered, release = threading.Event(), threading.Event()
        def scene(*args, **kwargs):
            entered.set(); self.assertTrue(release.wait(10))
            return self.scene(*args, **kwargs)
        with patch('api.task_operations.run_scene_for_job', side_effect=scene):
            response = self.client.post(f'/jobs/{self.job_id}/reconstruct', json={'image': str(image_path)})
            self.assertEqual(response.status_code, 202)
            self.assertTrue(entered.wait(10))
            try: Image.new('RGB', (16, 16), 'red').save(image_path)
            finally: release.set()
            self.assertEqual(wait_task(self.client, response.json())['status'], 'succeeded')
        self.assertEqual(self.source_bytes, [original])
        for body in [{'image_version': 'missing'}, {'image': str(self.root / 'missing.png')}]:
            self.assertIn(self.client.post(f'/jobs/{self.job_id}/reconstruct', json=body).status_code, [400, 404])
        self.assertEqual(self.client.get(f'/jobs/{self.job_id}/scene_info?version=missing').status_code, 404)
        self.assertEqual(self.client.get('/jobs/missing/chat/prompt').status_code, 404)
        self.assertFalse((self.root / 'missing').exists())

    def test_service_restart_keeps_versions_and_current_selection(self):
        image = self.submit('image', {'prompt': 'persisted'})
        self.client.post(f'/jobs/{self.job_id}/project', json={'image_version': image['version_id']})
        self.client.__exit__(None, None, None)
        self.client = TestClient(main.app); self.client.__enter__()
        saved = self.saved()
        self.assertEqual(saved['confirmed_image_version'], image['version_id'])
        self.assertEqual(saved['task']['task_id'], image['task_id'])
        self.assertEqual(self.client.get(saved['versions'][0]['image_url']).status_code, 200)

    def test_partial_scene_is_never_published_and_source_mismatch_is_rejected(self):
        image = self.submit('image', {'prompt': 'source'})
        def broken_scene(job_id, **kwargs):
            target = kwargs['data_dir'] / job_id
            write_scene(target)
            Image.new('RGB', (16, 16), 'red').save(target / 'image.png')
            return {'status': 'scene_ready', 'stage': 'preparing_viewer'}
        with patch('api.task_operations.run_scene_for_job', side_effect=broken_scene), self.assertLogs('api.tasks', level='ERROR'):
            result = self.submit('reconstruct', {'image_version': image['version_id']})
        self.assertEqual(result['status'], 'failed')
        self.assertIn('源图与版本记录不一致', result['error']['details'])
        self.assertFalse(self.saved()['scene_ready'])
        self.assertEqual(self.client.get(f'/jobs/{self.job_id}/scene_info?version={result["version_id"]}').status_code, 404)

    def test_restart_recovers_old_queue_and_unfinished_version_submission(self):
        self.client.__exit__(None, None, None)
        path = self.root / self.job_id
        payload = {'prompt': 'upgrade'}
        projects.prepare_version(path, 'task-orphan', 'image', dict(payload))
        stamp = projects.now()
        def old_record(task_id, job_id, operation):
            return {'task_id': task_id, 'job_id': job_id, 'operation': operation, 'payload': payload if operation == 'image' else {}, 'status': 'queued', 'stage': 'generating_image' if operation == 'image' else 'generating_scene', 'phase': 'queued', 'message': 'queued', 'created_at': stamp, 'started_at': None, 'finished_at': None, 'elapsed_sec': 0, 'events': [], 'result': None, 'error': None}
        storage = self.root / '.tasks'
        projects.atomic_json(storage / 'task-old.json', old_record('task-old', self.job_id, 'image'))
        projects.atomic_json(storage / 'task-missing.json', old_record('task-missing', 'missing-input', 'scene_pipeline'))
        self.client = TestClient(main.app); self.client.__enter__()
        result = wait_task(self.client, {'task_id': 'task-old'})
        self.assertEqual(result['status'], 'succeeded')
        self.assertTrue(result['version_id'])
        versions = self.saved()['versions']
        self.assertEqual(versions[0]['status'], 'failed')
        self.assertIn('未完成写入', versions[0]['recovery_message'])
        invalid = self.client.get('/tasks/task-missing').json()
        self.assertEqual(invalid['error']['code'], 'migration_failed')
        self.assertEqual(self.client.get('/health').status_code, 200)


if __name__ == '__main__':
    unittest.main()
