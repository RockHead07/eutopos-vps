"""Uji fungsi geometri murni tahap mesh pada data sintetis (tanpa trimesh)."""

import numpy as np
import pytest

from server import mesh_geometry


def _camera_looking_pos_x(eye, width=640, height=480, fx=500.0, fy=500.0):
    """Kamera pinhole di kerangka G (z ke atas) menghadap +x, kanan -y, bawah -z."""
    rot = np.array(
        [
            [0.0, -1.0, 0.0],
            [0.0, 0.0, -1.0],
            [1.0, 0.0, 0.0],
        ],
        dtype=float,
    )
    k = np.array(
        [
            [fx, 0.0, width / 2.0],
            [0.0, fy, height / 2.0],
            [0.0, 0.0, 1.0],
        ],
        dtype=float,
    )
    return {
        "eye": np.asarray(eye, dtype=float),
        "R": rot,
        "K": k,
        "width": width,
        "height": height,
    }


def test_fit_floor_recovers_plane_and_ignores_ceiling():
    rng = np.random.default_rng(123)
    # Lantai dominan di z = -0.25 dengan derau sigma 0.005 di area 6 x 4 m.
    floor_xy = rng.uniform([0.0, 0.0], [6.0, 4.0], size=(600, 2))
    floor_z = -0.25 + rng.normal(0.0, 0.005, size=len(floor_xy))
    floor_pts = np.column_stack((floor_xy, floor_z))

    # Plafon di z = 2.5 (di luar pita kandidat).
    ceil_xy = rng.uniform([0.0, 0.0], [6.0, 4.0], size=(400, 2))
    ceil_pts = np.column_stack((ceil_xy, np.full(len(ceil_xy), 2.5)))

    # Dinding vertikal di dalam pita kandidat [-0.75, 0.75].
    wall_y = rng.uniform(0.0, 4.0, size=200)
    wall_z = rng.uniform(-0.5, 0.7, size=200)
    wall_pts = np.column_stack((np.zeros(200), wall_y, wall_z))

    # Bidang meja lebih kecil di z = 0.5 (di dalam pita kandidat).
    table_xy = rng.uniform([1.0, 1.0], [2.0, 2.0], size=(80, 2))
    table_pts = np.column_stack((table_xy, np.full(len(table_xy), 0.5)))

    points_g = np.vstack((floor_pts, ceil_pts, wall_pts, table_pts))
    camera_z = np.full(20, 1.25)

    res1 = mesh_geometry.fit_floor(points_g, camera_z)
    res2 = mesh_geometry.fit_floor(points_g, camera_z)

    assert abs(res1["z_floor"] + 0.25) < 0.01
    assert res1["tilt_deg"] < 1.0
    assert res1["normal"][2] > 0.0
    assert res1["inliers"] >= 500
    assert res1["candidates"] == len(floor_pts) + len(wall_pts) + len(table_pts)
    assert res1 == res2


def test_fit_floor_rejects_too_few_candidates():
    # Hanya 2 titik dalam pita [1.25 - 2.0, 1.25 - 0.5] = [-0.75, 0.75].
    points_g = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.1],
            [0.0, 0.0, 2.5],
            [1.0, 1.0, 2.5],
        ]
    )
    camera_z = np.array([1.25, 1.25])
    with pytest.raises(ValueError):
        mesh_geometry.fit_floor(points_g, camera_z)


def test_below_floor_mask_margin():
    z_floor = -0.25
    margin = 0.10
    z = np.array([-0.50, -0.351, -0.35, -0.25, 0.0, 1.5])
    mask = mesh_geometry.below_floor_mask(z, z_floor, margin=margin)
    assert mask.dtype == bool
    assert mask.tolist() == [True, True, False, False, False, False]


def test_long_membrane_mask_keeps_supported_long_edges():
    # Segitiga 0: sisi panjang (1.0 m), centroid dekat titik dense (di (0.33, 0.33, 0)).
    # Segitiga 1: sisi panjang (1.0 m), centroid jauh dari titik dense (di (5.33, 0.33, 0)).
    # Segitiga 2: sisi pendek (0.2 m), centroid jauh dari titik dense (di (10.07, 0.07, 0)).
    vertices = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [5.0, 0.0, 0.0],
            [6.0, 0.0, 0.0],
            [5.0, 1.0, 0.0],
            [10.0, 0.0, 0.0],
            [10.2, 0.0, 0.0],
            [10.0, 0.2, 0.0],
        ]
    )
    faces = np.array([[0, 1, 2], [3, 4, 5], [6, 7, 8]])
    dense = np.array([[0.35, 0.35, 0.0]])

    drop = mesh_geometry.long_membrane_mask(vertices, faces, dense, edge=0.5, dist=0.10)
    assert drop.dtype == bool
    assert drop.tolist() == [False, True, False]

    with pytest.raises(ValueError):
        mesh_geometry.long_membrane_mask(vertices, faces, np.empty((0, 3)))


