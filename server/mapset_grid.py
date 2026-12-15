"""Penggabungan grid area jalan anggota MapSet selantai dalam kerangka M.

Fungsi murni tanpa database, HTTP, atau torch. Grid terbit tiap anggota tidak
diubah, tidak dijahit otomatis, dan tidak dierosi ulang karena radius agen sudah
dihitung saat bake.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from server import walkable
from server.mapset_math import Pose4
from server.walkable import CELL_M, COARSE_CELL_M, MAX_CELLS, Grid

SAME_FLOOR_M = 1.0
MIN_ISLAND_M2 = 1.0


@dataclass(frozen=True, eq=False)
class NavMember:
    area_id: str
    pose: Pose4
    floor_z: float
    grid: Grid
    targets: tuple[dict, ...] = ()

    @property
    def floor_z_m(self) -> float:
        return self.pose.tz + self.floor_z


def _clean_zero(value: float) -> float:
    return 0.0 if value == 0.0 else value


def group_floors(members: Sequence[NavMember]) -> list[list[NavMember]]:
    """Kelompokkan anggota selantai berdasarkan floor_z_m, lantai terendah lebih dulu."""
    indexed = sorted(enumerate(members), key=lambda item: (item[1].floor_z_m, item[0]))
    groups: list[tuple[float, list[tuple[int, NavMember]]]] = []
    for idx, member in indexed:
        if not groups or member.floor_z_m - groups[-1][0] > SAME_FLOOR_M + 1e-9:
            groups.append((member.floor_z_m, [(idx, member)]))
        else:
            groups[-1][1].append((idx, member))
    return [[m for _, m in sorted(items, key=lambda item: item[0])] for _, items in groups]


def _grid_frame(
    minx: float,
    miny: float,
    maxx: float,
    maxy: float,
    ax: float,
    ay: float,
    cell_m: float,
) -> tuple[tuple[float, float], int, int]:
    """Hitung origin, width, dan height kisi M berjangkar (ax, ay) ditambah margin satu sel."""
    c0 = math.floor(round((minx - ax) / cell_m, 6)) - 1
    c1 = math.ceil(round((maxx - ax) / cell_m, 6)) + 1
    r0 = math.floor(round((miny - ay) / cell_m, 6)) - 1
    r1 = math.ceil(round((maxy - ay) / cell_m, 6)) + 1
    width = max(c1 - c0, 1)
    height = max(r1 - r0, 1)
    origin = (_clean_zero(float(ax + c0 * cell_m)), _clean_zero(float(ay + r0 * cell_m)))
    return origin, width, height


def merge_grids(members: Sequence[NavMember]) -> tuple[Grid, list[np.ndarray]]:
    """Gabungkan grid walkable anggota selantai ke satu grid di kerangka M."""
    if not members:
        raise ValueError("no members to merge")

    corner_sets: list[np.ndarray] = []
    for member in members:
        rows, cols = np.nonzero(member.grid.cells)
        if not rows.size:
            continue
        g = member.grid
        x0 = g.origin[0] + int(cols.min()) * g.cell_m
        x1 = g.origin[0] + (int(cols.max()) + 1) * g.cell_m
        y0 = g.origin[1] + int(rows.min()) * g.cell_m
        y1 = g.origin[1] + (int(rows.max()) + 1) * g.cell_m
        corners_g = np.array(
            [[x0, y0, 0.0], [x1, y0, 0.0], [x0, y1, 0.0], [x1, y1, 0.0]],
            dtype=np.float64,
        )
        corner_sets.append(member.pose.apply(corners_g)[:, :2])

    if not corner_sets:
        raise ValueError("no walkable cells to merge")

    all_corners = np.vstack(corner_sets)
    minx, miny = float(all_corners[:, 0].min()), float(all_corners[:, 1].min())
    maxx, maxy = float(all_corners[:, 0].max()), float(all_corners[:, 1].max())

    first = members[0]
    anchor = first.pose.apply(
        np.array([first.grid.origin[0], first.grid.origin[1], 0.0], dtype=np.float64)
    )
    ax, ay = float(anchor[0]), float(anchor[1])

    cell_m = CELL_M
    origin, width, height = _grid_frame(minx, miny, maxx, maxy, ax, ay, cell_m)
    if width * height > MAX_CELLS:
        cell_m = COARSE_CELL_M
        origin, width, height = _grid_frame(minx, miny, maxx, maxy, ax, ay, cell_m)
    if width * height > MAX_CELLS:
        raise ValueError(f"merged walkable grid too large: {width * height} cells")

    xs = origin[0] + (np.arange(width, dtype=np.float64) + 0.5) * cell_m
    ys = origin[1] + (np.arange(height, dtype=np.float64) + 0.5) * cell_m
    merged = np.zeros((height, width), dtype=bool)
    masks: list[np.ndarray] = []

    for member in members:
        mg = member.grid
        inv = member.pose.inverse()
        angle = math.radians(inv.yaw_deg)
        cos_a, sin_a = math.cos(angle), math.sin(angle)
        gx = (cos_a * xs)[None, :] - (sin_a * ys)[:, None] + inv.tx
        gy = (sin_a * xs)[None, :] + (cos_a * ys)[:, None] + inv.ty
        col = np.floor((gx - mg.origin[0]) / mg.cell_m).astype(np.int64)
        row = np.floor((gy - mg.origin[1]) / mg.cell_m).astype(np.int64)
        inside = (col >= 0) & (col < mg.width) & (row >= 0) & (row < mg.height)
        mask = np.zeros((height, width), dtype=bool)
        mask[inside] = mg.cells[row[inside], col[inside]]
        merged |= mask
        masks.append(mask)

    return Grid(origin, cell_m, width, height, merged), masks


def targets_in_set(member: NavMember) -> list[dict]:
    """Bawa daftar tujuan anggota dari G ke kerangka M (dibulatkan 6 desimal)."""
    out: list[dict] = []
    for target in member.targets:
        point = member.pose.apply(np.array([float(target["x"]), float(target["y"]), 0.0]))
        out.append(
            {
                "id": target.get("id"),
                "name": target["name"],
                "x": _clean_zero(round(float(point[0]), 6)),
                "y": _clean_zero(round(float(point[1]), 6)),
                "area_id": member.area_id,
            }
        )
    return out


def floor_issues(
    grid: Grid,
    masks: list[np.ndarray],
    members: Sequence[NavMember],
    targets: list[dict],
) -> list[dict]:
    """Laporkan pulau terpisah (>= MIN_ISLAND_M2) dan masalah keterjangkauan tujuan."""
    labels = walkable.components(grid)
    flat = labels.ravel()
    counts = np.bincount(flat)
    island_entries: list[tuple[int, int, dict]] = []
    if counts.size > 1:
        main = int(np.argmax(counts[1:])) + 1
        cell_area = grid.cell_m * grid.cell_m
        for label in range(1, counts.size):
            if label == main:
                continue
            count = int(counts[label])
            area = count * cell_area
            if area + 1e-9 < MIN_ISLAND_M2:
                continue
            comp_mask = labels == label
            first_idx = int(np.flatnonzero(flat == label)[0])
            row, col = divmod(first_idx, grid.width)
            area_ids = [
                member.area_id
                for member, mask in zip(members, masks, strict=True)
                if bool(np.any(comp_mask & mask))
            ]
            island_entries.append(
                (
                    count,
                    first_idx,
                    {
                        "kind": "island",
                        "area_m2": round(area, 1),
                        "area_ids": area_ids,
                        "x": _clean_zero(
                            round(float(grid.origin[0] + (col + 0.5) * grid.cell_m), 6)
                        ),
                        "y": _clean_zero(
                            round(float(grid.origin[1] + (row + 0.5) * grid.cell_m), 6)
                        ),
                    },
                )
            )
        island_entries.sort(key=lambda item: (-item[0], item[1]))

    out = [item[2] for item in island_entries]
    for issue in walkable.room_issues(grid, targets):
        out.append(
            {
                "kind": f"target_{issue['kind']}",
                "target_id": issue["room_id"],
                "name": issue["name"],
                "distance_m": issue["distance_m"],
            }
        )
    return out
