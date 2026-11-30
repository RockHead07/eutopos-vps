"""Uji subperintah CLI `manage mesh import` untuk impor mesh GLB per versi peta."""

import hashlib

import numpy as np
import pytest
from sqlmodel import Session, SQLModel, create_engine

from server import alignment, manage, navmesh, quick_align
from server.db import Area, MapVersion
from tests.conftest import make_building
from tests.test_navmesh import _make_glb, _triangle_gltf

IDENTITY_ALIGN = {
    "meter_from_model": {
        "scale": 1.0,
        "rotation_xyzw": [0.0, 0.0, 0.0, 1.0],
        "translation": [0.0, 0.0, 0.0],
    }
}


@pytest.fixture
def mesh_cli(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'cli.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    eng = create_engine(url)
    SQLModel.metadata.create_all(eng)
    map_dir = tmp_path / "maps" / "floor10" / "v1"
    map_dir.mkdir(parents=True)
    with Session(eng) as s:
        bld = make_building(s)
        s.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        s.commit()
        ver = MapVersion(area_id="floor10", version=1, path=str(map_dir), status="published")
        s.add(ver)
        s.commit()
        s.refresh(ver)
        ver_id = ver.id
    monkeypatch.setattr(manage, "engine_from_env", lambda: eng)
    try:
        yield eng, ver_id, map_dir
    finally:
        eng.dispose()


def _sample_cameras() -> dict[str, np.ndarray]:
    return {
        "f001.jpg": np.array([1.0, 2.0, 1.3]),
        "f002.jpg": np.array([1.5, 1.5, 1.3]),
        "f003.jpg": np.array([0.5, 1.0, 1.3]),
        "f004.jpg": np.array([1.8, 0.5, 1.3]),
    }


def test_mesh_import_copies_and_reports(mesh_cli, tmp_path, monkeypatch, capsys):
    _, ver_id, map_dir = mesh_cli
    # Kamera G di x 0.5..1.8, y 0.5..2.0, z 1.3 -> GLB x 0.5..1.8, y 1.3, z -2.0..-0.5
    glb_bytes = _make_glb(_triangle_gltf([0.0, 0.0, -3.0], [3.0, 2.0, 0.0]))
    src = tmp_path / "source.glb"
    src.write_bytes(glb_bytes)

    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: IDENTITY_ALIGN)
    monkeypatch.setattr(quick_align, "load_model", lambda sfm_dir: (_sample_cameras(), {}))
    monkeypatch.setattr(
        "sys.argv", ["manage", "mesh", "import", "--version", str(ver_id), str(src)]
    )

    manage.main()

    dst = navmesh.mesh_path(map_dir)
    assert dst.is_file()
    assert dst.read_bytes() == glb_bytes
    assert list(map_dir.iterdir()) == [dst]

    out = capsys.readouterr().out
    expected_sha = hashlib.sha256(glb_bytes).hexdigest()
    assert f"mesh: {dst}" in out
    assert f"sha256: {expected_sha}" in out
    assert "coverage: 1.000 (4 kamera)" in out


def test_mesh_import_rejects_low_coverage(mesh_cli, tmp_path, monkeypatch):
    _, ver_id, map_dir = mesh_cli
    dst = navmesh.mesh_path(map_dir)
    old_bytes = b"old-mesh-bytes-must-stay"
    dst.write_bytes(old_bytes)

    # Hanya 1 dari 4 kamera yang masuk kotak bounds ini (cakupan 0,25 < 0,95).
    cams = {
        "f001.jpg": np.array([1.0, 1.0, 1.3]),
        "f002.jpg": np.array([20.0, 1.0, 1.3]),
        "f003.jpg": np.array([25.0, 1.0, 1.3]),
        "f004.jpg": np.array([30.0, 1.0, 1.3]),
    }
    glb_bytes = _make_glb(_triangle_gltf([0.0, 0.0, -3.0], [2.0, 2.0, 0.0]))
    src = tmp_path / "low_cov.glb"
    src.write_bytes(glb_bytes)

    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: IDENTITY_ALIGN)
    monkeypatch.setattr(quick_align, "load_model", lambda sfm_dir: (cams, {}))
    monkeypatch.setattr(
        "sys.argv", ["manage", "mesh", "import", "--version", str(ver_id), str(src)]
    )

    with pytest.raises(SystemExit) as exc:
        manage.main()
    assert "cakupan" in str(exc.value)

    assert dst.read_bytes() == old_bytes
    assert list(map_dir.iterdir()) == [dst]


