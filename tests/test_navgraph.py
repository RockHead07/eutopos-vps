"""Graf navigasi per area (spesifikasi eutopos-mobile bagian 7 dan 8)."""

import copy
import json
import math
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import contract, navgraph

GOOD = {
    "frame": "building",
    "units": "m",
    "nodes": [{"id": "P01", "x": 0.0, "y": 0.4}, {"id": "P02", "x": 1.5, "y": 1.6}],
    "edges": [["P01", "P02"]],
    "targets": [{"node": "P02", "name": "Pintu Lab"}],
}


def broken(path, value):
    g = copy.deepcopy(GOOD)
    obj = g
    for key in path[:-1]:
        obj = obj[key]
    obj[path[-1]] = value
    return g


def test_valid_graph_is_returned_unchanged():
    assert navgraph.validate(copy.deepcopy(GOOD)) == GOOD


@pytest.mark.parametrize(
    ("graph", "words"),
    [
        (broken(["frame"], "model"), "frame"),
        (broken(["units"], "cm"), "units"),
        (broken(["nodes"], []), "nodes"),
        (broken(["nodes", 1, "id"], "P01"), "ganda"),
        (broken(["nodes", 0, "x"], "1.0"), "bukan angka"),
        (broken(["nodes", 0, "x"], True), "bukan angka"),
        (broken(["nodes", 0, "y"], math.nan), "bukan angka"),
        (broken(["edges"], [["P01", "P99"]]), "P99"),
        (broken(["edges"], [["P01", "P01"]]), "dirinya"),
        (broken(["edges"], [["P01"]]), "pasangan"),
        (broken(["targets"], [{"node": "P99", "name": "x"}]), "target"),
        (broken(["targets"], [{"node": "P02", "name": ""}]), "target"),
        (broken(["targets"], [{"node": ["P02"], "name": "x"}]), "target"),
        (broken(["nodes", 0, "x"], 10**400), "bukan angka"),
        ("bukan objek", "objek"),
    ],
)
def test_invalid_graph_is_rejected_with_the_reason(graph, words):
    with pytest.raises(ValueError, match=words):
        navgraph.validate(graph)


def test_disconnected_nodes_are_listed():
    g = copy.deepcopy(GOOD)
    g["nodes"].append({"id": "P03", "x": 9.0, "y": 9.0})
    assert navgraph.disconnected_nodes(g) == ["P03"]
    assert navgraph.disconnected_nodes(GOOD) == []


@pytest.mark.parametrize("area", ["../etc", "a/b", "..", "", "."])
def test_graph_path_refuses_area_ids_that_leave_the_maps_folder(area):
    with pytest.raises(ValueError):
        navgraph.graph_path(Path("/maps"), area)


def test_graph_path_is_per_area(tmp_path):
    assert navgraph.graph_path(tmp_path, "floor10") == tmp_path / "floor10" / "navgraph.json"


def test_maps_root_follows_the_environment(monkeypatch, tmp_path):
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    assert navgraph.maps_root() == tmp_path
    monkeypatch.delenv("EUTOPOS_MAPS_ROOT")
    assert navgraph.maps_root() == Path("/maps")


def client_for(tmp_path, monkeypatch, area="floor10", version=3):
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path))
    app = FastAPI()
    app.include_router(navgraph.router)
    app.state.area_id, app.state.map_version = area, version
    return TestClient(app)


def write_graph(tmp_path, area, data):
    (tmp_path / area).mkdir(parents=True, exist_ok=True)
    (tmp_path / area / "navgraph.json").write_text(json.dumps(data), encoding="utf-8")


def test_navgraph_serves_the_active_area(tmp_path, monkeypatch):
    write_graph(tmp_path, "floor10", GOOD)
    r = client_for(tmp_path, monkeypatch).get("/navgraph")
    assert r.status_code == 200
    assert r.json() == {
        "contract_version": contract.CONTRACT_VERSION,
        "area_id": "floor10",
        "map_version": 3,
        "graph": GOOD,
        "floor_z": None,
        "occluder": None,
    }


def test_navgraph_missing_file_is_404(tmp_path, monkeypatch):
    r = client_for(tmp_path, monkeypatch).get("/navgraph")
    assert r.status_code == 404 and "floor10" in r.json()["detail"]


def test_navgraph_without_active_map_is_503(tmp_path, monkeypatch):
    r = client_for(tmp_path, monkeypatch, area=None, version=None).get("/navgraph")
    assert r.status_code == 503


