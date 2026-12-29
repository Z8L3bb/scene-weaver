"""Validate SHARP's PLY/camera contract before exporting or marking ready."""
from __future__ import annotations

import json
import math
import struct
from pathlib import Path

import numpy as np

FIELDS = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]


def read_sharp_vertices(path: Path) -> np.ndarray:
    with path.open("rb") as source:
        header = []
        for _ in range(256):
            line = source.readline()
            if not line:
                raise ValueError("PLY header is incomplete")
            header.append(line.decode("ascii").strip())
            if line.strip() == b"end_header":
                break
        else:
            raise ValueError("PLY header is too long")
        if header[0] != "ply" or "format binary_little_endian 1.0" not in header:
            raise ValueError("Expected binary_little_endian SHARP PLY")
        count = None
        properties = []
        in_vertex = False
        for line in header:
            if line.startswith("element "):
                in_vertex = line.startswith("element vertex ")
                if in_vertex:
                    count = int(line.split()[2])
            elif in_vertex and line.startswith("property "):
                properties.append(line.split()[1:])
        if count is None or count <= 0 or properties != [["float", name] for name in FIELDS]:
            raise ValueError("PLY vertex properties must match the 14-float SHARP layout")
        raw = source.read(count * 56)
        if len(raw) != count * 56:
            raise ValueError("PLY vertex data is truncated")
    vertices = np.frombuffer(raw, dtype="<f4").reshape(count, 14)
    validate_vertices(vertices)
    return vertices


def validate_vertices(vertices: np.ndarray) -> None:
    # +/-inf opacity logits encode exactly transparent/opaque Gaussians.
    if vertices.ndim != 2 or vertices.shape[1] != 14 or len(vertices) == 0:
        raise ValueError("Invalid Gaussian record shape")
    finite_fields = vertices[:, [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13]]
    if not np.isfinite(finite_fields).all() or np.isnan(vertices[:, 6]).any():
        raise ValueError("Gaussian records contain non-finite position/color/scale/rotation")
    with np.errstate(over="ignore", under="ignore"):
        scales = np.exp(vertices[:, 7:10])
    if not np.isfinite(scales).all() or (scales <= 0).any():
        raise ValueError("Gaussian scale cannot be represented as positive float32")
    norms = np.linalg.norm(vertices[:, 10:14], axis=1)
    if (norms < 1e-8).any():
        raise ValueError("Gaussian rotation quaternion has zero norm")


def read_particles(path: Path) -> np.ndarray:
    raw = path.read_bytes()
    if len(raw) < 4:
        raise ValueError("particles.bin header is missing")
    count = struct.unpack_from("<I", raw)[0]
    if count <= 0 or len(raw) != 4 + count * 56:
        raise ValueError("particles.bin count/length mismatch")
    records = np.frombuffer(raw, dtype="<f4", offset=4).reshape(count, 14)
    validate_vertices(records)
    return records


def read_camera(path: Path) -> dict:
    camera = json.loads(path.read_text(encoding="utf-8"))
    for name, cols in [("intrinsic", 3), ("extrinsic", 4)]:
        matrix = camera.get(name)
        if not isinstance(matrix, list) or len(matrix) != 3:
            raise ValueError(f"camera.{name} must have 3 rows")
        if any(not isinstance(row, list) or len(row) != cols or any(not isinstance(v, (int, float)) or not math.isfinite(v) for v in row) for row in matrix):
            raise ValueError(f"camera.{name} has invalid values or dimensions")
    K = camera["intrinsic"]
    size = camera.get("image_size")
    if K[0][0] <= 0 or K[1][1] <= 0 or not isinstance(size, list) or len(size) != 2 or any(not isinstance(v, int) or v <= 0 for v in size):
        raise ValueError("camera focal length/image size must be positive")
    rotation = np.asarray(camera["extrinsic"], dtype=float)[:, :3]
    if not np.allclose(rotation @ rotation.T, np.eye(3), atol=1e-4) or not np.isclose(np.linalg.det(rotation), 1, atol=1e-4):
        raise ValueError("camera extrinsic rotation is not a rigid pose")
    if camera.get("color_space") not in (0, 1):
        raise ValueError("camera color_space must be sRGB(0) or linearRGB(1)")
    return camera
