"""Uji aturan occ1, format EOCC, dan cache mesh area."""

import gzip
import struct
from types import SimpleNamespace

import numpy as np
import pytest
from sqlmodel import Session, SQLModel, create_engine

from server import mesh_io, navmesh, occluder
from server.db import Area, MapVersion, NavBake, NavObject
from tests.conftest import make_building
from tests.test_mesh_io import _make_png_bytes, _make_textured_glb


def test_glb_to_g_maps_axes():
    positions = np.array([[1, 2, 3]])
    g = occluder.glb_to_g(positions)
    assert g.dtype == np.float32
    np.testing.assert_array_equal(g, [[1, -3, 2]])
    np.testing.assert_array_equal(positions, [[1, 2, 3]])


def test_floor_triangles_removed():
    positions = np.array([[0, 0, 2], [1, 0, 2], [0, 1, 2], [0, 1, 2.1]])
    faces = np.array([[0, 1, 2], [0, 1, 3]])
    occ = occluder.build_occluder(positions, faces, 2, [])
    assert occ.indices.shape == occ.positions.shape == (0, 3)


def _pillar():
    positions = np.array(
        [[x, y, z] for z in (0, 2.5) for x, y in ((0, 0), (0.6, 0), (0.6, 0.6), (0, 0.6))]
    )
    faces = np.array(
        [
            face
            for i in range(4)
            for j in [(i + 1) % 4]
            for face in ((i, j, j + 4), (i, j + 4, i + 4))
        ]
        + [(0, 2, 1), (0, 3, 2)]
    )
    return positions, faces


def test_pillar_sides_kept():
    positions, faces = _pillar()
    occ = occluder.build_occluder(positions, faces, 0, [])
    assert len(occ.indices) == 8
    z = occ.positions[occ.indices, 2]
    assert np.all(z.max(axis=1) >= occluder.FLOOR_CLEAR_M)
    assert np.all(z.min(axis=1) == 0)


def test_ignore_box_drops_by_centroid():
    positions, faces = _pillar()
    box = dict(cx=0.3, cy=0.3, cz=1.25, sx=1, sy=1, sz=2.5, yaw_deg=30)
    assert not occluder.build_occluder(positions, faces, 0, [box]).indices.size
    assert (
        len(occluder.build_occluder(positions + np.array([3, 3, 0]), faces, 0, [box]).indices) == 8
    )

    # Centroid berimpit dengan pusat dan batas atas box. Titik sudut berada di luar.
    tri = np.array([[-1, -1, 1], [2, 0, 1], [-1, 1, 1]])
    small_box = dict(cx=0, cy=0, cz=0.5, sx=0.1, sy=0.1, sz=1, yaw_deg=30)
    assert not occluder.build_occluder(tri, np.array([[0, 1, 2]]), 0, [small_box]).indices.size

    # Centroid bergeser sepanjang sumbu lokal X, masuk box hanya setelah rotasi.
    shifted = tri + np.array([0.3, 0.3, 0])
    long_box = dict(cx=0, cy=0, cz=1, sx=1, sy=0.2, sz=1, yaw_deg=45)
    assert not occluder.build_occluder(shifted, np.array([[0, 1, 2]]), 0, [long_box]).indices.size
    long_box["yaw_deg"] = 0
    assert occluder.build_occluder(shifted, np.array([[0, 1, 2]]), 0, [long_box]).indices.size


def test_budget_escalates_cell():
    side = 318
    y, x = np.indices((side, side))
    positions = np.column_stack((x.ravel() * 0.04, y.ravel() * 0.04, np.ones(side**2)))
    a = np.arange(side**2).reshape(side, side)[:-1, :-1].ravel()
    faces = np.concatenate(
        [
            np.column_stack((a, a + 1, a + side)),
            np.column_stack((a + 1, a + side + 1, a + side)),
        ]
    )
    occ = occluder.build_occluder(positions, faces, 0, [])
    assert len(faces) > 200_000
    assert 0 < len(occ.indices) <= 80_000
    assert occ.cell_m == 0.08
    assert len(gzip.compress(occluder.encode_eocc(occ))) <= occluder.MAX_GZIP_BYTES


