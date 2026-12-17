from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest

from server import mapset_content as content
from server import walkable

FLOOR = str(uuid4())


def test_clean_id_and_floor():
    assert content.clean_id(FLOOR) == FLOOR
    for bad in ["bad", FLOOR.replace("-", ""), None]:
        with pytest.raises(ValueError):
            content.clean_id(bad)
    floor = {"name": " A ", "order_index": 1}
    assert content.clean_floor(floor) == {**floor, "name": "A", "floor_z": None}
    for bad in [{"name": ""}, {"floor_z": float("inf")}, {"order_index": True}]:
        with pytest.raises(ValueError):
            content.clean_floor({**floor, **bad})


def test_clean_poi():
    value = dict(floor_id=FLOOR, name=" Lab ", x=1, y=2, aliases=[" Ab ", "ab", ""])
    assert content.clean_poi(value) == {
        **value,
        "name": "Lab",
        "aliases": ["Ab"],
        "category": "other",
    }
    for bad in [
        {"name": "x" * 81},
        {"category": "bad"},
        {"aliases": list("abcdefghijk")},
        {"aliases": ["b" * 81]},
        {"x": float("inf")},
        {"x": 10**400},
        {"y": True},
    ]:
        with pytest.raises(ValueError):
            content.clean_poi({**value, **bad})


def test_clean_object():
    obj = dict(
        floor_id=FLOOR,
        name="Box",
        shape="box",
        role="ignore",
        center=[1, 2, 3],
        size=[1, 1, 1],
        yaw_deg=20,
    )
    assert content.clean_object(obj)["cz"] == 3
    for bad in [
        {"role": "walkable"},
        {"size": [1, 1, 21]},
        {"center": [0, 0, 10**400]},
        {"shape": []},
    ]:
        with pytest.raises(ValueError):
            content.clean_object({**obj, **bad})


def test_decode_floor_grid():
    cells = np.array([[True, False]])
    encoded = walkable.encode(walkable.Grid((0, 0), 0.1, 2, 1, cells))
    for cell in [0.1, 0.2]:
        assert np.array_equal(content.decode_floor_grid({**encoded, "cell_m": cell}).cells, cells)
    for bad in [
        {"cell_m": 0.05},
        {"width": 0},
        {"width": walkable.MAX_CELLS + 1},
        {"height": 10**400},
        {"origin": [0]},
        {"origin": [10**400, 0]},
        {"bits": "AQA="},
        {"bits": "gQ=="},
        {"bits": "%%=="},
    ]:
        with pytest.raises(ValueError):
            content.decode_floor_grid({**encoded, **bad})


def test_floor_height_conflict_is_a_warning():
    def conflicts(heights, skipped=None):
        floors, members = [], []
        for i, (key, z) in enumerate(heights.items()):
            grid = walkable.Grid((0, 0), 0.1, 2, 1, np.array([[True, True]]))
            floors.append(SimpleNamespace(floor=SimpleNamespace(id=key), floor_z=z, grid=grid))
            members.append(
                dict(entry_id=i, area_id=key, floor_id=key, usable=key != skipped, reason="missing")
            )
        blocking, warnings = content.content_issues(floors, [], members)
        assert not blocking
        return [w for w in warnings if w["kind"] == "floor_height_conflict"]

    assert conflicts({"B": 1.99, "A": 0}) == [
        {"kind": "floor_height_conflict", "floor_id": "B", "other_floor_id": "A"}
    ]
    assert conflicts({"A": 0, "B": 2.0}) == []
    assert conflicts({"A": 0, "B": 1.99}, skipped="B") == []
    assert len(conflicts({"A": 0, "B": 0, "C": 0})) == 2
