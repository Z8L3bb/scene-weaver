"""Check the exact model input, including Klein's Qwen chat template."""
from functools import lru_cache
import os
from pathlib import Path


@lru_cache(maxsize=2)
def tokenizers(model):
    from api.image_backend import KLEIN, KLEIN_REVISION, snapshot
    if model==KLEIN:
        from transformers import AutoTokenizer
        return (AutoTokenizer.from_pretrained(snapshot(model,KLEIN_REVISION)/'tokenizer',local_files_only=True),)
    from transformers import CLIPTokenizer
    from huggingface_hub import try_to_load_from_cache
    if Path(model).is_dir():
        root = Path(model)
    else:
        cached = try_to_load_from_cache(model, "model_index.json")
        if not isinstance(cached, str):
            raise ValueError("本地生图模型的文字编码配置尚未准备好，请检查模型文件后重试。")
        root = Path(cached).parent
    return tuple(CLIPTokenizer.from_pretrained(root / name, local_files_only=True) for name in ("tokenizer", "tokenizer_2"))


def inspect_prompt(prompt, negative_prompt="", model=None):
    from api.image_backend import KLEIN, model_prompt
    model = model or KLEIN
    encoders = tokenizers(model)
    if model==KLEIN:
        text=encoders[0].apply_chat_template([{'role':'user','content':model_prompt(prompt,negative_prompt)}],tokenize=False,add_generation_prompt=True,enable_thinking=False)
        count=len(encoders[0].encode(text,truncation=False))
        return {'positive':[count],'negative':[0],'limits':[512],'fits':count<=512,'input_mode':'single_prompt_with_exclusion_constraints'}
    counts = {"positive": [len(t.encode(prompt, truncation=False, verbose=False)) for t in encoders],
              "negative": [len(t.encode(negative_prompt, truncation=False, verbose=False)) for t in encoders],
              "limits": [t.model_max_length for t in encoders]}
    counts["fits"] = all(count <= limit for key in ("positive", "negative") for count, limit in zip(counts[key], counts["limits"]))
    return counts


def require_prompt_fit(prompt, negative_prompt="", model=None):
    counts = inspect_prompt(prompt, negative_prompt, model)
    if not counts["fits"]:
        raise ValueError("生成描述超过模型长度限制，请重新整理后生成；原有图片和中文想法已保留。")
    return counts
