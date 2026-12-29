"""Task/API lifecycle and real subprocess-lock regression tests; no models."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api.execution import check_interrupted, run_gpu_command, file_lock, ResourceBusy
from api.tasks import TaskManager, JobBusy
from api.task_operations import TaskFailed, execute_task
from api.jobs import ensure_job_files
from api.models import JobState
from fastapi.testclient import TestClient
import api.main as main


def wait_task(manager, task_id):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        task = manager.get(task_id)
        if task["status"] not in {"queued", "running"}:
            return task
        time.sleep(0.01)
    raise AssertionError("Task did not finish")


class Tasks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.managers = []

    def tearDown(self):
        for manager in self.managers:
            manager.stop()
        self.temp.cleanup()

    def manager(self, executor):
        manager = TaskManager(self.root, executor)
        manager.start()
        self.managers.append(manager)
        return manager

    def test_serial_queue_duplicate_guard_and_persistence(self):
        entered, release = threading.Event(), threading.Event()
        calls = []
        def execute(job_id, operation, payload, data_dir):
            calls.append(job_id)
            if job_id == "one":
                entered.set()
                self.assertTrue(release.wait(3))
            return {"status": "ready", "stage": "ready"}
        manager = self.manager(execute)
        first = manager.submit("one", "image", {"prompt": "one", "request_id": "same-request"})
        self.assertTrue(entered.wait(2))
        self.assertEqual(manager.submit("one", "image", {"prompt": "one", "request_id": "same-request"})["task_id"], first["task_id"])
        with self.assertRaises(JobBusy): manager.submit("one", "scene")
        second = manager.submit("two", "scene")
        self.assertEqual(manager.get(second["task_id"])["queue_position"], 1)
        self.assertEqual(calls, ["one"])
        release.set()
        self.assertEqual(wait_task(manager, first["task_id"])["status"], "succeeded")
        self.assertEqual(wait_task(manager, second["task_id"])["status"], "succeeded")
        self.assertEqual(manager.submit("one", "image", {"prompt": "one", "request_id": "same-request"})["task_id"], first["task_id"])
        saved = json.loads((manager.storage / f"{first['task_id']}.json").read_text())
        self.assertEqual(saved["status"], "succeeded")
        self.assertEqual(calls, ["one", "two"])
        manager.stop()
        restored = self.manager(execute)
        self.assertEqual(restored.latest("one")["task_id"], first["task_id"])
        self.assertEqual(calls, ["one", "two"])

    def test_shutdown_interrupts_running_and_restart_resumes_queued(self):
        entered = threading.Event()
        def execute(*args):
            entered.set()
            while True:
                check_interrupted()
                time.sleep(0.01)
        manager = self.manager(execute)
        first = manager.submit("one", "scene")
        self.assertTrue(entered.wait(2))
        second = manager.submit("two", "scene")
        with self.assertLogs("api.tasks", level="ERROR"): manager.stop()
        self.assertEqual(manager.get(first["task_id"])["error"]["code"], "interrupted")
        self.assertEqual(manager.get(second["task_id"])["status"], "queued")
        restored = self.manager(lambda *a: {"status": "scene_ready"})
        self.assertEqual(wait_task(restored, second["task_id"])["status"], "succeeded")
        # Simulate a process crash leaving a running record on disk.
        restored.stop()
        path = restored.storage / f"{first['task_id']}.json"
        record = json.loads(path.read_text()); record["status"] = "running"
        path.write_text(json.dumps(record))
        restarted = self.manager(lambda *a: {"status": "ready"})
        self.assertEqual(restarted.get(first["task_id"])["error"]["code"], "interrupted")

    def test_worker_ownership_and_chat_guard(self):
        manager = self.manager(lambda *a: {"status": "ready"})
        with self.assertRaises(RuntimeError): TaskManager(self.root).start()
        with manager.chat("one"):
            with self.assertRaises(ResourceBusy): manager.submit("one", "image")
            task = manager.submit("two", "image")
        self.assertEqual(wait_task(manager, task["task_id"])["status"], "succeeded")

    def test_retry_request_id_survives_completion_and_restart(self):
        def fail(*args): raise TaskFailed("temporary failure")
        manager = self.manager(fail)
        with self.assertLogs("api.tasks", level="ERROR"):
            first = manager.submit("one", "image", {"prompt": "room"})
            self.assertEqual(wait_task(manager, first["task_id"])["status"], "failed")
        manager.executor = lambda *args: {"stage": "image_ready"}
        retry = manager.retry(first["task_id"], "retry-request")
        self.assertEqual(wait_task(manager, retry["task_id"])["status"], "succeeded")
        self.assertEqual(manager.retry(first["task_id"], "retry-request")["task_id"], retry["task_id"])
        with self.assertRaises(ValueError): manager.retry(retry["task_id"], "retry-request")
        with self.assertRaises(ValueError): manager.retry(first["task_id"], "")
        manager.stop()
        restored = self.manager(lambda *args: {"stage": "image_ready"})
        self.assertEqual(restored.retry(first["task_id"], "retry-request")["task_id"], retry["task_id"])

    def test_validation_retry_reuses_completed_scene(self):
        def execute(*args): return execute_task(*args)
        manager = self.manager(execute)
        with patch("api.task_operations.run_scene_for_job", return_value={"status": "scene_ready"}) as scene, patch("api.task_operations.prepare_viewer_for_job", return_value={"status": "viewer_prepared"}) as viewer, patch("api.task_operations.verify_scene_for_job", side_effect=[{"status": "failed", "result": {"errors": ["bad camera"]}}, {"status": "ready", "stage": "ready"}]) as verify:
            with self.assertLogs("api.tasks", level="ERROR"):
                first = manager.submit("one", "scene_pipeline", {"particle_budget": 0})
                failed = wait_task(manager, first["task_id"])
            self.assertEqual(failed["stage"], "validating")
            retry = manager.retry(first["task_id"])
            self.assertEqual(wait_task(manager, retry["task_id"])["status"], "succeeded")
            self.assertEqual(scene.call_count, 1)
            self.assertEqual(viewer.call_count, 1)
            self.assertEqual(verify.call_count, 2)
            self.assertEqual(viewer.call_args.kwargs["particle_budget"], 0)
            with self.assertRaises(ValueError): manager.retry(first["task_id"])

    def test_api_returns_immediately_and_remains_queryable(self):
        entered, release = threading.Event(), threading.Event()
        def generate(*args, **kwargs):
            entered.set(); self.assertTrue(release.wait(3))
            from PIL import Image
            Image.new("RGB", (8, 8), "red").save(kwargs["data_dir"] / args[0] / "image.png")
            return {"status": "image_ready", "stage": "image_ready"}
        # Tokenizer initialization is covered by generation tests; this fixture
        # checks queue responsiveness and ownership while the generator waits.
        with patch.object(main, "DATA_DIR", self.root), patch("api.task_operations.require_prompt_fit"), patch("api.task_operations.generate_image_for_job", side_effect=generate), TestClient(main.app) as client:
            try:
                started = time.monotonic()
                response = client.post("/jobs/one/image", json={"prompt": "test"})
                self.assertEqual(response.status_code, 202)
                self.assertLess(time.monotonic() - started, 1)
                first = response.json()
                self.assertTrue(entered.wait(2))
                self.assertEqual(client.get("/health").status_code, 200)
                self.assertEqual(client.get(f"/tasks/{first['task_id']}").json()["status"], "running")
                self.assertEqual(client.get("/jobs/one/state").json()["task"]["task_id"], first["task_id"])
                self.assertEqual(client.post("/jobs/one/image", json={"prompt": "again"}).status_code, 409)
                self.assertEqual(client.post("/jobs/one/chat", json={"message": "conflict"}).status_code, 409)
                second = client.post("/jobs/two/image", json={"prompt": "other"})
                self.assertEqual(second.status_code, 202)
                self.assertEqual(client.get(f"/tasks/{second.json()['task_id']}").json()["status"], "queued")
                self.assertEqual(client.post("/jobs/one/verify", headers={"Origin": "https://untrusted.example"}).status_code, 403)
                self.assertEqual(client.get("/tasks/missing").status_code, 404)
                (self.root / "empty").mkdir()
                ensure_job_files(self.root / "empty", JobState("empty"))
                state = client.get("/jobs/empty/state").json()
                self.assertFalse(state["image_ready"]); self.assertFalse(state["scene_ready"])
                self.assertEqual(client.post("/jobs/../image", json={"prompt": "bad"}).status_code, 404)
            finally:
                release.set()
            self.assertEqual(wait_task(main.app.state.tasks, first["task_id"])["status"], "succeeded")
            self.assertEqual(wait_task(main.app.state.tasks, second.json()["task_id"])["status"], "succeeded")

    def test_gpu_lock_is_shared_across_subprocess_requests(self):
        log = self.root / "log.jsonl"
        program = "import sys,time,json; f=open(sys.argv[1],'a'); f.write(json.dumps(['start',sys.argv[2]])+'\\n'); f.flush(); time.sleep(.15); f.write(json.dumps(['end',sys.argv[2]])+'\\n'); f.close()"
        def execute(name):
            return run_gpu_command([sys.executable, "-c", program, str(log), name], cwd=self.root, timeout=3, stage="generating_image", lock_path=self.root / "gpu.lock")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(execute, ["sdxl", "sharp"]))
        self.assertTrue(all(p.returncode == 0 for p in results))
        events = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertEqual([e[0] for e in events], ["start", "end", "start", "end"])
        self.assertEqual(events[0][1], events[1][1])
        self.assertNotEqual(events[0][1], events[2][1])

    def test_scene_checkpoints_reach_task_while_child_is_running_and_logs_stay_intact(self):
        release=self.root/'release-progress'
        program="""import sys,time,pathlib
