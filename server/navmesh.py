"""Validasi hasil bake walkable, analisis pulau, dan pemeriksaan bounds mesh GLB.

Spesifikasi `docs/specs/2026-11-29-editor-3d-bake-walkable-design.md` bagian 5 dan 7A.
Modul murni tanpa FastAPI dan tanpa database.
"""

import hashlib
import json
import math
import os
import struct
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np

from server import walkable

_REQUIRED_GRID_KEYS = ("frame", "units", "cell_m", "origin", "width", "height", "bits")
_IDENTITY_MATRIX = (
    1.0,
    0.0,
    0.0,
    0.0,
    0.0,
    1.0,
    0.0,
    0.0,
    0.0,
    0.0,
    1.0,
    0.0,
    0.0,
    0.0,
    0.0,
    1.0,
)
_IDENTITY_ROTATION = (0.0, 0.0, 0.0, 1.0)
_IDENTITY_SCALE = (1.0, 1.0, 1.0)
_IDENTITY_TRANSLATION = (0.0, 0.0, 0.0)
_CHUNK_BYTES = 1024 * 1024
MIN_MESH_COVERAGE = 0.95


def _is_finite_number(val) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _close_vec(val, target: tuple[float, ...], tol: float = 1e-9) -> bool:
    if not isinstance(val, list) or len(val) != len(target):
        return False
    return all(
        _is_finite_number(a) and abs(float(a) - b) <= tol for a, b in zip(val, target, strict=True)
    )


def expected_grid(bounds: tuple[float, float, float, float]) -> walkable.Grid:
    """Grid kosong yang diharapkan untuk bounds area (aturan `walkable.make_grid`)."""
    return walkable.make_grid(bounds)


def validate_bake(payload: dict, expected: walkable.Grid) -> walkable.Grid:
    """Validasi payload grid hasil bake dari klien terhadap grid yang diharapkan server."""
    if not isinstance(payload, dict):
        raise ValueError("payload must be a dict")
    for key in _REQUIRED_GRID_KEYS:
        if key not in payload:
            raise ValueError(f"missing {key}")
    if payload["frame"] != "building":
        raise ValueError("invalid frame")
    if payload["units"] != "m":
        raise ValueError("invalid units")

    cell_m = payload["cell_m"]
    if not _is_finite_number(cell_m) or abs(float(cell_m) - expected.cell_m) > 1e-9:
        raise ValueError("cell_m mismatch")

    width = payload["width"]
    if not isinstance(width, int) or isinstance(width, bool) or width != expected.width:
        raise ValueError("width mismatch")

    height = payload["height"]
    if not isinstance(height, int) or isinstance(height, bool) or height != expected.height:
        raise ValueError("height mismatch")

    origin = payload["origin"]
    if (
        not isinstance(origin, (list, tuple))
        or len(origin) != 2
        or not all(_is_finite_number(v) for v in origin)
        or abs(float(origin[0]) - expected.origin[0]) > 1e-6
        or abs(float(origin[1]) - expected.origin[1]) > 1e-6
    ):
        raise ValueError("origin mismatch")

    if not isinstance(payload["bits"], str):
        raise ValueError("invalid bits")

    try:
        decoded = walkable.decode(payload)
    except ValueError:
        raise
    except Exception as e:
        raise ValueError("invalid walkable bits") from e

    return walkable.Grid(
        expected.origin, expected.cell_m, expected.width, expected.height, decoded.cells
    )


def islands(g: walkable.Grid) -> list[dict]:
    """Daftar komponen terhubung walkable, diurutkan luas menurun lalu pusat menaik."""
    labels = walkable.components(g)
    flat = labels.ravel()
    counts = np.bincount(flat)
    if counts.size <= 1:
        return []
    nz = np.flatnonzero(flat)
    nz_labels = flat[nz]
    rows, cols = np.divmod(nz, g.width)
    minlength = counts.size
    sum_rows = np.bincount(nz_labels, weights=rows, minlength=minlength)
    sum_cols = np.bincount(nz_labels, weights=cols, minlength=minlength)
    cell_area = g.cell_m * g.cell_m
    ox, oy, cs = g.origin[0], g.origin[1], g.cell_m
    out = [
        {
            "cells": c,
            "area_m2": round(c * cell_area, 4),
            "center": [
                round(float(ox + (sum_cols[label] / c + 0.5) * cs), 3),
                round(float(oy + (sum_rows[label] / c + 0.5) * cs), 3),
            ],
        }
        for label in range(1, minlength)
        if (c := int(counts[label])) > 0
    ]
    out.sort(key=lambda item: (-item["cells"], item["center"][0], item["center"][1]))
    return out


