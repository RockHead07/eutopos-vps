"""Server khusus pengembangan editor dan uji pakai lokal. Jangan jalankan di production."""

import argparse
import json
import os
import re
import shutil
import struct
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import uvicorn
from fastapi import FastAPI
from fastapi.routing import APIRoute, APIRouter
from sqlalchemy import URL
from sqlmodel import Session, SQLModel, create_engine
from starlette.routing import Mount, Route

from server import area_api, navmesh
from server.app import WEB_DIR, mount_web
from server.app import app as server_app
from server.db import Area, Building, MapVersion, Organization, get_session


def _mesh_points(data: bytes):
    """Ambil setiap verteks ke-20 dari GLB Y-up tanpa transform node."""
    navmesh.glb_bounds(data)
    json_length = struct.unpack_from("<I", data, 12)[0]
    bin_header = 20 + json_length
    gltf = json.loads(data[20:bin_header])
    bin_length, kind = struct.unpack_from("<I4s", data, bin_header)
    start = bin_header + 8
    if kind != b"BIN\0" or start + bin_length > len(data):
        raise ValueError("invalid GLB binary chunk")

    position_indices = dict.fromkeys(
        p["attributes"]["POSITION"] for mesh in gltf["meshes"] for p in mesh["primitives"]
    )
    index = 0
    for accessor_index in position_indices:
        acc = gltf["accessors"][accessor_index]
        view = gltf["bufferViews"][acc["bufferView"]]
        if acc["componentType"] != 5126 or acc["type"] != "VEC3" or view["buffer"] != 0:
            raise ValueError("GLB positions must be embedded FLOAT VEC3")
        stride = view.get("byteStride", 12)
        offset = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        count = acc["count"]
        if offset < 0 or stride < 12 or (count and offset + (count - 1) * stride + 12 > bin_length):
            raise ValueError("GLB positions out of bounds")
        for i in range((-index) % 20, count, 20):
            x, y, z = struct.unpack_from("<3f", data, start + offset + i * stride)
            yield SimpleNamespace(xyz=(x, -z, y), color=(128, 128, 128))
        index += count


def create_app(mesh: Path, cameras: Path, data: Path, area: str = "floor10-dev") -> FastAPI:
    """Siapkan data tiruan dan router server dengan database SQLite lokal."""
    if os.environ.get("CF_ACCESS_TEAM_DOMAIN") or os.environ.get("CF_ACCESS_AUD"):
        raise ValueError("development server requires Cloudflare Access settings to be unset")
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", area):
        raise ValueError("invalid area slug")

    images = {
        i: SimpleNamespace(name=name, projection_center=lambda c=cam["eye_metric"]: c)
        for i, (name, cam) in enumerate(
            json.loads(cameras.read_text(encoding="utf-8"))["T640"].items()
        )
    }
    points = dict(enumerate(_mesh_points(mesh.read_bytes())))
    align = {
        "meter_from_model": {"scale": 1.0, "rotation_xyzw": [0, 0, 0, 1], "translation": [0, 0, 0]}
    }
    data = data.resolve()
    data.mkdir(parents=True, exist_ok=True)
    db_path = data / "editor.sqlite"
    db_path.touch(exist_ok=False)
    version_path = data / "maps" / area / "v1"
    dst = navmesh.mesh_path(version_path)
    dst.parent.mkdir(parents=True, exist_ok=True)
    with dst.open("xb") as output, mesh.open("rb") as source:
        shutil.copyfileobj(source, output)

    engine = create_engine(URL.create("sqlite", database=str(db_path)))
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        org = Organization(slug="editor-dev", name="Editor Dev")
        session.add(org)
        session.flush()
        building = Building(org_id=org.id, slug="editor-dev", name="Editor Dev")
        session.add(building)
        session.flush()
        session.add(Area(id=area, name=area, building_id=building.id))
        session.add(MapVersion(area_id=area, version=1, path=str(version_path), status="published"))
        session.commit()

    def local_session():
        with Session(engine) as session:
            yield session

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        old_auth = os.environ.get("EUTOPOS_DEV_NO_AUTH")
        os.environ["EUTOPOS_DEV_NO_AUTH"] = "1"
        try:
            yield
        finally:
            if old_auth is None:
                os.environ.pop("EUTOPOS_DEV_NO_AUTH", None)
            else:
                os.environ["EUTOPOS_DEV_NO_AUTH"] = old_auth
            engine.dispose()

    app = FastAPI(title="eutopos editor dev", lifespan=lifespan)
    # Salin rute API tanpa lifespan production atau mount static bawaan.
    router = APIRouter()
    router.routes.extend(
        route
        for route in server_app.routes
        if isinstance(route, APIRoute) or not isinstance(route, (Mount, Route))
    )
    app.include_router(router)
    app.dependency_overrides[get_session] = local_session
    app.state.localizer = SimpleNamespace(
        model=SimpleNamespace(images=images, points3D=points),
        align=align,
        db_names=[im.name for im in images.values()],
        dev="cpu",
    )
    app.state.area_id, app.state.map_version = area, 1
    app.state.lock = threading.Lock()
    app.state.reloading, app.state.reload_error = False, None
    area_api.clear_cache()
    mount_web(app, WEB_DIR)
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mesh", type=Path, required=True)
    parser.add_argument("--cameras", type=Path, required=True)
    parser.add_argument("--area", default="floor10-dev")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data", type=Path)
    args = parser.parse_args()

    def serve(data: Path):
        app = create_app(args.mesh, args.cameras, data, args.area)
        print(f"Data lokal: {data.resolve()}", flush=True)
        print(f"http://127.0.0.1:{args.port}/area/?id={args.area}", flush=True)
        uvicorn.run(app, host="127.0.0.1", port=args.port)

    if args.data is not None:
        serve(args.data)
    else:
        with TemporaryDirectory(prefix="eutopos-editor-dev-") as tmp:
            serve(Path(tmp))


if __name__ == "__main__":
    main()
