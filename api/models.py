from __future__ import annotations

from enum import Enum
from typing import Dict, List, Optional


class JobStage(str, Enum):
    QUEUED = "queued"
    PLANNING = "planning"
    GENERATING_IMAGE = "generating_image"
    IMAGE_READY = "image_ready"
    GENERATING_SCENE = "generating_scene"
    PREPARING_VIEWER = "preparing_viewer"
    VALIDATING = "validating"
    READY = "ready"
    FAILED = "failed"


class JobEvent:
    def __init__(self, stage, message, data=None):
        self.stage = stage
        self.message = message
        self.data = data or {}

    def to_dict(self):
        return {
            "stage": self.stage,
            "message": self.message,
            "data": self.data,
        }


class JobState:
    REQUIRED = ["request.json", "intent.json", "image.png", "scene.ply", "particles.bin", "manifest.json", "validation.json", "events.jsonl"]

    def __init__(self, job_id):
        self.job_id = job_id
        self.stage = JobStage.QUEUED.value
        self.events = []
        self.error = None
        self.fail_stage = None
        self.recoverable = None
        self.retry_count = 0
        self.max_retry = 3

    def transition(self, stage, message=""):
        self.stage = stage.value
        if message:
            self.events.append(JobEvent(stage.value, message))

    def fail(self, stage, error, recoverable=False):
        self.stage = JobStage.FAILED.value
        self.error = error
        self.fail_stage = stage.value
        self.recoverable = recoverable
        self.events.append(JobEvent(JobStage.FAILED.value, error, {"stage": stage.value, "recoverable": recoverable}))

    def to_dict(self):
        return {
            "job_id": self.job_id,
            "stage": self.stage,
            "error": self.error,
            "fail_stage": self.fail_stage,
            "recoverable": self.recoverable,
            "retry_count": self.retry_count,
        }
