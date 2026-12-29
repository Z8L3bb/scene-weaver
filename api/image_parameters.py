"""Small public generation settings, resolved once before a task is queued."""
from __future__ import annotations

import secrets

PRESETS = {"quick": 2, "standard": 4, "detailed": 8}
ASPECTS = {"square": (1024, 1024), "landscape": (1152, 864), "broad": (1248, 832), "wide": (1280, 720)}
DEFAULT_SETTINGS = {"preset": "standard", "aspect": "landscape", "seed_mode": "random", "seed": 42}


def validate_settings(value):
    if not isinstance(value, dict) or set(value) - set(DEFAULT_SETTINGS):
        raise ValueError("生成设置格式无效。")
    settings = {**DEFAULT_SETTINGS, **value}
    for key, choices in [("preset", PRESETS), ("aspect", ASPECTS), ("seed_mode", ("random", "fixed"))]:
        if not isinstance(settings[key], str) or settings[key] not in choices:
            raise ValueError("请选择有效的生成档位、画幅与结果变化方式。")
    if type(settings["seed"]) is not int or not 0 <= settings["seed"] <= 0xFFFFFFFF:
        raise ValueError("固定种子需为 0–4294967295 的整数。")
    return settings


def resolve_parameters(settings=None):
    from api.services import default_image_params
    params = default_image_params()
    normalized = validate_settings({} if settings is None else settings)
    if settings is not None:
        params.update(width=ASPECTS[normalized["aspect"]][0], height=ASPECTS[normalized["aspect"]][1], steps=PRESETS[normalized["preset"]])
    params["seed"] = normalized["seed"] if normalized["seed_mode"] == "fixed" else secrets.randbits(32)
    if params["width"] <= 0 or params["height"] <= 0 or params["width"] % 16 or params["height"] % 16 or params['width']*params['height']>2_000_000:
        raise ValueError("生成尺寸需为正数且为 16 的倍数，最多 200 万像素。")
    if not 2 <= params["steps"] <= 8 or params["guidance_scale"] != 1:
        raise ValueError("Klein 生图配置需使用 2–8 步、1.0 的引导强度。")
    return normalized, params
