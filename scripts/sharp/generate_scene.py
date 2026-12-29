"""SHARP scene runner for the requested job directory.

Usage:
    .envs/sharp/bin/python scripts/sharp/generate_scene.py <job_dir>

Inputs:
    <job_dir>/image.png           (preferred)
    <job_dir>/scene_input.png    (fallback)

Writes:
    <job_dir>/scene_input.png
    <job_dir>/scene_ply/*.ply
    <job_dir>/scene.ply
    <job_dir>/scene_camera.json
    <job_dir>/scene_evidence.json
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHECKPOINT = ROOT / "models/sharp/sharp_2572gikvuh.pt"
OUT_PLY = Path("scene_ply")
OUT_EVIDENCE = Path("scene_evidence.json")
CAMERA_EVIDENCE = Path("scene_camera.json")

env_name = os.environ.get("SHARP_DEVICE", "cuda")
if env_name.lower() == "cpu":
    device_opt = ["--device", "cpu"]
else:
    device_opt = ["--device", "cuda"]


def resolve_input_image(job_dir: Path) -> Path:
    candidates = [
        job_dir / "image.png",
        job_dir / "scene_input.png",
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    print(f"missing input image in job dir: {job_dir}", file=sys.stderr)
    for candidate in candidates:
        print(f"  tried: {candidate}", file=sys.stderr)
    return candidates[0]


def write_camera_evidence(ply_path: Path, out_path: Path) -> dict:
    raw = ply_path.read_bytes()
    idx = raw.find(b"end_header") + len(b"end_header") + 1
    data = raw[idx:]

    vertex_count = 0
    header = raw[:idx].decode("utf-8", "ignore")
    for line in header.splitlines():
        if line.startswith("element vertex"):
            vertex_count = int(line.split()[2])
            break
    if vertex_count == 0:
        raise ValueError("vertex count missing in PLY header")

    offset = vertex_count * (14 * 4)
    extrinsic = struct.unpack_from("<16f", data, offset)
    offset += 16 * 4
    intrinsic = struct.unpack_from("<9f", data, offset)
    offset += 9 * 4
    image_size = struct.unpack_from("<2I", data, offset)
    offset += 2 * 4
    frame = struct.unpack_from("<2i", data, offset)
    offset += 2 * 4
    disparity = struct.unpack_from("<2f", data, offset)
    offset += 2 * 4
    color_space = struct.unpack_from("<B", data, offset)[0]

    intrinsic_m = [
        [intrinsic[0], intrinsic[1], intrinsic[2]],
        [intrinsic[3], intrinsic[4], intrinsic[5]],
        [intrinsic[6], intrinsic[7], intrinsic[8]],
    ]
    extrinsic_m = [
        [extrinsic[i * 4 + j] for j in range(4)] for i in range(3)
    ]
    payload = {
        "intrinsic": intrinsic_m,
        "extrinsic": extrinsic_m,
        "image_size": [int(image_size[0]), int(image_size[1])],
        "frame": [int(frame[0]), int(frame[1])],
        "disparity": [disparity[0], disparity[1]],
        "color_space": int(color_space),
    }
    out_path.write_text(json.dumps(payload, indent=2))
    return payload


def predict_with_image_camera(input_path,output_path,camera_path):
    """Use the frozen image's original pixel focal length after outpainting."""
    import logging
    import numpy as np
    import torch
    sys.path.insert(0,str(ROOT))
    from api.image_geometry import read_image_camera
    from sharp.models import PredictorParams,create_predictor
    from sharp.cli.predict import predict_image
    from sharp.utils.gaussians import save_ply
    from sharp.utils import logging as logging_utils
    from PIL import Image
    logging_utils.configure(logging.INFO)
    camera=read_image_camera(input_path,camera_path);K=camera['intrinsic'];w,h=camera['image_size']
    if abs(K[0][0]-K[1][1])>1e-3 or abs(K[0][2]-w/2)>1e-3 or abs(K[1][2]-h/2)>1e-3:
        raise ValueError('当前 SHARP 输入需使用居中主点和等距像素焦距。')
    logging.info('Loading checkpoint from %s',CHECKPOINT)
    state=torch.load(CHECKPOINT,weights_only=True,map_location='cpu')
    predictor=create_predictor(PredictorParams());predictor.load_state_dict(state);del state
    predictor.eval().to(env_name)
    image=np.asarray(Image.open(input_path).convert('RGB'))
    gaussians=predict_image(predictor,image,K[0][0],torch.device(env_name))
    logging.info('Saving 3DGS to %s',output_path)
    output_path.mkdir(parents=True,exist_ok=True)
    save_ply(gaussians,K[0][0],(h,w),output_path/'scene_input.ply')
    return camera


