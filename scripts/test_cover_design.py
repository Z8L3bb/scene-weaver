"""Cover planning lifecycle without provider calls or real project writes."""
import copy
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api import cover_design as c
from api.storage import atomic_json

PLAN = {'summary': '清潭微波，岸石固定', 'effects': [
    {'kind': 'water', 'target': '潭面', 'reason': '实际画面有水', 'strength': .2,
     'period_seconds': 16, 'required_asset': 'water_mask'}],
    'preserve': ['岸石与竹林'], 'asset_brief': '沿实际岸线制作水面遮罩，保持书页固定'}


class CoverDesignTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.path = self.root / 'demo'
        self.version('v1', b'original')
        self.project = {'job_id': 'demo', 'name': '潭水', 'favorite': True,
                        'current_image_version': 'v1', 'versions': [
                            {'version_id': 'v1', 'image_ready': True, 'status': 'succeeded'}]}
        self.save()
        self.calls = []
        self.env = patch.object(c.agent, 'ai_env', return_value={'model': 'test', 'api_key': 'configured', 'base_url': 'https://example.test'})
        self.env.start();self.addCleanup(self.env.stop)
        self.service = c.CoverDesignService(self.root, planner=self.planner, enabled=True)

    def version(self, version, data):
        folder = self.path / 'versions' / version
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'image.png').write_bytes(data)

    def save(self):
        atomic_json(self.path / 'project.json', self.project)

    def planner(self, source):
        self.calls.append(source['key'])
        return {'plan': copy.deepcopy(PLAN), 'provider_id': 'request-test'}

    def test_cache_recollection_and_rename_do_not_request_again(self):
        self.service.scan()
        self.assertEqual(self.service.status(self.path)['status'], 'designed')
        self.assertEqual(self.service.status(self.path)['asset_status'], 'not_generated')
        self.project.update(favorite=False);self.save()
        self.assertEqual(self.service.status(self.path), {'status': 'not_favorite'})
        self.service.scan()
        self.project.update(favorite=True, name='新名字');self.save()
        self.service.scan()
        self.assertEqual(len(self.calls), 1)

    def test_new_version_or_changed_source_invalidates_cache(self):
        self.service.scan()
        old_key = self.calls[0]
        self.version('v2', b'new scene')
        self.project['versions'].append({'version_id': 'v2', 'image_ready': True, 'status': 'succeeded'})
        self.project['current_image_version'] = 'v2';self.save()
        self.assertEqual(self.service.status(self.path)['status'], 'queued')
        self.service.scan()
        self.assertNotEqual(self.calls[-1], old_key)
        self.version('v2', b'revised image longer')
        self.assertEqual(self.service.status(self.path)['status'], 'queued')
        self.service.scan()
        self.assertEqual(len(self.calls), 3)

    def test_stale_queued_source_never_runs(self):
        source = c.source_for(self.path)
        self.project['favorite'] = False;self.save()
        self.service.process(source)
        self.assertEqual(self.calls, [])

    def test_delete_during_request_does_not_recreate_project(self):
        def remove(source):
            shutil.rmtree(self.path)
            return self.planner(source)
        self.service.planner = remove
        self.service.scan()
        self.assertFalse(self.path.exists())
        self.assertEqual(len(list(self.service.directory.glob('*.json'))), 1)

    def test_unfavorite_during_request_hides_result(self):
        def cancel(source):
            self.project['favorite'] = False;self.save()
            return self.planner(source)
        self.service.planner = cancel
        self.service.scan()
        self.assertEqual(self.service.status(self.path)['status'], 'not_favorite')

    def test_failures_back_off_and_stop_after_three(self):
        def fail(source):
            self.calls.append(source['key'])
            raise RuntimeError('secret-provider-message')
        self.service.planner = fail
        with self.assertLogs(c.logger, level='WARNING'):
            self.service.scan()
            self.service.scan()
            self.assertEqual(len(self.calls), 1)
            for _ in range(3):
                file = next(self.service.directory.glob('*.json'))
                record = json.loads(file.read_text());record['retry_at'] = 0
                atomic_json(file, record)
                self.service.scan()
        self.assertEqual(len(self.calls), 3)
        self.assertNotIn('secret-provider-message', file.read_text())

    def test_unconfigured_and_busy_skip_requests(self):
        with patch.object(c.agent, 'ai_available', return_value=False):
            self.service.scan()
            self.assertEqual(self.service.status(self.path)['status'], 'unconfigured')
        self.service.busy = lambda job: True
        self.service.scan()
        self.assertEqual(self.calls, [])

    def test_invalid_and_executable_output_rejected(self):
        for field, value in [('kind', 'javascript'), ('strength', float('nan')),
                             ('strength', True), ('period_seconds', 1),
                             ('required_asset', 'arbitrary_url')]:
            with self.subTest(field=field, value=value):
                plan = copy.deepcopy(PLAN);plan['effects'][0][field] = value
                with self.assertRaises(ValueError):
                    c.validate_plan(plan)
        plan = copy.deepcopy(PLAN);plan['javascript'] = 'alert(1)'
        self.assertNotIn('javascript', c.validate_plan(plan))
        self.assertEqual(c.validate_plan(PLAN)['constraints']['max_displacement_px'], 2)

    def test_disabled_service_never_contacts_provider(self):
        self.service.enabled = False
        self.service.start()
        self.service.scan()
        self.service.process(c.source_for(self.path))
        self.service.stop()
        self.assertEqual(self.service.status(self.path)['status'], 'disabled')
        self.assertIsNone(self.service.thread)
        self.assertEqual(self.calls, [])

    def test_provider_request_and_response_contract(self):
        from unittest.mock import MagicMock
        source = c.source_for(self.path)
        response = MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps({'id': 'provider-test',
            'choices': [{'message': {'content': json.dumps(PLAN)}}]}).encode()
        with patch.object(c, 'image_frame', return_value='data:image/jpeg;base64,test'), patch.object(c.urllib.request, 'urlopen', return_value=response) as call:
            result = c.request_plan(source)
        self.assertEqual(result['provider_id'], 'provider-test')
        request = call.call_args.args[0]
        self.assertEqual(request.full_url, 'https://example.test/chat/completions')
        self.assertEqual(call.call_args.kwargs['timeout'], 45)
        body = json.loads(request.data)
        self.assertEqual(body['messages'][1]['content'][-1]['type'], 'image_url')
        self.assertNotIn('api_key', body)

    def test_api_lifespan_and_readonly_status_without_provider(self):
        from fastapi.testclient import TestClient
        from api import main
        with patch.object(main, 'DATA_DIR', self.root), patch.dict(c.os.environ, {'COVER_DESIGN_ENABLED': '0'}):
            with TestClient(main.app) as client:
                response = client.get('/jobs/demo/cover-design')
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()['status'], 'disabled')
                self.assertEqual(client.get('/jobs/missing/cover-design').status_code, 404)
                self.assertIsNone(main.app.state.cover_designs.thread)
        self.assertEqual(self.calls, [])


if __name__ == '__main__':
    unittest.main()
