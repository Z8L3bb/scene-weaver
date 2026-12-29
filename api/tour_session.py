"""Version-bound vision tour sessions shared by the demo and workbench."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import threading
import uuid
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import JSONResponse
from PIL import Image

from api.storage import now
from api.tour_agent import TourError, decode_frame, validate_state, validate_experience
from api.tour_visit import request_visit, validate_visit, VISIT_DURATION_MS, MAX_LIVE_FRAMES, OBSERVATION_CUTOFF_MS


class VisitSessions:
    def __init__(self, directory, provider=request_visit):
        self.directory = Path(directory)
        self.provider = provider
        self.attempts = {}
        self.sources = {}
        self.lock = threading.Lock()

    def source(self, scene):
        path = Path(scene.get('_image_path') or scene['_path'] / 'image.png')
        stat = path.stat()
        signature = (str(path), stat.st_mtime_ns, stat.st_size)
        with self.lock:
            if signature in self.sources:
                return self.sources[signature]
        asset = path.read_bytes()
        with Image.open(io.BytesIO(asset)) as original:
            image = original.convert('RGB'); image.thumbnail((320, 320))
            buffer = io.BytesIO(); image.save(buffer, 'JPEG', quality=85)
        raw = buffer.getvalue()
        result = {'raw': raw, 'frame': 'data:image/jpeg;base64,' + base64.b64encode(raw).decode(), 'metadata': {'asset_sha256': hashlib.sha256(asset).hexdigest(), 'input_sha256': hashlib.sha256(raw).hexdigest(), 'input_dimensions': image.size}}
        with self.lock:
            if len(self.sources) >= 64:
                self.sources.pop(next(iter(self.sources)))
            self.sources[signature] = result
        return result

    def identity(self, scene, body):
        try:
            if body['scene_id'] != scene['id']:
                raise ValueError('观察画面与所选场景版本不一致')
            return str(uuid.UUID(body['session_id']))
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            raise HTTPException(400, str(error)) from error

    def claim(self, scene, session, frame_id):
        with self.lock:
            seen = self.attempts.setdefault(session, {'scene': scene['id'], 'frames': set()})
            if seen['scene'] != scene['id'] or frame_id in seen['frames']:
                raise HTTPException(409, '该版本的观察请求已提交')
            seen['frames'].add(frame_id)
            if len(self.attempts) > 256:
                self.attempts.pop(next(iter(self.attempts)))

    def record(self, scene, session, frame_id, context, source, frame=None):
        directory = self.directory / 'visit-sessions' / session
        with self.lock:
            directory.mkdir(parents=True, exist_ok=True)
            if not (directory / 'source.jpg').exists():
                (directory / 'source.jpg').write_bytes(source['raw'])
            if frame is not None:
                (directory / f'frame-{frame_id}.jpg').write_bytes(frame)
        return directory, {'session_id': session, 'scene_id': scene['id'], 'frame_id': frame_id, 'context': context, 'time': now()}

    def append(self, directory, record):
        with self.lock:
            with (directory / 'events.jsonl').open('a', encoding='utf-8') as handle:
                handle.write(json.dumps(record, ensure_ascii=False) + '\n')

    def envelope(self, scene, session, frame_id, result):
        return {**result, 'scene_id': scene['id'], 'session_id': session, 'frame_id': frame_id}

    def prepare(self, scene, body):
        session = self.identity(scene, body)
        try:
            source = self.source(scene)
        except (ValueError, OSError) as error:
            raise HTTPException(400, '该场景的重建源图暂时无法读取') from error
        self.claim(scene, session, 0)
        context = {'phase': 'source-preparation', 'session_id': session, 'remaining_ms': VISIT_DURATION_MS, 'previous_focus': None, 'source_image': source['metadata']}
        directory, record = self.record(scene, session, 0, context, source)
        try:
            # Each playback is a new model session, including repeated visits
            # to the same image/geometry. Only encoded source pixels are reused.
            result = self.provider(None, context, source)
            result = {**result, **validate_visit(result)}
            record.update(result, ok=True)
        except (TourError, ValueError, KeyError, TypeError) as error:
            record.update(ok=False, error=error.message if isinstance(error, TourError) else '源图预分析暂未完成')
            self.append(directory, record)
            return JSONResponse({'detail': record['error']}, status_code=error.status if isinstance(error, TourError) else 502)
        self.append(directory, record)
        return self.envelope(scene, session, 0, result)

    def decide(self, scene, body):
        session = self.identity(scene, body)
        try:
            frame_id = body['frame_id']
            if isinstance(frame_id, bool) or not isinstance(frame_id, int) or not 1 <= frame_id <= MAX_LIVE_FRAMES:
                raise ValueError(f'本次浏览最多支持{MAX_LIVE_FRAMES}次画面观察')
            phase = body['phase']
            if phase not in {'distant', 'entering', 'inside'}:
                raise ValueError('观察阶段无效')
            elapsed = body['elapsed_ms']
            if isinstance(elapsed, bool) or not isinstance(elapsed, (int, float)) or not math.isfinite(elapsed) or not 0 <= elapsed <= OBSERVATION_CUTOFF_MS:
                raise ValueError('本段观察时间已过期')
            step = body.get('current_step')
            if step is not None and (isinstance(step, bool) or not isinstance(step, int) or not 0 <= step <= 2):
                raise ValueError('当前动作序号无效')
            progress = body.get('current_step_progress')
            if progress is not None and (isinstance(progress,bool) or not isinstance(progress,(int,float)) or not math.isfinite(progress) or not 0<=progress<=1):
                raise ValueError('当前观察进度无效')
            completed = body.get('completed_observations',[])
            if not isinstance(completed,list) or len(completed)>36:
                raise ValueError('已观察目标无效')
            for observation in completed:
                if not isinstance(observation,dict) or observation.get('mode') not in {'look','walk','pause','detail','observe','approach'} or not isinstance(observation.get('label'),str) or not 1<=len(observation['label'])<=60:
                    raise ValueError('已观察目标无效')
                for key in ('u','v'):
                    value=observation.get(key)
                    if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or not 0<=value<=1:
                        raise ValueError('已观察目标无效')
            entry_mode = body.get('entry_mode','distant')
            exploration_start = body.get('exploration_start_ms',11800)
            if entry_mode not in {'distant','inside'} or exploration_start != (1000 if entry_mode=='inside' else 11800):
                raise ValueError('观察入口无效')
            focus = 1 / scene['camera']['disparity'][1]
            state = validate_state(body['state'], focus, back_ratio=5 if phase in {'distant', 'entering'} else 1)
            anchor = validate_state(body['entry_anchor'], focus)
            raw, dimensions = decode_frame(body['frame'])
            experience, _ = validate_experience({'depth': body['depth']}, focus)
            previous = validate_visit(body['previous_decision']) if body.get('previous_decision') else None
            source = self.source(scene)
        except (ValueError, KeyError, TypeError, OSError) as error:
            raise HTTPException(400, str(error)) from error
        self.claim(scene, session, frame_id)
        context = {'scene': scene['title'], 'session_id': session, 'phase': phase, 'elapsed_ms': elapsed, 'remaining_ms': VISIT_DURATION_MS - elapsed, 'entry_mode': entry_mode, 'exploration_start_ms': exploration_start, 'state': state, 'entry_anchor': anchor, 'focus': focus, 'depth': experience['depth'], 'previous_focus': previous.get('focus') if previous else None, 'previous_decision': previous, 'current_step': step, 'current_step_progress': progress, 'completed_observations': completed, 'input_dimensions': dimensions, 'input_sha256': hashlib.sha256(raw).hexdigest(), 'source_image': source['metadata']}
        directory, record = self.record(scene, session, frame_id, context, source, raw)
        try:
            result = self.provider(body['frame'], context, source)
            result = {**result, **validate_visit(result)}
            record.update(result, ok=True)
        except (TourError, ValueError, KeyError, TypeError) as error:
            record.update(ok=False, error=error.message if isinstance(error, TourError) else '实时观察决定未通过校验')
            self.append(directory, record)
            return JSONResponse({'detail': record['error']}, status_code=error.status if isinstance(error, TourError) else 502)
        self.append(directory, record)
        return self.envelope(scene, session, frame_id, result)
