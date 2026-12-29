from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Dict, List, Optional

from api.models import JobState, JobEvent
from api.execution import report_progress


def validate_job_id(job_id):
    if not isinstance(job_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", job_id):
        raise ValueError("invalid job_id")


def job_dir(data_dir, job_id):
    validate_job_id(job_id)
    path = data_dir / job_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def ensure_job_files(path, job_state):
    for name in JobState.REQUIRED:
        target = path / name
        if name == "events.jsonl":
            if not target.exists():
                target.write_text("")
        elif name == "request.json":
            if not target.exists():
                target.write_text(json.dumps({"job_id": job_state.job_id}, ensure_ascii=False, indent=2))
        elif name == "intent.json":
            if not target.exists():
                target.write_text(json.dumps({"job_id": job_state.job_id, "prompt": ""}, ensure_ascii=False, indent=2))
        elif name == "validation.json":
            if not target.exists():
                target.write_text(json.dumps({"job_id": job_state.job_id, "ok": False}, ensure_ascii=False, indent=2))
        elif name == "manifest.json":
            if not target.exists():
                target.write_text(json.dumps({"job_id": job_state.job_id, "particle_budget": 20000}, ensure_ascii=False, indent=2))
        else:
            if not target.exists():
                target.write_bytes(b"")


def write_event(job_dir_path, job_state, stage, message, data=None):
    event = job_state.events[-1] if job_state.events else None
    if event is None or event.stage != stage or event.message != message:
        job_state.events.append(JobEvent(stage, message, data or {}))
    with open(job_dir_path / "events.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(JobEvent(stage, message, data or {}).to_dict(), ensure_ascii=False) + "\n")
    report_progress(stage, message, data)
