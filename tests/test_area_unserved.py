"""Editor area memakai SfM versi terbit anggota di luar area layanan."""

import os
import threading
from hashlib import sha256
from pathlib import Path

import pycolmap
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from server import area_api, nav_api, navgraph
from server.db import Alignment, Area, MapVersion, PublishedGraph, active_version, publish
from server.pipeline import run_dir
from tests.conftest import make_building
from tests.test_area_api import IDENTITY, camera_path, fake_localizer

A = "area-a"
B = "area-b"
B_API = f"/api/areas/{B}"
MESH_B = b"synthetic mesh B"
ALIGN = {**IDENTITY, "reference_points": 4, "residual_median_m": 0.0}


def write_model(path, start=10):
    model = pycolmap.Reconstruction()
    camera = pycolmap.Camera.create_from_model_name(1, "SIMPLE_PINHOLE", 40, 64, 48)
    model.add_camera_with_trivial_rig(camera)
    for i in range(8):
        image = pycolmap.Image(name=f"image-{i}.jpg", camera_id=1, image_id=i + 1)
        # Titik awal graf adalah rata-rata tiga frame pertama.
        pose = pycolmap.Rigid3d(pycolmap.Rotation3d(), [start + i - 1, 0.0, 1.3]).inverse()
        model.add_image_with_trivial_frame(image, pose)
    path.mkdir(parents=True, exist_ok=True)
    model.write(path)


def make_version(s, path, number, *, status="published", start=10):
    model_dir = run_dir(path) / "sfm"
    write_model(model_dir, start)
    (path / "mesh.glb").write_bytes(MESH_B)
    row = MapVersion(area_id=B, version=number, path=str(path), status=status)
    s.add(row)
    s.flush()
    s.add(
        Alignment(
            map_version_id=row.id,
            params=ALIGN,
            status="applied",
            source="fit",
            stats={},
            created_by="test",
        )
    )
    return row


@pytest.fixture
def client(tmp_path, monkeypatch):
    root = tmp_path / "maps"
    url = f"sqlite:///{tmp_path / 'areas.db'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        building = make_building(s)
        s.add(Area(id=A, name="Area A", building_id=building.id))
        s.add(Area(id=B, name="Area B", building_id=building.id))
        s.flush()
        s.add(MapVersion(area_id=A, version=1, path=str(root / A / "1"), status="published"))
        make_version(s, root / B / "2", 2)
        s.commit()
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(root))
    monkeypatch.setenv("EUTOPOS_DEV_NO_AUTH", "1")
    monkeypatch.delenv("EUTOPOS_ADMINS", raising=False)
    monkeypatch.delenv("CF_ACCESS_TEAM_DOMAIN", raising=False)
    monkeypatch.delenv("CF_ACCESS_AUD", raising=False)
    app = FastAPI()
    app.include_router(area_api.router)
    app.include_router(nav_api.router)
    app.include_router(navgraph.router)
    app.state.localizer = fake_localizer(camera_path())
    app.state.area_id, app.state.map_version = A, 1
    app.state.lock = threading.Lock()
    area_api.clear_cache()
    with TestClient(app) as c:
        c.engine, c.maps = engine, root
        yield c
    area_api.clear_cache()
    engine.dispose()


def graph_x(response):
    assert response.status_code == 200, response.text
    return min(node["x"] for node in response.json()["base"]["nodes"])


def test_unserved_area_graph_uses_its_published_version(client):
    loc = client.app.state.localizer
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(10)
    room = client.post(f"{B_API}/rooms", json={"name": "Room B", "x": 11, "y": 0})
    assert room.status_code == 201, room.text
    body = client.get(f"{B_API}/graph").json()
    assert body["rooms"] == [room.json()]
    assert client.app.state.localizer is loc
    assert (client.app.state.area_id, client.app.state.map_version) == (A, 1)

    # B punya graf terbit. Endpoint publik tetap mencari graf A.
    with Session(client.engine) as s:
        s.add(PublishedGraph(area_id=B, graph=body["draft"], published_by="test"))
        s.commit()
    public = client.get("/navgraph")
    assert public.status_code == 404
    assert public.json()["detail"] == f"no navgraph for area {A}"


