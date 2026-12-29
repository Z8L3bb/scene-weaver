"""Vision-based camera decisions for the independent tour demo."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import time
import urllib.error
import urllib.request
from dataclasses import dataclass

from PIL import Image

from api.agent import _extract_json_block, ai_env

SYSTEM = '''你是成景助手，负责让用户以第一人称从自己的二维图片进入已有的三维重建空间，体验缓慢前进、边走边环顾。你会看到明确标注的源图、当前真实3D渲染，以及首轮左右转头和前进的真实探测视角。根据这些图像和重建深度摘要选择行进方向、实际可见的左右关注点与停留节奏，不按场景名称套固定路线。
源图用于理解主体、前景、远景和纵深；当前渲染及探测视角用于检查构图和重建缺口。depth_ratio_grid是源图坐标中的估计深度/focus，不是可通行地图；背景颜色比例只是一项画面代理指标，暗色物体也可能被误判。以实际图像为主，不虚构背面、遮挡后内容、地面可通行性、真实米数或碰撞检测。
图中以水面、悬崖或无可辨认行进区域为主时，选择站定pause环顾，style可为observe；不能因为渲染完整就认为地面可行走，更不能描述成踏入湖面或走进悬空区域。
allow_entry=true且提供entry_candidates时，首次plan必须包含entry字段：source、near或far。near/far分别是相对源视角后退0.08/0.18*focus、保持高度和镜头的真实外侧试探图；不是虚构的门外、墙外或建筑背面。根据候选图的主体和缺口选择起点：far完整则优先far，远侧破损则near，都不可用则source。画面以水面/悬崖为主、无法判断可行进时选择source并pause观察。选定near/far后相机会在源图遮罩下就位，路线从该实际起点累积前进。先面向前方缓慢接近，以前两步0.06至0.08*focus产生可见进入感，再在后续步中环顾实际可见内容；不要一开始左右摆头。具体步长和方向由图片决定，不承诺走出重建范围。allow_entry=false或已有路线时entry必须为source，它表示从当前实际姿态继续，不会重置到源图，也不得再次瞬移到外侧。
首次决定必须replace并给出3至4步第一人称路线，style为walk；若真实试探显示前进明显破损，可用observe和pause环顾。选择源图中实际可见的关注点focus（u,v为源图左上原点的归一化坐标）。身体body与视线gaze分开控制。body.heading_deg是相对原始相机的水平行进方向，默认保持0；转头不会改变身体前进方向。body.forward_ratio为沿身体方向前进量，right_ratio为沿身体方向横移量，不随目光变化；保持身体高度不变，不飞行、不忽高忽低。gaze.yaw_deg是相对身体朝向的目光偏角，正值看左、负值看右；pitch_deg正值向上看。
通用动作primitive为walk（身体缓慢移动，同时允许环顾）、pause（身体forward/right均为0，目光可继续观察）。画面完整时优先连续前进，选择左右实际可见的内容进行较明显但平滑的环顾，最后回看前方。正常环顾建议左右6至10度、每步身体前进0.04至0.06*focus；避免只有1度摆动或长时间几乎不动。每步5至10秒，头部转向约2秒，身体平滑持续移动。目光方向和顺序必须根据图像决定；左右试探出现缺口时相应缩小角度，不能为了摆头而暴露破损。不要机械左右往复，reason说明实际在看什么。
有current_plan时，正在执行的路线如果主体完整、移动有意义且尚未完成，优先continue，让它执行到后续步骤。不要因为当前尚未到达目标就重新追加同方向位移。出现明显缺口、主体偏离、clipped限制，或路线complete后，才replace调整或规划下一段。持续循环，完成一段后继续探索可见内容，不声称整个导览结束。避免频繁左右反转。
位移只是focus的一小部分，描述应为“朝主体靠近、观察层次”，不能声称已经穿过整个空间、到达窗前或真的行走在湖面上。关注点的估计深度如果远大于位移比例，更不能把它当作可以抵达的位置。complete表示这段路线的时间窗口结束，不表示到达关注点。
state是截图时刻实际位置；previous_result.end是实际已到达位置，current_motion.target是正在靠近的目标；current_plan.stage_index说明正在执行哪步。continue不会重置路线或速度；replace的新路线从回复到达时的实际位置开始，各步骤目标累积计算。
输入state角度为弧度，输出body/gaze角度为度。heading最多正负8度、gaze.yaw最多正负12度、pitch最多正负4度；每步forward最多正负0.08、right最多正负0.025，duration_ms为5000至10000。负forward表示沿身体方向微退，不代表转头后向视线后方漂移。first-person步骤不输出旧的delta_yaw_deg等字段。
总范围相对原始相机为yaw正负18度、pitch正负6度、panX/panY正负0.10*focus、dolly从-0.20*focus至0.24*focus。位置与转头都有边界，不能改变镜头缩放。先看探测反馈，再决定前进与转头；靠近边界时调整或返回，避免长时间抵着边界。身体方向变化要小，不绕主体飞行，不承诺所有图片都能自由行走。
只输出一个JSON，不输出Markdown、内部推理。observation、reason、title、focus.label简短中文。replace格式：
{"directive":"replace","observation":"当前真实画面中的内容","reason":"为何这样边走边看","plan":{"title":"这段体验的目的","style":"walk","entry":"far","focus":{"label":"实际可见的关注点","u":0.5,"v":0.5},"steps":[{"primitive":"walk","reason":"先朝前方主体接近","body":{"heading_deg":0,"forward_ratio":0.08,"right_ratio":0},"gaze":{"yaw_deg":0,"pitch_deg":0},"duration_ms":6000},{"primitive":"walk","reason":"继续走入可见空间","body":{"heading_deg":0,"forward_ratio":0.08,"right_ratio":0},"gaze":{"yaw_deg":0,"pitch_deg":0},"duration_ms":6000},{"primitive":"walk","reason":"靠近后看左侧可见内容","body":{"heading_deg":0,"forward_ratio":0.05,"right_ratio":0},"gaze":{"yaw_deg":8,"pitch_deg":0},"duration_ms":6000},{"primitive":"walk","reason":"继续前进并看右侧可见内容","body":{"heading_deg":0,"forward_ratio":0.05,"right_ratio":0},"gaze":{"yaw_deg":-8,"pitch_deg":0},"duration_ms":6000}]}}
以上数值只是格式示例，必须根据图片选择内容、方向与动作。continue格式：{"directive":"continue","observation":"当前画面变化","reason":"为何继续当前路线","plan":null}。'''


@dataclass
class TourError(Exception):
    message: str
    status: int = 502
    retry_after: float | None = None


def _number(value, name, low, high):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f'{name}超出允许范围')
    return value


def validate_state(value, focus, *, back_ratio=1):
    if not isinstance(value, dict):
        raise ValueError('相机状态无效')
    bounds = {'yaw': (-math.pi, math.pi), 'pitch': (-math.pi / 2, math.pi / 2), 'panX': (-focus, focus), 'panY': (-focus, focus), 'dolly': (-back_ratio*focus, focus), 'zoom': (.8, 2.5)}
    return {name: _number(value.get(name), name, *limits) for name, limits in bounds.items()}


def decode_frame(value):
    prefix = 'data:image/jpeg;base64,'
    if not isinstance(value, str) or not value.startswith(prefix) or len(value) > 1_000_000:
        raise ValueError('请提交不超过1MB的JPEG画布截图')
    try:
        raw = base64.b64decode(value[len(prefix):], validate=True)
        with Image.open(io.BytesIO(raw)) as im:
            if im.format != 'JPEG' or min(im.size) < 64 or max(im.size) > 768:
                raise ValueError('截图尺寸须在64至768像素之间')
            dimensions = im.size
            im.verify()
    except (OSError, SyntaxError, base64.binascii.Error) as error:
        raise ValueError('截图格式无效') from error
    return raw, dimensions


def validate_action(value):
    if not isinstance(value, dict) or value.get('action') not in {'move', 'hold'}:
        raise ValueError('导览动作格式无效')
    result = {'action': value['action']}
    for name in ('observation', 'reason'):
        text = value.get(name)
        if not isinstance(text, str) or not text.strip() or len(text) > 180:
            raise ValueError('导览说明格式无效')
        result[name] = text.strip()
    if value.get('body') is not None or value.get('gaze') is not None:
        if value.get('primitive') not in {'walk', 'pause'} or value['action'] != 'move': raise ValueError('第一人称动作无效')
        body, gaze = value.get('body'), value.get('gaze')
        if not isinstance(body, dict) or not isinstance(gaze, dict): raise ValueError('身体与视线格式无效')
        result['body'] = {name: _number(body.get(name), name, -limit, limit) for name, limit in [('heading_deg', 8), ('forward_ratio', .08), ('right_ratio', .025)]}
        result['gaze'] = {name: _number(gaze.get(name), name, -limit, limit) for name, limit in [('yaw_deg', 12), ('pitch_deg', 4)]}
        result['primitive'] = value['primitive']
        result['duration_ms'] = int(_number(value.get('duration_ms'), 'duration_ms', 5000, 10000))
        if result['primitive'] == 'pause' and any(result['body'][name] != 0 for name in ('forward_ratio', 'right_ratio')): raise ValueError('停步时身体不能移动')
        return result
    for name, limit in [('delta_yaw_deg', 4), ('delta_pitch_deg', 3), ('right_ratio', .02), ('up_ratio', .02), ('forward_ratio', .025)]:
        result[name] = _number(value.get(name), name, -limit, limit)
    result['duration_ms'] = int(_number(value.get('duration_ms'), 'duration_ms', 2000, 4500))
    if result['action'] == 'hold' and any(result[name] != 0 for name in ('delta_yaw_deg', 'delta_pitch_deg', 'right_ratio', 'up_ratio', 'forward_ratio')):
        raise ValueError('保持视角时不能包含移动')
    return result


def _text(value, name, limit=180):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f'{name}格式无效')
    return value.strip()


def validate_plan(value, observation=None):
    if not isinstance(value, dict) or value.get('style') not in {'walk', 'enter', 'parallax', 'observe'}:
        raise ValueError('空间路线格式无效')
    focus = value.get('focus')
    if not isinstance(focus, dict): raise ValueError('空间关注点无效')
    focus = {'label': _text(focus.get('label'), '关注点', 100), 'u': _number(focus.get('u'), 'u', 0, 1), 'v': _number(focus.get('v'), 'v', 0, 1)}
    steps = value.get('steps')
    if not isinstance(steps, list) or not 2 <= len(steps) <= 4: raise ValueError('空间路线步骤无效')
    normalized = []
    for step in steps:
        if not isinstance(step, dict) or step.get('primitive') not in {'approach', 'slide', 'look', 'retreat', 'hold', 'walk', 'pause'}: raise ValueError('空间路线动作无效')
        primitive = step['primitive']
        action = validate_action({**step, 'action': 'hold' if primitive == 'hold' else 'move', 'observation': observation or step.get('observation')})
        if action.get('body'):
            normalized.append(action)
            continue
        valid = {'approach': action['forward_ratio'] > 0, 'retreat': action['forward_ratio'] < 0, 'slide': action['right_ratio'] != 0 or action['up_ratio'] != 0, 'look': action['delta_yaw_deg'] != 0 or action['delta_pitch_deg'] != 0, 'hold': action['action'] == 'hold'}
        if not valid[primitive]: raise ValueError('空间路线动作与方向不一致')
        normalized.append({**action, 'primitive': primitive})
    if value['style'] == 'walk' and any('body' not in step for step in normalized): raise ValueError('第一人称路线缺少身体与视线动作')
    if any('body' in step for step in normalized) and any('body' not in step for step in normalized): raise ValueError('第一人称路线不能混用旧动作')
    result = {'title': _text(value.get('title'), '路线名称', 100), 'style': value['style'], 'focus': focus, 'steps': normalized}
    if 'entry' in value:
        if value['entry'] not in {'source', 'near', 'far'}: raise ValueError('进入起点无效')
        if value['entry'] != 'source' and any('body' not in step for step in normalized): raise ValueError('进入路线需要第一人称动作')
        result['entry'] = value['entry']
    return result


def validate_director(value, context):
    if not isinstance(value, dict) or value.get('directive') not in {'replace', 'continue'}: raise ValueError('空间规划决定无效')
    observation = _text(value.get('observation'), '观察')
    reason = _text(value.get('reason'), '理由')
    if value['directive'] == 'replace':
        if context.get('allow_entry') is True and (context.get('experience') or {}).get('entry_candidates') and 'entry' not in (value.get('plan') or {}):
            raise ValueError('首次路线必须明确选择真实进入起点')
        plan = validate_plan(value.get('plan'), observation)
        if plan.get('entry', 'source') != 'source':
            candidates = (context.get('experience') or {}).get('entry_candidates', [])
            if context.get('allow_entry') is not True or context.get('current_plan') or not any(item['name'] == plan['entry'] for item in candidates):
                raise ValueError('进入起点未经本轮真实视角验证')
        action = plan['steps'][0]
    else:
        current = context.get('current_plan')
        if not current or current['complete'] or value.get('plan') is not None: raise ValueError('没有可继续的空间路线')
        plan = None
        action = validate_action(context['current_motion']['action'])
    return {'directive': value['directive'], 'observation': observation, 'reason': reason, 'plan': plan, 'action': action}


def validate_experience(value, focus, origin=None):
    if not isinstance(value, dict): raise ValueError('空间观察信息无效')
    depth = value.get('depth')
    if not isinstance(depth, dict) or depth.get('columns') != 8 or depth.get('rows') != 6: raise ValueError('空间深度网格无效')
    grid = depth.get('depth_ratio_grid')
    if not isinstance(grid, list) or len(grid) != 48: raise ValueError('空间深度网格无效')
    depth = {'columns': 8, 'rows': 6, 'depth_ratio_grid': [None if item is None else _number(item, '估计深度', 0, 1e6) for item in grid], 'sample_count': _number(depth.get('sample_count'), '采样数量', 0, 50000), **{key: None if depth.get(key) is None else _number(depth[key], key, 0, 1e6) for key in ('near_ratio', 'median_ratio', 'far_ratio')}}
    probes = value.get('probes', [])
    if not isinstance(probes, list) or len(probes) > 3: raise ValueError('试探视角无效')
    normalized, images = [], []
    for probe in probes:
        if not isinstance(probe, dict) or probe.get('name') not in {'left', 'right', 'forward'}: raise ValueError('试探视角名称无效')
        raw, dimensions = decode_frame(probe.get('frame'))
        normalized.append({'name': probe['name'], 'state': validate_state(probe.get('state'), focus), 'coverage': validate_coverage(probe.get('coverage')), 'input_dimensions': dimensions, 'input_sha256': hashlib.sha256(raw).hexdigest()})
        images.append({'kind': 'probe', 'name': probe['name'], 'frame': probe['frame'], 'raw': raw})
    candidates = value.get('entry_candidates', [])
    if not isinstance(candidates, list) or len(candidates) > 2: raise ValueError('进入试探视角无效')
    entries = []
    for item in candidates:
        if not isinstance(item, dict) or item.get('name') not in {'near', 'far'} or any(entry['name'] == item['name'] for entry in entries): raise ValueError('进入试探名称无效')
        state = validate_state(item.get('state'), focus)
        if origin is None: raise ValueError('进入试探缺少原始姿态')
        ratio = -.08 if item['name'] == 'near' else -.18
        expected = {**origin, 'dolly': origin['dolly'] + ratio * focus}
        if any(abs(state[key] - expected[key]) > 1e-7 for key in expected): raise ValueError('进入试探须保持高度与镜头，仅向后退')
        raw, dimensions = decode_frame(item.get('frame'))
        entries.append({'name': item['name'], 'state': state, 'coverage': validate_coverage(item.get('coverage')), 'input_dimensions': dimensions, 'input_sha256': hashlib.sha256(raw).hexdigest()})
        images.append({'kind': 'entry', 'name': item['name'], 'frame': item['frame'], 'raw': raw})
    return {'depth': depth, 'probes': normalized, 'entry_candidates': entries}, images


def validate_coverage(value):
    if not isinstance(value, dict): raise ValueError('画面覆盖信息无效')
    return {key: _number(value.get(key), key, 0, 1) for key in ('background_fraction', 'edge_background_fraction', 'center_background_fraction')}


def validate_current_plan(value):
    if value is None: return None
    if not isinstance(value, dict) or not isinstance(value.get('complete'), bool): raise ValueError('当前路线无效')
    plan = validate_plan(value.get('plan'))
    index = value.get('stage_index')
    if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(plan['steps']): raise ValueError('当前路线步骤无效')
    return {'id': _text(value.get('id'), '路线编号', 100), 'plan': plan, 'stage_index': index, 'elapsed_ms': _number(value.get('elapsed_ms'), '路线进度', 0, 86400000), 'complete': value['complete']}


def request_decision(frame, context, *, timeout=30):
    env = ai_env()
    if not env['api_key']:
        raise TourError('模型服务 尚未配置连接，请检查本地服务设置。', 503)
    content = [{'type': 'text', 'text': json.dumps({key: value for key, value in context.items() if not key.startswith('_')}, ensure_ascii=False)}]
    if context.get('_source_frame'):
        content.extend([{'type': 'text', 'text': '图1：用户的源图。关注点u/v按此图定位。'}, {'type': 'image_url', 'image_url': {'url': context['_source_frame']}}])
    content.extend([{'type': 'text', 'text': '当前真实3D渲染，state对应这一帧。'}, {'type': 'image_url', 'image_url': {'url': frame}}])
    for probe in context.get('_probe_frames', []):
        content.extend([{'type': 'text', 'text': f"首轮实际试探视角：{probe['name']}，姿态及覆盖信息见experience。"}, {'type': 'image_url', 'image_url': {'url': probe['frame']}}])
    for entry in context.get('_entry_frames', []):
        content.extend([{'type': 'text', 'text': f"真实外侧进入候选：{entry['name']}，较远处观察已重建空间；对应experience.entry_candidates，不代表门外的新环境。"}, {'type': 'image_url', 'image_url': {'url': entry['frame']}}])
    body = {
        'model': env['model'],
        'messages': [
            {'role': 'system', 'content': SYSTEM},
            {'role': 'user', 'content': content},
        ],
        'temperature': .2, 'max_tokens': 1400, 'enable_thinking': False,
    }
    request = urllib.request.Request(env['base_url'].rstrip('/') + '/chat/completions', data=json.dumps(body).encode(), headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env['api_key']}, method='POST')
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read())
        content = payload['choices'][0]['message']['content']
        decision = validate_director(_extract_json_block(content), context)
    except urllib.error.HTTPError as error:
        if error.code in {401,403}:
            raise TourError('模型服务 账号访问受限，智能浏览将使用本地导览。', 503) from error
        if error.code == 429:
            try:
                retry = float(error.headers.get('Retry-After', '15'))
                if not math.isfinite(retry): retry = 15
            except ValueError:
                retry = 15
            raise TourError('模型服务 请求频率受限，稍后可继续导览。', 429, max(8, min(120, retry))) from error
        raise TourError(f'模型服务 暂未完成观察（HTTP {error.code}），稍后重试。') from error
    except (TimeoutError, OSError) as error:
        raise TourError('模型服务 观察超时或连接中断，稍后重试。', 504) from error
    except (ValueError, KeyError, IndexError, TypeError) as error:
        raise TourError('模型服务 返回的动作未通过校验，稍后重新观察。') from error
    usage = payload.get('usage') or {}
    return {
        **decision, 'elapsed_sec': round(time.monotonic() - started, 3), 'model': env['model'],
        'provider_id': payload.get('id'),
        'usage': {name: usage[name] for name in ('prompt_tokens', 'completion_tokens', 'total_tokens') if name in usage},
        'input_sha256': hashlib.sha256(base64.b64decode(frame.split(',', 1)[1])).hexdigest(),
    }
