"""SDXL subprocess runner: generate one image from a params JSON file.

Usage:
    .envs/sdxl/bin/python scripts/sdxl/generate_image.py <job_dir> '<params_json>'

Writes:
    <job_dir>/image.png
    <job_dir>/image_evidence.json  (actual params + timing + VRAM)
"""
from __future__ import annotations

import json
import gc
import sys
import time
from pathlib import Path


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: generate_image.py <job_dir> '<params_json>'", file=sys.stderr)
        return 2

    job_dir = Path(sys.argv[1])
    params = json.loads(sys.argv[2])
    job_dir.mkdir(parents=True, exist_ok=True)

    # Record pre-state
    started = time.time()

    import torch
    from diffusers import StableDiffusionXLPipeline

    model_id = params.get("model", "stabilityai/stable-diffusion-xl-base-1.0")
    width = int(params.get("width", 1024))
    height = int(params.get("height", 1024))
    steps = int(params.get("steps", 30))
    guidance_scale = float(params.get("guidance_scale", 5.0))
    seed = int(params.get("seed", 42))
    prompt = params.get("prompt", "")
    negative_prompt = params.get("negative_prompt", "")
    cpu_offload = bool(params.get("cpu_offload", True))
    offload_mode = params.get("offload_mode", "model" if cpu_offload else "gpu")
    if offload_mode not in {"gpu", "model", "sequential"}:
        raise ValueError("unknown offload mode")
    vae_tiling = bool(params.get("vae_tiling", True))
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from api.prompt_tokens import require_prompt_fit
    from scripts.sdxl.progress_preview import SDXLProgressCapture
    token_counts = require_prompt_fit(prompt, negative_prompt, model_id)

    # Load model
    model_load_started = time.time()
    pipe = StableDiffusionXLPipeline.from_pretrained(model_id, torch_dtype=torch.float16)
    capture = SDXLProgressCapture(pipe, job_dir, steps, width, height, enabled=params.get("progress_preview", True))
    if offload_mode == "model":
        pipe.enable_model_cpu_offload()
    elif offload_mode == "sequential":
        pipe.enable_sequential_cpu_offload()
    else:
        pipe.to("cuda")
    if vae_tiling:
        pipe.vae.enable_tiling()
        pipe.vae.enable_slicing()
    model_load_sec = time.time() - model_load_started

    # Generate
    gen_started = time.time()
    memory_fallback = False
    for attempt in range(2):
        capture.reset()
        try:
            generator = torch.Generator(device="cuda").manual_seed(seed)
            image = pipe(
                prompt=prompt,
                negative_prompt=negative_prompt,
                width=width,
                height=height,
                num_inference_steps=steps,
                guidance_scale=guidance_scale,
                generator=generator,
            ).images[0]
            inference_sec = time.time() - gen_started
            break
        except RuntimeError as exc:
            if "out of memory" not in str(exc).lower() or attempt or offload_mode == "sequential":
                raise
        # Keep the requested composition and resolution. Only memory strategy
        # changes; run outside the exception scope so failed tensors can die.
        capture.close()
        pipe.remove_all_hooks()
        pipe.to("cpu")
        gc.collect()
        torch.cuda.empty_cache()
        pipe.enable_sequential_cpu_offload()
        offload_mode = "sequential"
        memory_fallback = True
        print(f"OOM: retrying {width}x{height} with sequential CPU offload", file=sys.stderr)

    image_path = job_dir / "image.png"
    image.save(image_path)
    capture.finish()
    capture.close()
    save_sec = time.time() - gen_started - inference_sec

    vram_peak = torch.cuda.max_memory_allocated("cuda") / (1024 ** 3)

    evidence = {
        "job_id": params.get("job_id"),
        "model": model_id,
        "width": width,
        "height": height,
        "steps": steps,
        "guidance_scale": guidance_scale,
        "seed": seed,
        "cpu_offload": offload_mode != "gpu",
        "offload_mode": offload_mode,
        "memory_fallback": memory_fallback,
        "scheduler": type(pipe.scheduler).__name__,
        "token_counts": token_counts,
        "vae_tiling": vae_tiling,
        "oom_fallback": False,
        "prompt": prompt,
        "negative_prompt": negative_prompt,
        "image": str(image_path),
        "model_load_sec": round(model_load_sec, 2),
        "inference_sec": round(inference_sec, 2),
        "save_sec": round(max(save_sec, 0.0), 2),
        "total_sec": round(time.time() - started, 2),
        "vram_peak_gb": round(vram_peak, 3),
        "torch_version": torch.__version__,
    }
    (job_dir / "image_evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
    print(f"image ready: {image_path} total={evidence['total_sec']}s vram={evidence['vram_peak_gb']}GB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