def test_unserved_area_without_published_version_is_409(client):
    with Session(client.engine) as s:
        version = active_version(s, B)
        version.status = "retired"
        s.commit()
    response = client.get(f"{B_API}/graph")
    assert response.status_code == 409
    assert response.json()["detail"] == "area has no published version"


def test_unserved_area_unaligned_is_409(client):
    with Session(client.engine) as s:
        s.delete(s.exec(select(Alignment)).one())
        s.commit()
    response = client.get(f"{B_API}/graph")
    assert response.status_code == 409
    assert response.json()["detail"] == "map version not aligned"


def test_unserved_area_missing_sfm_is_409(client):
    with Session(client.engine) as s:
        version = active_version(s, B)
        version.path = str(client.maps / "missing")
        s.commit()
    response = client.get(f"{B_API}/graph")
    assert response.status_code == 409
    assert response.json()["detail"] == "map files are missing"


def test_unserved_area_mesh_is_its_published_mesh(client):
    response = client.get(f"{B_API}/nav-settings")
    assert response.status_code == 200, response.text
    digest = sha256(MESH_B).hexdigest()
    assert response.json()["mesh"] == {"available": True, "sha256": digest}
    mesh = client.get(f"{B_API}/mesh.glb?sha={digest}")
    assert mesh.status_code == 200
    assert mesh.content == MESH_B
    assert mesh.headers["etag"] == f'"{digest}"'


def test_unserved_model_cache_follows_new_version(client):
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(10)
    with Session(client.engine) as s:
        version = make_version(s, client.maps / B / "3", 3, status="ready", start=20)
        publish(s, version.id, by="test")
    # Jumlah kamera dan alignment tetap sama, hanya versi dan geometri berganti.
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(20)


def test_unserved_model_cache_checks_mtime(client):
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(10)
    with Session(client.engine) as s:
        path = run_dir(Path(active_version(s, B).path)) / "sfm"
    images = path / "images.bin"
    before = images.stat()
    write_model(path, start=30)
    os.utime(images, ns=(before.st_atime_ns, before.st_mtime_ns + 2_000_000_000))
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(30)


def test_unserved_alignment_changes_without_reloading_sfm(client, monkeypatch):
    reads = []
    reconstruct = pycolmap.Reconstruction

    def track(path):
        reads.append(path)
        return reconstruct(path)

    monkeypatch.setattr(pycolmap, "Reconstruction", track)
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(10)
    with Session(client.engine) as s:
        prior = s.exec(select(Alignment)).one()
        prior.params = {
            **ALIGN,
            "meter_from_model": {**ALIGN["meter_from_model"], "translation": [40, 0, 0]},
        }
        s.commit()
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(50)
    assert len(reads) == 1


def test_served_area_does_not_read_model_from_disk(client, monkeypatch):
    def fail(*args):
        pytest.fail("served area tried to load the reconstruction")

    monkeypatch.setattr(pycolmap, "Reconstruction", fail)
    response = client.get(f"/api/areas/{A}/graph")
    assert response.status_code == 200, response.text
    assert response.json()["base"]["nodes"]


def test_unserved_area_does_not_acquire_localizer_lock(client):
    class BusyLocalizerLock:
        def __enter__(self):
            raise AssertionError("unserved editor tried to lock the served localizer")

        def __exit__(self, *_):
            return False

    client.app.state.lock = BusyLocalizerLock()
    assert graph_x(client.get(f"{B_API}/graph")) == pytest.approx(10)


def test_unserved_thumbnail_stays_inside_maps_root(client):
    thumbs = client.maps / B / "2" / "thumbs"
    thumbs.mkdir()
    image = thumbs / "image-0.jpg"
    image.write_bytes(b"synthetic image")
    request = f"{B_API}/photo?x=9&y=0"
    assert client.get(request).content == b"synthetic image"

    outside = client.maps.parent / "outside.jpg"
    outside.write_bytes(b"outside maps")
    image.unlink()
    image.symlink_to(outside)
    response = client.get(request)
    assert response.status_code == 404
    assert (
        response.json()["detail"]
        == "photo not available: scan photos were not prepared for this map"
    )