def test_mvs_floor_mask():
    z_floor = -0.25
    # Muka 0: horizontal di z_floor + 0.05, centroid (0.05, 0.05) -> sel (0, 0).
    # Muka 1: horizontal di z_floor + 0.20 (di luar pita 0.10) -> sel (1, 0) tidak ditandai.
    # Muka 2: miring 30 derajat (abs(nz) ~ 0.866 <= 0.9) -> sel (2, 0) tidak ditandai.
    dz = 0.08 * np.tan(np.radians(30.0))
    vertices = np.array(
        [
            [0.01, 0.01, z_floor + 0.05],
            [0.09, 0.01, z_floor + 0.05],
            [0.05, 0.09, z_floor + 0.05],
            [0.11, 0.01, z_floor + 0.20],
            [0.19, 0.01, z_floor + 0.20],
            [0.15, 0.09, z_floor + 0.20],
            [0.21, 0.01, z_floor],
            [0.29, 0.01, z_floor],
            [0.25, 0.09, z_floor + dz],
        ]
    )
    faces = np.array([[0, 1, 2], [3, 4, 5], [6, 7, 8]])
    keys = np.array([[0, 0], [1, 0], [2, 0], [3, 0]])

    mask = mesh_geometry.mvs_floor_mask(vertices, faces, keys, z_floor, cell=0.10, band=0.10)
    assert mask.dtype == bool
    assert mask.tolist() == [True, False, False, False]


def test_wall_blocked_mask_band_and_clearance():
    z_floor = 0.0
    # Dinding 1: vertikal di x = 0, y in [0, 1], z in [0, 2] -> memblokir <= 0.10 m di XY.
    # Dinding 2: vertikal di x = 2, y in [0, 1], z in [0.6, 2.0] (di atas z_floor + 0.5).
    # Muka 3: horizontal di x in [4, 5], y in [0, 1], z = 0.1 -> bukan dinding.
    vertices = np.array(
        [
            [0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 1.0, 2.0],
            [0.0, 0.0, 2.0],
            [2.0, 0.0, 0.6],
            [2.0, 1.0, 0.6],
            [2.0, 1.0, 2.0],
            [2.0, 0.0, 2.0],
            [4.0, 0.0, 0.1],
            [5.0, 0.0, 0.1],
            [5.0, 1.0, 0.1],
        ]
    )
    faces = np.array(
        [
            [0, 1, 2],
            [0, 2, 3],
            [4, 5, 6],
            [4, 6, 7],
            [8, 9, 10],
        ]
    )
    xy = np.array(
        [
            [0.05, 0.5],  # 0.05 m dari dinding 1 -> terhalang
            [0.10, 0.5],  # tepat 0.10 m dari dinding 1 -> terhalang (inklusif)
            [0.15, 0.5],  # 0.15 m dari dinding 1 -> bebas
            [2.02, 0.5],  # dekat dinding 2 (di atas pita) -> bebas
            [4.50, 0.2],  # di dalam muka horizontal -> bebas
        ]
    )

    blocked = mesh_geometry.wall_blocked_mask(
        vertices, faces, xy, z_floor, top=0.5, nz_max=0.2, clearance=0.10
    )
    assert blocked.dtype == bool
    assert blocked.tolist() == [True, True, False, False, False]


