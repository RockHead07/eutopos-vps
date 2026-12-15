"""Uji penggabungan grid area jalan anggota MapSet selantai (fungsi murni)."""

import numpy as np
import pytest

from server import mapset_grid, walkable
from server.mapset_math import IDENTITY, Pose4


def rect(w_m: float, h_m: float, origin=(0.0, 0.0)) -> walkable.Grid:
    """Grid walkable penuh berukuran w_m x h_m dengan sel 0,1 m."""
    w = round(w_m / walkable.CELL_M)
    h = round(h_m / walkable.CELL_M)
    return walkable.Grid(
        (float(origin[0]), float(origin[1])),
        walkable.CELL_M,
        w,
        h,
        np.ones((h, w), dtype=bool),
    )


def _walkable_centers(g: walkable.Grid) -> set[tuple[float, float]]:
    rows, cols = np.nonzero(g.cells)
    return {
        (
            round(float(g.origin[0] + (int(c) + 0.5) * g.cell_m), 6),
            round(float(g.origin[1] + (int(r) + 0.5) * g.cell_m), 6),
        )
        for r, c in zip(rows, cols, strict=True)
    }


def test_identity_member_is_copied_cell_for_cell():
    rng = np.random.default_rng(7)
    cells = rng.random((20, 30)) > 0.45
    src = walkable.Grid((0.3, -0.7), walkable.CELL_M, 30, 20, cells)
    member = mapset_grid.NavMember("origin", IDENTITY, 0.0, src)
    merged, masks = mapset_grid.merge_grids([member])
    assert merged.cell_m == walkable.CELL_M
    assert len(masks) == 1
    assert np.array_equal(masks[0], merged.cells)
    assert _walkable_centers(merged) == _walkable_centers(src)


def test_route_crosses_rotated_seam():
    a = mapset_grid.NavMember("a", IDENTITY, 0.0, rect(4, 1))
    b = mapset_grid.NavMember("b", Pose4(4, 0, 0, 90), 0.0, rect(4, 1))
    merged, _ = mapset_grid.merge_grids([a, b])
    assert walkable.components(merged).max() == 1
    area_m2 = float(merged.cells.sum()) * merged.cell_m * merged.cell_m
    assert area_m2 == pytest.approx(7.0, abs=1e-6)
    route = walkable.plan_route(merged, (0.55, 0.55), (3.55, 3.55))
    assert route is not None
    assert 4.9 <= route["length_m"] <= 5.4


def test_oblique_pose_keeps_area():
    b = mapset_grid.NavMember("b", Pose4(3, 0, 0, 35), 0.0, rect(4, 1))
    merged, _ = mapset_grid.merge_grids([b])
    assert walkable.components(merged).max() == 1
    area_m2 = float(merged.cells.sum()) * merged.cell_m * merged.cell_m
    assert 3.9 <= area_m2 <= 4.1


def test_groups_by_lowest_floor():
    g = rect(1, 1)
    # 0 dan 1,0 satu lantai.
    same = mapset_grid.group_floors(
        [
            mapset_grid.NavMember("a", IDENTITY, 0.0, g),
            mapset_grid.NavMember("b", IDENTITY, 1.0, g),
        ]
    )
    assert [[m.area_id for m in floor] for floor in same] == [["a", "b"]]

    # 0 dan 1,01 dua lantai.
    split = mapset_grid.group_floors(
        [
            mapset_grid.NavMember("a", IDENTITY, 0.0, g),
            mapset_grid.NavMember("b", IDENTITY, 1.01, g),
        ]
    )
    assert [[m.area_id for m in floor] for floor in split] == [["a"], ["b"]]

    # Rantai 0 / 0,8 / 1,6 dibandingkan dengan anggota terendah lantai, bukan terakhir.
    chain = mapset_grid.group_floors(
        [
            mapset_grid.NavMember("a", IDENTITY, 0.0, g),
            mapset_grid.NavMember("b", Pose4(0, 0, 0.5, 0), 0.3, g),
            mapset_grid.NavMember("c", IDENTITY, 1.6, g),
        ]
    )
    assert [[m.area_id for m in floor] for floor in chain] == [["a", "b"], ["c"]]
    assert chain[0][1].floor_z_m == pytest.approx(0.8)

    # Masukan tinggi lalu rendah keluar rendah lebih dulu; urutan dalam lantai ikut masukan.
    ordered = mapset_grid.group_floors(
        [
            mapset_grid.NavMember("high", IDENTITY, 4.0, g),
            mapset_grid.NavMember("low_first", IDENTITY, 0.2, g),
            mapset_grid.NavMember("low_second", IDENTITY, 0.0, g),
        ]
    )
    assert [[m.area_id for m in floor] for floor in ordered] == [
        ["low_first", "low_second"],
        ["high"],
    ]


