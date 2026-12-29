"""Chinese discussion, selection, compilation, and immutable source regressions.

Provider and model output are substituted. Queue, persistence and API are real.
"""
import copy
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api import agent, projects
import api.main as main
from scripts.test_projects import wait_task, write_scene


def design(message='木屋场景', question=True):
    return {'reply': '我们可以从环境方向开始选择。' if question else '描述已经完整，可以直接生成。', 'description_zh': message, 'negative_zh': '不要人物', 'summary': message[:80], 'question': '你希望木屋位于什么环境？' if question else '', 'options': [
        {'title': '湖畔木屋', 'description': '大窗朝向湖面，柔和晨光'},
        {'title': '森林木屋', 'description': '树林环绕，壁炉暖光'},
        {'title': '山间木屋', 'description': '开阔山景，清爽明亮'},
    ] if question else []}


class Discussion(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.path = self.root / 'one'
        self.mock = patch('api.agent._complete', return_value=design()).start()
        patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}).start()
        def generate(system, context):
            result = copy.deepcopy(self.mock.return_value)
            if context.get('action') == 'continue':
                result.update(description_zh=context['current_description'], negative_zh=context['excluded'])
            return result
        self.mock.side_effect = generate

    def tearDown(self):
        patch.stopall()
        self.temp.cleanup()

    def test_three_suggestions_are_not_applied_until_selected(self):
        first = agent.chat('one', '木屋场景', data_dir=self.root)
        self.assertTrue(first['ok'])
        self.assertEqual(len(first['creative']['options']), 3)
        self.assertNotIn('prompt', first)
        self.assertNotIn('湖畔', first['description_zh'])
        option = first['creative']['options'][1]
        selected = agent.chat('one', data_dir=self.root, action='select', option_id=option['id'], creative_revision=first['creative']['revision'])
        self.assertIn('森林木屋', selected['description_zh'])
        self.assertNotIn('湖畔', selected['description_zh'])
        self.assertNotIn('山间', selected['description_zh'])
        self.assertEqual(selected['negative_zh'], '不要人物')
        self.assertFalse(selected['prompt_ready'])
        self.assertEqual(len(selected['creative']['options']), 3)
        self.assertEqual(self.mock.call_count, 2, 'Adoption should ask the agent for the next useful detail')
        self.assertEqual(self.mock.call_args.args[1]['action'], 'continue')
        self.assertIn('森林木屋', self.mock.call_args.args[1]['current_description'])
        with self.assertRaisesRegex(ValueError, '已更新'):
            agent.chat('one', data_dir=self.root, action='select', option_id=option['id'], creative_revision=1)

    def test_complete_description_has_no_forced_questions(self):
        self.mock.return_value = design('湖畔木屋室内，窗边椅子，雨天暖光', False)
        result = agent.chat('one', '湖畔木屋室内，窗边椅子，雨天暖光', data_dir=self.root)
        self.assertTrue(result['prompt_ready'])
        self.assertEqual(result['creative']['options'], [])
        self.assertEqual(agent.read_creative(self.path), result['creative'])
        self.assertEqual(len(agent._history(self.path)), 2)

    def test_selection_and_supplement_commit_once_without_more_questions_for_generation(self):
        first = agent.chat('one', '木屋', data_dir=self.root)
        selected = agent.chat('one', '窗外下雨，屋内暖光', data_dir=self.root, action='select', option_id=first['creative']['options'][0]['id'], creative_revision=first['creative']['revision'], continue_discussion=False)
        self.assertIn('湖畔木屋', selected['description_zh'])
        self.assertEqual(selected['description_zh'].count('窗外下雨，屋内暖光'), 1)
        self.assertNotIn('森林木屋', selected['description_zh'])
        self.assertTrue(selected['prompt_ready'])
        self.assertEqual(selected['creative']['options'], [])
        self.assertEqual(self.mock.call_count, 1)
        self.assertEqual(selected['history'][-2]['content'], '湖畔木屋，窗外下雨，屋内暖光')
        self.assertEqual(selected['history'][1]['question'], first['creative']['question'])
        with self.assertRaisesRegex(ValueError, '继续讨论参数'):
            agent.chat('one', '木屋', data_dir=self.root, continue_discussion='false')

    def test_discussion_keeps_agent_suggestions_after_two_rounds(self):
        agent.chat('one', '木屋', data_dir=self.root)
        result = agent.chat('one', '调整为窗边视角', data_dir=self.root)
        self.assertFalse(result['prompt_ready'])
        self.assertEqual(len(result['creative']['options']), 3)
        result = agent.chat('one', '再调整一下光线', data_dir=self.root)
        self.assertFalse(result['prompt_ready'])
        self.assertEqual(len(result['creative']['options']), 3)
        self.assertEqual(result['creative']['round'], 3)

    def test_adoption_is_preserved_when_next_question_provider_fails(self):
        first = agent.chat('one', '木屋', data_dir=self.root)
        self.mock.side_effect = agent.AgentError('连接暂时不可用')
        result = agent.chat('one', data_dir=self.root, action='select', option_id=first['creative']['options'][0]['id'], creative_revision=first['creative']['revision'])
        self.assertTrue(result['ok'])
        self.assertIn('湖畔木屋', result['description_zh'])
        self.assertEqual(result['creative']['options'], [])
        self.assertTrue(result['prompt_ready'])
        self.assertEqual(agent.read_creative(self.path), result['creative'])
        self.assertIn('暂时未能继续', result['reply'])
        self.assertEqual(len(agent._history(self.path)), 4)

    def test_malformed_provider_response_preserves_previous_design_and_history(self):
        first = agent.chat('one', '木屋', data_dir=self.root)
        before = (self.path / 'chat_history.json').read_bytes()
        for bad in (dict(design(), options=[]), dict(design(), description_zh=['坏格式']), dict(design(), summary='English only'), dict(design(), options=[design()['options'][0]] * 3)):
            self.mock.return_value = bad
            result = agent.chat('one', '新的补充', data_dir=self.root)
            self.assertFalse(result['ok'])
            self.assertEqual(agent.read_creative(self.path), first['creative'])
            self.assertEqual((self.path / 'chat_history.json').read_bytes(), before)
        self.assertIsNone(agent._extract_json_block('[1,2]'))

    def test_transport_failure_returns_diagnostics_and_preserves_saved_discussion(self):
        first = agent.chat('one', '木屋', data_dir=self.root)
        before = (self.path / 'chat_history.json').read_bytes()
        self.mock.side_effect = agent.AgentError('爱思服务连接中断，请稍后重试。', code='connection_failed', retryable=True, request_id='probe-123')
        result = agent.chat('one', '窗外下雨', data_dir=self.root)
        self.assertFalse(result['ok'])
        self.assertEqual(result['error'], {'code': 'connection_failed', 'retryable': True, 'request_id': 'probe-123'})
        self.assertEqual(agent.read_creative(self.path), first['creative'])
        self.assertEqual((self.path / 'chat_history.json').read_bytes(), before)

    def test_internal_prompt_is_validated_and_bound_to_chinese_source(self):
        self.mock.return_value = {'prompt': 'cabin interior, warm light', 'negative_prompt': 'people', 'defaults_zh': ['清晰空间构图']}
        result = agent.compile_prompt('木屋室内', '不要人物')
        self.assertEqual(result['source_hash'], agent.description_hash('木屋室内', '不要人物'))
        self.assertNotEqual(result['source_hash'], agent.description_hash('湖畔木屋', '不要人物'))
        for prompt in ('中文场景', '', ['wrong']):
            self.mock.return_value = {'prompt': prompt}
            with self.assertRaises(ValueError):
                agent.compile_prompt('木屋')


