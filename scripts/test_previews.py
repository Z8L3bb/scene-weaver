"""Preview sampling remains bounded, source-calibrated and read-only."""
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from api.assets import FIELDS
from api.previews import point_preview, showcase_candidate, exhibition_quality, showcase_status


class Previews(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.path = Path(self.temp.name)
        self.camera = {'intrinsic': [[400, 0, 256], [0, 400, 256], [0, 0, 1]], 'extrinsic': [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], 'image_size': [512, 512], 'color_space': 0}
        (self.path / 'scene_camera.json').write_text(json.dumps(self.camera))

    def tearDown(self): self.temp.cleanup()

    def write(self, data):
        header = 'ply\nformat binary_little_endian 1.0\nelement vertex ' + str(len(data)) + '\n' + ''.join(f'property float {name}\n' for name in FIELDS) + 'end_header\n'
        (self.path / 'scene.ply').write_bytes(header.encode() + data.astype('<f4').tobytes())

    def decode(self, detail=1):
        raw = point_preview(self.path, detail=detail); self.assertEqual(raw[:4], b'SPV1')
        length = struct.unpack_from('<I', raw, 4)[0]; metadata = json.loads(raw[8:8 + length]); offset = 8 + (length + 3) // 4 * 4
        records = np.frombuffer(raw, dtype='<f4', offset=offset).reshape(-1, 7)
        self.assertEqual(len(records), metadata['count']); return metadata, records

    def records(self, count):
        data = np.zeros((count, 14), dtype='<f4'); data[:, 2] = 5; data[:, 7:10] = -2; data[:, 10] = 1; return data

    def test_nearest_visible_point_and_color_preserved(self):
        data = self.records(4); data[:, 2] = [5, 10, -2, 5]; data[0, 3] = 1; data[3, 6] = -50
        self.write(data); before = (self.path / 'scene.ply').read_bytes(); metadata, records = self.decode()
        self.assertEqual(metadata['count'], 1); self.assertEqual(metadata['source_count'], 4)
        self.assertAlmostEqual(records[0, 3], .78209479, places=5)
        self.assertEqual((self.path / 'scene.ply').read_bytes(), before)
        self.assertEqual(point_preview(self.path), point_preview(self.path))

    def test_dense_preview_is_bounded_and_camera_transformed(self):
        data = self.records(40000); x, y = np.meshgrid(np.linspace(-3, 3, 200), np.linspace(-3, 3, 200)); data[:, 0] = x.ravel(); data[:, 1] = y.ravel()
        self.camera['extrinsic'][0][3] = .5; (self.path / 'scene_camera.json').write_text(json.dumps(self.camera)); self.write(data)
        metadata, records = self.decode(); self.assertLessEqual(metadata['count'], 32768)
        self.assertGreater(metadata['count'], 6000); self.assertTrue(np.isfinite(records).all()); self.assertGreater(records[:, 0].mean(), 0)

    def test_camera_cache_invalidated_and_invisible_scene_rejected(self):
        data = self.records(1); self.write(data); _, first = self.decode()
        self.camera['extrinsic'][0][3] = 1; (self.path / 'scene_camera.json').write_text(json.dumps(self.camera)); _, second = self.decode()
        self.assertNotEqual(first[0, 0], second[0, 0])
        data[0, 2] = -1; self.write(data)
        with self.assertRaises(ValueError): point_preview(self.path)

    def test_detail_uses_more_real_points_without_changing_source_assets(self):
        u, v = np.meshgrid((np.arange(768) + .3) / 768, (np.arange(576) + .7) / 576)
        u, v = u.ravel(), v.ravel()
        data = self.records(len(u)); z = 5 + u + v
        data[:, 0] = (u * 512 - 256) / 400 * z
        data[:, 1] = (v * 512 - 256) / 400 * z
        data[:, 2] = z; data[:, 3] = u - .5; data[:, 4] = v - .5
        self.write(data)
        before = (self.path / 'scene.ply').read_bytes()
        low, _ = self.decode(); high, records = self.decode(2)
        self.assertEqual(low['count'], 27648)
        self.assertEqual(high['count'], 110592)
        self.assertEqual(high['grid'], [384, 288])
        self.assertEqual(high['source_count'], len(data))
        self.assertLess(len(point_preview(self.path, 2)), 3100000)
        self.assertLess(high['depth'][0], 1); self.assertGreater(high['depth'][1], 1)
        self.assertEqual((self.path / 'scene.ply').read_bytes(), before)
        K = self.camera['intrinsic']
        projected_u = records[:, 0] / records[:, 2] * K[0][0] + K[0][2]
        projected_v = records[:, 1] / records[:, 2] * K[1][1] + K[1][2]
        cells = np.floor(projected_v / 512 * 288).astype(int) * 384 + np.floor(projected_u / 512 * 384).astype(int)
        self.assertEqual(len(np.unique(cells)), high['count'])
        for bad in [0, 3, True, 1.0, '2']:
            with self.assertRaises(ValueError): point_preview(self.path, bad)

    def test_showcase_requires_verified_matching_source(self):
        scene = {'version_id': 'scene', 'scene_ready': True, 'validation': {'ok': True}, 'source_association': 'version_bound', 'source_image_version': 'image'}
        project = {'favorite': True, 'versions': [scene], 'current_scene_version': 'scene', 'current_image_version': 'image'}
        self.assertTrue(showcase_candidate(project))
        for changes in [{'favorite': False}, {'favorite': None}, {'scene_stale': True}, {'current_image_version': 'other'}, {'current_scene_version': None}]:
            self.assertFalse(showcase_candidate({**project, **changes}))
        for changes in [{'scene_ready': False}, {'validation': {'ok': False}}, {'source_association': 'legacy_unverified'}]:
            self.assertFalse(showcase_candidate({**project, 'versions': [{**scene, **changes}]}))

    def test_showcase_reasons_match_visibility(self):
        scene={'version_id':'scene','scene_ready':True,'validation':{'ok':True},'source_association':'version_bound','source_image_version':'image'}
        project={'favorite':True,'versions':[scene],'current_scene_version':'scene','current_image_version':'image'}
        (self.path / 'project.json').write_text(json.dumps(project))
        with patch('api.previews.showcase_quality',return_value={'coverage':.8,'contrast':.2,'depth_spread':.4}):
            self.assertTrue(showcase_status(project,self.path)['visible'])
            for change,code in [({'favorite':False},'not_favorite'),({'scene_stale':True},'image_changed'),({'current_scene_version':None},'no_scene')]:
                self.assertEqual(showcase_status({**project,**change},self.path)['code'],code)
            for status,code in [('running','generating'),('failed','failed')]:
                self.assertEqual(showcase_status({**project,'current_scene_version':None},self.path,{'status':status})['code'],code)
        with patch('api.previews.showcase_quality',return_value={}):
            self.assertEqual(showcase_status(project,self.path)['code'],'low_quality')
        with patch('api.previews.showcase_quality',side_effect=FileNotFoundError):
            self.assertEqual(showcase_status(project,self.path)['code'],'missing_assets')

    def test_showcase_rejects_sparse_flat_and_low_contrast_previews(self):
        good = {'coverage': .8, 'contrast': .12, 'depth_spread': .4}
        self.assertTrue(exhibition_quality(good))
        for changes in [{'coverage': .2}, {'contrast': .001}, {'depth_spread': .01}]:
            self.assertFalse(exhibition_quality({**good, **changes}))


if __name__ == '__main__': unittest.main()
