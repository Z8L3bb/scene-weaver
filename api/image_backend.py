"""Pinned local image backends; importing this module never loads a model."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KLEIN = 'black-forest-labs/FLUX.2-klein-4B'
KLEIN_REVISION = 'e7b7dc27f91deacad38e78976d1f2b499d76a294'
FILL = 'black-forest-labs/FLUX.1-Fill-dev'
FILL_REVISION = '358293da0354175698b67ec8299acf928313a78a'
FILL_NF4 = 'diffusers/FLUX.1-Fill-dev-nf4'
FILL_NF4_REVISION = 'affe813a66938ecfcf20d0ba96007c14ee328537'
OUTPAINT_INSTRUCTION = (
    'Seamlessly extend the visible scene beyond the left and right image edges. '
    'The entire canvas is a single continuous scene viewed from the same camera position. '
    'Continue the content already visible in the source, matching its perspective, scale, '
    'lighting, colors and textures. Keep the central subject and composition unchanged.'
)

def flux_python():
    return os.environ.get('FLUX_PYTHON', str(ROOT / '.envs/flux/bin/python'))

def model_cache():
    return Path(os.environ.get('FLUX_CACHE_DIR', str(ROOT / 'models/flux-cache')))

def snapshot(model, revision):
    return model_cache() / ('models--' + model.replace('/', '--')) / 'snapshots' / revision

def model_prompt(prompt, negative_prompt=''):
    # Distilled Klein has no negative-text CFG branch. Preserve the existing
    # exclusion field as natural-language constraints in its single input.
    return prompt.strip() + (f'\nAvoid these visual elements or defects: {negative_prompt.strip()}.' if negative_prompt.strip() else '')

def fill_prompts(prompt,negative_prompt=''):
    # CLIP receives the source's scene description. T5 receives the longer
    # instructions; no scene-specific nouns are invented by the template.
    clip=prompt.strip() or 'A seamless continuation of the visible scene.'
    t5=model_prompt(prompt,negative_prompt)+'\n'+OUTPAINT_INSTRUCTION
    return clip,t5
