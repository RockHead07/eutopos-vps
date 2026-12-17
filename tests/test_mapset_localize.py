"""Kontrak v2 lewat aplikasi asli, dengan pose dan fitur sintetis."""

import json
import threading
import time
from dataclasses import replace
from pathlib import Path

import numpy as np
import pycolmap
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, select
from starlette.datastructures import State

from server import align4dof, localize_log
from server.app import app
from server.db import LocalizeRequest
from server.localizer import QueryFeatures, Result
from server.mapset_math import IDENTITY, Pose4
from server.mapset_serving import Member, MemberPlan, ServedSet, SetPlan, Skipped
from tests.test_multi_localize_r5 import _png_bytes, _quat_axis_angle_xyzw

FIXTURES = Path(__file__).parent / "fixtures"


class Fake:
    feature_key = (1024, 1024, 512, 0.01)
    db_names = ("image",)
    dev = "cpu"
    align = None
    map_camera = object()

    def __init__(self, n, position):
        self.align = {}
        self.n = n
        self.position = position
        self.extractions = 0
        self.prior = None

    def same_size_as_map(self, w, h):
        return True

    def extract(self, images):
        assert app.state.lock.locked()
        self.extractions += 1
        return [
            QueryFeatures(
                np.array([self.feature_key[-1]]),
                np.zeros((1, 2)),
                np.ones((1, 4)),
                np.array([64, 48]),
                {"prep": 0.001, "global": 0.002, "local": 0.003},
            )
            for _ in images
        ]

    def global_scores(self, desc):
        return desc[:, 0]

    def localize_query(self, q, camera, *, prior_xy=None, prior_radius_m=None):
        assert app.state.lock.locked()
        assert q.global_desc[0] == self.feature_key[-1]
        self.prior = (prior_xy, prior_radius_m)
        return self.localize(None, camera)

    def localize(self, rgb, camera):
        ok = self.n >= 50
        transform = pycolmap.Rigid3d(pycolmap.Rotation3d(), -np.array(self.position, dtype=float))
        return Result(
            ok,
            self.n,
            500,
            transform if ok else None,
            self.position if ok else None,
            {"match": 0.004},
        )

    def to_building(self, cam):
        pose = cam.inverse()
        return pose.translation.tolist(), pose.rotation.quat.tolist()