def test_visible_counts_respects_frustum_range_and_occlusion():
    # Dinding analitik di x = 2.0.
    calls: list[tuple[np.ndarray, int]] = []

    def analytic_wall_hit(eye: np.ndarray, dirs: np.ndarray) -> np.ndarray:
        calls.append((eye.copy(), len(dirs)))
        dx = dirs[:, 0]
        dist = np.full(len(dirs), np.inf, dtype=float)
        forward = dx > 1e-12
        t = (2.0 - eye[0]) / dx[forward]
        valid = t > 0
        idx = np.flatnonzero(forward)[valid]
        dist[idx] = t[valid]
        return dist

    targets = np.array(
        [
            [1.5, 0.0, 0.0],  # terlihat di depan dinding
            [-1.5, 0.0, 0.0],  # di belakang kamera
            [1.5, 5.0, 0.0],  # di luar frustum gambar
            [0.3, 0.0, 0.0],  # lebih dekat dari near = 0.5 m
            [7.0, 0.0, 0.0],  # lebih jauh dari far = 6.0 m
            [3.0, 0.0, 0.0],  # di balik dinding x = 2.0
        ]
    )

    # 4 kamera melihat ke +x (untuk menguji saturasi di need = 3),
    # ditambah 1 kamera jauh menghadap +x yang tidak melihat target mana pun.
    cam_far_away = _camera_looking_pos_x([100.0, 0.0, 0.0])
    cameras = [
        _camera_looking_pos_x([0.0, 0.0, 0.0]),
        _camera_looking_pos_x([0.0, 0.05, 0.0]),
        cam_far_away,
        _camera_looking_pos_x([0.0, -0.05, 0.0]),
        _camera_looking_pos_x([0.0, 0.02, 0.0]),
    ]

    counts = mesh_geometry.visible_counts(
        cameras, targets, analytic_wall_hit, near=0.5, far=6.0, tol=0.05, need=3
    )
    assert counts.dtype == np.uint16
    assert counts.tolist() == [3, 0, 0, 0, 0, 0]
    # Kamera di x = 100 tidak boleh memanggil first_hit.
    assert all(not np.allclose(e, [100.0, 0.0, 0.0]) for e, _ in calls)
    # Tiga kamera pertama menguji 2 target (depan dan balik dinding); kamera ke-4 hanya 1 target
    # karena target pertama sudah jenuh di need = 3.
    assert [n for _, n in calls] == [2, 2, 2, 1]


def test_floor_fill_respects_mvs_visibility_and_blockers():
    bounds_xy = ((0.0, 0.0), (0.3, 0.2))
    # Pusat sel 0.10 m yang masuk bounds inklusif: i in {0, 1, 2}, j in {0, 1} -> 6 sel.
    z_floor = -0.25
    seen_blocked_xy: list[np.ndarray] = []

    def has_mvs_floor(keys: np.ndarray) -> np.ndarray:
        return np.array([(int(i), int(j)) in {(0, 0), (2, 1)} for i, j in keys], dtype=bool)

    def visible_count(xyz: np.ndarray) -> np.ndarray:
        assert xyz.shape[1] == 3
        assert np.allclose(xyz[:, 2], z_floor)
        # Sel (2, 0) dan (2, 1) tidak cukup terlihat (< 3).
        return np.array([3 if x < 0.2 else 2 for x in xyz[:, 0]], dtype=np.uint16)

    def blocked(xy: np.ndarray) -> np.ndarray:
        seen_blocked_xy.append(xy.copy())
        # Blokir sel (1, 0) yang pusatnya (0.15, 0.05).
        return np.array([abs(x - 0.15) < 1e-6 and abs(y - 0.05) < 1e-6 for x, y in xy], dtype=bool)

    fill_keys, stats = mesh_geometry.floor_fill_cells(
        bounds_xy, z_floor, has_mvs_floor, visible_count, blocked, cell=0.10, min_cameras=3
    )

    # Observed: (0,0), (0,1), (1,0), (1,1) -> 4 sel.
    # Observed & MVS: (0,0) -> 1 sel.
    # Potential (observed & ~mvs): (0,1), (1,0), (1,1) -> 3 sel.
    # Blocked dari potential: (1,0) -> 1 sel.
    # Fill: (0,1), (1,1) -> 2 sel.
    assert len(seen_blocked_xy) == 1
    assert seen_blocked_xy[0].shape == (3, 2)
    expected_potential_centers = {(0.05, 0.15), (0.15, 0.05), (0.15, 0.15)}
    actual_potential_centers = {
        (round(float(x), 6), round(float(y), 6)) for x, y in seen_blocked_xy[0]
    }
    assert actual_potential_centers == expected_potential_centers

    assert fill_keys.dtype == np.int64
    assert fill_keys.shape == (2, 2)
    assert {(int(i), int(j)) for i, j in fill_keys} == {(0, 1), (1, 1)}
    assert stats == {
        "cells": 6,
        "observed_cells": 4,
        "mvs_cells": 1,
        "blocked_cells": 1,
        "fill_cells": 2,
    }


