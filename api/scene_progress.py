"""Observe actual SHARP execution checkpoints without changing model execution."""
import os

CHECKPOINTS = (
    ("Loading checkpoint from", 2, "loading_model", "正在加载重建模型"),
    ("Running preprocessing.", 3, "preprocessing", "正在准备图像输入"),
    ("Running inference.", 4, "inference", "正在重建三维场景"),
    ("Running postprocessing.", 5, "postprocessing", "正在整理高斯数据"),
    ("Saving 3DGS to", 6, "saving_scene", "正在保存场景"),
)


def checkpoint(current):
    # Counts execution checkpoints, not elapsed time or internal tensor work.
    return {"current": current, "total": 9, "unit": "checkpoints"}


class SceneProgressReader:
    def __init__(self, callback):
        self.callback = callback
        self.offsets = [0, 0]
        self.pending = ["", ""]
        self.last = 1

    def _line(self, line):
        for text, current, phase, message in CHECKPOINTS:
            if text in line and current > self.last:
                self.last = current
                self.callback("generating_scene", message, {"phase": phase, "progress": checkpoint(current)})

    def poll(self, streams, final=False):
        for i, stream in enumerate(streams):
            size = os.fstat(stream.fileno()).st_size
            start = max(self.offsets[i], size - 65536)
            # pread does not move the file offset shared with the writing child.
            chunk = os.pread(stream.fileno(), size - start, start)
            self.offsets[i] = size
            text = self.pending[i] + chunk.decode("utf-8", "replace")
            lines = text.split("\n")
            self.pending[i] = lines.pop()[-4096:]
            for line in lines:
                self._line(line)
            if final:
                self._line(self.pending[i])
                self.pending[i] = ""