def test_navgraph_broken_file_is_500_with_reason(tmp_path, monkeypatch):
    write_graph(tmp_path, "floor10", broken(["edges"], [["P01", "P99"]]))
    r = client_for(tmp_path, monkeypatch).get("/navgraph")
    assert r.status_code == 500 and "P99" in r.json()["detail"]


def test_navgraph_not_json_is_500(tmp_path, monkeypatch):
    (tmp_path / "floor10").mkdir()
    (tmp_path / "floor10" / "navgraph.json").write_text("{bukan json", encoding="utf-8")
    assert client_for(tmp_path, monkeypatch).get("/navgraph").status_code == 500


def write_sheets(tmp_path, points, edges, targets):
    for name, header, rows in (
        ("points.csv", "point,x_m,y_m", points),
        ("edges.csv", "a,b", edges),
        ("targets.csv", "node,name", targets),
    ):
        (tmp_path / name).write_text(header + "\n" + "\n".join(rows) + "\n", encoding="utf-8")
    return tmp_path / "points.csv", tmp_path / "edges.csv", tmp_path / "targets.csv"


def test_build_takes_coordinates_from_the_reference_points(tmp_path):
    # P09 hanya titik acuan penyelarasan (tidak di sisi atau target): bukan simpul
    sheets = write_sheets(
        tmp_path,
        ["P01,0.00,0.40", "P02,1.50,1.60", "P09,7.0,2.0"],
        ["P01,P02"],
        ["P02,Pintu Lab"],
    )
    assert navgraph.build(*sheets) == GOOD


def test_build_rejects_an_edge_to_an_unmeasured_point(tmp_path):
    sheets = write_sheets(tmp_path, ["P01,0,0", "P02,1,0"], ["P01,P07"], ["P02,Lab"])
    with pytest.raises(ValueError, match="P07"):
        navgraph.build(*sheets)


def test_build_names_the_line_of_a_comma_decimal(tmp_path):
    # Excel berlokal Indonesia menulis 1,50: baris itu punya kolom lebih
    sheets = write_sheets(tmp_path, ["P01,0,0", 'P02,"1,50",0'], ["P01,P02"], ["P02,Lab"])
    with pytest.raises(ValueError, match="P02"):
        navgraph.build(*sheets)


def test_build_cli_writes_a_valid_file(tmp_path, monkeypatch, capsys):
    sheets = write_sheets(
        tmp_path, ["P01,0,0", "P02,1,0", "P03,9,9"], ["P01,P02"], ["P02,Lab", "P03,Gudang"]
    )
    out = tmp_path / "navgraph.json"
    monkeypatch.setattr(
        "sys.argv",
        ["navgraph", "build", *map(str, sheets), str(out)],
    )
    navgraph.main()
    written = navgraph.validate(json.loads(out.read_text(encoding="utf-8")))
    assert written["targets"][1]["node"] == "P03"
    assert "P03" in capsys.readouterr().out  # peringatan simpul tidak terhubung


def test_navgraph_prefers_the_published_graph(tmp_path, monkeypatch):
    from sqlmodel import Session, SQLModel, create_engine

    from server.db import Area, PublishedGraph

    url = f"sqlite:///{tmp_path / 'n.db'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    published = broken(["targets"], [{"node": "P01", "name": "Dari dashboard"}])
    with Session(engine) as s:
        from tests.conftest import make_building

        bld = make_building(s)
        s.add(Area(id="floor10", name="L10", building_id=bld.id))
        s.add(PublishedGraph(area_id="floor10", graph=published, published_by="dev@local"))
        s.commit()
    write_graph(tmp_path, "floor10", GOOD)
    monkeypatch.setenv("DATABASE_URL", url)
    r = client_for(tmp_path, monkeypatch).get("/navgraph")
    assert r.status_code == 200 and r.json()["graph"] == published
    assert r.json()["revision"] and "walkable" not in r.json()


