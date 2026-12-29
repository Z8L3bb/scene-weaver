"""One authoritative atomic record for intent, history, audits and receipts."""
from contextlib import contextmanager
import copy
import json
import logging
import uuid

from api.execution import file_lock
from api.storage import atomic_json
from api.creative_review import digest

logger = logging.getLogger(__name__)


def empty_creative():
    return {'schema_version': 1, 'revision': 0, 'round': 0, 'description_zh': '', 'negative_zh': '',
            'summary': '', 'question': '', 'options': [], 'ready': False}


def read(path):
    target = path / 'creative_state.json'
    if target.exists():
        record = json.loads(target.read_text())
        if (not isinstance(record, dict) or record.get('schema_version') != 1
                or not isinstance(record.get('creative'), dict) or not isinstance(record.get('history'), list)
                or not isinstance(record.get('receipts'), dict) or not isinstance(record.get('audits'), list)
                or not isinstance(record.get('instance'), str)):
            raise ValueError('项目创作记录损坏，请恢复备份后重试。')
        return record
    creative, history = empty_creative(), []
    for name in ('creative.json', 'chat_history.json'):
        try:
            value = json.loads((path / name).read_text())
            if name == 'creative.json' and isinstance(value, dict) and value.get('schema_version') == 1:
                creative = value
            elif name == 'chat_history.json' and isinstance(value, list):
                history = value
        except (OSError, ValueError):
            pass
    return {'schema_version': 1, 'instance': None, 'creative': creative, 'history': history, 'audits': [], 'receipts': {}}


def binding(record):
    return digest({key: record[key] for key in ('instance', 'creative', 'history')})


def write(path, record):
    if not path.is_dir():
        raise ValueError('项目已删除，旧回复不会重新创建项目。')
    record = copy.deepcopy(record)
    record['instance'] = record['instance'] or uuid.uuid4().hex
    atomic_json(path / 'creative_state.json', record)
    # These files are compatibility projections, never authoritative after migration.
    for name, value in [('creative.json', record['creative']), ('chat_history.json', record['history'])]:
        try:
            atomic_json(path / name, value)
        except OSError:
            logger.warning('Creative compatibility projection needs recovery file=%s', name)
    return record


@contextmanager
def transaction(path, create=False):
    # Older processes must contend on the same lock while serving existing data.
    with file_lock(path.parent / '.agnes-locks' / (path.name + '.lock')):
        if create:
            path.mkdir(parents=True, exist_ok=True)
        if not path.is_dir():
            raise ValueError('项目已删除，旧回复不会重新创建项目。')
        yield path


def replay(record, request_id, input_hash):
    receipt = record['receipts'].get(request_id)
    if receipt is None:
        return None
    if receipt['input_hash'] != input_hash:
        raise ValueError('request_id 已被不同的对话请求使用。')
    result = copy.deepcopy(receipt['result'])
    result['history'] = copy.deepcopy(record['history'][:receipt['history_count']])
    return result


def receipt(record, request_id, input_hash, result):
    result = {key: value for key, value in result.items() if key != 'history'}
    record['receipts'][request_id] = {'input_hash': input_hash, 'history_count': len(record['history']), 'result': copy.deepcopy(result)}


def set_creative(path, creative):
    """Caller holds the project's execution lock (generation version creation)."""
    record = read(path)
    record['creative'] = creative
    return write(path, record)