def test_large_extent_uses_coarse_cells_then_fails():
    a = mapset_grid.NavMember("a", IDENTITY, 0.0, rect(1, 1))
    b_coarse = mapset_grid.NavMember("b", Pose4(150, 150, 0, 0), 0.0, rect(1, 1))
    merged, _ = mapset_grid.merge_grids([a, b_coarse])
    assert merged.cell_m == walkable.COARSE_CELL_M

    b_too_far = mapset_grid.NavMember("b", Pose4(300, 300, 0, 0), 0.0, rect(1, 1))
    with pytest.raises(ValueError):
        mapset_grid.merge_grids([a, b_too_far])


def test_union_keeps_cell_blocked_in_one_member():
    a_cells = np.ones((10, 10), dtype=bool)
    a_cells[5, 5] = False
    a_grid = walkable.Grid((0.0, 0.0), walkable.CELL_M, 10, 10, a_cells)
    a = mapset_grid.NavMember("a", IDENTITY, 0.0, a_grid)
    b = mapset_grid.NavMember("b", IDENTITY, 0.0, rect(1, 1))
    merged, masks = mapset_grid.merge_grids([a, b])
    cx, cy = 0.55, 0.55
    col = int((cx - merged.origin[0]) // merged.cell_m)
    row = int((cy - merged.origin[1]) // merged.cell_m)
    assert not masks[0][row, col]
    assert masks[1][row, col]
    assert merged.cells[row, col]


def test_targets_move_to_set_frame():
    m = mapset_grid.NavMember(
        "member",
        Pose4(2, 1, 3, 90),
        0.0,
        rect(2, 2),
        targets=({"id": "R1", "name": "Lab", "x": 1.0, "y": 0.0},),
    )
    assert mapset_grid.targets_in_set(m) == [
        {"id": "R1", "name": "Lab", "x": 2.0, "y": 2.0, "area_id": "member"}
    ]


def test_reports_island_and_unreachable_target():
    a = mapset_grid.NavMember(
        "a",
        IDENTITY,
        0.0,
        rect(4, 1),
        targets=({"id": "R1", "name": "Ruang A", "x": 1.0, "y": 0.5},),
    )
    b = mapset_grid.NavMember(
        "b",
        Pose4(6, 0, 0, 0),
        0.0,
        rect(2, 1),
        targets=({"id": "R2", "name": "Ruang B", "x": 1.0, "y": 0.5},),
    )
    merged, masks = mapset_grid.merge_grids([a, b])
    targets = mapset_grid.targets_in_set(a) + mapset_grid.targets_in_set(b)
    issues = mapset_grid.floor_issues(merged, masks, [a, b], targets)
    islands = [i for i in issues if i["kind"] == "island"]
    disconnected = [i for i in issues if i["kind"] == "target_disconnected"]
    assert len(islands) == 1
    assert islands[0]["area_m2"] == 2.0
    assert islands[0]["area_ids"] == ["b"]
    assert islands[0]["x"] == pytest.approx(6.05, abs=1e-6)
    assert islands[0]["y"] == pytest.approx(0.05, abs=1e-6)
    assert len(disconnected) == 1
    assert disconnected[0]["target_id"] == "R2"
    assert disconnected[0]["name"] == "Ruang B"


def test_small_island_is_not_reported():
    a = mapset_grid.NavMember("a", IDENTITY, 0.0, rect(4, 1))
    b = mapset_grid.NavMember("b", Pose4(6, 0, 0, 0), 0.0, rect(0.9, 1))
    merged, masks = mapset_grid.merge_grids([a, b])
    issues = mapset_grid.floor_issues(merged, masks, [a, b], [])
    assert not any(i["kind"] == "island" for i in issues)
