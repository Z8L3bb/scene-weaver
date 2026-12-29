"""Provider migration, credential isolation and request format contracts."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api import agent
from scripts.test_agent_transport import completion


class AIConfiguration(unittest.TestCase):
    def test_removed_provider_settings_never_supply_credentials_or_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.env').write_text('AGNES_TEXT_API_KEY=new-key-in-old-field\nAGNES_TEXT_BASE_URL=https://old-provider.invalid/v1\n')
            with patch.object(agent, 'ROOT', root), patch.dict(os.environ, {}, clear=True):
                config = agent.ai_env()
            self.assertEqual(config['api_key'], '')
            self.assertEqual(config['base_url'], 'https://dashscope.aliyuncs.com/compatible-mode/v1')
            self.assertEqual(config['model'], 'deepseek-v4.1-flash')

    def test_saved_credentials_refresh_without_using_cached_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / '.env'
            with patch.object(agent, 'ROOT', root), patch.dict(os.environ, {}, clear=True):
                path.write_text('DASHSCOPE_API_KEY=first-key\nDASHSCOPE_MODEL=first-model\n')
                self.assertEqual(agent.ai_env()['api_key'], 'first-key')
                path.write_text('DASHSCOPE_API_KEY=second-key\nDASHSCOPE_MODEL=second-model\n')
                self.assertEqual(agent.ai_env()['api_key'], 'second-key')
                self.assertEqual(agent.ai_env()['model'], 'second-model')

    def test_explicit_process_configuration_overrides_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.env').write_text('DASHSCOPE_API_KEY=file-key\n')
            with patch.object(agent, 'ROOT', root), patch.dict(os.environ, {'DASHSCOPE_API_KEY': 'process-key'}, clear=True):
                self.assertEqual(agent.ai_env()['api_key'], 'process-key')

    def test_server_loader_does_not_pin_file_credentials_in_process_environment(self):
        from scripts import start_server
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / '.env'
            path.write_text('DASHSCOPE_API_KEY=first-key\nSCENE_USER_LOGIN_REQUIRED=0\n')
            with patch.object(agent, 'ROOT', root), patch.object(start_server, 'ROOT', root), patch.dict(os.environ, {}, clear=True):
                start_server.load_local_environment()
                self.assertNotIn('DASHSCOPE_API_KEY', os.environ)
                self.assertEqual(os.environ['SCENE_USER_LOGIN_REQUIRED'], '0')
                self.assertEqual(agent.ai_env()['api_key'], 'first-key')
                path.write_text('DASHSCOPE_API_KEY=second-key\n')
                self.assertEqual(agent.ai_env()['api_key'], 'second-key')

    def test_text_requests_use_dashscope_non_thinking_parameter(self):
        config = {'api_key': 'test-key', 'model': 'deepseek-v4.1-flash', 'base_url': 'https://dashscope.aliyuncs.com/compatible-mode/v1'}
        with patch.object(agent, 'ai_env', return_value=config), patch.object(agent.urllib.request, 'urlopen', return_value=completion()) as transport:
            agent._complete(agent.SYSTEM_PROMPT, {'message': '湖畔木屋'})
        request = transport.call_args.args[0]
        body = json.loads(request.data)
        self.assertEqual(request.full_url, config['base_url'] + '/chat/completions')
        self.assertIs(body['enable_thinking'], False)
        self.assertNotIn('chat_template_kwargs', body)


if __name__ == '__main__':
    unittest.main()
