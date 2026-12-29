"""Reusable image-driven opening profiles; inference never blocks scene entry."""
from __future__ import annotations

import hashlib
import json
import urllib.request
from pathlib import Path

from api.agent import _extract_json_block, ai_env
from api.storage import atomic_json
from api.tour_agent import _number, _text

PROFILE_VERSION = 1
SYSTEM = '''为用户的图片设计一段4.6秒的进入3D空间开场。只看源图，尚未看到重建几何，不能承诺地面可通行或抵达某处。开场先跨过图像画框、接近可见层次，再短暂看一个实际可见关注点，最后回正停稳。输出JSON：{"forward_ratio":0.06,"yaw_deg":4,"focus":{"label":"可见关注点","u":0.5,"v":0.5},"reason":"简短中文"}。forward_ratio为相机向前位移/focus，范围0至0.10；yaw_deg范围-6至6，正值向左。水面、悬崖、没有可辨认地面或近景遮挡密集时forward_ratio为0，转头也应保守。左右方向依据可见内容选择，不套固定场景路线。只输出上述JSON，不输出内部推理。'''


def validate_profile(value):
    if not isinstance(value, dict) or not isinstance(value.get('focus'), dict): raise ValueError('进入方案无效')
    focus = value['focus']
    return {'forward_ratio': _number(value.get('forward_ratio'), '进入距离', 0, .10), 'yaw_deg': _number(value.get('yaw_deg'), '环顾方向', -6, 6), 'focus': {'label': _text(focus.get('label'), '关注点', 100), 'u': _number(focus.get('u'), 'u', 0, 1), 'v': _number(focus.get('v'), 'v', 0, 1)}, 'reason': _text(value.get('reason'), '进入目的')}


def cache_identity(scene, source):
    # Source and calibrated geometry version both participate in cache reuse.
    ply = (scene['_path'] / 'scene.ply').stat()
    value = {'image': source['metadata']['asset_sha256'], 'camera': scene['camera'], 'scene_bytes': ply.st_size, 'scene_mtime_ns': ply.st_mtime_ns, 'model': ai_env()['model'], 'profile_version': PROFILE_VERSION}
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def read_profile(directory, key):
    try:
        record = json.loads((Path(directory) / f'{key}.json').read_text())
        if record.get('key') != key or not record.get('provider_id'): return None
        return {**record, 'profile': validate_profile(record['profile'])}
    except (OSError, ValueError, KeyError, TypeError): return None


def write_profile(directory, key, profile, *, model, provider_id, source_sha256, origin):
    record = {'key': key, 'profile': validate_profile(profile), 'model': model, 'provider_id': provider_id, 'source_sha256': source_sha256, 'origin': origin}
    atomic_json(Path(directory) / f'{key}.json', record)
    return record


def profile_from_plan(plan):
    steps = plan['steps']
    forward = sum(max(0, item.get('body', {}).get('forward_ratio', 0)) for item in steps)
    turn = next((item['gaze']['yaw_deg'] for item in steps if item.get('gaze', {}).get('yaw_deg')), 0)
    return validate_profile({'forward_ratio': min(.10, forward), 'yaw_deg': max(-6, min(6, turn)), 'focus': plan['focus'], 'reason': plan['title']})


def request_profile(source):
    env = ai_env()
    if not env['api_key']: raise ValueError('模型服务 尚未配置')
    body = {'model': env['model'], 'messages': [{'role': 'system', 'content': SYSTEM}, {'role': 'user', 'content': [{'type': 'text', 'text': '这是实际源图，请为这张图设计紧凑进入动作。'}, {'type': 'image_url', 'image_url': {'url': source['frame']}}]}], 'max_tokens': 350, 'temperature': .2, 'enable_thinking': False}
    request = urllib.request.Request(env['base_url'].rstrip('/') + '/chat/completions', data=json.dumps(body).encode(), headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env['api_key']}, method='POST')
    with urllib.request.urlopen(request, timeout=30) as response: payload = json.loads(response.read())
    return {'profile': validate_profile(_extract_json_block(payload['choices'][0]['message']['content'])), 'model': env['model'], 'provider_id': _text(payload['id'], '模型请求编号', 250)}