def setup_client(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("EUTOPOS_MAPSET", " test-set ")
    monkeypatch.setattr(time, "perf_counter", lambda: 0.0)

    def member(i, area, pose, loc):
        plan = MemberPlan(i, area, area.title(), i, 1, Path(area), {}, "synthetic", i, pose)
        return Member(plan, loc)

    a = member(1, "origin", IDENTITY, Fake(92, [7, 2, 3]))
    b = member(2, "member", Pose4(2, 1, 3, 90), Fake(400, [1, 0, 0]))
    skipped = (Skipped("other", "Other", "map_unavailable"),)
    plan = SetPlan("test-set", "Test", "origin", (a.plan, b.plan), skipped)
    served = ServedSet(plan, (a, b), skipped, "abcdef123456")
    monkeypatch.setattr(
        app,
        "state",
        State(
            dict(
                lock=threading.Lock(),
                localizer=a.localizer,
                area_id="origin",
                map_version=1,
                map_set=served,
                map_set_error=None,
            )
        ),
    )
    return TestClient(app)


@pytest.fixture
def client(monkeypatch):
    return setup_client(monkeypatch)


def post(client, url="/v2/localize", **data):
    return client.post(url, files={"image": ("test.png", _png_bytes(), "image/png")}, data=data)


def counts(a, b):
    for member, n in zip(app.state.map_set.members, [a, b], strict=True):
        member.localizer.n = n


def test_v2_is_404_without_map_set_mode(client, monkeypatch):
    monkeypatch.delenv("EUTOPOS_MAPSET")
    r = post(client)
    assert r.status_code == 404 and r.json()["detail"] == "map set mode is off"


def test_v2_is_503_while_loading_and_on_error(client):
    empty = replace(app.state.map_set, members=())
    for served, error, message in [
        (None, None, "map set is loading"),
        (None, "map set not found", "map set not found"),
        (None, "map set slug is not unique", "map set slug is not unique"),
        (empty, None, "no map set member is ready"),
    ]:
        app.state.map_set = served
        app.state.map_set_error = error
        r = post(client)
        assert r.status_code == 503 and r.json()["detail"] == message
        assert post(client, "/localize").status_code == 200
        assert client.get("/health").json()["map_set"]["error"] == error


def test_v2_picks_member_with_most_inliers(client):
    r = post(client).json()
    assert r["contract_version"] == 2 and r["status"] == "ok" and r["area_id"] == "member"
    assert r["pose_building"]["position"] == [2, 2, 3]
    assert [x["inliers"] for x in r["candidates"]] == [92, 400]
    assert r["t_s"]["match"] == 0.008 and r["t_s"]["local"] == 0.003


def test_v2_ambiguous_member_returns_no_pose(client):
    counts(99, 50)
    r = post(client).json()
    assert r["status"] == "failed" and r["reason"] == "ambiguous_member" and r["inliers"] == 99
    assert r["pose_building"] is r["pose_model"] is r["area_id"] is r["map_version"] is None


def test_v2_low_inliers(client):
    counts(42, 14)
    r = post(client).json()
    assert r["reason"] == "low_inliers" and r["inliers"] == 42 and r["area_id"] is None


def test_v2_extracts_once_per_threshold(client):
    a, b = [m.localizer for m in app.state.map_set.members]
    assert post(client).status_code == 200 and (a.extractions, b.extractions) == (1, 0)
    b.feature_key = (1024, 1024, 512, 0.2)
    assert post(client).status_code == 200 and (a.extractions, b.extractions) == (2, 1)


def test_v2_unknown_hint_is_ignored(client):
    assert post(client, hint_area_id="gone").status_code == 200


def test_v2_prior_is_converted_to_member_frame(client):
    assert post(client, prior_x=2, prior_y=2, prior_radius_m=7).status_code == 200
    xy, radius = app.state.map_set.members[1].localizer.prior
    assert xy == pytest.approx((1, 0)) and radius == 7


def test_v2_logs_candidates(client, monkeypatch, tmp_path):
    url = f"sqlite:///{tmp_path / 'log.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    engine = localize_log._engine(url)
    try:
        SQLModel.metadata.create_all(engine)
        post(client, hint_area_id="member")
        counts(99, 50)
        post(client)
        with Session(engine) as s:
            a, b = s.exec(select(LocalizeRequest).order_by(LocalizeRequest.id)).all()
            assert (a.area_id, a.map_version) == ("member", 1)
            assert a.t_s["map_set"] == "test-set" and a.t_s["hint"] == "member"
            assert b.reason == "ambiguous_member" and b.t_s["candidates"] == {
                "origin": 99,
                "member": 50,
            }
    finally:
        engine.dispose()


def test_health_does_not_wait_for_inference(client):
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=1) as worker:
        with app.state.lock:
            response = worker.submit(client.get, "/health").result(timeout=2)
    assert response.json()["map_set"]["revision"] == "abcdef123456"


def test_v2_unavailable_does_not_wait_for_inference(client):
    from concurrent.futures import ThreadPoolExecutor

    app.state.map_set = None
    with ThreadPoolExecutor(max_workers=1) as worker:
        with app.state.lock:
            response = worker.submit(post, client).result(timeout=2)
    assert response.status_code == 503


def test_health_reports_members_and_skipped(client, monkeypatch):
    r = client.get("/health").json()["map_set"]
    assert r["slug"] == "test-set" and r["revision"] == "abcdef123456"
    assert r["members"][1] == {"area_id": "member", "label": "Member", "map_version": 1}
    assert r["skipped"] == [{"area_id": "other", "label": "Other", "reason": "map_unavailable"}]
    monkeypatch.delenv("EUTOPOS_MAPSET")
    assert client.get("/health").json()["map_set"] is None


def test_v2_fixtures_match_server_response(client):
    for name, pair in [("ok", (92, 400)), ("ambiguous", (99, 50))]:
        counts(*pair)
        r = post(client)
        assert r.status_code == 200
        assert r.json() == json.loads((FIXTURES / f"localize_v2_{name}.json").read_text())


