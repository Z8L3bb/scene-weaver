"""Project metadata and immutable result directories, separate from tasks.

Existing flat jobs stay readable. Their assets are copied once, under the job
lock, before the first managed edit; models then only write version directories.
"""
from __future__ import annotations

import json
import hashlib
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path

from api.jobs import validate_job_id
from api.storage import atomic_json, now

ASSETS = {"image.png", "scene.ply", "scene_camera.json", "particles.bin", "manifest.json", "validation.json", "image_evidence.json", "scene_evidence.json", "intent.json", "request.json", "compiled_prompt.json", "image_camera.json", "expansion_geometry.json"}


def read_json(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return default


def nonempty(path):
    return path.is_file() and path.stat().st_size > 0


def image_digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def version_path(path, version_id):
    validate_job_id(version_id)
    return path / "versions" / version_id


def asset_url(job_id, version_id, name):
    return f"/jobs/{job_id}/versions/{version_id}/assets/{name}"


def _legacy(path):
    image = nonempty(path / "image.png")
    scene = nonempty(path / "scene.ply") and nonempty(path / "scene_camera.json")
    if not image and not scene:
        return None
    intent = read_json(path / "intent.json", {})
    return {"version_id": "legacy", "kind": "scene" if scene else "image", "status": "succeeded", "created_at": datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(), "task_id": None, "source_image_version": "legacy" if image else None, "source_association": "legacy_unverified", "prompt": intent.get("prompt", ""), "negative_prompt": intent.get("negative_prompt", ""), "image_ready": image, "scene_ready": scene, "validation": read_json(path / "validation.json", {}), "legacy": True}


def load_project(path):
    saved = read_json(path / "project.json")
    if saved is not None:
        # Preserve existing project names; only new/unnamed projects opt in.
        saved.setdefault("favorite", False)
        saved.setdefault("name_source", "auto" if saved.get("name") == "未命名项目" else "user")
        return saved
    legacy = _legacy(path)
    intent = read_json(path / "intent.json", {})
    prompt = intent.get("prompt", "")
    stamp = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat()
    return {"schema_version": 1, "job_id": path.name, "name": prompt[:32] or "未命名项目", "name_source": "user" if prompt else "auto", "created_at": stamp, "updated_at": stamp, "draft": {"prompt": prompt, "negative_prompt": intent.get("negative_prompt", "")}, "current_image_version": "legacy" if legacy and legacy["image_ready"] else None, "confirmed_image_version": "legacy" if legacy and legacy["scene_ready"] else None, "current_scene_version": "legacy" if legacy and legacy["scene_ready"] else None, "latest_scene_version": "legacy" if legacy and legacy["scene_ready"] else None, "versions": [legacy] if legacy else []}


def ensure_project(path):
    path.mkdir(parents=True, exist_ok=True)
    project = load_project(path)
    if not (path / "project.json").exists():
        legacy = next((v for v in project["versions"] if v["version_id"] == "legacy"), None)
        if legacy:
            target = version_path(path, "legacy")
            target.mkdir(parents=True, exist_ok=True)
            for name in ASSETS:
                if nonempty(path / name):
                    shutil.copy2(path / name, target / name)
            make_thumbnail(target)
        atomic_json(path / "project.json", project)
    return project


def get_version(path, version_id, project=None):
    project = project or load_project(path)
    version = next((v for v in project["versions"] if v["version_id"] == version_id), None)
    if not version:
        raise KeyError("version not found")
    return version


def require_version(path, version_id, project=None):
    try:
        return get_version(path, version_id, project)
    except KeyError:
        raise ValueError("所选结果版本不存在。")


def resolve_version(path, version_id):
    get_version(path, version_id)
    target = version_path(path, version_id)
    # Read-only compatibility before migration; managed versions never fall back.
    return path if version_id == "legacy" and not target.exists() else target


def make_thumbnail(path):
    if not nonempty(path / "image.png"):
        return
    try:
        from PIL import Image
        with Image.open(path / "image.png") as image:
            image.thumbnail((192, 192))
            image.convert("RGB").save(path / "thumbnail.jpg", quality=80)
    except (OSError, ValueError):
        pass


def snapshot(path):
    project = load_project(path)
    versions = []
    for stored in project["versions"]:
        version = dict(stored)
        target = resolve_version(path, version["version_id"])
        version["image_url"] = asset_url(path.name, version["version_id"], "image.png") if version.get("image_ready") else None
        version["thumbnail_url"] = asset_url(path.name, version["version_id"], "thumbnail.jpg") if nonempty(target / "thumbnail.jpg") else version["image_url"]
        version["scene_url"] = asset_url(path.name, version["version_id"], "scene.ply") if version.get("scene_ready") else None
        evidence = read_json(target / "image_evidence.json", {})
        params = read_json(target / "request.json", {}).get("params", stored.get("requested_params", {}))
        version["params"] = {**params, **{key: evidence[key] for key in ("model", "width", "height", "steps", "guidance_scale", "seed", "oom_fallback", "memory_fallback", "offload_mode", "scheduler") if key in evidence}}
        versions.append(version)
    result = {**project, "favorite": project.get("favorite", False), "versions": versions}
    image = next((v for v in versions if v["version_id"] == project["current_image_version"]), None)
    scene = next((v for v in versions if v["version_id"] == project["current_scene_version"]), None)
    draft = project.get("draft", {})
    result.update(image_ready=bool(image and image.get("image_ready")), scene_ready=bool(scene and scene.get("scene_ready")), scene_stale=bool(scene and scene.get("source_image_version") != project["current_image_version"]), thumbnail_url=image.get("thumbnail_url") if image else None, prompt=draft.get("description_zh") or draft.get("prompt", ""))
    return result


def update_project(path, changes):
    project = ensure_project(path)
    if "favorite" in changes:
        if type(changes["favorite"]) is not bool:
            raise ValueError("收藏状态必须为布尔值。")
        project["favorite"] = changes["favorite"]
    if "name" in changes:
        name = changes["name"]
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
            raise ValueError("项目名称需为 1–80 个字符。")
        project["name"] = name.strip()
        project["name_source"] = "user"
    if "draft" in changes:
        draft = changes["draft"]
        if not isinstance(draft, dict) or any(not isinstance(draft.get(key, ""), str) or len(draft.get(key, "")) > 20000 for key in ("prompt", "negative_prompt", "description_zh", "negative_zh")):
            raise ValueError("提示词草稿格式无效。")
        fields = ("description_zh", "negative_zh") if "description_zh" in draft else ("prompt", "negative_prompt")
        project["draft"] = {key: draft.get(key, "") for key in fields}
    if "image_version" in changes:
        version = require_version(path, changes["image_version"], project)
        if not version.get("image_ready"):
            raise ValueError("此版本尚无可用图片。")
        project["current_image_version"] = version["version_id"]
        project["confirmed_image_version"] = version["version_id"]
    if "scene_version" in changes:
        version = require_version(path, changes["scene_version"], project)
        if not version.get("scene_ready") or not version.get("validation", {}).get("ok"):
            raise ValueError("此版本尚无通过校验的场景。")
        source = require_version(path, version.get("source_image_version"), project)
        if not source.get("image_ready"):
            raise ValueError("此场景的源图不可用。")
        project["current_scene_version"] = version["version_id"]
        project["current_image_version"] = source["version_id"]
        project["confirmed_image_version"] = source["version_id"]
    project["updated_at"] = now()
    atomic_json(path / "project.json", project)
    return snapshot(path)


def automatic_name(path, name):
    """Called under the project reservation; never overwrite a user's title."""
    if not isinstance(name, str) or not name.strip():
        return
    project = ensure_project(path)
    if project["name_source"] != "auto":
        return
    project["name"] = name.strip()[:40]
    project["updated_at"] = now()
    atomic_json(path / "project.json", project)


def prepare_version(path, task_id, operation, payload):
    project = ensure_project(path)
    if payload.get("retry_of") and payload.get("_version"):
        version = require_version(path, payload["_version"], project)
        if version["status"] != "failed":
            raise ValueError("此版本不能重试。")
        version.update(status="queued", task_id=task_id)
    else:
        version_id = f"v-{uuid.uuid4().hex[:16]}"
        target = version_path(path, version_id)
        source_id = None
        source_association = "version_bound"
        source_digest = None
        kind = "image" if operation in {"image","expand"} else "scene"
        legacy_resume = payload.get("resume_from") in {"preparing_viewer", "validating"} and not payload.get("_version")
        if legacy_resume:
            source_scene = project["latest_scene_version"] or project["current_scene_version"]
            if not source_scene:
                raise ValueError("旧执行没有可恢复的场景，请重新重建。")
            previous = require_version(path, source_scene, project)
            source_id = previous["source_image_version"]
            source_association = previous.get("source_association", "legacy_unverified")
            source_digest = previous.get("source_image_sha256")
            previous_path = resolve_version(path, source_scene)
            target.mkdir(parents=True)
            for name in ASSETS:
                if nonempty(previous_path / name):
                    shutil.copy2(previous_path / name, target / name)
        elif operation == 'expand':
            from api.image_geometry import validate_expansion, expansion_size, read_image_camera
            from api.image_backend import FILL, FILL_REVISION
            from PIL import Image
            import secrets
            parent_id=payload.get('image_version') or project['current_image_version']
            if not parent_id or not require_version(path,parent_id,project).get('image_ready'):
                raise ValueError('请先生成并选择一张图片，再扩展画面。')
            parent=require_version(path,parent_id,project);previous_path=resolve_version(path,parent_id)
            expansion=validate_expansion(payload.get('expansion',{}))
            with Image.open(previous_path/'image.png') as im:width,height=expansion_size(im.size,expansion['percent'])
            camera=read_image_camera(previous_path/'image.png')
            payload.update(expansion=expansion,image_version=parent_id,prompt=parent.get('prompt',''),negative_prompt=parent.get('negative_prompt',''))
            for key in ('description_zh','negative_zh'):
                if key in parent:payload[key]=parent[key]
            payload['_image_params']={'model':FILL,'revision':FILL_REVISION,'_action':'expand','steps':30,'guidance_scale':30.,
                'seed':payload['seed'] if 'seed' in payload else secrets.randbits(32),'width':width,'height':height,'expansion':expansion}
            source_id=version_id;target.mkdir(parents=True)
            shutil.copy2(previous_path/'image.png',target/'source_image.png')
            atomic_json(target/'source_camera.json',camera)
            if nonempty(previous_path/'compiled_prompt.json'):shutil.copy2(previous_path/'compiled_prompt.json',target/'compiled_prompt.json')
        elif operation in {"scene", "scene_pipeline"} or (operation == "pipeline" and payload.get("resume_from") == "generating_scene"):
            if payload.get("image"):
                # Preserve compatibility with local CLI clients selecting a file.
                source = Path(payload["image"])
                if not nonempty(source):
                    raise ValueError("源图文件不存在或为空。")
                from PIL import Image
                try:
                    with Image.open(source) as image:
                        image.verify()
                except (OSError, ValueError) as error:
                    raise ValueError("源图文件无法作为图片读取。") from error
                source_id = f"v-{uuid.uuid4().hex[:16]}"
                imported = version_path(path, source_id)
                imported.mkdir(parents=True)
                shutil.copy2(source, imported / "image.png")
                make_thumbnail(imported)
                project["versions"].append({"version_id": source_id, "kind": "image", "status": "succeeded", "created_at": now(), "task_id": None, "source_image_version": source_id, "prompt": "", "negative_prompt": "", "image_ready": True, "scene_ready": False, "imported": True})
            else:
                source_id = payload.get("image_version") or project["confirmed_image_version"] or project["current_image_version"]
                if not source_id or not require_version(path, source_id, project).get("image_ready"):
                    raise ValueError("请先生成并选择一张源图。")
            target.mkdir(parents=True)
            shutil.copy2(resolve_version(path, source_id) / "image.png" if not payload.get("image") else imported / "image.png", target / "image.png")
            source_path=imported if payload.get('image') else resolve_version(path,source_id)
            if nonempty(source_path/'image_camera.json'):
                shutil.copy2(source_path/'image_camera.json',target/'image_camera.json')
            project["current_image_version"] = source_id
            project["confirmed_image_version"] = source_id
            source_digest = image_digest(target / "image.png")
        elif operation in {"viewer", "verify"}:
            source_scene = payload.get("scene_version") or project["latest_scene_version"] or project["current_scene_version"]
            if not source_scene:
                raise ValueError("项目尚无场景，请先重建。")
            previous = require_version(path, source_scene, project)
            source_id = previous["source_image_version"]
            source_association = previous.get("source_association", "legacy_unverified")
            source_digest = previous.get("source_image_sha256")
            previous_path = resolve_version(path, source_scene)
            target.mkdir(parents=True)
            for name in ASSETS:
                if nonempty(previous_path / name):
                    shutil.copy2(previous_path / name, target / name)
        else:
            source_id = version_id
            target.mkdir(parents=True)
        version = {"version_id": version_id, "kind": kind, "status": "queued", "created_at": now(), "task_id": task_id, "source_image_version": source_id, "source_image_sha256": source_digest, "source_association": source_association, "prompt": payload.get("prompt", ""), "negative_prompt": payload.get("negative_prompt", ""), "image_ready": False, "scene_ready": False}
        if operation=='expand':
            version.update(parent_image_version=parent_id,expansion=expansion,generation=parent.get('generation',{}),
                initial_params=parent.get('initial_params') or read_json(previous_path/'image_evidence.json',parent.get('requested_params',{})),requested_params=payload['_image_params'])
        if operation in {"image", "pipeline"}:
            version["generation"] = payload.get("generation", {})
            version["requested_params"] = payload.get("_image_params", {})
            project["generation_settings"] = payload.get("generation", {})
        if "description_zh" in payload:
            version.update(description_zh=payload["description_zh"], negative_zh=payload.get("negative_zh", ""))
            if operation in {"image", "pipeline"}:
                from api.agent import description_hash
                source_hash = description_hash(payload["description_zh"], payload.get("negative_zh", ""))
                for previous in reversed(project["versions"]):
                    if previous.get("kind") == "image" and previous.get("image_ready"):
                        compiled = read_json(resolve_version(path, previous["version_id"]) / "compiled_prompt.json", {})
                        if compiled.get("source_hash") == source_hash:
                            atomic_json(target / "compiled_prompt.json", compiled)
                            break
        project["versions"].append(version)
        payload["_version"] = version_id
        if operation in {"image", "pipeline"}:
            fields = ("description_zh", "negative_zh") if "description_zh" in payload else ("prompt", "negative_prompt")
            project["draft"] = {key: payload.get(key, "") for key in fields}
            if "description_zh" in payload:
                from api.agent import read_creative
                creative = read_creative(path)
                creative.update(description_zh=payload["description_zh"], negative_zh=payload.get("negative_zh", ""), summary=payload["description_zh"][:240], question="", options=[], ready=True, revision=creative["revision"] + 1)
                from api.creative_state import set_creative
                set_creative(path, creative)
            if project["name"] == "未命名项目":
                project["name"] = (payload.get("description_zh") or payload.get("prompt", ""))[:32] or project["name"]
    project["updated_at"] = now()
    atomic_json(path / "project.json", project)
    return version["version_id"]


def save_compiled(path, version_id, compiled):
    """Bind generated English to its immutable Chinese source, never a newer draft."""
    from api.agent import description_hash
    project = load_project(path)
    version = get_version(path, version_id, project)
    version.update(prompt=compiled["prompt"], negative_prompt=compiled["negative_prompt"], compiler_model=compiled["model"], description_hash=compiled["source_hash"], defaults_zh=compiled["defaults_zh"])
    draft = project.get("draft", {})
    if draft.get("description_zh") and description_hash(draft["description_zh"], draft.get("negative_zh", "")) == compiled["source_hash"]:
        draft.update(prompt=compiled["prompt"], negative_prompt=compiled["negative_prompt"])
        if project["name_source"] == "auto" and compiled.get("project_name"):
            project["name"] = compiled["project_name"]
    atomic_json(path / "project.json", project)


def mark_version(path, version_id, status):
    project = load_project(path)
    version = get_version(path, version_id, project)
    version["status"] = status
    project["updated_at"] = now()
    atomic_json(path / "project.json", project)


def checkpoint(path, version_id, stage):
    project = load_project(path)
    version = get_version(path, version_id, project)
    target = version_path(path, version_id)
    if stage == "generating_image":
        if not nonempty(target / "image.png"):
            raise ValueError("生成器没有输出有效图片。")
        from PIL import Image
        with Image.open(target / "image.png") as image:
            image.verify()
        version["image_ready"] = True
        version["source_image_sha256"] = image_digest(target / "image.png")
        project["current_image_version"] = version_id
        project["confirmed_image_version"] = None
        make_thumbnail(target)
    if stage in {"generating_scene", "validating"}:
        if not nonempty(target / "scene.ply") or not nonempty(target / "scene_camera.json"):
            raise ValueError("重建结果缺少场景或相机。")
        if version.get("source_image_sha256") and image_digest(target / "image.png") != version["source_image_sha256"]:
            raise ValueError("重建源图与版本记录不一致。")
        project["latest_scene_version"] = version_id
    if stage == "validating":
        validation = read_json(target / "validation.json", {})
        if not validation.get("ok"):
            raise ValueError("场景校验未通过。")
        version.update(scene_ready=True, validation=validation)
        project["current_scene_version"] = version_id
        if project["current_image_version"] == version["source_image_version"]:
            project["confirmed_image_version"] = version["source_image_version"]
    project["updated_at"] = now()
    atomic_json(path / "project.json", project)
