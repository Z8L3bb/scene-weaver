"""Small live VAE previews; never change scheduler results or random draws."""
from __future__ import annotations

import copy
import functools
import json
import sys
import uuid
from pathlib import Path

from api.storage import atomic_json


class SDXLProgressCapture:
    def __init__(self, pipe, path, steps, width, height, enabled=True):
        self.pipe, self.path = pipe, Path(path)
        self.steps, self.width, self.height = steps, width, height
        self.enabled = enabled
        # Copy before Accelerate hooks are installed. This decoder has no UNet
        # offload hooks, so a preview does not evict the diffusion model per step.
        self.vae = copy.deepcopy(pipe.vae) if enabled else None
        self.prepare_latents = pipe.prepare_latents
        self.scheduler_step = pipe.scheduler.step
        try:
            self.keywords = json.loads((self.path / "diffusion.json").read_text()).get("keywords", [])
        except (OSError, ValueError):
            self.keywords = []
        self.data = {}
        @functools.wraps(self.prepare_latents)
        def prepare(*args, **kwargs):
            return self._prepare(*args, **kwargs)
        @functools.wraps(self.scheduler_step)
        def step(*args, **kwargs):
            return self._step(*args, **kwargs)
        pipe.prepare_latents = prepare
        pipe.scheduler.step = step

    def reset(self):
        self.data = {"schema_version": 1, "status": "loading", "run_id": uuid.uuid4().hex,
                     "keywords": self.keywords, "current": 0, "total": self.steps,
                     "width": self.width, "height": self.height, "noise": None, "frames": [],
                     "preview_method": "VAE decode of Euler pred_original_sample"}
        self._save()

    def _save(self):
        atomic_json(self.path / "diffusion.json", self.data)

    def _prepare(self, *args, **kwargs):
        import torch
        from PIL import Image
        result = self.prepare_latents(*args, **kwargs)
        channel = (result[0, 0] / self.pipe.scheduler.init_noise_sigma).float().cpu()
        display = ((1 + torch.erf(channel / 2**0.5)) * 127.5).clamp(0, 255).byte().numpy()
        temporary = self.path / ".diffusion-noise.tmp"
        Image.fromarray(display, "L").convert("RGB").save(temporary, format="PNG")
        temporary.replace(self.path / "diffusion-noise.png")
        self.data.update(status="denoising", noise="diffusion-noise.png")
        self._save()
        return result

    def _step(self, *args, **kwargs):
        import torch
        import torch.nn.functional as F
        result = self.scheduler_step(*args, **kwargs)
        self.data["current"] += 1
        current = self.data["current"]
        prediction = result[1] if isinstance(result, tuple) and len(result) > 1 else getattr(result, "pred_original_sample", None)
        if self.enabled and prediction is not None:
            try:
                self.vae.to(device="cuda", dtype=torch.float32)
                latent = prediction.detach().float()
                ratio = min(1, 48 / max(latent.shape[-2:]))
                if ratio < 1:
                    latent = F.interpolate(latent, size=(max(8, round(latent.shape[-2] * ratio)), max(8, round(latent.shape[-1] * ratio))), mode="bilinear", align_corners=False)
                decoded = self.vae.decode(latent / self.vae.config.scaling_factor, return_dict=False)[0]
                image = self.pipe.image_processor.postprocess(decoded, output_type="pil")[0]
                name = f"diffusion-step-{current:03d}.jpg"
                temporary = self.path / ".diffusion-preview.tmp"
                image.save(temporary, format="JPEG", quality=87)
                temporary.replace(self.path / name)
                self.data["frames"].append({"step": current, "timestep": float(args[1]), "file": name})
            except RuntimeError as error:
                # The final image remains available even if this optional decoder
                # lacks memory; a missing preview is never fabricated.
                self.enabled = False
                self.vae.to("cpu")
                self.data["preview_unavailable"] = True
                print(f"Live preview stopped: {type(error).__name__}", file=sys.stderr, flush=True)
        self._save()
        return result

    def finish(self):
        self.data.update(status="complete", final="image.png")
        self._save()

    def close(self):
        if self.vae is not None:
            self.vae.to("cpu")

