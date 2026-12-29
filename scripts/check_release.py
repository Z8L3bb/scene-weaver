"""Read-only checks for the current source release; never starts services or models."""
from __future__ import annotations

import argparse
import ast
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build-dir', type=Path, help='Optional existing build to verify')
    parser.add_argument('--require-sample-ply', action='store_true', help='Also require optional 63MB sample scene.ply')
    args = parser.parse_args()
    package = json.loads((ROOT / 'app/package.json').read_text(encoding='utf-8'))
    lock = json.loads((ROOT / 'app/package-lock.json').read_text(encoding='utf-8'))
    match = re.search(r'FastAPI\(title="scene-weaver", version="([^"]+)"', (ROOT / 'api/main.py').read_text(encoding='utf-8'))
    assert match, 'Missing API version'
    version = match.group(1)
    assert version == package['version'] == lock['version'] == lock['packages']['']['version'], 'Release versions differ'
    assert f'版本 {version}' in (ROOT / 'docs/API.md').read_text(encoding='utf-8'), 'API documentation version differs'
    required = [
        'LICENSE', 'DESIGN.md', 'README.md', 'requirements.txt', '.env.example',
        'docs/README.md', 'docs/releases/v1.0.md', 'docs/DEPLOY.md', 'docs/ARCHITECTURE.md',
        'app/index.html', 'app/chat/index.html', 'app/src/main.js', 'app/src/entry.js',
        'scripts/start.sh', 'scripts/start_server.py', 'scripts/fixtures/scene-camera.json',
        'app/public/phase8/index.json', 'app/public/phase8/scene_camera.json',
        'app/public/phase8/image.png',
    ]
    if args.require_sample_ply:
        required.append('app/public/phase8/scene.ply')
    for name in required:
        assert (ROOT / name).is_file(), f'Missing release file: {name}'
    for folder in ('api', 'scripts'):
        for source in (ROOT / folder).rglob('*.py'):
            ast.parse(source.read_text(encoding='utf-8'), filename=str(source))
    if args.build_dir:
        for page in ('index.html', 'chat/index.html'):
            html = (args.build_dir / page).read_text(encoding='utf-8')
            for asset in re.findall(r'(?:src|href)="(/assets/[^"?#]+)', html):
                assert (args.build_dir / asset.lstrip('/')).is_file(), f'Missing built asset: {asset}'
    print(f'release-ok version={version} required_files={len(required)} build_checked={bool(args.build_dir)}')


if __name__ == '__main__':
    main()
