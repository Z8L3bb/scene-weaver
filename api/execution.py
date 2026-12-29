"""Execution context, cross-process locks and bounded model subprocesses."""
from __future__ import annotations

import contextvars
import fcntl
import functools
import inspect
import os
import signal
import subprocess
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from api.scene_progress import SceneProgressReader, checkpoint

ROOT = Path(__file__).resolve().parents[1]
_reporter = contextvars.ContextVar("task_reporter", default=None)
_stop = contextvars.ContextVar("task_stop", default=None)
_job_fds = contextvars.ContextVar("job_lock_fds", default={})


class ExecutionInterrupted(RuntimeError):
    pass


class ResourceBusy(RuntimeError):
    pass


def report_progress(stage, message, data=None):
    callback = _reporter.get()
    if callback:
        callback(stage, message, data or {})


def check_interrupted():
    event = _stop.get()
    if event and event.is_set():
        raise ExecutionInterrupted("服务停止，执行已中断；可以从失败步骤重试。")


@contextmanager
def execution_context(reporter, stop_event):
    a = _reporter.set(reporter)
    b = _stop.set(stop_event)
    try:
        yield
    finally:
        _stop.reset(b)
        _reporter.reset(a)


@contextmanager
def file_lock(path, *, wait=True, timeout=900):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout
    with path.open("a+b") as handle:
        while True:
            check_interrupted()
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if not wait:
                    raise ResourceBusy("该资源正在使用中。")
                if time.monotonic() >= deadline:
                    raise TimeoutError("等待执行资源超时。")
                event = _stop.get()
                if event:
                    event.wait(0.1)
                else:
                    time.sleep(0.1)
        try:
            yield handle.fileno()
        finally:
            # close releases the lock; an inherited child descriptor keeps it
            # alive if the API process crashes while a model is still running.
            pass


@contextmanager
def job_lock(path, *, wait=True):
    key = str(Path(path).resolve())
    held = _job_fds.get()
    if key in held:
        yield
        return
    with file_lock(Path(path) / ".execution.lock", wait=wait) as fd:
        token = _job_fds.set({**held, key: fd})
        try:
            yield
        finally:
            _job_fds.reset(token)


def locked_job(function):
    signature = inspect.signature(function)

    @functools.wraps(function)
    def run(*args, **kwargs):
        bound = signature.bind(*args, **kwargs)
        data_dir = bound.arguments.get("data_dir") or ROOT / "data/jobs"
        job_id = bound.arguments["job_id"]
        from api.jobs import job_dir
        with job_lock(job_dir(Path(data_dir), job_id)):
            return function(*args, **kwargs)
    return run


def _terminate_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    # Kill grandchildren too, even if their parent exited on SIGTERM first.
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait(timeout=5)


def run_gpu_command(cmd, *, cwd, timeout, stage, env=None, lock_path=None):
    """Keep GPU/job leases in the child; bound waits and terminate its group."""
    lock_path = lock_path or os.environ.get("SCENE_GPU_LOCK") or ROOT / "data/runtime/gpu.lock"
    report_progress(stage, "等待 GPU 执行资源", {"phase": "waiting_gpu"})
    with file_lock(lock_path, timeout=timeout) as fd:
        check_interrupted()
        with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
            proc = subprocess.Popen(
                cmd, cwd=cwd, env=env, stdout=stdout, stderr=stderr,
                start_new_session=True,
                pass_fds=tuple({fd, *_job_fds.get().values()}),
            )
            deadline = time.monotonic() + timeout
            try:
                data = {"phase": "model_running"}
                reader = None
                if stage == "generating_scene":
                    data["progress"] = checkpoint(1)
                    reader = SceneProgressReader(report_progress)
                report_progress(stage, "模型子进程运行中", data)
                while proc.poll() is None:
                    if reader:
                        reader.poll((stdout, stderr))
                    check_interrupted()
                    if time.monotonic() >= deadline:
                        raise subprocess.TimeoutExpired(cmd, timeout)
                    event = _stop.get()
                    if event:
                        event.wait(0.1)
                    else:
                        time.sleep(0.1)
            except BaseException:
                _terminate_group(proc)
                raise
            if reader:
                reader.poll((stdout, stderr), final=True)
                if proc.returncode == 0:
                    report_progress(stage, "重建结果已生成", {"phase": "scene_output_ready", "progress": checkpoint(7)})
            stdout.seek(0); stderr.seek(0)
            # Only tails are used by services. Avoid retaining huge model logs.
            stdout.seek(max(0, os.fstat(stdout.fileno()).st_size - 16000))
            stderr.seek(max(0, os.fstat(stderr.fileno()).st_size - 16000))
            return subprocess.CompletedProcess(
                cmd, proc.returncode,
                stdout.read().decode("utf-8", "replace"),
                stderr.read().decode("utf-8", "replace"),
            )