print('Loading checkpoint from fixture.pt',flush=True)
sys.stdout.write('Running pre');sys.stdout.flush();time.sleep(.15)
print('processing.',flush=True)
time.sleep(.15)
print('Running inference.',file=sys.stderr,flush=True)
while not pathlib.Path(sys.argv[1]).exists():time.sleep(.02)
print('Loading checkpoint from duplicate.pt',flush=True)
"""
        outputs=[]
        def execute(*args):
            outputs.append(run_gpu_command([sys.executable,'-c',program,str(release)],cwd=self.root,timeout=5,stage='generating_scene',lock_path=self.root/'gpu.lock'))
            return {'status':'scene_ready'}
        manager=self.manager(execute)
        task=manager.submit('progress','scene')
        try:
            deadline=time.monotonic()+3
            while time.monotonic()<deadline:
                live=manager.get(task['task_id'])
                if live['phase']=='inference':break
                time.sleep(.02)
            self.assertEqual(live['status'],'running')
            self.assertEqual(live['phase'],'inference')
            values=[e['data']['progress']['current'] for e in live['events'] if e['data'].get('progress')]
            self.assertEqual(values,[1,2,3,4])
        finally:
            release.write_text('continue')
        complete=wait_task(manager,task['task_id'])
        self.assertEqual(complete['status'],'succeeded')
        values=[e['data']['progress']['current'] for e in complete['events'] if e['data'].get('progress')]
        self.assertEqual(values,[1,2,3,4,7])
        self.assertEqual(outputs[0].stdout,'Loading checkpoint from fixture.pt\nRunning preprocessing.\nLoading checkpoint from duplicate.pt\n')
        self.assertEqual(outputs[0].stderr,'Running inference.\n')

    def test_timeout_terminates_descendants_and_releases_gpu(self):
        pid_path = self.root / "pid"
        program = "import subprocess,sys,time; p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)']); open(sys.argv[1],'w').write(str(p.pid)); time.sleep(60)"
        with self.assertRaises(subprocess.TimeoutExpired):
            run_gpu_command([sys.executable, "-c", program, str(pid_path)], cwd=self.root, timeout=.4, stage="generating_scene", lock_path=self.root / "gpu.lock")
        pid = int(pid_path.read_text())
        proc_path = Path(f"/proc/{pid}/stat")
        if proc_path.exists(): self.assertEqual(proc_path.read_text().split()[2], "Z")
        result = run_gpu_command([sys.executable, "-c", "print('released')"], cwd=self.root, timeout=2, stage="generating_scene", lock_path=self.root / "gpu.lock")
        self.assertEqual(result.stdout.strip(), "released")

    def test_gpu_lease_survives_api_parent_crash(self):
        import signal
        pid_path = self.root / "child-pid"
        lock_path = self.root / "gpu.lock"
        child = "import os,sys,time;open(sys.argv[1],'w').write(str(os.getpid()));time.sleep(60)"
        parent = "from api.execution import run_gpu_command;import sys;run_gpu_command([sys.executable,'-c',sys.argv[1],sys.argv[2]],cwd='.',timeout=60,stage='generating_scene',lock_path=sys.argv[3])"
        proc = subprocess.Popen([sys.executable, "-c", parent, child, str(pid_path), str(lock_path)], cwd=ROOT)
        child_pid = None
        try:
            deadline = time.monotonic() + 3
            while not pid_path.exists() and time.monotonic() < deadline: time.sleep(.02)
            self.assertTrue(pid_path.exists())
            child_pid = int(pid_path.read_text())
            proc.kill(); proc.wait(timeout=2)
            with self.assertRaises(ResourceBusy):
                with file_lock(lock_path, wait=False): pass
        finally:
            if proc.poll() is None: proc.kill(); proc.wait(timeout=2)
            if child_pid:
                try: os.killpg(child_pid, signal.SIGKILL)
                except ProcessLookupError: pass
        deadline = time.monotonic() + 2
        while True:
            try:
                with file_lock(lock_path, wait=False): break
            except ResourceBusy:
                if time.monotonic() > deadline: raise
                time.sleep(.02)


if __name__ == "__main__": unittest.main()