class CreativeAPI(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.compile_calls = []
        self.image_calls = []
        self.fail_compile = False
        self.fail_image = False
        self.gate = None
        self.started = threading.Event()
        self.patches = [patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}), patch.object(main, 'DATA_DIR', self.root), patch('api.agent._complete', side_effect=self.complete), patch('api.task_operations.generate_image_for_job', side_effect=self.image), patch('api.task_operations.run_scene_for_job', side_effect=self.scene)]
        for item in self.patches:
            item.start()
        self.client = TestClient(main.app).__enter__()
        self.job = self.client.post('/projects', json={}).json()['job_id']

    def tearDown(self):
        if self.gate:
            self.gate.set()
        self.client.__exit__(None, None, None)
        for item in reversed(self.patches):
            item.stop()
        self.temp.cleanup()

    def complete(self, system, context):
        if system == agent.SYSTEM_PROMPT:
            return dict(design(context.get('message') or context['current_description']), project_name='窗边的木屋', negative_zh=context['excluded'] if context.get('action') == 'continue' else '不要人物')
        self.compile_calls.append(copy.deepcopy(context))
        self.started.set()
        if self.gate:
            self.gate.wait(3)
        if self.fail_compile:
            raise agent.AgentError('创作助手暂时未能完成整理')
        return {'prompt': 'cabin interior ' + str(len(self.compile_calls)), 'negative_prompt': 'people', 'defaults_zh': ['清晰构图'], 'project_name': '雨中的湖畔木屋'}

    def image(self, job_id, prompt, **kwargs):
        self.image_calls.append((prompt, kwargs['negative_prompt']))
        if self.fail_image:
            self.fail_image = False
            return {'status': 'failed', 'result': {'error': 'test first image attempt failed'}}
        Image.new('RGB', (512, 512), (50, 100, len(self.image_calls))).save(kwargs['data_dir'] / job_id / 'image.png')
        return {'status': 'image_ready', 'stage': 'image_ready'}

    def scene(self, job_id, **kwargs):
        write_scene(kwargs['data_dir'] / job_id)
        return {'status': 'scene_ready'}

    def saved(self):
        return self.client.get(f'/jobs/{self.job}/state').json()

    def submit(self, payload):
        response = self.client.post(f'/jobs/{self.job}/image', json=payload)
        self.assertEqual(response.status_code, 202, response.text)
        return wait_task(self.client, response.json())

    def test_direct_generate_returns_immediately_and_shows_compilation_phase(self):
        self.gate = threading.Event()
        started = time.monotonic()
        response = self.client.post(f'/jobs/{self.job}/image', json={'description_zh': '木屋', 'negative_zh': '不要人物'})
        self.assertEqual(response.status_code, 202)
        self.assertLess(time.monotonic() - started, .5)
        self.assertTrue(self.started.wait(1))
        task = self.client.get('/tasks/' + response.json()['task_id']).json()
        self.assertEqual(task['phase'], 'compiling_prompt')
        self.assertFalse(self.saved()['image_ready'])
        self.gate.set()
        final = wait_task(self.client, response.json())
        self.assertEqual(final['status'], 'succeeded')
        self.assertEqual(self.compile_calls, [{'description_zh': '木屋', 'negative_zh': '不要人物'}])
        self.assertEqual(self.image_calls, [('cabin interior 1', 'people')])
        version = self.saved()['versions'][0]
        self.assertEqual(version['description_zh'], '木屋')
        self.assertEqual(version['prompt'], 'cabin interior 1')

    def test_discussion_recovers_and_direct_generate_never_applies_unselected_options(self):
        chat = self.client.post(f'/jobs/{self.job}/chat', json={'message': '木屋'}).json()
        self.assertEqual(self.saved()['creative'], chat['creative'])
        self.assertEqual(self.saved()['draft']['description_zh'], '木屋')
        self.assertEqual(self.client.get(f'/jobs/{self.job}/chat/prompt').json()['description_zh'], '木屋')
        self.submit({'description_zh': '木屋', 'negative_zh': '不要人物'})
        self.assertEqual(self.compile_calls[0]['description_zh'], '木屋')
        self.assertEqual(self.saved()['creative']['options'], [])
        stale = self.client.post(f'/jobs/{self.job}/chat', json={'action': 'select', 'option_id': chat['creative']['options'][0]['id'], 'creative_revision': chat['creative']['revision']})
        self.assertEqual(stale.status_code, 400)

    def test_chat_api_returns_transport_error_without_overwriting_project_draft(self):
        self.client.post(f'/jobs/{self.job}/chat', json={'message': '木屋'})
        before = self.saved()
        with patch('api.agent._complete', side_effect=agent.AgentError('爱思服务响应超时，请稍后重试。', code='request_timeout', retryable=True, request_id='probe-456')):
            response = self.client.post(f'/jobs/{self.job}/chat', json={'message': '窗外下雨'})
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertFalse(result['ok'])
        self.assertEqual(result['error']['code'], 'request_timeout')
        self.assertEqual(result['error']['request_id'], 'probe-456')
        saved = self.saved()
        for field in ['draft', 'creative', 'chat_history', 'versions']:
            self.assertEqual(saved[field], before[field])

    def test_auto_name_updates_but_manual_name_is_preserved(self):
        self.client.post(f'/jobs/{self.job}/chat', json={'message': '木屋'})
        self.assertEqual(self.saved()['name'], '窗边的木屋')
        self.assertEqual(self.saved()['name_source'], 'auto')
        self.submit({'description_zh': '湖畔木屋，雨天'})
        self.assertEqual(self.saved()['name'], '雨中的湖畔木屋')
        self.client.post(f'/jobs/{self.job}/project', json={'name': '我的安静角落'})
        self.assertEqual(self.saved()['name_source'], 'user')
        self.client.post(f'/jobs/{self.job}/chat', json={'message': '森林木屋'})
        self.submit({'description_zh': '森林木屋'})
        self.assertEqual(self.saved()['name'], '我的安静角落')

    def test_selected_suggestion_with_supplement_generates_without_another_agent_round(self):
        first = self.client.post(f'/jobs/{self.job}/chat', json={'message': '木屋'}).json()
        selected = self.client.post(f'/jobs/{self.job}/chat', json={'action': 'select', 'message': '窗外下雨', 'option_id': first['creative']['options'][1]['id'], 'creative_revision': first['creative']['revision'], 'continue_discussion': False})
        self.assertEqual(selected.status_code, 200)
        text = selected.json()['description_zh']
        self.assertEqual(text.count('窗外下雨'), 1)
        self.assertIn('森林木屋', text)
        self.assertNotIn('湖畔木屋', text)
        self.submit({'description_zh': text, 'negative_zh': selected.json()['negative_zh']})
        self.assertEqual(self.compile_calls[0]['description_zh'], text)
        self.assertEqual(self.saved()['versions'][0]['description_zh'], text)

    def test_selected_direction_is_saved_before_next_question_and_survives_provider_failure(self):
        first = self.client.post(f'/jobs/{self.job}/chat', json={'message': '木屋'}).json()
        def next_question(system, context):
            self.assertEqual(context['action'], 'continue')
            draft = projects.load_project(self.root / self.job)['draft']
            self.assertIn('森林木屋', draft['description_zh'])
            raise agent.AgentError('测试下一问题连接失败')
        with patch('api.agent._complete', side_effect=next_question):
            result = self.client.post(f'/jobs/{self.job}/chat', json={'action': 'select', 'option_id': first['creative']['options'][1]['id'], 'creative_revision': first['creative']['revision']}).json()
        self.assertTrue(result['ok'])
        self.assertIn('森林木屋', self.saved()['draft']['description_zh'])
        self.assertEqual(self.saved()['creative']['options'], [])
        self.assertIn('暂时未能继续', result['reply'])

    def test_compile_failure_retains_old_image_and_chinese_draft_and_retry_succeeds(self):
        first = self.submit({'prompt': 'legacy cabin'})
        old = self.saved()['versions'][0]
        old_bytes = self.client.get(old['image_url']).content
        self.fail_compile = True
        failed = self.submit({'description_zh': '湖畔木屋'})
        self.assertEqual(failed['status'], 'failed')
        self.assertIn('整理失败', failed['error']['message'])
        self.assertEqual(self.saved()['current_image_version'], first['version_id'])
        self.assertEqual(self.saved()['draft']['description_zh'], '湖畔木屋')
        self.assertEqual(self.client.get(old['image_url']).content, old_bytes)
        self.assertEqual(len(self.image_calls), 1)
        self.fail_compile = False
        retried = self.client.post('/tasks/' + failed['task_id'] + '/retry', json={})
        self.assertEqual(wait_task(self.client, retried.json())['status'], 'succeeded')

    def test_image_retry_reuses_compilation_but_new_chinese_edit_recompiles(self):
        self.fail_image = True
        failed = self.submit({'description_zh': '木屋', 'negative_zh': '不要人物'})
        retry = self.client.post('/tasks/' + failed['task_id'] + '/retry', json={})
        final = wait_task(self.client, retry.json())
        self.assertEqual(final['status'], 'succeeded')
        self.assertEqual(final['version_id'], failed['version_id'])
        self.assertEqual(len(self.compile_calls), 1)
        self.submit({'description_zh': '木屋，增加雨天暖光', 'negative_zh': '不要人物'})
        self.assertEqual(len(self.compile_calls), 2)
        self.assertIn('雨天', self.compile_calls[-1]['description_zh'])
        self.assertEqual(self.saved()['versions'][0]['description_zh'], '木屋')
        self.assertNotEqual(self.saved()['versions'][0]['prompt'], self.saved()['versions'][1]['prompt'])

    def test_chinese_generated_source_stays_bound_through_scene_and_new_image(self):
        first = self.submit({'description_zh': '湖畔木屋'})
        scene = self.client.post(f'/jobs/{self.job}/reconstruct', json={'image_version': first['version_id'], 'particle_budget': 0})
        final = wait_task(self.client, scene.json())
        self.assertEqual(final['status'], 'succeeded')
        self.submit({'description_zh': '森林木屋'})
        saved = self.saved()
        old_scene = next(v for v in saved['versions'] if v['version_id'] == final['version_id'])
        self.assertEqual(old_scene['source_image_version'], first['version_id'])
        self.assertTrue(saved['scene_stale'])
        self.assertTrue(old_scene['validation']['ok'])

    def test_invalid_description_or_mixed_internal_prompt_does_not_create_version(self):
        for payload in ({'description_zh': ''}, {'description_zh': []}, {'description_zh': '木屋', 'negative_zh': []}, {'description_zh': '木屋', 'prompt': 'stale English'}):
            response = self.client.post(f'/jobs/{self.job}/image', json=payload)
            self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(self.saved()['versions'], [])


if __name__ == '__main__':
    unittest.main(verbosity=2)
