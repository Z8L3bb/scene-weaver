"""Chinese scene discussion and internal English compilation via Alibaba Cloud Model Studio."""
from __future__ import annotations

import hashlib
import http.client
import json
import logging
import os
import re
import ssl
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from api import creative_review as review, creative_state as conversation
from api.creative_specs import REVIEW_PROMPT

ROOT = Path(__file__).resolve().parents[1]
logger = logging.getLogger(__name__)
REQUEST_TIMEOUT = 60
REQUEST_BUDGET = 120
REQUEST_ATTEMPTS = 3


def _load_env():
    # Read the small private configuration on demand so later key rotations do
    # not leave a long-running process using an expired provider credential.
    try:
        content = (ROOT / '.env').read_text(encoding='utf-8')
    except FileNotFoundError:
        return {}
    values = {}
    for raw in content.splitlines():
        if raw.strip() and not raw.lstrip().startswith('#') and '=' in raw:
            key, value = raw.split('=', 1)
            values[key.strip()] = value.strip().strip('\"\'')
    return values


def ai_env():
    env = _load_env()
    return {key: os.environ.get(name, env.get(name, default)) for key, name, default in [
        ('base_url', 'DASHSCOPE_BASE_URL', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
        ('model', 'DASHSCOPE_MODEL', 'deepseek-v4.1-flash'),
        ('api_key', 'DASHSCOPE_API_KEY', ''),
    ]}


def ai_available():
    return bool(ai_env()['api_key'])


from api.creative_specs import SYSTEM_PROMPT, COMPILE_PROMPT


class AgentError(ValueError):
    def __init__(self, message, *, code='agent_unavailable', retryable=False, request_id=''):
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.request_id = request_id

    def details(self):
        return {'code': self.code, 'retryable': self.retryable, 'request_id': self.request_id}


def _extract_json_block(text):
    if not isinstance(text, str):
        return None
    blocks = re.findall(r'```(?:json)?\s*(.*?)\s*```', text, re.S)
    candidates = [*reversed(blocks), text.strip()]
    start, end = text.find('{'), text.rfind('}')
    if start >= 0 and end >= start:
        candidates.append(text[start:end + 1])
    for candidate in candidates:
        try:
            result = json.loads(candidate)
            if isinstance(result, dict):
                return result
        except (ValueError, TypeError):
            pass
    return None


def _provider_failure(error, request_id):
    """Classify failures without exposing provider bodies, credentials or drafts."""
    reason = error.reason if isinstance(error, urllib.error.URLError) else error
    code, message, retryable = 'connection_failed', '成景助手服务连接中断，请稍后重试。', True
    if isinstance(error, urllib.error.HTTPError):
        status = error.code
        if status in {401, 403}:
            code, message, retryable = 'authentication_failed', '成景助手服务授权失败，请检查 API 密钥或账号权限。', False
        elif status == 402:
            code, message, retryable = 'account_unavailable', '成景助手服务账号暂不可用，请检查额度。', False
        elif status == 429:
            code, message = 'rate_limited', '成景助手服务当前请求较多，请稍后重试。'
        elif status == 408:
            code, message = 'request_timeout', '成景助手服务响应超时，请稍后重试。'
        elif status in {500, 502, 503, 504}:
            code, message = 'provider_unavailable', '成景助手服务暂时不可用，请稍后重试。'
        else:
            code, message, retryable = 'request_rejected', f'成景助手服务未接受请求（HTTP {status}），请检查服务配置。', False
    elif isinstance(reason, ssl.SSLCertVerificationError):
        code, message, retryable = 'tls_verification_failed', '成景助手服务安全连接校验失败，请检查网络或证书配置。', False
    elif isinstance(reason, TimeoutError):
        code, message = 'request_timeout', '成景助手服务响应超时，请稍后重试。'
    elif isinstance(reason, PermissionError):
        code, message, retryable = 'connection_denied', '成景助手服务连接被本机拒绝，请检查网络权限。', False
    elif isinstance(error, (ValueError, KeyError, IndexError, TypeError)):
        code, message = 'invalid_response', '成景助手返回的方案格式不完整，请重试或补充想法。'
    return AgentError(message, code=code, retryable=retryable, request_id=request_id)


def _retry_delay(error, attempt):
    delay = 2 ** (attempt - 1)
    if isinstance(error, urllib.error.HTTPError) and error.headers:
        try:
            delay = max(delay, float(error.headers.get('Retry-After', delay)))
        except (ValueError, TypeError):
            pass
    return delay


def _read_completion(response, deadline):
    # read1 returns available data, so a trickling body cannot reset the total budget.
    if not isinstance(response, http.client.HTTPResponse):
        return json.loads(response.read().decode())
    chunks, size = [], 0
    while True:
        review.check_budget()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('completion deadline exceeded')
        socket = getattr(getattr(getattr(response, 'fp', None), 'raw', None), '_sock', None)
        if socket is not None:
            socket.settimeout(min(REQUEST_TIMEOUT, remaining))
        chunk = response.read1(65536)
        if not chunk:
            break
        size += len(chunk)
        if size > 1024 * 1024:
            raise ValueError('completion response too large')
        chunks.append(chunk)
    review.check_budget()
    return json.loads(b''.join(chunks).decode())


def _complete(system, context):
    env = ai_env()
    active_budget = review.check_budget()
    request_id = active_budget['request_id'] if active_budget else uuid.uuid4().hex[:12]
    if not env['api_key']:
        raise AgentError('成景助手暂时不可用，请检查服务连接后重试。', code='missing_api_key', request_id=request_id)
    body = {'model': env['model'], 'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': json.dumps(context, ensure_ascii=False)}], 'max_tokens': 1800 if system == REVIEW_PROMPT else 1400, 'temperature': 0 if system == REVIEW_PROMPT else .6, 'enable_thinking': False}
    data = json.dumps(body).encode()
    started = time.monotonic()
    phase = 'review' if system == REVIEW_PROMPT else 'compile' if system == COMPILE_PROMPT else 'discuss'
    for attempt in range(1, REQUEST_ATTEMPTS + 1):
        validation_reason = ''
        operation_remaining = review.request_budget()
        # Recreate the request because urllib may mutate its proxy/tunnel state.
        request = urllib.request.Request(env['base_url'].rstrip('/') + '/chat/completions', data=data, headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env['api_key']}, method='POST')
        try:
            remaining = max(.1, REQUEST_BUDGET - (time.monotonic() - started))
            with urllib.request.urlopen(request, timeout=min(REQUEST_TIMEOUT, remaining, operation_remaining)) as response:
                payload = _read_completion(response, min(started + REQUEST_BUDGET, active_budget['deadline'] if active_budget else started + REQUEST_BUDGET))
            review.check_budget()
            content = payload['choices'][0]['message']['content']
            parsed = _extract_json_block(content)
            if parsed is None:
                raise ValueError('Invalid completion JSON')
            if system == SYSTEM_PROMPT and review.check_budget() is None:
                try:
                    _validate_design(parsed)
                except ValueError as error:
                    validation_reason = str(error)
                    raise AgentError('成景助手返回的方案格式不完整，请重试或补充想法。', code='invalid_design', retryable=True, request_id=request_id) from error
            if attempt > 1:
                logger.warning('模型服务 request recovered request_id=%s phase=%s attempt=%d elapsed=%.3f', request_id, phase, attempt, time.monotonic() - started)
            return parsed
        except (urllib.error.URLError, OSError, http.client.HTTPException, ValueError, KeyError, IndexError, TypeError) as error:
            failure = error if isinstance(error, AgentError) else _provider_failure(error, request_id)
            delay = _retry_delay(error, attempt)
            remaining = REQUEST_BUDGET - (time.monotonic() - started)
            retry = failure.retryable and attempt < REQUEST_ATTEMPTS and delay < remaining and review.can_retry(delay)
            reason = error.reason if isinstance(error, urllib.error.URLError) else error
            http_status = error.code if isinstance(error, urllib.error.HTTPError) else None
            logger.warning('模型服务 request failed request_id=%s phase=%s attempt=%d code=%s cause=%s http_status=%s validation=%s elapsed=%.3f retry=%s', request_id, phase, attempt, failure.code, type(reason).__name__, http_status, validation_reason, time.monotonic() - started, retry)
            if isinstance(error, urllib.error.HTTPError):
                error.close()
            if not retry:
                raise failure from error
            time.sleep(delay)


