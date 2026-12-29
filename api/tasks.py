"""Durable single-worker task queue for the local Scene Weaver service."""
from __future__ import annotations

import copy
import json
import logging
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from api.execution import ExecutionInterrupted, ResourceBusy, execution_context, file_lock, job_lock
from api.task_operations import TaskFailed
from api.storage import atomic_json, now
from api import projects
from api.image_parameters import resolve_parameters

ACTIVE = {"queued", "running"}
OPERATIONS = {"image", "expand", "scene", "viewer", "verify", "pipeline", "scene_pipeline"}
STAGES = {"image": "generating_image", "expand":"generating_image", "scene": "generating_scene", "viewer": "preparing_viewer", "verify": "validating", "pipeline": "generating_image", "scene_pipeline": "generating_scene"}


class JobBusy(ResourceBusy):
    def __init__(self, task):
        self.task = task
        super().__init__("这个项目已有执行中的任务，请等待完成或切换项目。")


class TaskManager:
    def __init__(self, data_dir, executor=None):
        self.data_dir = Path(data_dir)
        self.storage = self.data_dir / ".tasks"
        self.executor = executor
        self.records = {}
        self.queue = deque()
        self.condition = threading.Condition(threading.RLock())
        self.stop_event = threading.Event()
        self.worker = None
        self.owner = None
        self.chat_jobs = set()

    def start(self):
        self.storage.mkdir(parents=True, exist_ok=True)
        self.owner = file_lock(self.storage / "worker.lock", wait=False)
        try:
            self.owner.__enter__()
        except ResourceBusy as error:
            raise RuntimeError("任务目录已由另一个服务使用；请保持单个 API 服务进程。") from error
        try:
            for path in self.storage.glob("task-*.json"):
                record = json.loads(path.read_text(encoding="utf-8"))
                if path.stem != record["task_id"]:
                    raise ValueError(f"Invalid task record: {path.name}")
                self.records[record["task_id"]] = record
                if record["status"] == "running":
                    record.update(status="failed", finished_at=now(), error={"code": "interrupted", "message": "服务重启前任务未完成，可以从失败步骤重试。", "details": ""})
                    self._save(record)
                    if record.get("version_id"):
                        with job_lock(self.data_dir / record["job_id"]):
                            projects.mark_version(self.data_dir / record["job_id"], record["version_id"], "failed")
            for record in sorted(self.records.values(), key=lambda r: r["created_at"]):
                if record["status"] == "queued":
                    if self.executor is None and not record.get("version_id"):
                        record["request_payload"] = copy.deepcopy(record["payload"])
                        try:
                            with job_lock(self.data_dir / record["job_id"]):
                                record["version_id"] = projects.prepare_version(self.data_dir / record["job_id"], record["task_id"], record["operation"], record["payload"])
                        except (ValueError, OSError) as error:
                            record.update(status="failed", finished_at=now(), error={"code": "migration_failed", "message": "旧排队任务缺少可用输入，请重新提交。", "details": str(error)})
                        self._save(record)
                    if record["status"] == "queued":
                        self.queue.append(record["task_id"])
            if self.executor is None:
                # A crash can land between saving a project version and saving
                # its task. Such a version must not stay 'queued' forever.
                for path in self.data_dir.iterdir():
                    if not path.is_dir() or path.name.startswith(".") or not (path / "project.json").exists():
                        continue
                    with job_lock(path):
                        project = projects.load_project(path)
                        changed = False
                        for version in project["versions"]:
                            task = self.records.get(version.get("task_id"))
                            if version["status"] in ACTIVE and (not task or task["status"] not in ACTIVE):
                                version.update(status=task["status"] if task else "failed", recovery_message="提交记录未完成写入，请重新生成。" if not task else "")
                                changed = True
                        if changed:
                            atomic_json(path / "project.json", project)
            self.worker = threading.Thread(target=self._work, name="scene-task-worker", daemon=True)
            self.worker.start()
        except BaseException:
            self.owner.__exit__(None, None, None)
            self.owner = None
            raise

    def stop(self):
        self.stop_event.set()
        with self.condition:
            self.condition.notify_all()
        if self.worker:
            self.worker.join(timeout=30)
            if self.worker.is_alive():
                raise RuntimeError("后台执行尚未退出，任务锁仍保留。")
        if self.owner:
            self.owner.__exit__(None, None, None)
            self.owner = None

    def _save(self, record):
        atomic_json(self.storage / f"{record['task_id']}.json", record)

    def _public(self, record):
        result = copy.deepcopy(record)
        result.pop("payload", None)
        result.pop("request_payload", None)
        if record["status"] == "running" and record["started_at"]:
            result["elapsed_sec"] = round((datetime.now(timezone.utc) - datetime.fromisoformat(record["started_at"])).total_seconds(), 1)
        result["queue_position"] = list(self.queue).index(record["task_id"]) + 1 if record["task_id"] in self.queue else 0
        return result

    def get(self, task_id):
        with self.condition:
            return self._public(self.records[task_id])

    def latest(self, job_id):
        with self.condition:
            values = [r for r in self.records.values() if r["job_id"] == job_id]
            return self._public(max(values, key=lambda r: r["created_at"])) if values else None

    def active(self, job_id):
        with self.condition:
            return next((self._public(r) for r in self.records.values() if r["job_id"] == job_id and r["status"] in ACTIVE), None)

    def ensure_idle(self, job_id):
        with self.condition:
            task = self.active(job_id)
            if task:
                raise JobBusy(task)
            if job_id in self.chat_jobs:
                raise ResourceBusy("这个项目正在处理对话，请稍后提交生成。")

    def forget(self, job_id):
        """Remove only an idle project's execution history after permanent purge."""
        with self.condition:
            self.ensure_idle(job_id)
            task_ids = [key for key, record in self.records.items() if record["job_id"] == job_id]
            for task_id in task_ids:
                (self.storage / f"{task_id}.json").unlink(missing_ok=True)
                del self.records[task_id]

    @contextmanager
    def chat(self, job_id):
        with self.condition:
            self.ensure_idle(job_id)
            self.chat_jobs.add(job_id)
        try:
            with job_lock(self.data_dir / job_id, wait=False):
                yield
        finally:
            with self.condition:
                self.chat_jobs.discard(job_id)

    def submit(self, job_id, operation, payload=None):
        from api.jobs import validate_job_id
        validate_job_id(job_id)
        if operation not in OPERATIONS:
            raise ValueError("unknown task operation")
        with self.condition:
            if self.stop_event.is_set():
                raise ResourceBusy("服务正在停止，请稍后重试。")
            request_id = (payload or {}).get("request_id")
            if request_id is not None:
                if not isinstance(request_id, str) or not request_id or len(request_id) > 128:
                    raise ValueError("invalid request_id")
                for previous in self.records.values():
                    if previous["job_id"] == job_id and previous["payload"].get("request_id") == request_id:
                        if previous["operation"] != operation or previous.get("request_payload", previous["payload"]) != payload:
                            raise ValueError("request_id 已被不同的请求使用。")
                        return self._public(previous)
            self.ensure_idle(job_id)
            record = {"task_id": f"task-{uuid.uuid4().hex}", "job_id": job_id, "operation": operation, "payload": copy.deepcopy(payload or {}), "status": "queued", "stage": STAGES[operation], "phase": "queued", "message": "已加入执行队列", "created_at": now(), "started_at": None, "finished_at": None, "elapsed_sec": 0, "events": [], "result": None, "error": None}
            record["request_payload"] = copy.deepcopy(payload or {})
            if operation in {"image", "pipeline"} and "_image_params" not in record["payload"]:
                settings, params = resolve_parameters(record["payload"].get("generation"))
                record["payload"]["_image_params"] = params
                record["payload"]["generation"] = settings
            # Test executors may intentionally have no assets. The production
            # executor always binds its source and workspace before queuing.
            if self.executor is None:
                with job_lock(self.data_dir / job_id, wait=False):
                    record["version_id"] = projects.prepare_version(self.data_dir / job_id, record["task_id"], operation, record["payload"])
            self._save(record)
            self.records[record["task_id"]] = record
            self.queue.append(record["task_id"])
            self.condition.notify_all()
            return self._public(record)

    def retry(self, task_id, request_id=None):
        with self.condition:
            previous = self.records[task_id]
            if request_id is not None:
                if not isinstance(request_id, str) or not request_id or len(request_id) > 128:
                    raise ValueError("invalid request_id")
                for record in self.records.values():
                    if record["job_id"] == previous["job_id"] and record["payload"].get("request_id") == request_id:
                        if record["payload"].get("retry_of") != task_id:
                            raise ValueError("request_id 已被不同的请求使用。")
                        return self._public(record)
            if previous["status"] != "failed":
                raise ValueError("只有失败的执行可以重试。")
            if self.latest(previous["job_id"])["task_id"] != task_id:
                raise ValueError("项目已有更新的执行，请使用当前结果继续。")
            payload = copy.deepcopy(previous["payload"])
            payload.pop("request_id", None)
            if request_id is not None:
                payload["request_id"] = request_id
            if previous["operation"] in {"pipeline", "scene_pipeline"}:
                payload["resume_from"] = {"image_ready": "generating_scene", "scene_ready": "preparing_viewer"}.get(previous["stage"], previous["stage"])
            payload["retry_of"] = task_id
            return self.submit(previous["job_id"], previous["operation"], payload)

    def _progress(self, record, stage, message, data):
        with self.condition:
            if stage != "failed":
                record["stage"] = stage
            record["message"] = message
            record["phase"] = data.get("phase", stage)
            record["events"] = (record["events"] + [{"at": now(), "stage": stage, "message": message, "data": data}])[-50:]
            self._save(record)

    def _work(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda: self.queue or self.stop_event.is_set())
                if self.stop_event.is_set():
                    return
                record = self.records[self.queue.popleft()]
                record.update(status="running", started_at=now(), phase="starting", message="开始执行")
                self._save(record)
            started = time.monotonic()
            try:
                with execution_context(lambda s, m, d: self._progress(record, s, m, d), self.stop_event):
                    from api.task_operations import execute_task
                    self._progress(record, record["stage"], "等待项目执行资源", {"phase": "waiting_job"})
                    with job_lock(self.data_dir / record["job_id"]):
                        if record.get("version_id"):
                            projects.mark_version(self.data_dir / record["job_id"], record["version_id"], "running")
                        result = (self.executor or execute_task)(record["job_id"], record["operation"], record["payload"], self.data_dir)
                        if record.get("version_id"):
                            projects.mark_version(self.data_dir / record["job_id"], record["version_id"], "succeeded")
                with self.condition:
                    record.update(status="succeeded", result=result, stage=result.get("stage", record["stage"]), phase="complete", message="执行完成")
            except Exception as error:
                logging.getLogger(__name__).exception("Task failed: %s", record["task_id"])
                with self.condition:
                    record.update(status="failed", phase="failed", message="执行失败", error={"code": "interrupted" if isinstance(error, ExecutionInterrupted) else "task_failed", "message": str(error) if isinstance(error, (ExecutionInterrupted, TaskFailed)) else "执行失败，请查看详情并重试。", "details": getattr(error, "details", str(error))})
                if record.get("version_id"):
                    with job_lock(self.data_dir / record["job_id"]):
                        projects.mark_version(self.data_dir / record["job_id"], record["version_id"], "failed")
            finally:
                with self.condition:
                    record.update(finished_at=now(), elapsed_sec=round(time.monotonic() - started, 3))
                    self._save(record)
