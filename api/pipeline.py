"""Pipeline services: wire scene jobs through FLUX, SHARP, and viewer assets.

The goal here is a runnable, inspectable pipeline rather than a placeholder:

- `run_scene_for_job()` invokes `scripts/sharp/generate_scene.py`
- `prepare_viewer_for_job()` validates the complete scene and writes viewer assets
- `verify_scene_for_job()` writes `validation.json`
- `run_pipeline_for_job()` chains all three and records `events.jsonl`
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import time

import numpy as np

from api.assets import read_camera, read_particles, read_sharp_vertices
from pathlib import Path
from typing import Dict, Optional

from api.jobs import job_dir, ensure_job_files, write_event
from api.models import JobState, JobStage
from api.execution import locked_job, run_gpu_command


def _root() -> Path:
    return Path(__file__).resolve().parents[1]


def sharp_python() -> str:
    return os.environ.get("SHARP_PYTHON", str(_root() / ".envs/sharp/bin/python"))


def sharp_cli() -> str:
    return os.environ.get("SHARP_CLI", str(_root() / ".envs/sharp/bin/sharp"))


def sharp_checkpoint() -> Path:
    return Path(os.environ.get("SHARP_CHECKPOINT", str(_root() / "models/sharp/sharp_2572gikvuh.pt")))


def default_particle_budget() -> int:
    return int(os.environ.get("PARTICLE_BUDGET", "0"))


@locked_job
def run_scene_for_job(job_id: str, image: Optional[str] = None, data_dir: Optional[Path] = None) -> Dict:
    root = _root()
    data_dir = data_dir or root / "data" / "jobs"
    path = job_dir(data_dir, job_id)
    state = JobState(job_id)
    ensure_job_files(path, state)

    image_path = Path(image) if image else path / "image.png"
    if not image_path.is_file() or image_path.stat().st_size == 0:
        state.fail(JobStage.GENERATING_SCENE, f"missing image input: {image_path}", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, "SHARP missing image input", state.to_dict())
        return {"job_id": job_id, "status": "failed", "stage": "generating_scene", "result": state.to_dict()}

    state.transition(JobStage.GENERATING_SCENE, "generate_scene started")
    write_event(path, state, JobStage.GENERATING_SCENE.value, "generate_scene started", {"image": str(image_path)})

    runner = root / "scripts" / "sharp" / "generate_scene.py"
    if not runner.exists():
        state.fail(JobStage.GENERATING_SCENE, "SHARP runner missing: scripts/sharp/generate_scene.py", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, "SHARP runner missing", state.to_dict())
        return {"job_id": job_id, "status": "failed", "stage": "generating_scene", "result": state.to_dict()}

    # The runner reads job/image.png. Copy an explicitly selected input before
    # prediction, so its camera and Gaussians actually belong to that image.
    dst_image = path / "image.png"
    if image_path.resolve() != dst_image.resolve():
        shutil.copy2(image_path, dst_image)
        # An explicitly replaced file must never inherit another image's lens.
        (path/'image_camera.json').unlink(missing_ok=True)

    cmd = [sharp_python(), str(runner), str(path)]
    env = {**os.environ, "GPU_CONCURRENCY": os.environ.get("GPU_CONCURRENCY", "1")}
    started = time.time()
    try:
        proc = run_gpu_command(cmd, cwd=root, env=env, timeout=int(os.environ.get("SHARP_TIMEOUT_SEC", "900")), stage=JobStage.GENERATING_SCENE.value)
    except subprocess.TimeoutExpired:
        state.fail(JobStage.GENERATING_SCENE, "SHARP subprocess timeout", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, "SHARP subprocess timeout", state.to_dict())
        return {"job_id": job_id, "status": "failed", "stage": "generating_scene", "result": state.to_dict()}
    elapsed = round(time.time() - started, 3)

    if proc.returncode != 0:
        stderr_tail = proc.stderr[-2000:]
        state.fail(JobStage.GENERATING_SCENE, f"SHARP subprocess failed with code {proc.returncode}: {stderr_tail}", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, "SHARP subprocess failed", {"returncode": proc.returncode, "stderr": stderr_tail})
        return {"job_id": job_id, "status": "failed", "stage": "generating_scene", "result": state.to_dict()}

    evidence = json.loads((path / "scene_evidence.json").read_text(encoding="utf-8"))
    (path / "scene_evidence.json").write_text(json.dumps({**evidence, "elapsed_sec": elapsed}, ensure_ascii=False, indent=2), encoding="utf-8")

    # Normalize SHARP output into job-level artifacts expected by JobState.
    src_ply = path / "scene_ply" / "scene_input.ply"
    if src_ply.exists():
        shutil.copy2(src_ply, path / "scene.ply")
    # Copy the source image to image.png only when it lives elsewhere;
    # when image_path is already <job>/image.png a same-file copy raises.
    dst_image = path / "image.png"
    if image_path.resolve() != dst_image.resolve():
        shutil.copy2(image_path, dst_image)

    state.transition(JobStage.PREPARING_VIEWER, f"scene ready in {elapsed}s")
    write_event(path, state, JobStage.PREPARING_VIEWER.value, "scene ready", {"elapsed_sec": elapsed, "ply": str(path / "scene.ply")})
    return {"job_id": job_id, "status": "scene_ready", "stage": "preparing_viewer", "ply": str(path / "scene.ply"), "evidence": evidence}


def _write_particles_from_ply(path: Path, budget: int) -> Dict:
    """Write a particles.bin + manifest.json from scene.ply.

    particles.bin layout (binary_little_endian):
      - uint32 count
      - count * 14 floats:
          x, y, z,
          f_dc_0, f_dc_1, f_dc_2,
          opacity,
          scale_0, scale_1, scale_2,
          rot_0, rot_1, rot_2, rot_3

    Full SHARP vertex record so the Phase 8 viewer can render true
    3D Gaussian splats with scale and rotation instead of bare points.
    """
    ply = path / "scene.ply"
    if not ply.exists():
        raise FileNotFoundError(f"missing {ply}")

    if not isinstance(budget, int) or budget < 0:
        raise ValueError("particle_budget must be a non-negative integer; 0 keeps the full scene")
    vertices = read_sharp_vertices(ply)
    read_camera(path / "scene_camera.json")
    vertex_count = len(vertices)
    count = vertex_count if budget == 0 else min(budget, vertex_count)
    if count == vertex_count:
        selected = vertices
    else:
        indices = np.arange(count, dtype=np.int64) * vertex_count // count
        selected = vertices[indices]
    out = path / "particles.bin"
    with out.open("wb") as target:
        target.write(struct.pack("<I", count))
        target.write(selected.tobytes())

    manifest = {
        "job_id": path.name,
        "source_ply": str(ply),
        "particle_count": count,
        "stride_sampled": count < vertex_count,
        "vertex_count": vertex_count,
        "render_count": vertex_count,
        "render_asset": "scene.ply",
        "render_mode": "full_gaussian_splats",
        "requested_particle_budget": budget,
        "particle_layout": "uint32 count followed by count * 14 floats (x,y,z, f_dc_0..2, opacity, scale_0..2, rot_0..3)",
        "particle_floats_per_record": 14,
        "particle_fields": {
            "0": "x", "1": "y", "2": "z",
            "3": "f_dc_0", "4": "f_dc_1", "5": "f_dc_2",
            "6": "opacity",
            "7": "scale_0", "8": "scale_1", "9": "scale_2",
            "10": "rot_0", "11": "rot_1", "12": "rot_2", "13": "rot_3",
        },
    }
    (path / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


@locked_job
def prepare_viewer_for_job(job_id: str, particle_budget: Optional[int] = None, data_dir: Optional[Path] = None) -> Dict:
    root = _root()
    data_dir = data_dir or root / "data" / "jobs"
    path = job_dir(data_dir, job_id)
    state = JobState(job_id)
    ensure_job_files(path, state)

    budget = particle_budget if particle_budget is not None else default_particle_budget()
    state.transition(JobStage.PREPARING_VIEWER, f"prepare_viewer started budget={budget}")
    write_event(path, state, JobStage.PREPARING_VIEWER.value, "prepare_viewer started", {"budget": budget})

    manifest = _write_particles_from_ply(path, budget)

    state.transition(JobStage.VALIDATING, "viewer prepared")
    write_event(path, state, JobStage.VALIDATING.value, "viewer prepared", manifest)
    return {"job_id": job_id, "status": "viewer_prepared", "stage": "validating", "manifest": manifest}


@locked_job
def verify_scene_for_job(job_id: str, data_dir: Optional[Path] = None) -> Dict:
    root = _root()
    data_dir = data_dir or root / "data" / "jobs"
    path = job_dir(data_dir, job_id)
    state = JobState(job_id)
    ensure_job_files(path, state)

    state.transition(JobStage.VALIDATING, "verify_scene started")
    write_event(path, state, JobStage.VALIDATING.value, "verify_scene started", {})

    required = [
        path / "image.png",
        path / "scene.ply",
        path / "particles.bin",
        path / "manifest.json",
        path / "events.jsonl",
        path / "scene_camera.json",
    ]
    missing = [p for p in required if not p.exists()]
    ok = not missing

    errors = []
    particle_count = None
    vertex_count = None
    if ok:
        try:
            vertices = read_sharp_vertices(path / "scene.ply")
            records = read_particles(path / "particles.bin")
            read_camera(path / "scene_camera.json")
            manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
            particle_count, vertex_count = len(records), len(vertices)
            if manifest.get("particle_floats_per_record") != 14 or manifest.get("particle_count") != particle_count or manifest.get("vertex_count") != vertex_count:
                raise ValueError("manifest counts/layout do not match PLY and particles.bin")
            if particle_count > vertex_count:
                raise ValueError("particle count exceeds source PLY")
            expected_indices = np.arange(particle_count, dtype=np.int64) * vertex_count // particle_count
            if not np.array_equal(records, vertices[expected_indices]):
                raise ValueError("particles.bin does not match the source PLY records")
        except (ValueError, OSError, KeyError, TypeError) as error:
            errors.append(str(error))
            ok = False
    payload = {
        "job_id": job_id,
        "ok": ok,
        "missing": [str(p) for p in missing],
        "errors": errors,
        "particle_count": particle_count,
        "vertex_count": vertex_count,
        "render_asset": "scene.ply",
        "render_mode": "full_gaussian_splats",
        "checks": ["all_gaussians_finite", "record_alignment", "camera_pose", "source_record_match"],
    }
    (path / "validation.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    if ok:
        state.transition(JobStage.READY, "scene verified")
        write_event(path, state, JobStage.READY.value, "scene verified", payload)
        return {"job_id": job_id, "status": "ready", "stage": "ready", "result": payload}
    else:
        state.fail(JobStage.VALIDATING, f"scene validation failed: missing={missing}; errors={errors}", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, "scene validation failed", payload)
        return {"job_id": job_id, "status": "failed", "stage": "validating", "result": payload}


@locked_job
def run_pipeline_for_job(job_id: str, prompt: str, negative_prompt: str = "", data_dir: Optional[Path] = None, particle_budget: Optional[int] = None) -> Dict:
    """End-to-end pipeline for one job:

    1. FLUX image generation (if image.png is not already present)
    2. SHARP scene generation
    3. Viewer preparation
    4. Validation
    """
    from api.services import generate_image_for_job

    root = _root()
    data_dir = data_dir or root / "data" / "jobs"
    path = job_dir(data_dir, job_id)
    state = JobState(job_id)
    ensure_job_files(path, state)

    # Step 1: image
    image_result = generate_image_for_job(job_id, prompt, negative_prompt=negative_prompt, data_dir=data_dir)
    if image_result.get("status") != "image_ready":
        return {"job_id": job_id, "status": "failed", "stage": "generating_image", "detail": image_result}

    # Step 2: scene
    scene_result = run_scene_for_job(job_id, data_dir=data_dir)
    if scene_result.get("status") != "scene_ready":
        return {"job_id": job_id, "status": "failed", "stage": "generating_scene", "detail": scene_result}

    # Step 3: viewer
    viewer_result = prepare_viewer_for_job(job_id, particle_budget=particle_budget, data_dir=data_dir)
    if viewer_result.get("status") != "viewer_prepared":
        return {"job_id": job_id, "status": "failed", "stage": "preparing_viewer", "detail": viewer_result}

    # Step 4: validation
    verify_result = verify_scene_for_job(job_id, data_dir=data_dir)
    return {
        "job_id": job_id,
        "status": "ready" if verify_result.get("status") == "ready" else "failed",
        "stage": verify_result.get("stage"),
        "image": image_result,
        "scene": scene_result,
        "viewer": viewer_result,
        "validation": verify_result,
    }