def run_scene(job_dir: Path) -> int:
    started = time.time()
    job_dir.mkdir(parents=True, exist_ok=True)

    source_image = resolve_input_image(job_dir)
    input_copy = job_dir / "scene_input.png"
    if not source_image.exists():
        return 1
    shutil.copy2(source_image, input_copy)

    if not CHECKPOINT.exists():
        print(f"missing SHARP checkpoint: {CHECKPOINT}", file=sys.stderr)
        return 1

    images_dir = job_dir / "scene_images"
    images_dir.mkdir(exist_ok=True)
    for p in images_dir.iterdir():
        p.unlink()
    (images_dir / input_copy.name).write_bytes(input_copy.read_bytes())

    cmd = [
        ".envs/sharp/bin/sharp",
        "predict",
        "-i", str(images_dir),
        "-o", str(job_dir / OUT_PLY),
        "-c", str(CHECKPOINT),
        *device_opt,
    ]

    env = {
        **os.environ,
        "GPU_CONCURRENCY": os.environ.get("GPU_CONCURRENCY", "1"),
    }

    started_shell = time.time()
    image_camera=job_dir/'image_camera.json'
    camera_override=None
    if image_camera.exists():
        camera_override=predict_with_image_camera(input_copy,job_dir/OUT_PLY,image_camera)
        proc=subprocess.CompletedProcess(cmd,0)
    else:
        proc = subprocess.run(cmd, cwd=ROOT, env=env, text=True)
    predict_sec = time.time() - started_shell

    out_dir = job_dir / OUT_PLY
    ply_files = sorted(out_dir.glob("**/*.ply"))

    if proc.returncode == 0 and ply_files:
        primary_ply = ply_files[0]
        shutil.copy2(primary_ply, job_dir / "scene.ply")
        camera_payload = write_camera_evidence(primary_ply, job_dir / CAMERA_EVIDENCE)
        evidence_camera = camera_payload
    else:
        evidence_camera = None

    evidence = {
        "phase": 4,
        "input_image": str(source_image),
        "checkpoint": str(CHECKPOINT),
        "predict_command": f'official predict_image with frozen fx={camera_override["intrinsic"][0][0]}' if camera_override else " ".join(cmd),
        "exit_code": proc.returncode,
        "device": env_name,
        "predict_sec": round(predict_sec, 2),
        "total_sec": round(time.time() - started, 2),
        "ply_files": [str(x) for x in ply_files],
        "camera": evidence_camera,
        "image_camera":camera_override,
        "focal_policy":"preserve frozen image intrinsics" if camera_override else "SHARP EXIF/default",
        "stdout_tail": (proc.stdout or "")[-2000:],
        "stderr_tail": (proc.stderr or "")[-4000:],
    }

    out = job_dir / OUT_EVIDENCE
    out.write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
    print(f"scene evidence written: {out}")
    print(f"exit_code={proc.returncode} predict_sec={evidence['predict_sec']} ply_count={len(ply_files)}")
    if proc.returncode != 0:
        return proc.returncode
    if not ply_files:
        print("ERROR: no PLY output found", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: generate_scene.py <job_dir>", file=sys.stderr)
        raise SystemExit(2)
    raise SystemExit(run_scene(Path(sys.argv[1])))
