import threading
from dataclasses import replace
from types import SimpleNamespace

import pytest
from sqlmodel import Session, select

from server import mapset
from server import mapset_serving as serving
from server.db import Alignment, Area, MapSet, MapVersion
from server.localizer import Localizer
from server.mapset_math import Pose4
from tests.test_mapset_api import add_member, create_group, save_pose
from tests.test_mapset_api import client as client


@pytest.fixture
def maps(client, tmp_path):
    group = create_group(client)
    entry = add_member(client, group["id"])
    assert save_pose(client, entry).status_code == 200
    with Session(client.engine) as s:
        for version in s.exec(select(MapVersion)):
            folder = tmp_path / version.area_id
            folder.mkdir()
            version.path = str(folder)
        s.commit()
    state = SimpleNamespace(
        map_set=None,
        map_set_error=None,
        models=object(),
        lock=threading.Lock(),
        calls=[],
        fail=False,
        now=0,
        entry=entry,
    )

    def load(path, *, models):
        assert models is state.models and not state.lock.locked()
        state.calls.append(path.name)
        if path.name == "member" and state.fail:
            raise RuntimeError("out of memory")
        return Localizer.__new__(Localizer)

    def refresh(slug="test-set"):
        return serving.refresh(state, client.engine, slug, loader=load, clock=lambda: state.now)

    state.refresh = refresh
    return state


def change_alignment(engine):
    with Session(engine) as s:
        row = s.exec(select(Alignment).join(MapVersion).where(MapVersion.area_id == "member")).one()
        row.params = {
            **row.params,
            "meter_from_model": {**row.params["meter_from_model"], "scale": 2.0},
        }
        s.commit()


def test_set_serves_healthy_members_in_order(maps):
    assert maps.refresh()
    assert [m.plan.area_id for m in maps.map_set.members] == ["origin", "member"]
    assert maps.map_set.skipped == () and len(maps.map_set.revision) == 12


def test_stale_member_is_skipped_with_its_freshness(maps, client):
    with Session(client.engine) as s:
        pose = mapset.applied_pose(s, maps.entry["id"])
        pose.stats = {"reference_pose_id": -1}
        s.commit()
        assert mapset.freshness(s, mapset.member_entry(s, "member")) == "reference_changed"
    assert maps.refresh() and len(maps.map_set.members) == 2
    change_alignment(client.engine)
    assert maps.refresh()
    assert [m.plan.area_id for m in maps.map_set.members] == ["origin"]
    assert maps.map_set.skipped[0].reason == "alignment_changed"


def test_missing_folder_skips_only_that_member_and_recovers(maps, tmp_path):
    maps.refresh()
    (tmp_path / "member").rmdir()
    assert maps.refresh() and len(maps.map_set.members) == 1
    assert maps.map_set.skipped[0].reason == "map_unavailable"
    (tmp_path / "member").mkdir()
    assert maps.refresh() and len(maps.map_set.members) == 2


def test_load_failure_keeps_others_and_retries_later(maps):
    maps.fail = True
    assert maps.refresh()
    assert maps.map_set.members[0].plan.area_id == "origin"
    assert maps.map_set.skipped[0].reason == "load_failed"
    maps.fail = False
    assert not maps.refresh() and maps.calls == ["origin", "member"]
    maps.now = 301
    assert maps.refresh() and maps.calls == ["origin", "member", "member"]
    assert not maps.map_set.skipped


def test_pose_change_swaps_without_reloading_map(maps, client):
    maps.refresh()
    old = maps.map_set
    assert save_pose(client, maps.entry, revision=1, tx=6).status_code == 200
    assert maps.refresh() and maps.calls == ["origin", "member"]
    assert old.revision != maps.map_set.revision
    assert old.members[1].plan.pose.tx == 2 and maps.map_set.members[1].plan.pose.tx == 6


def test_alignment_and_pose_never_mix(maps, client):
    maps.refresh()
    old = maps.map_set.members[1]
    change_alignment(client.engine)
    assert old.localizer.align["meter_from_model"]["scale"] == 1
    assert save_pose(client, maps.entry, revision=1, tx=9).status_code == 200
    assert maps.refresh()
    assert maps.map_set.members[1].localizer.align["meter_from_model"]["scale"] == 2
    assert old.localizer.align["meter_from_model"]["scale"] == 1


def test_unchanged_plan_does_not_swap(maps):
    maps.refresh()
    old = maps.map_set
    assert not maps.refresh() and maps.map_set is old


def test_unknown_and_duplicate_slug(maps, client):
    maps.refresh()
    assert maps.refresh("gone")
    assert maps.map_set is None and maps.map_set_error == "map set not found"
    with Session(client.engine) as s:
        s.add(
            MapSet(
                building_id=s.get(Area, "outside").building_id,
                slug="test-set",
                name="Other",
                origin_area_id="outside",
                created_by="test",
            )
        )
        s.commit()
    maps.refresh()
    assert maps.map_set is None and maps.map_set_error == "map set slug is not unique"


def test_member_to_set_applies_pose(maps):
    maps.refresh()
    m = maps.map_set.members[1]
    m.localizer.to_building = lambda _: ([1, 0, 0], [0, 0, 0, 1])
    member = replace(m, plan=replace(m.plan, pose=Pose4(2, 1, 3, 90)))
    assert member.to_set(None) == ([2, 2, 3], [0, 0, 0.707107, 0.707107])


def test_member_limit_and_blank_slug(maps, monkeypatch):
    monkeypatch.setenv("EUTOPOS_MAPSET", "  ")
    assert serving.serving_map_set() is None
    monkeypatch.setattr(serving, "MAX_MEMBERS", 1)
    maps.refresh()
    assert maps.calls == ["origin"] and maps.map_set.skipped[0].reason == "member_limit"


def test_inaccessible_member_does_not_block_origin(maps, tmp_path, monkeypatch):
    cls = type(tmp_path)
    is_dir = cls.is_dir

    def restricted(path):
        if path == tmp_path / "member":
            raise PermissionError("access denied")
        return is_dir(path)

    with monkeypatch.context() as patch:
        patch.setattr(cls, "is_dir", restricted)
        assert maps.refresh()
    assert [m.plan.area_id for m in maps.map_set.members] == ["origin"]
    assert maps.map_set.skipped[0].reason == "map_unavailable"
    assert maps.refresh() and len(maps.map_set.members) == 2
