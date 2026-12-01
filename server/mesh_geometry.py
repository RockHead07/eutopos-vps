"""Geometri murni tahap pembangunan mesh (lantai, filter, membran, isi lantai, pack).

Spesifikasi `docs/specs/2026-11-30-mesh-worker-otomatis-design.md` bagian 6.
Kerangka G metrik dengan z ke atas. Modul murni hanya memakai pustaka standar, numpy, dan scipy.
"""

import math
from collections.abc import Callable

import numpy as np
from scipy.spatial import cKDTree

_FACE_KEY_DTYPE = np.dtype([("a", "<i8"), ("b", "<i8"), ("c", "<i8")])


def _unit_normals(tris: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Hitung normal satuan per segitiga dan mask segitiga non-degenerat."""
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    norms = np.linalg.norm(normals, axis=1)
    unit = np.zeros_like(normals, dtype=float)
    valid = norms > 0
    unit[valid] = normals[valid] / norms[valid, None]
    return unit, valid


def _dist2_point_tri_2d(points: np.ndarray, tri: np.ndarray) -> np.ndarray:
    """Jarak kuadrat tiap titik XY ke proyeksi 2D sebuah segitiga (termasuk segitiga degenerat)."""
    edges = np.roll(tri, -1, axis=0) - tri
    dv = points[:, None, :] - tri[None, :, :]
    n2 = (edges * edges).sum(axis=1)
    dot = (dv * edges).sum(axis=2)
    frac = np.clip(dot / np.maximum(n2, 1e-20), 0.0, 1.0)
    dist2 = ((dv - frac[:, :, None] * edges) ** 2).sum(axis=2).min(axis=1)
    area2 = abs(float(edges[0, 0] * edges[1, 1] - edges[0, 1] * edges[1, 0]))
    if area2 > 1e-12:
        side = edges[:, 0] * dv[:, :, 1] - edges[:, 1] * dv[:, :, 0]
        inside = (side >= 0).all(axis=1) | (side <= 0).all(axis=1)
        dist2[inside] = 0.0
    return dist2


def _face_keys(faces_idx: np.ndarray) -> np.ndarray:
    """Kunci terstruktur tiga indeks vertex terurut per muka."""
    if len(faces_idx) == 0:
        return np.empty(0, dtype=_FACE_KEY_DTYPE)
    sorted_idx = np.ascontiguousarray(np.sort(faces_idx.astype("<i8"), axis=1))
    return sorted_idx.view(_FACE_KEY_DTYPE).ravel()


def fit_floor(
    points_g: np.ndarray,
    camera_z: np.ndarray,
    *,
    band: float = 0.03,
    trials: int = 8192,
    seed: int = 11,
) -> dict:
    """Cari bidang lantai RANSAC di kerangka G (z ke atas) pada pita di bawah kamera."""
    pts = np.asarray(points_g, dtype=float).reshape(-1, 3)
    cam_z = np.asarray(camera_z, dtype=float).ravel()
    if cam_z.size == 0:
        raise ValueError("camera_z tidak boleh kosong")
    med_z = float(np.median(cam_z))
    lo, hi = med_z - 2.0, med_z - 0.5
    candidates = pts[(pts[:, 2] >= lo) & (pts[:, 2] <= hi)]
    if len(candidates) < 3:
        raise ValueError("kandidat titik lantai kurang dari 3")

    rng = np.random.default_rng(seed)
    triples = rng.integers(len(candidates), size=(trials, 3))
    cos_min = math.cos(math.radians(5.0))
    best: tuple[int, np.ndarray, float] | None = None

    for batch in np.array_split(triples, 64):
        if len(batch) == 0:
            continue
        tris = candidates[batch]
        normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
        norm = np.linalg.norm(normals, axis=1)
        ok = (norm > 0) & (np.abs(normals[:, 2]) >= cos_min * norm)
        if not ok.any():
            continue
        unit = normals[ok] / norm[ok, None] * np.sign(normals[ok, 2, None])
        offset = (unit * tris[ok, 0]).sum(axis=1)
        errors = np.abs(candidates @ unit.T - offset)
        counts = (errors <= band).sum(axis=0)
        idx = int(counts.argmax())
        count = int(counts[idx])
        if best is None or count > best[0]:
            best = (count, unit[idx], float(offset[idx]))

    if best is None:
        raise ValueError("tidak ada hipotesis bidang lantai yang memenuhi syarat kemiringan")

    _, normal, offset = best
    inlier_mask = np.abs(candidates @ normal - offset) <= band
    support = candidates[inlier_mask]
    anchor = np.median(support[:, :2], axis=0)
    z_floor = float((offset - normal[:2] @ anchor) / normal[2])
    tilt_deg = float(math.degrees(math.acos(float(np.clip(normal[2], -1.0, 1.0)))))
    return {
        "z_floor": z_floor,
        "normal": [float(normal[0]), float(normal[1]), float(normal[2])],
        "tilt_deg": tilt_deg,
        "inliers": int(inlier_mask.sum()),
        "candidates": len(candidates),
    }


def below_floor_mask(z: np.ndarray, z_floor: float, margin: float = 0.10) -> np.ndarray:
    """Mask boolean (True = buang) untuk titik di bawah `z_floor - margin`."""
    return np.asarray(z, dtype=float) < (float(z_floor) - float(margin))


def long_membrane_mask(
    vertices: np.ndarray,
    faces: np.ndarray,
    dense_points: np.ndarray,
    *,
    edge: float = 0.5,
    dist: float = 0.10,
) -> np.ndarray:
    """Mask boolean per muka (True = buang) untuk membran panjang yang jauh dari titik dense."""
    pts = np.asarray(dense_points, dtype=float).reshape(-1, 3)
    if len(pts) == 0:
        raise ValueError("dense_points tidak boleh kosong")
    tris_idx = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    if len(tris_idx) == 0:
        return np.zeros(0, dtype=bool)
    verts = np.asarray(vertices, dtype=float).reshape(-1, 3)
    tris = verts[tris_idx]
    max_edge = np.linalg.norm(tris - np.roll(tris, 1, axis=1), axis=2).max(axis=1)
    centroids = tris.mean(axis=1)
    nearest_dist, _ = cKDTree(pts).query(centroids)
    return (max_edge > edge) & (nearest_dist > dist)


def mvs_floor_mask(
    vertices: np.ndarray,
    faces: np.ndarray,
    keys: np.ndarray,
    z_floor: float,
    *,
    cell: float = 0.10,
    band: float = 0.10,
) -> np.ndarray:
    """Mask boolean per kunci sel (i, j) yang sudah memiliki muka lantai MVS."""
    key_arr = np.asarray(keys, dtype=np.int64).reshape(-1, 2)
    if len(key_arr) == 0:
        return np.zeros(0, dtype=bool)
    tris_idx = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    if len(tris_idx) == 0:
        return np.zeros(len(key_arr), dtype=bool)
    verts = np.asarray(vertices, dtype=float).reshape(-1, 3)
    tris = verts[tris_idx]
    unit, valid = _unit_normals(tris)
    centroids = tris.mean(axis=1)
    is_floor = valid & (np.abs(unit[:, 2]) > 0.9) & (np.abs(centroids[:, 2] - z_floor) <= band)
    if not is_floor.any():
        return np.zeros(len(key_arr), dtype=bool)
    floor_cells = set(map(tuple, np.floor(centroids[is_floor, :2] / cell).astype(np.int64)))
    return np.fromiter((tuple(k) in floor_cells for k in key_arr), dtype=bool, count=len(key_arr))


def wall_blocked_mask(
    vertices: np.ndarray,
    faces: np.ndarray,
    xy: np.ndarray,
    z_floor: float,
    *,
    top: float = 0.5,
    nz_max: float = 0.2,
    clearance: float = 0.10,
) -> np.ndarray:
    """Mask boolean per titik XY yang terlalu dekat dengan muka dinding di pita dekat lantai."""
    pts = np.asarray(xy, dtype=float).reshape(-1, 2)
    blocked = np.zeros(len(pts), dtype=bool)
    if len(pts) == 0:
        return blocked
    tris_idx = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    if len(tris_idx) == 0:
        return blocked
    verts = np.asarray(vertices, dtype=float).reshape(-1, 3)
    tris = verts[tris_idx]
    unit, valid = _unit_normals(tris)
    z_min = tris[:, :, 2].min(axis=1)
    z_max = tris[:, :, 2].max(axis=1)
    wall = valid & (np.abs(unit[:, 2]) < nz_max) & (z_min <= z_floor + top) & (z_max >= z_floor)
    if not wall.any():
        return blocked

    wall_xy = tris[wall, :, :2]
    tree = cKDTree(pts)
    thresh = float(clearance) + 1e-9
    thresh_sq = thresh * thresh

    for batch in np.array_split(wall_xy, max(1, len(wall_xy) // 1024)):
        if len(batch) == 0:
            continue
        centers = batch.mean(axis=1)
        radii = np.linalg.norm(batch - centers[:, None], axis=2).max(axis=1) + thresh
        for tri, indices in zip(batch, tree.query_ball_point(centers, radii), strict=True):
            idx = np.asarray(indices, dtype=np.int64)
            idx = idx[~blocked[idx]]
            if len(idx):
                blocked[idx] = _dist2_point_tri_2d(pts[idx], tri) <= thresh_sq
    return blocked


def visible_counts(
    cameras: list[dict],
    targets: np.ndarray,
    first_hit: Callable[[np.ndarray, np.ndarray], np.ndarray],
    *,
    near: float = 0.5,
    far: float = 6.0,
    tol: float = 0.05,
    need: int = 3,
) -> np.ndarray:
    """Hitung jumlah kamera yang melihat tiap target tanpa halangan, jenuh di `need`."""
    pts = np.asarray(targets, dtype=float).reshape(-1, 3)
    votes = np.zeros(len(pts), dtype=np.uint16)
    if len(pts) == 0 or need <= 0:
        return votes

    for cam in cameras:
        candidates = np.flatnonzero(votes < need)
        if len(candidates) == 0:
            break
        eye = np.asarray(cam["eye"], dtype=float).reshape(3)
        rot = np.asarray(cam["R"], dtype=float).reshape(3, 3)
        k_mat = np.asarray(cam["K"], dtype=float).reshape(3, 3)
        width = float(cam["width"])
        height = float(cam["height"])

        dif = pts[candidates] - eye
        d = np.linalg.norm(dif, axis=1)
        in_range = (d >= near) & (d <= far)
        if not in_range.any():
            continue
        dif, d, candidates = dif[in_range], d[in_range], candidates[in_range]

        proj = (dif @ rot.T) @ k_mat.T
        pz = proj[:, 2]
        inside = (
            (pz > 0)
            & (proj[:, 0] >= 0)
            & (proj[:, 0] < width * pz)
            & (proj[:, 1] >= 0)
            & (proj[:, 1] < height * pz)
        )
        if not inside.any():
            continue
        dirs = dif[inside] / d[inside, None]
        hits = np.asarray(first_hit(eye, dirs), dtype=float)
        votes[candidates[inside]] += (hits >= d[inside] - tol).astype(np.uint16)
    return votes


def floor_fill_cells(
    bounds_xy: tuple[tuple[float, float], tuple[float, float]],
    z_floor: float,
    has_mvs_floor: Callable[[np.ndarray], np.ndarray],
    visible_count: Callable[[np.ndarray], np.ndarray],
    blocked: Callable[[np.ndarray], np.ndarray],
    *,
    cell: float = 0.10,
    min_cameras: int = 3,
) -> tuple[np.ndarray, dict]:
    """Tentukan kunci sel isi lantai sintetis dan statistik cakupan lantai terlihat."""
    (xmin, ymin), (xmax, ymax) = bounds_xy
    lo_xy = np.array([float(xmin), float(ymin)], dtype=float)
    hi_xy = np.array([float(xmax), float(ymax)], dtype=float)
    empty_stats = {
        "cells": 0,
        "observed_cells": 0,
        "mvs_cells": 0,
        "blocked_cells": 0,
        "fill_cells": 0,
    }
    if xmin > xmax or ymin > ymax:
        return np.empty((0, 2), dtype=np.int64), empty_stats

    lo_k = np.floor(lo_xy / cell).astype(np.int64)
    hi_k = np.floor(hi_xy / cell).astype(np.int64)
    keys = np.mgrid[lo_k[0] : hi_k[0] + 1, lo_k[1] : hi_k[1] + 1].reshape(2, -1).T.astype(np.int64)
    xy = (keys + 0.5) * cell
    keep = np.all((xy >= lo_xy) & (xy <= hi_xy), axis=1)
    keys, xy = keys[keep], xy[keep]
    n_cells = len(keys)
    if n_cells == 0:
        return np.empty((0, 2), dtype=np.int64), empty_stats

    xyz = np.column_stack((xy, np.full(n_cells, float(z_floor), dtype=float)))
    observed = np.asarray(visible_count(xyz)) >= min_cameras
    mvs = np.asarray(has_mvs_floor(keys), dtype=bool)
    potential = observed & ~mvs
    pick = np.flatnonzero(potential)

    if len(pick) > 0:
        is_blocked = np.asarray(blocked(xy[pick]), dtype=bool)
        fill_keys = keys[pick[~is_blocked]].astype(np.int64)
        n_blocked = int(is_blocked.sum())
    else:
        fill_keys = np.empty((0, 2), dtype=np.int64)
        n_blocked = 0

    stats = {
        "cells": n_cells,
        "observed_cells": int(observed.sum()),
        "mvs_cells": int((observed & mvs).sum()),
        "blocked_cells": n_blocked,
        "fill_cells": len(fill_keys),
    }
    return fill_keys, stats


def fill_mesh(
    cells: np.ndarray, z_floor: float, cell: float = 0.10
) -> tuple[np.ndarray, np.ndarray]:
    """Bangun mesh lantai menghadap +z dari kunci sel dengan sudut bersama terdeduplikasi."""
    keys = np.asarray(cells, dtype=np.int64).reshape(-1, 2)
    if len(keys) == 0:
        return np.empty((0, 3), dtype=np.float64), np.empty((0, 3), dtype=np.int64)
    offsets = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], dtype=np.int64)
    corners_int = keys[:, None, :] + offsets
    uniq_int, inv = np.unique(corners_int.reshape(-1, 2), axis=0, return_inverse=True)
    inv = inv.ravel().reshape(-1, 4)
    verts_xy = uniq_int.astype(np.float64) * float(cell)
    verts = np.column_stack((verts_xy, np.full(len(verts_xy), float(z_floor), dtype=np.float64)))
    faces = np.stack((inv[:, [0, 1, 2]], inv[:, [0, 2, 3]]), axis=1).reshape(-1, 3).astype(np.int64)
    return verts, faces


def to_gltf_yup(vertices_g: np.ndarray) -> np.ndarray:
    """Ubah koordinat kerangka G `(x, y, z)` menjadi glTF Y-up `(x, z, -y)`."""
    arr = np.asarray(vertices_g, dtype=float).reshape(-1, 3)
    if len(arr) == 0:
        return np.empty((0, 3), dtype=float)
    return np.column_stack((arr[:, 0], arr[:, 2], -arr[:, 1]))


def match_atlas_faces(
    source_vertices: np.ndarray,
    source_faces: np.ndarray,
    atlas_vertices: np.ndarray,
    atlas_faces: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Petakan vertex dan muka keluaran tekstur ke vertex dan muka mesh sumber."""
    src_v = np.asarray(source_vertices, dtype=float).reshape(-1, 3)
    src_f = np.asarray(source_faces, dtype=np.int64).reshape(-1, 3)
    atl_v = np.asarray(atlas_vertices, dtype=float).reshape(-1, 3)
    atl_f = np.asarray(atlas_faces, dtype=np.int64).reshape(-1, 3)

    if len(src_v) == 0:
        if len(atl_v) == 0 and len(atl_f) == 0:
            return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.int64), 0.0
        raise ValueError("the texture output has a face that is not in the source mesh")

    uniq_v, first_idx, inverse = np.unique(src_v, axis=0, return_index=True, return_inverse=True)
    first_idx = first_idx.ravel().astype(np.int64)
    inverse = inverse.ravel().astype(np.int64)

    src_keys = _face_keys(inverse[src_f])
    order = np.argsort(src_keys)
    sorted_src_keys = src_keys[order]
    if len(sorted_src_keys) > 1 and not np.all(sorted_src_keys[1:] != sorted_src_keys[:-1]):
        raise ValueError("source mesh contains duplicate face keys")

    if len(atl_v) == 0:
        if len(atl_f) > 0:
            raise ValueError("the texture output has a face that is not in the source mesh")
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.int64), 0.0

    dists, uniq_idx = cKDTree(uniq_v).query(atl_v)
    uniq_idx = np.asarray(uniq_idx, dtype=np.int64)
    vertex_map = first_idx[uniq_idx]
    max_dist = float(np.max(dists))

    if len(atl_f) == 0:
        return vertex_map, np.empty(0, dtype=np.int64), max_dist

    atl_keys = _face_keys(uniq_idx[atl_f])
    pos = np.searchsorted(sorted_src_keys, atl_keys)
    if not (np.all(pos < len(sorted_src_keys)) and np.array_equal(sorted_src_keys[pos], atl_keys)):
        raise ValueError("the texture output has a face that is not in the source mesh")

    face_map = order[pos].astype(np.int64)
    if len(face_map) != len(np.unique(face_map)):
        raise ValueError("duplicate face in texture output")
    return vertex_map, face_map, max_dist
