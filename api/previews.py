"""Small source-camera point previews; original full scene assets stay untouched."""
from functools import lru_cache
import json
from pathlib import Path
import struct

import numpy as np

from api.assets import read_camera, read_sharp_vertices


def point_preview(path: Path, detail: int = 1) -> bytes:
    if isinstance(detail, bool) or not isinstance(detail, int) or detail not in (1, 2):
        raise ValueError('预览精度需为 1 或 2。')
    scene, camera = path / 'scene.ply', path / 'scene_camera.json'
    return _cached(str(scene.resolve()), scene.stat().st_mtime_ns, scene.stat().st_size,
                   str(camera.resolve()), camera.stat().st_mtime_ns, detail)


@lru_cache(maxsize=24)
def _cached(scene_path, scene_stamp, scene_size, camera_path, camera_stamp, detail):
    camera = read_camera(Path(camera_path))
    data = read_sharp_vertices(Path(scene_path))
    pose = np.asarray(camera['extrinsic'], dtype=np.float32)
    xyz = data[:, :3] @ pose[:, :3].T + pose[:, 3]
    opacity = 1 / (1 + np.exp(-np.clip(data[:, 6], -60, 60)))
    K = camera['intrinsic']; width, height = camera['image_size']
    z = xyz[:, 2]
    with np.errstate(divide='ignore', invalid='ignore'):
        u = xyz[:, 0] / z * K[0][0] + K[0][2]
        v = xyz[:, 1] / z * K[1][1] + K[1][2]
    mask = (z > .001) & (opacity > .08) & (u >= 0) & (u < width) & (v >= 0) & (v < height)
    indices = np.flatnonzero(mask)
    if not len(indices):
        raise ValueError('场景暂时没有可展示的粒子预览。')
    # The central exhibit gets four times as many real source-camera cells.
    # Side views and showcase qualification retain the original lightweight tier.
    columns, rows = 192 * detail, 144 * detail
    cells = np.floor(v[indices] / height * rows).astype(np.int32) * columns + np.floor(u[indices] / width * columns).astype(np.int32)
    order = np.lexsort((z[indices], cells))
    ordered_cells = cells[order]
    first = np.r_[True, ordered_cells[1:] != ordered_cells[:-1]]
    selected = indices[order[first]]
    focus = float(np.median(z[selected]))
    records = np.empty((len(selected), 7), dtype='<f4')
    records[:, :3] = xyz[selected] / focus
    colors = np.clip(.5 + .28209479177387814 * data[selected, 3:6], 0, 1)
    if camera['color_space'] == 1:
        colors = np.where(colors <= .0031308, colors * 12.92, 1.055 * colors ** (1 / 2.4) - .055)
    records[:, 3:6] = colors
    records[:, 6] = opacity[selected]
    depth_near, depth_far = np.percentile(z[selected], [10, 90]) / focus
    metadata = json.dumps({'count': len(selected), 'source_count': len(data),
        'lens': [K[0][0] / width, K[1][1] / height, K[0][2] / width, K[1][2] / height],
        'aspect': width / height, 'stride': 7, 'detail': detail, 'grid': [columns, rows],
        'depth': [float(depth_near), float(depth_far)],
        'quality': {'coverage': len(selected) / (columns * rows),
                    'contrast': float(np.std(colors @ np.array([.2126, .7152, .0722]))),
                    'depth_spread': float(depth_far - depth_near)}}, separators=(',', ':')).encode()
    # Magic + JSON byte length + JSON + alignment padding + 7 float32 per point.
    padding = b'\0' * (-len(metadata) % 4)
    return b'SPV1' + struct.pack('<I', len(metadata)) + metadata + padding + records.tobytes()


def showcase_quality(path: Path) -> dict:
    raw = point_preview(path)
    length = struct.unpack_from('<I', raw, 4)[0]
    return json.loads(raw[8:8 + length])['quality']


def showcase_candidate(project: dict) -> bool:
    scene = next((item for item in project.get('versions', []) if item['version_id'] == project.get('current_scene_version')), None)
    return bool(project.get('favorite') is True and scene and scene.get('scene_ready') and scene.get('validation', {}).get('ok')
                and scene.get('source_association') == 'version_bound'
                and scene.get('source_image_version') == project.get('current_image_version')
                and not project.get('scene_stale'))


def exhibition_quality(quality: dict) -> bool:
    return quality.get('coverage', 0) >= .55 and quality.get('contrast', 0) >= .035 and quality.get('depth_spread', 0) >= .10


def showcase_status(project, path, task=None):
    """One decision supplies both library explanations and homepage inclusion."""
    def result(code, message):
        return {'visible': code == 'ready', 'code': code, 'message': message}
    if not project.get('favorite'):
        return result('not_favorite', '未收藏')
    scene = next((v for v in project.get('versions', []) if v['version_id'] == project.get('current_scene_version')), None)
    if scene and (project.get('scene_stale') or scene.get('source_image_version') != project.get('current_image_version')):
        return result('image_changed', '暂未展示：图片已更新，请重新生成 3D 或切回原图。')
    if not scene or not scene.get('scene_ready'):
        if task and task.get('status') in {'queued', 'running'}:
            return result('generating', '暂未展示：正在生成，完成后自动检查展示条件。')
        if task and task.get('status') == 'failed':
            return result('failed', '暂未展示：生成失败，请打开项目重试。')
        return result('no_scene', '暂未展示：尚未生成 3D，请打开项目完成生成。')
    if not showcase_candidate(project):
        return result('invalid_scene', '暂未展示：场景校验或源图关联未通过，请重新生成 3D。')
    try:
        from api.projects import resolve_version
        quality = showcase_quality(resolve_version(path, scene['version_id']))
    except (OSError, ValueError):
        return result('missing_assets', '暂未展示：场景预览资产不可用，请打开项目检查或重新生成。')
    if not exhibition_quality(quality):
        return result('low_quality', '暂未展示：场景覆盖、层次或清晰度不足，建议调整图片后重新生成。')
    return result('ready', '已在首页展示')
