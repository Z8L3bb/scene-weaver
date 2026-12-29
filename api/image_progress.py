"""Version-bound image previews and keywords grounded in the actual positive prompt."""
from __future__ import annotations

import re
from pathlib import Path

from api.storage import atomic_json


def prompt_keywords(values, prompt, description=None):
    result = []
    if not isinstance(values, list):
        return result
    for item in values[:8]:
        if not isinstance(item, dict):
            continue
        text, phrase = item.get("text_zh"), item.get("prompt_en")
        if not isinstance(text, str) or not isinstance(phrase, str):
            continue
        text, phrase = text.strip(), phrase.strip()
        if not 1 <= len(text) <= 14 or not 1 <= len(phrase) <= 100:
            continue
        if description is not None and text not in description:
            continue
        if not re.search(r"(?<!\w)" + re.escape(phrase) + r"(?!\w)", prompt, re.IGNORECASE):
            continue
        if any(previous["text_zh"] == text for previous in result):
            continue
        result.append({"text_zh": text, "prompt_en": phrase})
        if len(result) == 4:
            break
    return result


def animation_keywords(compiled, prompt, description=None):
    values = prompt_keywords(compiled.get("keywords", []), prompt, description)
    # Fill presentation slots locally from the actual positive prompt. This adds
    # no provider request, does not expand the model prompt, and covers old caches.
    seen = {item['prompt_en'].casefold() for item in values}
    for clause in re.split(r"[,;\n]", prompt):
        clause = clause.strip().strip('. ')
        if not clause or re.fullmatch(r"(?:\d+k|best quality|high quality|masterpiece)", clause, re.I):
            continue
        fragments = [clause] if len(clause) <= 32 else [match.group() for match in re.finditer(r"\S+(?:[ \t]+\S+){0,2}", clause)]
        for phrase in fragments:
            if len(phrase) < 2 or len(phrase) > 42 or phrase.casefold() in seen:
                continue
            values.append({'text_zh': phrase, 'prompt_en': phrase})
            seen.add(phrase.casefold())
            if len(values) == 8:
                return values
    return values


def prepare_progress(path, params, keywords=()):
    atomic_json(Path(path) / "diffusion.json", {
        "schema_version": 1, "status": "preparing", "run_id": "preparing",
        "keywords": list(keywords), "current": 0, "total": params.get("steps", 30),
        "width": params.get("width", 1024), "height": params.get("height", 1024),
        "noise": None, "frames": [],
    })


def is_progress_asset(name):
    return name in {"diffusion.json", "diffusion-noise.png"} or bool(re.fullmatch(r"diffusion-step-\d{3}\.jpg", name))