def test_navgraph_falls_back_to_the_file_without_database(tmp_path, monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    write_graph(tmp_path, "floor10", GOOD)
    body = client_for(tmp_path, monkeypatch).get("/navgraph").json()
    assert body["graph"] == GOOD and "revision" not in body and "walkable" not in body


@pytest.fixture
def occluder_client(tmp_path, monkeypatch):
    from sqlmodel import Session, SQLModel, create_engine

    from server.db import Area, MapVersion, NavBake, PublishedGraph
    from tests.conftest import make_building

    url = f"sqlite:///{tmp_path / 'occluder.db'}"
    engine = create_engine(url)
    SQLModel.metadata.create_all(engine)
    map_dir = tmp_path / "floor10" / "v3"
    with Session(engine) as s:
        building = make_building(s)
        s.add(Area(id="floor10", name="Lantai", building_id=building.id))
        s.commit()
        s.add(MapVersion(area_id="floor10", version=3, path=str(map_dir), status="published"))
        s.add(PublishedGraph(area_id="floor10", graph=GOOD, published_by="test"))
        s.add(
            NavBake(
                area_id="floor10",
                floor_z=-0.25,
                grid={},
                settings={},
                nav_revision=0,
                mesh_sha256="",
                recast_version="0.44.0",
                baked_by="test",
            )
        )
        s.commit()
    write_graph(tmp_path, "floor10", GOOD)
    monkeypatch.setenv("DATABASE_URL", url)
    with client_for(tmp_path, monkeypatch) as client:
        yield client, map_dir, engine
    navgraph._engine(url).dispose()
    navgraph._engine.cache_clear()
    engine.dispose()


def test_navgraph_announces_floor_and_occluder(occluder_client):
    from hashlib import sha256

    from server import occluder
    from tests.test_occluder import write_occluder_mesh

    client, map_dir, _ = occluder_client
    write_occluder_mesh(map_dir)
    response = client.get("/navgraph")
    assert response.status_code == 200
    mesh = client.get("/occluder.bin", headers={"Accept-Encoding": "identity"})
    assert mesh.status_code == 200
    assert mesh.headers["content-type"] == "application/octet-stream"
    assert response.json()["floor_z"] == occluder.decode_eocc(mesh.content).floor_z == -0.25
    assert response.json()["occluder"] == {
        "sha256": sha256(mesh.content).hexdigest(),
        "triangles": 1,
        "bytes": len(mesh.content),
    }


def test_occluder_bin_gzip_and_etag(occluder_client):
    import gzip
    from hashlib import sha256

    from tests.test_occluder import write_occluder_mesh

    client, map_dir, _ = occluder_client
    write_occluder_mesh(map_dir)
    with client.stream("GET", "/occluder.bin", headers={"Accept-Encoding": "gzip"}) as r:
        assert r.status_code == 200
        assert r.headers["content-encoding"] == "gzip"
        assert r.headers["vary"] == "Accept-Encoding"
        raw = gzip.decompress(b"".join(r.iter_raw()))
        etag = r.headers["etag"]
        assert etag == f'"{sha256(raw).hexdigest()}"'
    r = client.get("/occluder.bin", headers={"Accept-Encoding": "gzip;q=0"})
    assert r.status_code == 200 and r.content == raw
    assert "content-encoding" not in r.headers and r.headers["etag"] == etag
    r = client.get("/occluder.bin", headers={"If-None-Match": f"W/{etag}"})
    assert r.status_code == 304 and r.content == b""
    assert r.headers["etag"] == etag and r.headers["vary"] == "Accept-Encoding"


@pytest.mark.parametrize("missing", ["mesh", "bake", "database"])
def test_navgraph_without_mesh_has_null_occluder(occluder_client, monkeypatch, missing):
    from sqlmodel import Session

    from server.db import NavBake
    from tests.test_occluder import write_occluder_mesh

    client, map_dir, engine = occluder_client
    if missing != "mesh":
        write_occluder_mesh(map_dir)
    if missing == "bake":
        with Session(engine) as s:
            s.delete(s.get(NavBake, "floor10"))
            s.commit()
    if missing == "database":
        monkeypatch.delenv("DATABASE_URL")
    r = client.get("/navgraph")
    assert r.status_code == 200
    assert r.json()["occluder"] is None
    assert r.json()["floor_z"] == (-0.25 if missing == "mesh" else None)
    assert client.get("/occluder.bin").status_code == 404


def test_navgraph_old_fields_unchanged(tmp_path, monkeypatch):
    from tests.test_contract import fixture, navgraph_response

    previous = fixture("navgraph_response.json")
    previous.pop("floor_z", None)
    previous.pop("occluder", None)
    response = navgraph_response(tmp_path, monkeypatch)
    assert response.pop("floor_z") is None
    assert response.pop("occluder") is None
    assert json.dumps(response, ensure_ascii=False) == json.dumps(previous, ensure_ascii=False)