def test_mesh_import_rejects_unaligned_version(mesh_cli, tmp_path, monkeypatch):
    _, ver_id, map_dir = mesh_cli
    glb_bytes = _make_glb(_triangle_gltf([0.0, 0.0, -3.0], [3.0, 2.0, 0.0]))
    src = tmp_path / "source.glb"
    src.write_bytes(glb_bytes)

    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: None)
    monkeypatch.setattr(
        "sys.argv", ["manage", "mesh", "import", "--version", str(ver_id), str(src)]
    )

    with pytest.raises(SystemExit) as exc:
        manage.main()
    assert "belum diselaraskan" in str(exc.value)
    assert not navmesh.mesh_path(map_dir).exists()


def test_mesh_import_rejects_invalid_glb(mesh_cli, tmp_path, monkeypatch):
    _, ver_id, map_dir = mesh_cli
    src = tmp_path / "broken.glb"
    src.write_bytes(b"bukan berkas glb")

    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: IDENTITY_ALIGN)
    monkeypatch.setattr(quick_align, "load_model", lambda sfm_dir: (_sample_cameras(), {}))
    monkeypatch.setattr(
        "sys.argv", ["manage", "mesh", "import", "--version", str(ver_id), str(src)]
    )

    with pytest.raises(SystemExit) as exc:
        manage.main()
    assert "GLB" in str(exc.value)
    assert not navmesh.mesh_path(map_dir).exists()


def test_mesh_import_rejects_unknown_version(mesh_cli, tmp_path, monkeypatch):
    _, _, map_dir = mesh_cli
    glb_bytes = _make_glb(_triangle_gltf([0.0, 0.0, -3.0], [3.0, 2.0, 0.0]))
    src = tmp_path / "source.glb"
    src.write_bytes(glb_bytes)

    monkeypatch.setattr("sys.argv", ["manage", "mesh", "import", "--version", "9999", str(src)])

    with pytest.raises(SystemExit) as exc:
        manage.main()
    assert "tidak ada" in str(exc.value)
    assert not navmesh.mesh_path(map_dir).exists()


def test_mesh_import_cleans_temp_on_write_failure(mesh_cli, tmp_path, monkeypatch):
    _, ver_id, map_dir = mesh_cli
    glb_bytes = _make_glb(_triangle_gltf([0.0, 0.0, -3.0], [3.0, 2.0, 0.0]))
    src = tmp_path / "source.glb"
    src.write_bytes(glb_bytes)

    real_ntf = manage.NamedTemporaryFile

    class FailingTemp:
        def __init__(self, *args, **kwargs):
            self._inner = real_ntf(*args, **kwargs)
            self.name = self._inner.name

        def __enter__(self):
            self._inner.__enter__()
            return self

        def __exit__(self, exc_type, exc, tb):
            return self._inner.__exit__(exc_type, exc, tb)

        def write(self, _data):
            raise OSError("simulated disk full")

    monkeypatch.setattr(manage, "NamedTemporaryFile", FailingTemp)
    monkeypatch.setattr(alignment, "version_alignment", lambda s, v, root: IDENTITY_ALIGN)
    monkeypatch.setattr(quick_align, "load_model", lambda sfm_dir: (_sample_cameras(), {}))
    monkeypatch.setattr(
        "sys.argv", ["manage", "mesh", "import", "--version", str(ver_id), str(src)]
    )

    with pytest.raises(SystemExit) as exc:
        manage.main()
    assert "simulated disk full" in str(exc.value)
    assert list(map_dir.glob(".mesh-*.tmp")) == []
    assert not navmesh.mesh_path(map_dir).exists()
