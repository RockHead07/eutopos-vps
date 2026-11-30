"""Uji server pengembangan lokal tanpa memulai Uvicorn."""

import json
import struct

from fastapi.testclient import TestClient

from tests.test_navmesh import _make_glb, _triangle_gltf


def test_editor_dev_server_serves_settings_and_mesh(tmp_path, monkeypatch):
    from spike.editor_dev_server import create_app

    monkeypatch.setenv("EUTOPOS_DEV_NO_AUTH", "0")
    monkeypatch.delenv("CF_ACCESS_TEAM_DOMAIN", raising=False)
    monkeypatch.delenv("CF_ACCESS_AUD", raising=False)
    mesh = tmp_path / "mesh.glb"
    gltf = _triangle_gltf([0, 0, -2], [3, 1, 0])
    gltf["accessors"][0].update(
        {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"}
    )
    gltf["buffers"] = [{"byteLength": 36}]
    gltf["bufferViews"] = [{"buffer": 0, "byteLength": 36}]
    vertices = struct.pack("<9f", 0, 1, 0, 3, 0, 0, 0, 0, -2)
    glb = bytearray(_make_glb(gltf))
    glb += struct.pack("<I4s", len(vertices), b"BIN\0") + vertices
    struct.pack_into("<I", glb, 8, len(glb))
    mesh.write_bytes(glb)
    cameras = tmp_path / "cameras.json"
    cameras.write_text(
        json.dumps(
            {"T640": {f"{i}.jpg": {"eye_metric": [i, 1, z]} for i, z in enumerate([1.4, 1.2, 1.3])}}
        ),
        encoding="utf-8",
    )

    with TestClient(create_app(mesh, cameras, tmp_path / "data")) as client:
        service = client.get("/api/service")
        assert service.status_code == 200
        assert service.json()["area_id"] == "floor10-dev"
        url = "/api/areas/floor10-dev"
        settings = client.get(f"{url}/nav-settings")
        assert settings.status_code == 200
        assert settings.json()["mesh"]["available"] is True
        assert settings.json()["camera_z_median"] == 1.3
        response = client.get(f"{url}/mesh.glb")
        assert response.status_code == 200
        assert response.content == glb
