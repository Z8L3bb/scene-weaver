"""Exercise actual AI service transport, retries and diagnostics without the network."""
import http.client
import io
import json
import ssl
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api import agent


def completion(payload=None):
    response = MagicMock()
    response.__enter__.return_value = response
    content = {'reply': '一起想象这个空间。', 'description_zh': '湖畔木屋', 'negative_zh': '', 'summary': '湖畔木屋', 'question': '', 'options': []}
    response.read.return_value = json.dumps(payload if payload is not None else {'choices': [{'message': {'content': json.dumps(content, ensure_ascii=False)}}]}).encode()
    return response


def http_error(status, headers=None):
    return urllib.error.HTTPError('https://provider.test/v1/chat/completions', status, 'provider rejected request', headers or {}, io.BytesIO(b'private provider response'))


class AgentTransport(unittest.TestCase):
    def setUp(self):
        self.env = {'base_url': 'https://provider.test/v1', 'model': 'test-model', 'api_key': 'secret-test-api-key'}
        self.patches = [patch.object(agent, 'ai_env', return_value=self.env), patch.object(agent.urllib.request, 'urlopen'), patch.object(agent.time, 'sleep'), patch.object(agent.time, 'monotonic', return_value=0)]
        self.config, self.urlopen, self.sleep, self.clock = [item.start() for item in self.patches]
        self.addCleanup(patch.stopall)

    def call(self):
        return agent._complete(agent.SYSTEM_PROMPT, {'message': 'private Chinese draft'})

    def test_ssl_disconnect_recovers_without_changing_request_or_disabling_tls(self):
        self.urlopen.side_effect = [urllib.error.URLError(ssl.SSLEOFError('connection interrupted')), completion()]
        with self.assertLogs('api.agent', level='WARNING') as logs:
            result = self.call()
        self.assertEqual(result['reply'], '一起想象这个空间。')
        self.assertEqual(self.urlopen.call_count, 2)
        self.sleep.assert_called_once_with(1)
        first, second = [call.args[0] for call in self.urlopen.call_args_list]
        self.assertIsNot(first, second)
        self.assertEqual(first.data, second.data)
        self.assertEqual(first.get_header('Authorization'), 'Bearer secret-test-api-key')
        self.assertEqual(self.urlopen.call_args.kwargs, {'timeout': 60})
        self.assertIn('cause=SSLEOFError', '\n'.join(logs.output))
        self.assertIn('recovered', '\n'.join(logs.output))

    def test_timeout_and_incomplete_http_response_recover(self):
        for error in [TimeoutError('timed out'), urllib.error.URLError(TimeoutError('timed out')), http.client.IncompleteRead(b'partial'), http.client.RemoteDisconnected('closed')]:
            with self.subTest(error=type(error).__name__):
                self.urlopen.reset_mock()
                self.urlopen.side_effect = [error, completion()]
                self.assertIn('reply', self.call())
                self.assertEqual(self.urlopen.call_count, 2)

    def test_retries_stop_after_three_failures_with_specific_diagnostics(self):
        self.urlopen.side_effect = urllib.error.URLError(ssl.SSLEOFError('secret-test-api-key private Chinese draft'))
        with self.assertLogs('api.agent', level='WARNING') as logs, self.assertRaises(agent.AgentError) as caught:
            self.call()
        self.assertEqual(self.urlopen.call_count, 3)
        self.assertEqual([call.args[0] for call in self.sleep.call_args_list], [1, 2])
        self.assertEqual(caught.exception.code, 'connection_failed')
        self.assertTrue(caught.exception.retryable)
        self.assertTrue(caught.exception.request_id)
        self.assertIn('连接中断', str(caught.exception))
        self.assertNotIn('secret-test-api-key', '\n'.join(logs.output))
        self.assertNotIn('private Chinese draft', '\n'.join(logs.output))

    def test_authentication_and_other_permanent_failures_are_not_retried(self):
        errors = [(http_error(401), 'authentication_failed'), (http_error(403), 'authentication_failed'), (http_error(402), 'account_unavailable'), (http_error(400), 'request_rejected'), (urllib.error.URLError(ssl.SSLCertVerificationError('untrusted certificate')), 'tls_verification_failed'), (urllib.error.URLError(PermissionError('denied')), 'connection_denied')]
        for error, code in errors:
            with self.subTest(code=code):
                self.urlopen.reset_mock()
                self.sleep.reset_mock()
                self.urlopen.side_effect = error
                with self.assertRaises(agent.AgentError) as caught:
                    self.call()
                self.assertEqual(caught.exception.code, code)
                self.assertFalse(caught.exception.retryable)
                self.assertEqual(self.urlopen.call_count, 1)
                self.sleep.assert_not_called()
                if isinstance(error, urllib.error.HTTPError):
                    self.assertTrue(error.fp.closed)

    def test_retryable_http_errors_and_retry_after(self):
        for status in [408, 429, 500, 502, 503, 504]:
            with self.subTest(status=status):
                self.urlopen.reset_mock()
                self.sleep.reset_mock()
                self.urlopen.side_effect = [http_error(status, {'Retry-After': '5'}), completion()]
                self.assertIn('reply', self.call())
                self.sleep.assert_called_once_with(5)
                self.assertEqual(self.urlopen.call_count, 2)

    def test_long_rate_limit_wait_does_not_hold_chat_indefinitely(self):
        self.urlopen.side_effect = http_error(429, {'Retry-After': '300'})
        with self.assertRaises(agent.AgentError) as caught:
            self.call()
        self.assertEqual(caught.exception.code, 'rate_limited')
        self.assertEqual(self.urlopen.call_count, 1)
        self.sleep.assert_not_called()

    def test_retry_window_and_socket_timeout_are_bounded(self):
        elapsed = [0]
        self.clock.side_effect = lambda: elapsed[0]

        def timeout(*args, **kwargs):
            elapsed[0] += kwargs['timeout']
            raise TimeoutError('timed out')

        self.urlopen.side_effect = timeout
        self.sleep.side_effect = lambda seconds: elapsed.__setitem__(0, elapsed[0] + seconds)
        with self.assertRaises(agent.AgentError) as caught:
            self.call()
        self.assertEqual(caught.exception.code, 'request_timeout')
        self.assertEqual([call.kwargs['timeout'] for call in self.urlopen.call_args_list], [60, 59])
        self.assertEqual(self.urlopen.call_count, 2)

    def test_malformed_or_missing_completion_recovers(self):
        bad_json = completion()
        bad_json.read.return_value = b'not JSON'
        for response in [bad_json, completion({'choices': []}), completion({'choices': [{'message': {'content': '{"reply":'}}]}), completion({'choices': [{'message': {'content': None}}]})]:
            with self.subTest(response=response):
                self.urlopen.reset_mock()
                self.urlopen.side_effect = [response, completion()]
                self.assertIn('reply', self.call())
                self.assertEqual(self.urlopen.call_count, 2)

    def test_persistent_invalid_response_has_distinct_error_code(self):
        self.urlopen.return_value = completion({'choices': []})
        with self.assertRaises(agent.AgentError) as caught:
            self.call()
        self.assertEqual(caught.exception.code, 'invalid_response')
        self.assertEqual(self.urlopen.call_count, 3)

    def test_incomplete_design_is_retried_before_reaching_chat(self):
        incomplete = completion({'choices': [{'message': {'content': json.dumps({'reply': '一起想象这个空间。'}, ensure_ascii=False)}}]})
        self.urlopen.side_effect = [incomplete, completion()]
        with self.assertLogs('api.agent', level='WARNING') as logs:
            result = self.call()
        self.assertEqual(result['description_zh'], '湖畔木屋')
        self.assertEqual(self.urlopen.call_count, 2)
        self.assertIn('code=invalid_design', '\n'.join(logs.output))
        self.assertIn('validation=场景描述格式无效', '\n'.join(logs.output))

    def test_missing_api_key_does_not_attempt_network(self):
        self.env['api_key'] = ''
        with self.assertRaises(agent.AgentError) as caught:
            self.call()
        self.assertEqual(caught.exception.code, 'missing_api_key')
        self.urlopen.assert_not_called()

    def test_compilation_uses_same_retry_handling(self):
        self.urlopen.side_effect = [http_error(503), completion()]
        with self.assertLogs('api.agent', level='WARNING') as logs:
            agent._complete(agent.COMPILE_PROMPT, {'description_zh': '木屋'})
        self.assertIn('phase=compile', '\n'.join(logs.output))
        self.assertEqual(self.urlopen.call_count, 2)

    def test_recovered_chat_commits_only_one_round(self):
        self.urlopen.side_effect = [urllib.error.URLError(ssl.SSLEOFError('closed')), completion(), completion({'choices': [{'message': {'content': json.dumps({'verdict': 'pass', 'issues': []})}}]})]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            result = agent.chat('test', '湖畔木屋', data_dir=root)
            self.assertTrue(result['ok'])
            self.assertEqual(result['creative']['revision'], 1)
            self.assertEqual(result['creative']['round'], 1)
            self.assertEqual(len(result['history']), 2)
            self.assertEqual(agent._history(root/'test'), result['history'])
            self.assertEqual(agent.read_creative(root/'test'), result['creative'])
        self.assertEqual(self.urlopen.call_count, 3)


if __name__ == '__main__':
    unittest.main(verbosity=2)