def glb_bounds(data: bytes) -> tuple[list[float], list[float]]:
    """Min dan max gabungan accessor `POSITION` dari chunk JSON berkas GLB versi 2."""
    if not isinstance(data, (bytes, bytearray, memoryview)) or len(data) < 20:
        raise ValueError("not a GLB v2 file")
    magic, version, total_len = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2 or total_len < 20 or total_len > len(data):
        raise ValueError("not a GLB v2 file")

    chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
    if chunk_type != b"JSON" or 20 + chunk_len > total_len:
        raise ValueError("first GLB chunk is not JSON")

    try:
        gltf = json.loads(bytes(data[20 : 20 + chunk_len]).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise ValueError("invalid GLB JSON chunk") from e
    if not isinstance(gltf, dict):
        raise ValueError("invalid GLB JSON chunk")

    for node in gltf.get("nodes") or []:
        if not isinstance(node, dict):
            continue
        if "matrix" in node and not _close_vec(node["matrix"], _IDENTITY_MATRIX):
            raise ValueError("non-identity node matrix")
        if "rotation" in node and not _close_vec(node["rotation"], _IDENTITY_ROTATION):
            raise ValueError("non-identity node rotation")
        if "scale" in node and not _close_vec(node["scale"], _IDENTITY_SCALE):
            raise ValueError("non-identity node scale")
        if "translation" in node and not _close_vec(node["translation"], _IDENTITY_TRANSLATION):
            raise ValueError("non-identity node translation")

    accessors = gltf.get("accessors") or []
    pos_indices: list[int] = []
    for mesh in gltf.get("meshes") or []:
        if not isinstance(mesh, dict):
            continue
        for prim in mesh.get("primitives") or []:
            if not isinstance(prim, dict):
                continue
            attrs = prim.get("attributes") or {}
            if "POSITION" in attrs:
                pos_indices.append(attrs["POSITION"])

    if not pos_indices:
        raise ValueError("no POSITION accessor in GLB")

    bmin = [math.inf, math.inf, math.inf]
    bmax = [-math.inf, -math.inf, -math.inf]
    for idx in pos_indices:
        if not isinstance(idx, int) or isinstance(idx, bool) or not (0 <= idx < len(accessors)):
            raise ValueError("invalid POSITION accessor index")
        acc = accessors[idx]
        if not isinstance(acc, dict) or "min" not in acc or "max" not in acc:
            raise ValueError("POSITION accessor missing min or max")
        amin, amax = acc["min"], acc["max"]
        if (
            not isinstance(amin, list)
            or not isinstance(amax, list)
            or len(amin) != 3
            or len(amax) != 3
            or not all(_is_finite_number(v) for v in amin)
            or not all(_is_finite_number(v) for v in amax)
        ):
            raise ValueError("invalid POSITION accessor min or max")
        for axis in range(3):
            bmin[axis] = min(bmin[axis], float(amin[axis]))
            bmax[axis] = max(bmax[axis], float(amax[axis]))

    return bmin, bmax


def coverage(bmin: list[float], bmax: list[float], cams_g, pad_m: float = 0.5) -> float:
    """Proporsi pusat kamera G yang masuk kotak bounds GLB (setelah peta `(x, z, -y)`)."""
    arr = np.asarray(cams_g, dtype=float)
    if arr.size == 0:
        return 0.0
    arr = arr.reshape(-1, 3)
    glb = np.column_stack((arr[:, 0], arr[:, 2], -arr[:, 1]))
    lo = np.asarray(bmin, dtype=float) - float(pad_m)
    hi = np.asarray(bmax, dtype=float) + float(pad_m)
    inside = np.all((glb >= lo) & (glb <= hi), axis=1)
    return float(inside.mean())


def mesh_path(version_path: str | Path) -> Path:
    """Jalur berkas `mesh.glb` di dalam folder versi peta."""
    return Path(version_path) / "mesh.glb"


def file_sha256(path: Path) -> str:
    """Hitung SHA-256 hex huruf kecil sebuah berkas, dibaca per blok 1 MiB."""
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        while chunk := f.read(_CHUNK_BYTES):
            h.update(chunk)
    return h.hexdigest()


def place_mesh(
    data: bytes,
    version_path: str | Path,
    cams_g,
    *,
    tmp_prefix: str = ".mesh-",
) -> dict:
    """Validasi bounds serta cakupan kamera GLB, lalu tulis atomik ke `mesh.glb`."""
    bmin, bmax = glb_bounds(data)
    cov = coverage(bmin, bmax, cams_g)
    if cov < MIN_MESH_COVERAGE:
        raise ValueError(
            f"cakupan kamera terlalu rendah: {cov:.3f} "
            f"(< {MIN_MESH_COVERAGE:.2f}, {len(cams_g)} kamera)"
        )
    dst = mesh_path(version_path)
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with NamedTemporaryFile(
            dir=dst.parent, prefix=tmp_prefix, suffix=".tmp", delete=False
        ) as tmp:
            tmp_path = Path(tmp.name)
            tmp.write(data)
        os.replace(tmp_path, dst)
        tmp_path = None
    except BaseException:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)
        raise
    return {"sha256": file_sha256(dst), "coverage": cov, "cameras": len(cams_g)}
