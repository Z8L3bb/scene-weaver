"""Run current regressions with isolated data; never starts the website or models."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from node_runtime import node_environment

ROOT = Path(__file__).resolve().parents[1]
GROUPS = {
    'tasks': ['test_tasks.py'],
    'projects': ['test_projects.py', 'test_previews.py'],
    'creative': ['test_ai_config.py', 'test_agent_transport.py', 'test_creative.py', 'test_creative_review.py'],
    'generation': ['test_generation.py', 'test_expansion.py', 'test_image_progress.py'],
    'tour': ['test_agent_tour.py', 'test_tour_review.py', 'test_scene_openings.py', 'test_workbench_tour.py'],
    'rendering': ['test_scene_assets.py', 'test_mobile_scene.py'],
}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', choices=[*GROUPS, 'frontend', 'backend', 'release', 'all'])
    args = parser.parse_args()
    target = args.target
    if target in {'frontend', 'rendering', 'all'}:
        subprocess.run(['npm', '--prefix', 'app', 'test'], cwd=ROOT, env=node_environment(), check=True)
    scripts = sorted(path.name for path in (ROOT / 'scripts').glob('test_*.py')) if target in {'backend', 'all'} else GROUPS.get(target, [])
    for name in scripts:
        with tempfile.TemporaryDirectory(prefix='scene-weaver-check-') as temporary:
            path = Path(temporary)
            (path / 'jobs').mkdir()
            environ = {**os.environ, 'DATA_DIR': str(path / 'jobs'), 'SCENE_AUTH_DB': str(path / 'accounts.sqlite3'),
                       'SCENE_AUTH_REQUIRED': '0', 'DASHSCOPE_API_KEY': '', 'COVER_DESIGN_ENABLED': '0'}
            print('checking ' + name, flush=True)
            subprocess.run([sys.executable, '-m', 'scripts.' + Path(name).stem], cwd=ROOT, env=environ, check=True, timeout=90)
    if target in {'release', 'all'}:
        subprocess.run([sys.executable, str(ROOT / 'scripts/check_release.py')], cwd=ROOT, check=True)
    print('checks-ok target=' + target)

if __name__ == '__main__':
    main()
