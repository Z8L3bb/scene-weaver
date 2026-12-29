"""Local image generation service.

This module intentionally does not load the model at import time.
The real image generation is delegated to a subprocess so the FastAPI service
stays CPU-only and the GPU lifecycle is controlled explicitly.
"""
from __future__ import annotations

import json
import os
import subprocess
import time
from pathlib import Path
from typing import Dict, Optional

from api.jobs import job_dir, ensure_job_files, write_event
from api.models import JobState, JobStage
from api.execution import locked_job, run_gpu_command
from api.image_backend import KLEIN, KLEIN_REVISION, flux_python


def sdxl_python() -> str:
    return os.environ.get("SDXL_PYTHON", str(Path(__file__).resolve().parents[1] / ".envs/sdxl/bin/python"))


def default_image_params() -> Dict:
    width = int(os.environ.get("FLUX_WIDTH", "1024"))
    height = int(os.environ.get("FLUX_HEIGHT", "1024"))
    return {
        "model": KLEIN,
        "revision": KLEIN_REVISION,
        "width": width,
        "height": height,
        "steps": int(os.environ.get("FLUX_STEPS", "4")),
        "guidance_scale": 1.0,
        "seed": int(os.environ.get("FLUX_SEED", "42")),
        "cpu_offload": True,
        "offload_mode": "model",
        "vae_tiling": True,
    }


@locked_job
def generate_image_for_job(job_id: str, prompt: str, negative_prompt: str = "", params: Optional[Dict] = None, data_dir: Optional[Path] = None) -> Dict:
    root = Path(__file__).resolve().parents[1]
    data_dir = data_dir or root / "data" / "jobs"
    state = JobState(job_id)
    path = job_dir(data_dir, job_id)
    ensure_job_files(path, state)

    params = {**default_image_params(), **(params or {})}
    params["job_id"] = job_id
    params["prompt"] = prompt
    params["negative_prompt"] = negative_prompt

    (path / "request.json").write_text(json.dumps({"job_id": job_id, "stage": "generate_image", "params": params}, ensure_ascii=False, indent=2), encoding="utf-8")
    (path / "intent.json").write_text(json.dumps({"job_id": job_id, "prompt": prompt, "negative_prompt": negative_prompt}, ensure_ascii=False, indent=2), encoding="utf-8")

    state.transition(JobStage.GENERATING_IMAGE, "generate_image started")
    write_event(path, state, JobStage.GENERATING_IMAGE.value, "generate_image started", params)

    # Already queued legacy jobs keep their frozen model; new jobs use Klein.
    legacy = params['model'].startswith('stabilityai/')
    engine = 'SDXL' if legacy else 'FLUX'
    runner = root / 'scripts' / ('sdxl' if legacy else 'flux') / 'generate_image.py'
    if not runner.exists():
        state.fail(JobStage.GENERATING_IMAGE, f"{engine} runner missing: {runner}", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, f"{engine} runner missing", state.to_dict())
        return {"job_id": job_id, "status": "failed", "stage": "generating_image", "result": state.to_dict()}

    cmd = [sdxl_python() if legacy else flux_python(), str(runner), str(path), json.dumps(params, ensure_ascii=False)]
    started = time.time()
    try:
        proc = run_gpu_command(cmd, cwd=root, timeout=int(os.environ.get('SDXL_TIMEOUT_SEC' if legacy else 'FLUX_TIMEOUT_SEC', '900')), stage=JobStage.GENERATING_IMAGE.value)
    except subprocess.TimeoutExpired:
        state.fail(JobStage.GENERATING_IMAGE, f"{engine} subprocess timeout", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, f"{engine} subprocess timeout", state.to_dict())
        return {"job_id": job_id, "status": "failed", "stage": "generating_image", "result": state.to_dict()}

    if proc.returncode != 0:
        stderr_tail = proc.stderr[-2000:]
        state.fail(JobStage.GENERATING_IMAGE, f"{engine} subprocess failed with code {proc.returncode}: {stderr_tail}", recoverable=True)
        write_event(path, state, JobStage.FAILED.value, f"{engine} subprocess failed", {"returncode": proc.returncode, "stderr": stderr_tail})
        return {"job_id": job_id, "status": "failed", "stage": "generating_image", "result": state.to_dict()}

    elapsed = round(time.time() - started, 3)
    try:
        evidence = json.loads((path / "image_evidence.json").read_text(encoding="utf-8")) if (path / "image_evidence.json").exists() else {}
    except Exception:
        evidence = {}
    if "elapsed_sec" not in evidence:
        evidence["elapsed_sec"] = elapsed
    (path / "image_evidence.json").write_text(json.dumps({**evidence, "returncode": proc.returncode}, ensure_ascii=False, indent=2), encoding="utf-8")

    state.transition(JobStage.IMAGE_READY, f"image ready in {elapsed}s")
    write_event(path, state, JobStage.IMAGE_READY.value, "image ready", {"elapsed_sec": elapsed, "image": str(path / "image.png")})
    return {"job_id": job_id, "status": "image_ready", "stage": "image_ready", "image": str(path / "image.png"), "evidence": evidence}


def expand_image_for_job(job_id, prompt, negative_prompt='', params=None, data_dir=None):
    return generate_image_for_job(job_id,prompt,negative_prompt=negative_prompt,params={**(params or {}),'_action':'expand'},data_dir=data_dir)
