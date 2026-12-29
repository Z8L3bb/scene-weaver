"""Generation contract, immutable queue settings and real tokenizer checks."""
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fastapi.testclient import TestClient
from PIL import Image
from api import agent
from api.image_parameters import resolve_parameters
from api.prompt_tokens import inspect_prompt
import api.main as main
from scripts.test_projects import wait_task


class Generation(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.calls = []
        self.fail_once = False
        self.patches = [patch.object(main, 'DATA_DIR', self.root), patch('api.task_operations.generate_image_for_job', side_effect=self.image)]
        for item in self.patches: item.start()
        self.client = TestClient(main.app).__enter__()
        self.job = self.client.post('/projects', json={}).json()['job_id']

    def tearDown(self):
        self.client.__exit__(None, None, None)
        for item in reversed(self.patches): item.stop()
        self.temp.cleanup()

    def image(self, job_id, prompt, **kwargs):
        self.calls.append(copy.deepcopy(kwargs['params']))
        if self.fail_once:
            self.fail_once = False
            return {'status': 'failed', 'result': {'error': 'fixture failure'}}
        target = kwargs['data_dir'] / job_id
        params = kwargs['params']
        Image.new('RGB', (params['width'], params['height']), 'teal').save(target / 'image.png')
        (target / 'request.json').write_text(json.dumps({'params': params}))
        (target / 'image_evidence.json').write_text(json.dumps({**params, 'oom_fallback': False}))
        return {'status': 'image_ready', 'stage': 'image_ready'}

    def submit(self, payload):
        response = self.client.post(f'/jobs/{self.job}/image', json=payload)
        self.assertEqual(response.status_code, 202, response.text)
        return response.json()

    def finish(self, task):
        return wait_task(self.client, task)

    def test_landscape_default_and_broad_ratio_reach_runner(self):
        settings, params = resolve_parameters({})
        self.assertEqual(settings['aspect'], 'landscape')
        self.assertEqual((params['width'], params['height']), (1152, 864))
        task = self.submit({'prompt': 'river valley', 'generation': {'aspect': 'broad'}})
        self.assertEqual(self.finish(task)['status'], 'succeeded')
        self.assertEqual((self.calls[-1]['width'], self.calls[-1]['height']), (1248, 832))
        saved = self.client.get(f'/jobs/{self.job}/state').json()
        self.assertEqual(saved['generation_settings']['aspect'], 'broad')

    def test_settings_reach_runner_and_version_with_idempotent_random_seed(self):
        payload = {'prompt': 'a quiet room, warm light', 'generation': {'preset': 'detailed', 'aspect': 'landscape'}, 'request_id': 'random-one'}
        with patch('api.image_parameters.secrets.randbits', side_effect=[123456, 789012]) as random:
            task = self.submit(payload)
            self.assertEqual(self.finish(task)['status'], 'succeeded')
            self.assertEqual(self.submit(payload)['task_id'], task['task_id'])
            params = self.calls[0]
            self.assertEqual((params['width'], params['height'], params['steps'], params['seed']), (1152, 864, 8, 123456))
            state = self.client.get(f'/jobs/{self.job}/state').json()
            version = state['versions'][-1]
            self.assertEqual(version['requested_params']['seed'], 123456)
            self.assertEqual(version['params']['seed'], 123456)
            self.assertEqual(state['generation_settings']['preset'], 'detailed')
            task2 = self.submit({**payload, 'request_id': 'random-two'})
            self.assertEqual(self.finish(task2)['status'], 'succeeded')
            self.assertEqual(self.calls[1]['seed'], 789012)
            self.assertEqual(random.call_count, 2)

    def test_failure_retry_preserves_resolved_seed_and_environment_defaults(self):
        self.fail_once = True
        with patch('api.image_parameters.secrets.randbits', return_value=555) as random:
            with self.assertLogs('api.tasks', level='ERROR'):
                task = self.submit({'prompt': 'quiet room', 'generation': {'preset': 'quick', 'aspect': 'wide'}})
                self.assertEqual(self.finish(task)['status'], 'failed')
            with patch.dict(os.environ, {'FLUX_WIDTH': '768', 'FLUX_STEPS': '6'}):
                retry = self.client.post(f"/tasks/{task['task_id']}/retry").json()
                self.assertEqual(self.finish(retry)['status'], 'succeeded')
            self.assertEqual(self.calls[0], self.calls[1])
            self.assertEqual(self.calls[1]['seed'], 555)
            # Framework request bookkeeping may also request a 128-bit ID.
            self.assertEqual(sum(item.args==(32,) for item in random.call_args_list),1)

    def test_invalid_settings_are_rejected_before_creating_a_version(self):
        for generation in [None, [], {'preset': 'ultra'}, {'aspect': '4k'}, {'seed_mode': 'maybe'}, {'seed': True}, {'seed': -1}, {'seed': 2**32}, {'steps': 500}]:
            response = self.client.post(f'/jobs/{self.job}/image', json={'prompt': 'room', 'generation': generation})
            self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(self.client.get(f'/jobs/{self.job}/state').json()['versions'], [])
        self.assertEqual(self.calls, [])

    def test_fixed_seed_and_compiled_text_are_reused_for_same_description(self):
        parsed = {'prompt': 'quiet room, natural perspective, warm daylight', 'negative_prompt': 'blur, text', 'defaults_zh': []}
        payload = {'description_zh': '安静的房间，自然透视，暖色日光', 'generation': {'seed_mode': 'fixed', 'seed': 987}}
        with patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}), patch('api.agent._complete', return_value=parsed) as provider:
            first = self.submit(payload)
            self.assertEqual(self.finish(first)['status'], 'succeeded')
            second = self.submit(payload)
            self.assertEqual(self.finish(second)['status'], 'succeeded')
            self.assertEqual(provider.call_count, 1)
        self.assertEqual(self.calls[0], self.calls[1])
        self.assertEqual(self.calls[1]['seed'], 987)

    def test_oversized_prompt_is_recompiled_then_checked_with_chat_template(self):
        long = {'prompt': 'room ' * 600, 'negative_prompt': 'text', 'defaults_zh': []}
        short = {'prompt': 'a quiet room, wooden furniture, warm daylight', 'negative_prompt': 'text', 'defaults_zh': []}
        self.assertFalse(inspect_prompt(long['prompt'])['fits'])
        with patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}), patch('api.agent._complete', side_effect=[long, short]) as provider:
            compiled = agent.compile_prompt('安静的木质房间，温暖日光')
            self.assertTrue(compiled['token_counts']['fits'])
            self.assertEqual(provider.call_count, 2)
            self.assertIn('token', provider.call_args.args[1]['repair']['format_error'])
        with patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}), patch('api.agent._complete', return_value=long) as provider:
            with self.assertRaisesRegex(agent.AgentError, '格式检查'):
                agent.compile_prompt('安静的房间')
            self.assertEqual(provider.call_count, 2)

    def test_api_legacy_defaults_are_frozen_even_without_settings(self):
        with patch.dict(os.environ, {'FLUX_WIDTH': '1024', 'FLUX_HEIGHT': '1024', 'FLUX_STEPS': '4'}):
            settings, params = resolve_parameters()
        self.assertEqual(settings['seed_mode'], 'random')
        self.assertEqual((params['width'], params['height'], params['steps']), (1024, 1024, 4))


if __name__ == '__main__':
    unittest.main(verbosity=2)
