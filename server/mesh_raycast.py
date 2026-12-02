"""Raycast Embree untuk jarak tumbukan pertama sinar terhadap mesh.

Hanya diimpor oleh image pekerja mesh yang memasang trimesh dan embreex.
"""

from collections.abc import Callable
from pathlib import Path

import numpy as np
import trimesh
from trimesh.ray.ray_pyembree import RayMeshIntersector


def load_mesh(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Muat berkas mesh (misalnya raw.ply OpenMVS) sebagai array float64 dan int64."""
    mesh = trimesh.load(path, force="mesh", process=False)
    return np.asarray(mesh.vertices, dtype=np.float64), np.asarray(mesh.faces, dtype=np.int64)


def save_ply(path: Path, vertices: np.ndarray, faces: np.ndarray) -> None:
    """Simpan mesh sebagai berkas PLY biner tanpa mengubah urutan vertex atau muka."""
    mesh = trimesh.Trimesh(
        vertices=np.asarray(vertices, dtype=np.float64),
        faces=np.asarray(faces, dtype=np.int64),
        process=False,
    )
    mesh.export(path, file_type="ply")


def first_hit(
    vertices: np.ndarray, faces: np.ndarray
) -> Callable[[np.ndarray, np.ndarray], np.ndarray]:
    """Bangun intersector Embree sekali, kembalikan fungsi jarak tumbukan pertama per sinar."""
    mesh = trimesh.Trimesh(
        vertices=np.asarray(vertices, dtype=np.float64),
        faces=np.asarray(faces, dtype=np.int64),
        process=False,
    )
    accel = RayMeshIntersector(mesh)

    def cast(eye: np.ndarray, dirs: np.ndarray) -> np.ndarray:
        ray_dirs = np.asarray(dirs, dtype=np.float64).reshape(-1, 3)
        if len(ray_dirs) == 0:
            return np.empty(0, dtype=np.float64)
        origin = np.asarray(eye, dtype=np.float64).reshape(3)
        eyes = np.broadcast_to(origin, ray_dirs.shape).copy()
        ix = accel.intersects_first(eyes, ray_dirs)
        depth = np.full(len(ix), np.inf, dtype=np.float64)
        hit = ix >= 0
        if hit.any():
            tri0 = mesh.triangles[ix[hit], 0]
            normals = mesh.face_normals[ix[hit]]
            denom = (normals * ray_dirs[hit]).sum(axis=1)
            depth[hit] = ((tri0 - eyes[hit]) * normals).sum(axis=1) / denom
        return depth

    return cast