@pytest.mark.parametrize("thread_fails", [False, True])
def test_lifespan_shares_pool_and_keeps_v1_while_map_set_loads(monkeypatch, tmp_path, thread_fails):
    from server import active_map, mapset_registration, mapset_serving
    from server.db import Area, MapVersion
    from tests.conftest import make_building

    url = f"sqlite:///{tmp_path / 'startup.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("EUTOPOS_AREA", "origin")
    monkeypatch.setenv("EUTOPOS_MAPSET", "test-set")
    monkeypatch.setattr(app, "state", State())
    engine = localize_log._engine(url)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        s.add(Area(id="origin", name="Origin", building_id=make_building(s).id))
        s.flush()
        s.add(MapVersion(area_id="origin", version=1, path="origin", status="published"))
        s.commit()
    pools = []
    entered = threading.Event()

    def load(path, **kwargs):
        pools.append(kwargs.get("models"))
        return Fake(99, [0, 0, 0])

    def refresh(state, engine, slug, stop):
        entered.set()
        stop.wait(10)

    monkeypatch.setattr(active_map, "load_localizer", load)
    monkeypatch.setattr(mapset_serving, "refresh_loop", refresh)
    if thread_fails:
        start = threading.Thread.start

        def fail_refresh(thread):
            if thread._target is refresh:
                raise RuntimeError("cannot start thread")
            return start(thread)

        monkeypatch.setattr(threading.Thread, "start", fail_refresh)
    monkeypatch.setattr(mapset_registration, "registration_loop", lambda *_: None)
    try:
        with TestClient(app) as api:
            if thread_fails:
                assert (
                    api.get("/health").json()["map_set"]["error"] == "map set refresh unavailable"
                )
            else:
                assert entered.wait(2)
            assert pools[0] is not None and pools[0] is app.state.models
            assert api.get("/health").json()["map_set"]["members"] == []
            assert post(api, "/localize").status_code == 200
    finally:
        engine.dispose()


def test_v2_per_member_intrinsics_and_bad_input(client):
    app.state.map_set.members[1].localizer.same_size_as_map = lambda w, h: False
    assert post(client).json()["intrinsics_source"] == "exif"
    assert post(client, fx=100, fy=100, cx=32, cy=24).json()["intrinsics_source"] == "client"
    assert post(client, fx=100).status_code == 422
    assert post(client, prior_x=2).status_code == 422


def multi_meta(n):
    return [
        {
            "ar_position": (
                align4dof.rot_y(35, align4dof.g_to_b([i, 0, 1.3])) + np.array([1.0, 2.0, 3.0])
            ).tolist(),
            "ar_rotation": _quat_axis_angle_xyzw([0, 1, 0], 35),
        }
        for i in range(n)
    ]


def synthetic_results(member, nums, offset):
    # Arah kamera di M sama di kedua peta. Kerangka G anggota diputar balik.
    inverse = member.plan.pose.inverse()
    yaw = pycolmap.Rotation3d(np.array([0.0, 0.0, np.radians(inverse.yaw_deg)]))
    rotation = yaw * pycolmap.Rotation3d(np.array([-np.pi / 2, 0.0, 0.0]))
    results = []
    for i, n in enumerate(nums):
        p = inverse.apply(np.array([i + offset, 0, 1.3]))
        cam = pycolmap.Rigid3d(rotation, p).inverse()
        ok = n >= 50
        results.append(
            Result(ok, n, 500, cam if ok else None, p.tolist() if ok else None, {"match": 0.004})
        )
    return results


def post_multi(client, a, b, **data):
    for member, nums, offset in zip(app.state.map_set.members, [a, b], [6, 0], strict=True):
        results = iter(synthetic_results(member, nums, offset))
        member.localizer.localize_query = lambda q, camera, results=results: next(results)
    files = {f"image_{i}": ("test.png", _png_bytes(), "image/png") for i in range(len(a))}
    return client.post(
        "/v2/localize-multi",
        files=files,
        data={"frames": json.dumps(multi_meta(len(a))), "hint_area_id": "gone", **data},
    )


def test_outcome_position_is_in_set_frame(client):
    from server.localize_common import multi_outcome

    m = app.state.map_set.members[1]
    outcome = multi_outcome(
        synthetic_results(m, [300, 300, 0], 0),
        multi_meta(3),
        ["map"] * 3,
        m.to_set,
        "member",
        1,
        0.0,
    )
    assert outcome.position_m == pytest.approx([1.0, 0.0, 1.3], abs=1e-6)
    assert outcome.agreeing_inliers == 600


def test_v2_multi_picks_member_by_agreeing_inliers(client):
    r = post_multi(client, [100, 80, 70], [300] * 3)
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok" and data["area_id"] == "member"
    assert [c["inliers"] for c in data["candidates"]] == [250, 900]
    meta = multi_meta(1)[0]
    expected = align4dof.solve_from_poses(
        meta["ar_position"], meta["ar_rotation"], [0, 0, 1.3], _quat_axis_angle_xyzw([1, 0, 0], -90)
    )
    assert data["alignment"]["yaw_deg"] == pytest.approx(expected.yaw_deg, abs=0.01)
    assert data["alignment"]["translation"] == pytest.approx(expected.translation, abs=0.01)
    assert data["frames"][2]["pose_building"]["position"] == pytest.approx([2, 0, 1.3])
    assert data["t_s"]["match"] == 0.024


