"""Regression checks for scene export/validation and served entry points."""
from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from api.assets import FIELDS, read_camera, read_particles, read_sharp_vertices
from api.pipeline import _write_particles_from_ply, verify_scene_for_job
from fastapi.testclient import TestClient
import api.main as main


class SceneAssets(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.job = self.root / "fixture"
        self.job.mkdir()
        self.data = np.zeros((37, 14), dtype="<f4")
        self.data[:, 0] = np.arange(37)
        self.data[:, 2] = 10
        self.data[:, 7:10] = -2
        self.data[:, 10] = 1
        self.write_ply()
        camera = {"intrinsic": [[400, 0, 256], [0, 400, 256], [0, 0, 1]], "extrinsic": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], "image_size": [512, 512], "color_space": 0}
        (self.job / "scene_camera.json").write_text(json.dumps(camera))
        (self.job / "image.png").write_bytes(b"image fixture")
        (self.job / "events.jsonl").write_text("")

    def tearDown(self):
        self.temp.cleanup()

    def write_ply(self):
        header = "ply\nformat binary_little_endian 1.0\nelement vertex 37\n" + "".join(f"property float {field}\n" for field in FIELDS) + "end_header\n"
        (self.job / "scene.ply").write_bytes(header.encode() + self.data.tobytes())

    def test_full_default_and_explicit_sampling(self):
        manifest = _write_particles_from_ply(self.job, 0)
        self.assertEqual(manifest["particle_count"], 37)
        self.assertFalse(manifest["stride_sampled"])
        self.assertTrue(np.array_equal(read_particles(self.job / "particles.bin"), self.data))
        manifest = _write_particles_from_ply(self.job, 13)
        self.assertEqual(manifest["render_count"], 37)
        self.assertEqual(manifest["render_asset"], "scene.ply")
        expected = self.data[np.arange(13) * 37 // 13]
        self.assertTrue(np.array_equal(read_particles(self.job / "particles.bin"), expected))
        self.assertEqual(verify_scene_for_job("fixture", self.root)["status"], "ready")

    def test_corruption_beyond_first_record_is_rejected(self):
        _write_particles_from_ply(self.job, 0)
        raw = bytearray((self.job / "particles.bin").read_bytes())
        import struct
        struct.pack_into("<f", raw, 4 + 30 * 56, float("nan"))
        (self.job / "particles.bin").write_bytes(raw)
        self.assertEqual(verify_scene_for_job("fixture", self.root)["status"], "failed")

    def test_header_camera_and_missing_camera_are_rejected(self):
        bad = self.job / "scene.ply"
        bad.write_bytes(bad.read_bytes().replace(b"property float x", b"property float q"))
        with self.assertRaises(ValueError): read_sharp_vertices(bad)
        self.write_ply()
        _write_particles_from_ply(self.job, 0)
        camera = json.loads((self.job / "scene_camera.json").read_text())
        camera["extrinsic"][0][0] = 0
        (self.job / "scene_camera.json").write_text(json.dumps(camera))
        with self.assertRaises(ValueError): read_camera(self.job / "scene_camera.json")
        (self.job / "scene_camera.json").unlink()
        self.assertEqual(verify_scene_for_job("fixture", self.root)["status"], "failed")

    def test_api_inline_pages_and_budget_forwarding(self):
        _write_particles_from_ply(self.job, 0)
        pages = self.root / "app/dist"
        (pages / "chat").mkdir(parents=True)
        (pages / "index.html").write_text("<html>viewer fixture</html>")
        (pages / "chat/index.html").write_text("<html>chat fixture</html>")
        with patch.object(main, "ROOT", self.root), patch.object(main, "DATA_DIR", self.root), TestClient(main.app) as client:
            for route in ["/chat", "/viewer"]:
                response = client.get(route)
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("attachment", response.headers.get("content-disposition", ""))
            self.assertEqual(client.get("/jobs").json()["jobs"][0]["job_id"], "fixture")
            self.assertEqual(client.get("/jobs/fixture/scene_info").status_code, 200)
            self.assertEqual(client.get("/jobs/fixture/assets/scene_camera.json").status_code, 200)
            (self.job / "scene_camera.json").unlink()
            self.assertEqual(client.get("/jobs/fixture/scene_info").status_code, 404)
            self.assertEqual(client.get("/jobs/missing/state").status_code, 404)
            self.assertFalse((self.root / "missing").exists())
            self.assertEqual(client.post("/jobs/fixture/viewer", json={"particle_budget": -1}).status_code, 400)
            def image(job_id, *args, **kwargs):
                from PIL import Image
                Image.new("RGB", (8, 8), "red").save(kwargs["data_dir"] / job_id / "image.png")
                return {"status": "image_ready", "stage": "image_ready"}
            def scene(job_id, *args, **kwargs):
                import shutil
                target = kwargs["data_dir"] / job_id
                shutil.copy2(self.job / "scene.ply", target / "scene.ply")
                (target / "scene_camera.json").write_text(json.dumps({"fixture": True}))
                return {"status": "scene_ready"}
            def verify(job_id, *args, **kwargs):
                (kwargs["data_dir"] / job_id / "validation.json").write_text('{"ok":true}')
                return {"status": "ready", "stage": "ready"}
            with patch("api.task_operations.generate_image_for_job", side_effect=image) as run, patch("api.task_operations.run_scene_for_job", side_effect=scene), patch("api.task_operations.prepare_viewer_for_job", return_value={"status": "viewer_prepared"}), patch("api.task_operations.verify_scene_for_job", side_effect=verify):
                response = client.post("/jobs", json={"job_id": "new", "prompt": "fixture", "particle_budget": 0})
                self.assertEqual(response.status_code, 202)
                task_id = response.json()["task_id"]
                for _ in range(100):
                    task = client.get(f"/tasks/{task_id}").json()
                    if task["status"] not in {"queued", "running"}: break
                    time.sleep(0.02)
                self.assertEqual(task["status"], "succeeded")
                self.assertEqual(task["result"]["steps"]["validating"]["status"], "ready")
                self.assertEqual(run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
