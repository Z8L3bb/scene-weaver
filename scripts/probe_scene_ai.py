"""Real Model Studio checks without starting or restarting the website."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api import agent
from api.assets import read_camera
from api.tour_opening import OpeningPlans
from api.tour_session import VisitSessions


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--warm-selected', action='store_true')
    parser.add_argument('--output', default=str(ROOT / 'evidence/qwen_migration_20261020'))
    args = parser.parse_args()
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    config = agent.ai_env()
    if not config['api_key']:
        raise SystemExit('Missing DASHSCOPE_API_KEY')
    receipt = json.loads((ROOT / 'output/classic-textbook-scenes/20261019/production.json').read_text())
    by_id = {row['job_id']: row for row in receipt['projects']}
    selected = [by_id[job] for job in receipt['published_order']]
    plans = OpeningPlans(ROOT / 'data/tour')
    report = {'provider': 'Alibaba Cloud Model Studio', 'model': config['model'], 'base_url': config['base_url'],
              'website_server_started_or_restarted': False, 'checks': {}, 'openings': []}

    def save():
        (out / 'integration.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')

    def spec(row):
        target = ROOT / 'data/jobs' / row['job_id'] / 'versions' / row['scene_version']
        assert hashlib.sha256((target / 'image.png').read_bytes()).hexdigest() == row['source_sha256']
        return {'job_id': row['job_id'], 'source_version_id': row['image_version'],
                'scene_id': row['job_id'] + ':' + row['scene_version'], '_path': target,
                '_image_path': target / 'image.png', 'camera': read_camera(target / 'scene_camera.json')}

    try:
        first = spec(selected[0])
        image = plans.source(first)
        body = {'model': config['model'], 'enable_thinking': False, 'temperature': 0, 'max_tokens': 300,
                'messages': [{'role': 'user', 'content': [
                    {'type': 'text', 'text': '请只按实际图片输出JSON：{"description":"一句中文描述","objects":["图中可见物体"]}。不要根据课文名猜测。'},
                    {'type': 'image_url', 'image_url': {'url': image['frame']}}]}]}
        request = urllib.request.Request(config['base_url'].rstrip('/') + '/chat/completions',
                                        data=json.dumps(body).encode(),
                                        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + config['api_key']}, method='POST')
        began = time.monotonic()
        with urllib.request.urlopen(request, timeout=35) as response:
            payload = json.load(response)
        answer = agent._extract_json_block(payload['choices'][0]['message']['content'])
        assert isinstance(answer, dict) and answer.get('description') and len(answer.get('objects', [])) >= 3
        report['checks']['vision'] = {'passed': True, 'source_sha256': image['asset_sha256'], 'provider_id': payload['id'],
                                       'returned_model': payload.get('model'), 'answer': answer, 'usage': payload.get('usage'),
                                       'seconds': round(time.monotonic() - began, 3)}
        save()
        print('PASS actual textbook image understanding', flush=True)

        with tempfile.TemporaryDirectory(prefix='scene-ai-migration-') as directory:
            discussion = agent.chat('ai-migration-check',
                '我想走进少年闰土的月夜瓜田。深蓝夜空、圆月、沙地西瓜、戴银项圈的少年握钢叉，怀旧课本插画风，不要文字和水印。',
                data_dir=Path(directory))
            assert discussion['ok'] and discussion['model'] == config['model']
            report['checks']['creative_discussion'] = {'passed': True, 'model': discussion['model'],
                'reply': discussion['reply'], 'description': discussion['creative']['description_zh']}
            compiled = agent.compile_prompt(discussion['creative']['description_zh'], discussion['creative']['negative_zh'])
            assert compiled['model'] == config['model'] and compiled['prompt']
            report['checks']['prompt_compilation'] = {'passed': True, 'model': compiled['model'], 'compiler_backend': compiled['compiler_backend']}
        save()
        print('PASS actual creative discussion and prompt compilation', flush=True)

        visits = VisitSessions(out / 'tour')
        scene = {'id': first['scene_id'], 'title': selected[0]['title'], 'camera': first['camera'],
                 '_path': first['_path'], '_image_path': first['_image_path']}
        prepared = visits.prepare(scene, {'scene_id': scene['id'], 'session_id': str(uuid.uuid4())})
        if not isinstance(prepared, dict):
            raise RuntimeError('Visit preparation failed: ' + prepared.body.decode())
        assert prepared['provider_id'] and prepared['model'] == config['model']
        report['checks']['tour_preparation'] = {'passed': True, 'scene_id': scene['id'],
            'provider_id': prepared['provider_id'], 'model': prepared['model'],
            'directive': prepared.get('directive'), 'steps': len(prepared.get('steps', []))}
        save()
        print('PASS actual tour preparation with independent visual review', flush=True)

        def warm(row):
            scene_spec = spec(row)
            for attempt in range(2):
                try:
                    value = plans.ensure(scene_spec, background=False)
                    assert value['status'] == 'ready' and value['model'] == config['model']
                    return {'job_id': row['job_id'], 'title': row['title'], 'passed': True,
                            'model': value['model'], 'provider_id': value['provider_id'],
                            'review_provider_id': value['review']['provider_id'],
                            'scene_key': value['scene_key'], 'source_key': value['key'],
                            'source_sha256': value['source_binding']['source_sha256'], 'profile': value['profile']}
                except Exception:
                    if attempt == 1:
                        raise

        rows = selected if args.warm_selected else selected[:1]
        with ThreadPoolExecutor(max_workers=2) as workers:
            for result in workers.map(warm, rows):
                report['openings'].append(result)
                save()
                print('PASS opening', result['title'], flush=True)
        report['passed'] = True
        report['deployment_status'] = 'validated; existing website process needs user-controlled restart'
        save()
    except Exception as error:
        report['passed'] = False
        message = getattr(error, 'message', str(error)).replace(config['api_key'], '[REDACTED]')
        report['error'] = {'type': type(error).__name__, 'message': message}
        if isinstance(error, urllib.error.HTTPError):
            report['error']['http_status'] = error.code
        save()
        raise SystemExit(message)
    finally:
        plans.pool.shutdown(wait=True)


if __name__ == '__main__':
    main()