def test_v2_multi_ambiguous_member(client):
    data = post_multi(client, [100, 80, 70], [70, 70, 60]).json()
    assert data["status"] == "not_found" and data["reason"] == "ambiguous_member"
    assert (
        data["alignment"] is data["area_id"] is data["pose_building"] is data["pose_model"] is None
    )
    assert all(f["pose_building"] is None for f in data["frames"])


def test_v2_multi_does_not_mix_members(client):
    data = post_multi(client, [99, 0], [0, 80]).json()
    assert data["status"] == "not_found" and data["reason"] == "no_consensus"
    assert data["alignment"] is None
    assert [c["inliers"] for c in data["candidates"]] == [99, 80]


def test_v2_multi_fixture_matches_server_response(client):
    r = post_multi(client, [100, 80, 70], [300] * 3)
    assert r.status_code == 200
    assert r.json() == json.loads((FIXTURES / "localize_v2_multi_ok.json").read_text())


def test_v2_multi_mode_and_invalid_frames(client, monkeypatch):
    r = client.post("/v2/localize-multi", data={"frames": "[]"})
    assert r.status_code == 422 and "images" in r.json()["detail"]
    monkeypatch.delenv("EUTOPOS_MAPSET")
    assert post_multi(client, [99, 0], [0, 80]).status_code == 404


def test_v2_allowed_floor_answers_alone(client):
    r = post(client, area_ids=["origin"]).json()
    assert r["status"] == "ok" and r["area_id"] == "origin"
    assert [c["area_id"] for c in r["candidates"]] == ["origin"]
    assert r["other_area_id"] is None


def test_v2_compare_reports_stronger_floor(client):
    r = post(client, area_ids=["origin"], compare_floors=True).json()
    assert r["status"] == "failed" and r["reason"] == "other_floor"
    assert r["other_area_id"] == "member" and r["inliers"] == 92
    assert r["pose_building"] is r["pose_model"] is r["area_id"] is r["map_version"] is None


def test_v2_without_area_ids_has_no_new_keys(client):
    counts(99, 50)
    assert "other_area_id" not in post(client).json()
    assert post(client, compare_floors=True).json()["reason"] == "ambiguous_member"


def test_v2_unserved_area_ids(client):
    assert post(client, area_ids=["gone", "origin"]).json()["area_id"] == "origin"
    r = post(client, area_ids=["gone"])
    assert r.status_code == 409 and r.json()["detail"] == "floor is not served"
    assert post(client, area_ids=[str(i) for i in range(9)]).status_code == 422


def test_v2_skips_extraction_for_other_floors(client):
    a, b = [m.localizer for m in app.state.map_set.members]
    b.feature_key = (1024, 1024, 512, 0.2)
    post(client, area_ids=["origin"])
    assert (a.extractions, b.extractions) == (1, 0)


def test_v2_multi_allowed_floor_answers_alone(client):
    r = post_multi(client, [100, 80, 70], [300] * 3, area_ids=["origin"]).json()
    assert r["status"] == "ok" and r["area_id"] == "origin"
    assert [c["area_id"] for c in r["candidates"]] == ["origin"]
    assert r["other_area_id"] is None


def test_v2_multi_compare_reports_stronger_floor(client):
    r = post_multi(
        client, [100, 80, 70], [300] * 3, area_ids=["origin"], compare_floors=True
    ).json()
    assert r["status"] == "not_found" and r["reason"] == "other_floor"
    assert r["other_area_id"] == "member" and r["alignment"] is None
    assert all(frame["pose_building"] is None for frame in r["frames"])


def test_v2_logs_floor_filter(client, monkeypatch, tmp_path):
    url = f"sqlite:///{tmp_path / 'log.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    engine = localize_log._engine(url)
    try:
        SQLModel.metadata.create_all(engine)
        post(client, compare_floors=True)
        post(client, area_ids=["origin"], compare_floors=True)
        post_multi(client, [100, 80, 70], [300] * 3, area_ids=["origin"])
        with Session(engine) as s:
            a, b, c = s.exec(select(LocalizeRequest).order_by(LocalizeRequest.id)).all()
            assert "area_ids" not in a.t_s and "compare_floors" not in a.t_s
            assert b.t_s["area_ids"] == ["origin"] and b.t_s["compare_floors"] is True
            assert c.t_s["area_ids"] == ["origin"] and c.t_s["compare_floors"] is False
    finally:
        engine.dispose()