def _text(value, name, limit=20000, required=False, chinese=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError(f'{name}格式无效。')
    value = value.strip()
    if chinese and value and not re.search('[\u3400-\u9fff]', value):
        raise ValueError(f'{name}需使用中文。')
    return value


def validate_description(payload):
    return {'description_zh': _text(payload.get('description_zh', ''), '场景描述', required=True), 'negative_zh': _text(payload.get('negative_zh', ''), '排除内容')}


def read_creative(path):
    return conversation.read(path)['creative']


def _history(path):
    return conversation.read(path)['history']


def read_conversation(path):
    record = conversation.read(path)
    return record['creative'], record['history']


def _validate_design(parsed):
    if not isinstance(parsed, dict) or set(parsed) - {'reply', 'description_zh', 'negative_zh', 'summary', 'project_name', 'question', 'options', 'disposition'}:
        raise ValueError('创作输出包含未知字段。')
    disposition = parsed.get('disposition', 'propose')
    if disposition not in {'propose', 'clarify', 'redirect'}: raise ValueError('创作处理类型无效。')
    result = {key: _text(parsed.get(key, ''), label, limit, required, True) for key, label, limit, required in [
        ('reply', '助手回复', 2000, True), ('description_zh', '场景描述', 20000, disposition == 'propose'), ('negative_zh', '排除内容', 20000, False), ('summary', '设计摘要', 240, True), ('question', '设计问题', 180, False),
    ]}
    options = parsed.get('options', [])
    if not isinstance(options, list) or (len(options) != 3 if result['question'] else bool(options)):
        raise ValueError('助手提问需提供三个可选方向。')
    result['options'] = []
    for item in options:
        if not isinstance(item, dict):
            raise ValueError('设计选项格式无效。')
        result['options'].append({'id': uuid.uuid4().hex[:12], 'title': _text(item.get('title'), '方案名称', 40, True, True), 'description': _text(item.get('description'), '方案描述', 400, True, True)})
    if len({item['title'] for item in result['options']}) != len(result['options']):
        raise ValueError('设计方向需要互不重复。')
    result['project_name'] = _project_name(parsed, result['summary'])
    result['disposition'] = disposition
    if disposition == 'redirect' and result['question']: raise ValueError('引回场景时不追加问题。')
    return result


def _project_name(parsed, fallback=''):
    # Older providers may omit the optional title; naming must not lose a draft.
    value = parsed.get('project_name')
    if not isinstance(value, str) or not value.strip() or not re.search('[\u3400-\u9fff]', value):
        value = fallback.splitlines()[0] if fallback.strip() else ''
    return value.strip().strip('“”\"')[:40]


def _discussion_candidate(raw, source):
    candidate = _validate_design(raw)
    if source.get('continue_discussion') is False and candidate['question']:
        raise ValueError('用户已要求直接生成，question和options必须为空，不得继续提问。')
    preserve = candidate['disposition'] in {'clarify', 'redirect'} or source['action'] == 'continue'
    if preserve and (candidate['description_zh'] != source['current_description'] or candidate['negative_zh'] != source['excluded']):
        raise ValueError('澄清、引回和继续提问不能改写已经确认的描述及排除内容。')
    return candidate


def _chat_result(job_id, record, reply, started, request_id):
    current = record['creative']
    return {'ok': True, 'job_id': job_id, 'reply': reply, 'history': record['history'], 'creative': current,
            'description_zh': current['description_zh'], 'negative_zh': current['negative_zh'],
            'prompt_ready': current['ready'], 'status': 'agent_ready' if current['ready'] else 'agent_talking',
            'elapsed_sec': round(time.monotonic() - started, 3), 'model': ai_env()['model'], 'request_id': request_id}


def _sync_project(path, current):
    if not current['description_zh']:
        return
    if (path / 'project.json').exists():
        from api import projects
        # Recoverable projection: creative_state.json remains authoritative.
        try:
            projects.update_project(path, {'draft': {'description_zh': current['description_zh'], 'negative_zh': current['negative_zh']}})
            projects.automatic_name(path, current.get('project_name'))
        except OSError:
            logger.warning('Creative project projection needs recovery')


def chat(job_id, user_message='', history=None, data_dir=None, *, action='discuss', description_zh=None,
         negative_zh=None, option_id=None, creative_revision=None, continue_discussion=True,
         request_id=None, transaction=None):
    from api.jobs import validate_job_id
    from api.execution import file_lock
    import copy
    validate_job_id(job_id)
    path = (data_dir or ROOT / 'data/jobs') / job_id
    if action not in {'discuss', 'refine', 'select'}:
        raise ValueError('讨论操作无效。')
    if not isinstance(continue_discussion, bool):
        raise ValueError('继续讨论参数无效。')
    user_message = _text(user_message, '补充想法', required=action == 'discuss')
    if request_id is None:
        request_id = uuid.uuid4().hex
    if not isinstance(request_id, str) or not request_id or len(request_id) > 128:
        raise ValueError('invalid request_id')
    if creative_revision is not None and (type(creative_revision) is not int or creative_revision < 0):
        raise ValueError('创作修订号无效。')
    submitted = {'message': user_message, 'action': action, 'description_zh': description_zh,
                 'negative_zh': negative_zh, 'option_id': option_id, 'creative_revision': creative_revision,
                 'continue_discussion': continue_discussion}
    input_hash = review.digest(submitted)
    transact = transaction or (lambda create=False: conversation.transaction(path, create))
    started = time.monotonic()
    # This is a per-operation lock, not the project lock. Other edits can proceed.
    # Keep the shared lock namespace compatible with already running processes.
    operation_lock = path.parent / '.agnes-requests' / (review.digest([job_id, request_id]) + '.lock')
    with file_lock(operation_lock, wait=False), review.operation(request_id):
        with transact(True):
            record = conversation.read(path)
            cached = conversation.replay(record, request_id, input_hash)
            if cached is not None:
                _sync_project(path, record['creative'])
                return cached
            if record['instance'] is None:
                record = conversation.write(path, record)
            current = record['creative']
            if creative_revision is not None and creative_revision != current['revision']:
                raise AgentError('方案已更新，请刷新后重新选择或补充想法。', code='stale_context', request_id=request_id)
            expected = conversation.binding(record)
            snapshot = copy.deepcopy(record)
            # Client drafts may bootstrap an empty legacy project, never overwrite a saved intent.
            for name, supplied in [('description_zh', description_zh), ('negative_zh', negative_zh)]:
                if supplied is not None:
                    supplied = _text(supplied, '场景描述' if name == 'description_zh' else '排除内容')
                    if current['revision'] and supplied != current[name]:
                        raise AgentError('方案已更新，请重新打开项目后继续。', code='stale_context', request_id=request_id)
                    if not current['revision']:
                        snapshot['creative'][name] = supplied
            current = snapshot['creative']
            if action == 'select':
                if creative_revision != current['revision']:
                    raise ValueError('这组选项已更新，请刷新后重新选择。')
                option = next((item for item in current['options'] if item['id'] == option_id), None)
                if not option:
                    raise ValueError('所选方向已不可用，请重新选择。')
                description = (current['description_zh'] + '\n补充方向：' + option['title'] + '；' + option['description'] + ('\n补充：' + user_message if user_message else '')).strip()
                _text(description, '场景描述', required=True)
                current.update(description_zh=description, summary=(current['summary'] + ' · ' + option['title'])[-240:],
                               question='', options=[], ready=True, revision=current['revision'] + 1)
                reply = '好，就沿着“' + option['title'] + '”想下去。'
                snapshot['history'].extend([{'role': 'user', 'content': option['title'] + ('，' + user_message if user_message else '')},
                                            {'role': 'assistant', 'content': reply, 'question': '', 'options': []}])
                snapshot['audits'].append({'status': 'user_adopted', 'request_id': request_id, 'option_id': option_id,
                                           'source_revision': creative_revision})
                result = _chat_result(job_id, snapshot, reply, started, request_id)
                conversation.receipt(snapshot, request_id, input_hash, result)
                snapshot = conversation.write(path, snapshot)
                _sync_project(path, current)
                expected = conversation.binding(snapshot)
                if not continue_discussion:
                    return result
        source = {'current_description': current['description_zh'], 'excluded': current['negative_zh'],
                  'message': '' if action == 'select' else user_message, 'action': 'continue' if action == 'select' else action,
                  'round': current['round'], 'recent_history': snapshot['history'][-8:], 'continue_discussion': continue_discussion,
                  'unselected_options': current['options'], 'source_revision': current['revision'],
                  'allowed_defaults': '仅可提出建议，不能把未采纳内容写入确认描述；保留用户明确风格。'}
        try:
            candidate, audit = review.run('scene_discussion', source, SYSTEM_PROMPT,
                                          lambda raw: _discussion_candidate(raw, source), _complete, _review_candidate)
        except ValueError as error:
            if action == 'select':
                reply += ' 暂时未能继续提供建议，你可以补充想法或直接生成。'
                snapshot['history'][-1]['content'] = reply
                result = _chat_result(job_id, snapshot, reply, started, request_id)
            else:
                details = error.details() if isinstance(error, AgentError) else {'code': 'invalid_design', 'retryable': True}
                result = {'ok': False, 'reply': str(error), 'error': details, 'prompt_ready': False,
                          'status': 'agent_unavailable', 'creative': record['creative'], 'history': record['history']}
            with transact(False):
                latest = conversation.read(path)
                if conversation.binding(latest) != expected:
                    raise AgentError('方案已更新，本次旧回复未写入。', code='stale_context', request_id=request_id)
                if action == 'select':
                    latest['history'] = snapshot['history']
                latest['audits'].append(getattr(error, 'audit', {'status': 'failed', 'request_id': request_id,
                    'input_sha256': review.digest(source), 'code': getattr(error, 'code', 'invalid_candidate')}))
                conversation.receipt(latest, request_id, input_hash, result)
                conversation.write(path, latest)
            return result
        current = snapshot['creative']
        reply = candidate.pop('reply')
        disposition = candidate.pop('disposition')
        # Clarification/redirect records a response but cannot update confirmed intent/name/summary.
        if disposition == 'propose' and action != 'select':
            current.update(candidate)
        else:
            current.update(question=candidate['question'], options=candidate['options'])
            if action == 'select':
                current.update(summary=candidate['summary'], project_name=candidate['project_name'])
        current['round'] += 1
        current['revision'] += 1
        current['ready'] = bool(current['description_zh']) and not current['question']
        if action != 'select':
            snapshot['history'].extend([{'role': 'user', 'content': user_message or '继续细化当前场景'}, {'role': 'assistant', 'content': reply}])
        snapshot['history'][-1].update(content=reply, question=current['question'], options=current['options'])
        with transact(False):
            review.check_budget()
            latest = conversation.read(path)
            if conversation.binding(latest) != expected:
                raise AgentError('方案已更新，本次旧回复未写入。', code='stale_context', request_id=request_id)
            # Keep receipts/audits from unrelated completed operations, not their stale copies.
            snapshot['receipts'] = latest['receipts']
            snapshot['audits'] = latest['audits'] + [audit]
            result = _chat_result(job_id, snapshot, reply, started, request_id)
            conversation.receipt(snapshot, request_id, input_hash, result)
            conversation.write(path, snapshot)
            _sync_project(path, current)
        return result


def _review_candidate(capability, source, candidate):
    return review.review_candidate(capability, source, candidate, _complete)


def _compiled_candidate(parsed, source):
    from api.prompt_tokens import inspect_prompt
    from api.image_progress import prompt_keywords
    from api.image_backend import KLEIN
    if not isinstance(parsed, dict) or set(parsed) - {'prompt', 'negative_prompt', 'project_name', 'keywords', 'defaults_zh'}:
        raise ValueError('生成文本包含未知字段。')
    prompt = _text(parsed.get('prompt'), '内部生成文本', 4000, True)
    negative = _text(parsed.get('negative_prompt', ''), '内部排除文本', 4000)
    if re.search('[\u3400-\u9fff]', prompt + negative):
        raise ValueError('内部生成文本需要完整英文。')
    counts = inspect_prompt(prompt, negative)
    if not counts['fits']:
        raise ValueError('超过实际模型 token 预算；忠实压缩重复措辞，不能删除明确要求。')
    defaults = parsed.get('defaults_zh', [])
    if not isinstance(defaults, list) or len(defaults) > 8:
        raise ValueError('默认设计项格式无效。')
    return {'prompt': prompt, 'negative_prompt': negative,
            'keywords': prompt_keywords(parsed.get('keywords', []), prompt, source['description_zh']),
            'token_counts': counts, 'project_name': _project_name(parsed, source['description_zh']),
            'defaults_zh': [_text(item, '默认设计项', 240, True, True) for item in defaults],
            'model': ai_env()['model'], 'compiler_backend': KLEIN, 'source_hash': description_hash(**source)}


def compile_prompt(description_zh, negative_zh=''):
    source = validate_description({'description_zh': description_zh, 'negative_zh': negative_zh})
    candidate, audit = review.run('prompt_compilation', source, COMPILE_PROMPT,
                                  lambda raw: _compiled_candidate(raw, source), _complete, _review_candidate)
    return {**candidate, 'audit': audit}


def description_hash(description_zh, negative_zh=''):
    return hashlib.sha256(json.dumps({'description_zh': description_zh.strip(), 'negative_zh': negative_zh.strip()}, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def last_prompt(job_id, data_dir=None):
    # Compatibility for older conversation JSON blocks.
    for turn in reversed(_history((data_dir or ROOT / 'data/jobs') / job_id)):
        if isinstance(turn, dict) and turn.get('role') == 'assistant':
            parsed = _extract_json_block(turn.get('content', ''))
            if parsed and isinstance(parsed.get('prompt'), str) and parsed['prompt'].strip():
                return parsed
    return None
