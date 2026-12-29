"""The same synchronous services run inside a durable background execution."""
from api.execution import check_interrupted, report_progress
from api.pipeline import prepare_viewer_for_job, run_scene_for_job, verify_scene_for_job
from api.services import generate_image_for_job, expand_image_for_job
from api import projects, agent
from api.creative_review import approved_cache
from api.storage import atomic_json
from api.prompt_tokens import require_prompt_fit, inspect_prompt
from api.image_progress import animation_keywords, prepare_progress


class TaskFailed(RuntimeError):
    def __init__(self, message, details=""):
        self.details = details
        super().__init__(message)


def execute_task(job_id, operation, payload, data_dir):
    project_path = data_dir / job_id
    version_id = payload.get("_version")
    service_id = version_id or job_id
    service_dir = project_path / "versions" if version_id else data_dir
    def image():
        target = service_dir / service_id
        prepare_progress(target, payload.get("_image_params") or {})
        compiled = {}
        prompt, negative = payload.get("prompt", ""), payload.get("negative_prompt", "")
        if "description_zh" in payload and operation!='expand':
            target = service_dir / service_id
            source_hash = agent.description_hash(payload["description_zh"], payload.get("negative_zh", ""))
            compiled = projects.read_json(target / "compiled_prompt.json", {})
            from api.image_backend import KLEIN
            if not approved_cache(compiled, {'description_zh': payload['description_zh'].strip(), 'negative_zh': payload.get('negative_zh', '').strip()}, agent.ai_env()['model']) or compiled.get('compiler_backend')!=KLEIN or compiled.get("source_hash") != source_hash or not isinstance(compiled.get("prompt"), str) or not compiled["prompt"].strip() or not inspect_prompt(compiled["prompt"], compiled.get("negative_prompt", ""))["fits"]:
                report_progress("generating_image", "正在整理生成提示词", {"phase": "compiling_prompt"})
                try:
                    compiled = agent.compile_prompt(payload["description_zh"], payload.get("negative_zh", ""))
                except ValueError as error:
                    if getattr(error, 'audit', None):
                        atomic_json(target / 'compiled_review_failure.json', error.audit)
                    raise TaskFailed(f"生成提示词整理失败：{error} 中文草稿和已有结果已保留，可以重试。") from error
                check_interrupted()
                atomic_json(target / "compiled_prompt.json", compiled)
            if version_id:
                projects.save_compiled(project_path, version_id, compiled)
            prompt, negative = compiled["prompt"], compiled["negative_prompt"]
        check_interrupted()
        try:
            require_prompt_fit(prompt, negative)
        except ValueError as error:
            raise TaskFailed(str(error)) from error
        prepare_progress(target, payload.get("_image_params") or {}, animation_keywords(compiled, prompt, payload.get("description_zh")))
        report_progress("generating_image", "生成图片", {"phase": "model_starting"})
        runner=expand_image_for_job if operation=='expand' else generate_image_for_job
        return runner(service_id, prompt, negative_prompt=negative, params=payload.get("_image_params"), data_dir=service_dir)
    steps = {
        "generating_image": image,
        "generating_scene": lambda: run_scene_for_job(service_id, image=None if version_id else payload.get("image"), data_dir=service_dir),
        "preparing_viewer": lambda: prepare_viewer_for_job(service_id, particle_budget=payload.get("particle_budget"), data_dir=service_dir),
        "validating": lambda: verify_scene_for_job(service_id, data_dir=service_dir),
    }
    order = {"image": ["generating_image"], "expand":["generating_image"], "scene": ["generating_scene"], "viewer": ["preparing_viewer"], "verify": ["validating"], "pipeline": list(steps), "scene_pipeline": list(steps)[1:]}[operation]
    resume = payload.get("resume_from")
    if resume:
        if resume not in order:
            raise TaskFailed("恢复步骤无效，请重新提交任务。")
        order = order[order.index(resume):]
    results = {}
    labels = {"generating_image": "生成图片", "generating_scene": "重建 3D 场景", "preparing_viewer": "准备查看资产", "validating": "校验场景"}
    for stage in order:
        check_interrupted()
        report_progress(stage, labels[stage])
        result = steps[stage]()
        if result.get("status") == "failed":
            detail = result.get("result", {})
            raise TaskFailed(f"{labels[stage]}失败，可以重试这个步骤。", str(detail.get("error") or detail.get("errors") or result.get("detail") or detail))
        results[stage] = result
        if version_id:
            projects.checkpoint(project_path, version_id, stage)
            if stage == 'generating_image':
                from api.tour_opening import schedule_image_opening
                schedule_image_opening(data_dir,job_id,version_id)
    if operation in {"pipeline", "scene_pipeline"}:
        return {"job_id": job_id, "version_id": version_id, "status": "ready", "stage": "ready", "steps": results}
    return {**result, "job_id": job_id, "version_id": version_id}