def test_degenerate_removed():
    positions = np.array([[0, 0, 1], [1, 0, 1], [2, 0, 1], [0, 1, 1], [0.01, 0.01, 1]])
    faces = np.array([[0, 1, 2], [0, 1, 3], [3, 1, 0], [0, 4, 3], [1, 1, 0]])
    occ = occluder.build_occluder(positions, faces, 0, [])
    assert occ.indices.shape == (1, 3)
    assert occ.positions.shape == (3, 3)
    triangle = occ.positions[occ.indices[0]]
    assert np.linalg.norm(np.cross(triangle[1] - triangle[0], triangle[2] - triangle[0])) > 0


def _eocc_sample():
    return occluder.Occluder(
        np.array([[1, 2, 3], [1, 1, 2], [0, 0, 1]], dtype=np.float32),
        np.array([[0, 2, 1]], dtype=np.uint32),
        -0.25,
        0.05,
    )


def test_eocc_roundtrip():
    occ = _eocc_sample()
    data = occluder.encode_eocc(occ)
    assert struct.unpack_from("<4sIIIf", data) == (b"EOCC", 1, 3, 3, -0.25)
    assert len(data) == 20 + 36 + 12
    decoded = occluder.decode_eocc(data)
    np.testing.assert_array_equal(decoded.positions, occ.positions)
    np.testing.assert_array_equal(decoded.indices, occ.indices)
    assert decoded.floor_z == occ.floor_z


@pytest.mark.parametrize("bad", ["magic", "version", "length", "index", "index_count"])
def test_eocc_rejects_bad(bad):
    data = bytearray(occluder.encode_eocc(_eocc_sample()))
    if bad == "magic":
        data[:4] = b"BAD!"
    elif bad == "version":
        struct.pack_into("<I", data, 4, 2)
    elif bad == "length":
        data.pop()
    elif bad == "index_count":
        struct.pack_into("<I", data, 12, 2)
        del data[-4:]
    else:
        struct.pack_into("<I", data, len(data) - 4, 3)
    with pytest.raises(ValueError):
        occluder.decode_eocc(bytes(data))


def write_occluder_mesh(map_dir, offset=0.0):
    path = navmesh.mesh_path(map_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    _make_textured_glb(
        path,
        [
            dict(
                positions=[[offset, 0, 0], [offset, 2, 0], [offset + 1, 0, 0]],
                uv=[[0, 0], [0, 1], [1, 0]],
                faces=[[0, 1, 2]],
                material=0,
            )
        ],
        [_make_png_bytes(2, 2, (128, 128, 128))],
    )
    return path


def test_occluder_cache_key_changes_with_mesh_and_floor(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'nav.db'}")
    SQLModel.metadata.create_all(engine)
    map_dir = tmp_path / "map"
    requests = []
    original = mesh_io.read_textured_glb

    def traced(path):
        requests.append(path)
        return original(path)

    monkeypatch.setattr(mesh_io, "read_textured_glb", traced)
    write_occluder_mesh(map_dir)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(map_version=1)))
    with Session(engine) as s:
        building = make_building(s)
        s.add(Area(id="area", name="Area uji", building_id=building.id))
        s.commit()
        bake = NavBake(
            area_id="area",
            floor_z=0,
            grid={},
            settings={},
            nav_revision=0,
            mesh_sha256="",
            recast_version="0.44.0",
            baked_by="test",
        )
        s.add(bake)
        s.add(MapVersion(area_id="area", version=1, path=str(map_dir)))
        s.commit()

        first = occluder.occluder_for_area(request, s, "area")
        assert occluder.occluder_for_area(request, s, "area") == first
        second_mesh = tmp_path / "replacement"
        write_occluder_mesh(second_mesh, offset=1)
        navmesh.mesh_path(second_mesh).replace(navmesh.mesh_path(map_dir))
        second = occluder.occluder_for_area(request, s, "area")
        bake.floor_z = 0.25
        s.add(bake)
        s.commit()
        third = occluder.occluder_for_area(request, s, "area")
        assert len({first[1], second[1], third[1]}) == 3
        assert len(requests) == 3

        # Perubahan ignore memengaruhi hasil walaupun mesh dan elevasi tetap.
        s.add(
            NavObject(
                area_id="area",
                name="Ignore",
                shape="box",
                role="ignore",
                created_by="test",
                cx=1.5,
                cy=0,
                cz=1,
                sx=2,
                sy=2,
                sz=3,
                yaw_deg=0,
            )
        )
        s.commit()
        ignored = occluder.occluder_for_area(request, s, "area")
        assert len(occluder.decode_eocc(ignored[0]).indices) == 0
        assert occluder.occluder_for_area(request, s, "area") == ignored
        assert len(requests) == 4
    engine.dispose()