def test_fill_mesh_faces_up():
    cells = np.array([[0, 0], [1, 0]], dtype=np.int64)
    verts, faces = mesh_geometry.fill_mesh(cells, z_floor=-0.25, cell=0.10)

    assert verts.dtype == np.float64
    assert verts.shape == (6, 3)
    assert faces.shape == (4, 3)
    assert np.allclose(verts[:, 2], -0.25)

    tris = verts[faces]
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    norms = np.linalg.norm(normals, axis=1, keepdims=True)
    assert np.allclose(normals / norms, [0.0, 0.0, 1.0])

    empty_v, empty_f = mesh_geometry.fill_mesh(np.empty((0, 2), dtype=np.int64), z_floor=-0.25)
    assert empty_v.shape == (0, 3)
    assert empty_f.shape == (0, 3)


def test_to_gltf_yup():
    pts = np.array([[1.0, 2.0, 3.0], [-4.0, 0.5, -0.25]])
    out = mesh_geometry.to_gltf_yup(pts)
    assert np.allclose(out, [[1.0, 3.0, -2.0], [-4.0, -0.25, -0.5]])
    assert mesh_geometry.to_gltf_yup(np.empty((0, 3))).shape == (0, 3)


def _grid_mesh(nx: int = 2, ny: int = 2, step: float = 0.10):
    cells = np.array([[i, j] for i in range(nx) for j in range(ny)], dtype=np.int64)
    return mesh_geometry.fill_mesh(cells, z_floor=0.0, cell=step)


def test_match_atlas_faces_tolerates_drift():
    base_v, base_f = _grid_mesh(2, 2, step=0.10)
    # Tambah satu vertex duplikat berhimpit dengan vertex 0 dan arahkan satu muka ke duplikat itu.
    src_v = np.vstack((base_v, base_v[0:1]))
    src_f = base_f.copy()
    dup_idx = len(base_v)
    src_f[0] = np.where(src_f[0] == 0, dup_idx, src_f[0])

    # Pecah muka per seam UV (tiap muka punya 3 vertex terpisah) dan geser acak sampai 0.02 m.
    rng = np.random.default_rng(7)
    perm = rng.permutation(len(src_f))
    atlas_v_list = []
    atlas_f_list = []
    shifts = []
    for out_i, src_i in enumerate(perm):
        tri = src_v[src_f[src_i]]
        dirs = rng.normal(size=(3, 3))
        dirs /= np.linalg.norm(dirs, axis=1, keepdims=True)
        mags = rng.uniform(0.0, 0.02, size=(3, 1))
        offset = dirs * mags
        shifts.extend(mags.ravel().tolist())
        atlas_v_list.append(tri + offset)
        atlas_f_list.append([3 * out_i, 3 * out_i + 1, 3 * out_i + 2])

    atlas_v = np.vstack(atlas_v_list)
    atlas_f = np.array(atlas_f_list, dtype=np.int64)

    v_map, f_map, max_dist = mesh_geometry.match_atlas_faces(src_v, src_f, atlas_v, atlas_f)

    assert f_map.tolist() == perm.tolist()
    assert max_dist == pytest.approx(max(shifts), abs=1e-12)
    # Vertex yang berhimpit harus dipetakan ke kemunculan pertama (indeks 0, bukan dup_idx).
    assert dup_idx not in set(v_map.tolist())
    assert np.allclose(src_v[v_map], atlas_v, atol=0.02 + 1e-12)


def test_match_atlas_faces_rejects_unknown_face():
    src_v, src_f = _grid_mesh(2, 2, step=0.10)
    # Buat satu muka tambahan yang tidak ada di src_f (mis. diagonal yang salah).
    unknown_face = np.array([[0, 4, 8]], dtype=np.int64)
    atlas_f = np.vstack((src_f[:2], unknown_face))
    with pytest.raises(ValueError, match="not in the source mesh"):
        mesh_geometry.match_atlas_faces(src_v, src_f, src_v.copy(), atlas_f)


def test_match_atlas_faces_rejects_duplicate_face():
    src_v, src_f = _grid_mesh(2, 2, step=0.10)
    atlas_f = np.vstack((src_f[:2], src_f[0:1]))
    with pytest.raises(ValueError, match="duplicate"):
        mesh_geometry.match_atlas_faces(src_v, src_f, src_v.copy(), atlas_f)
