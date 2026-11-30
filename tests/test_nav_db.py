"""Uji model editor navigasi 3D dan migrasi Alembic 0010."""

from alembic import command
from alembic.config import Config
from sqlalchemy import inspect
from sqlmodel import Session, SQLModel, create_engine

from server.db import Area, AreaNav, NavBake, NavObject
from tests.conftest import make_building


def test_nav_models_roundtrip():
    engine = create_engine("sqlite://")
    SQLModel.metadata.create_all(engine)

    grid_payload = {
        "frame": "building",
        "units": "m",
        "cell_m": 0.1,
        "origin": [-10.0, -5.0],
        "width": 5,
        "height": 3,
        "bits": "zQ4=",
    }
    settings_payload = {
        "agent_radius_m": 0.2,
        "agent_height_m": 1.8,
        "step_height_m": 0.1,
        "max_slope_deg": 15.0,
        "cell_height_m": 0.05,
    }

    with Session(engine) as session:
        bld = make_building(session)
        session.add(Area(id="floor10", name="Lantai 10", building_id=bld.id))
        session.commit()

        obj = NavObject(
            area_id="floor10",
            name="Tambal lantai 1",
            shape="plane",
            role="walkable",
            cx=1.5,
            cy=2.5,
            cz=-0.24,
            sx=2.0,
            sy=1.5,
            sz=0.0,
            yaw_deg=15.0,
            created_by="admin@example.test",
        )
        nav = AreaNav(area_id="floor10")
        bake = NavBake(
            area_id="floor10",
            grid=grid_payload,
            nav_revision=1,
            mesh_sha256="a" * 64,
            settings=settings_payload,
            recast_version="0.44.0",
            floor_z=-0.2435,
            baked_by="admin@example.test",
        )
        session.add(obj)
        session.add(nav)
        session.add(bake)
        session.commit()
        obj_id = obj.id

    with Session(engine) as session:
        loaded_obj = session.get(NavObject, obj_id)
        assert loaded_obj is not None
        assert loaded_obj.area_id == "floor10"
        assert loaded_obj.name == "Tambal lantai 1"
        assert loaded_obj.shape == "plane"
        assert loaded_obj.role == "walkable"
        assert loaded_obj.occluder is False
        assert (loaded_obj.cx, loaded_obj.cy, loaded_obj.cz) == (1.5, 2.5, -0.24)
        assert (loaded_obj.sx, loaded_obj.sy, loaded_obj.sz) == (2.0, 1.5, 0.0)
        assert loaded_obj.yaw_deg == 15.0
        assert loaded_obj.created_by == "admin@example.test"
        assert loaded_obj.updated_at is not None

        loaded_nav = session.get(AreaNav, "floor10")
        assert loaded_nav is not None
        assert loaded_nav.walkable_source == "scan"
        assert loaded_nav.nav_revision == 0
        assert loaded_nav.floor_z_override is None
        assert loaded_nav.agent_radius_m == 0.2
        assert loaded_nav.agent_height_m == 1.8
        assert loaded_nav.step_height_m == 0.10
        assert loaded_nav.max_slope_deg == 15.0
        assert loaded_nav.cell_height_m == 0.05

        loaded_bake = session.get(NavBake, "floor10")
        assert loaded_bake is not None
        assert loaded_bake.grid == grid_payload
        assert loaded_bake.nav_revision == 1
        assert loaded_bake.mesh_sha256 == "a" * 64
        assert loaded_bake.settings == settings_payload
        assert loaded_bake.recast_version == "0.44.0"
        assert loaded_bake.floor_z == -0.2435
        assert loaded_bake.baked_by == "admin@example.test"
        assert loaded_bake.baked_at is not None

    engine.dispose()


def test_migration_0010_up_down(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'nav_mig.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    cfg = Config("server/alembic.ini")
    tables = {"nav_object", "area_nav", "nav_bake"}

    command.upgrade(cfg, "head")
    engine = create_engine(url)
    try:
        insp = inspect(engine)
        assert tables.issubset(set(insp.get_table_names()))
        idx_names = {i["name"] for i in insp.get_indexes("nav_object")}
        assert "ix_nav_object_area_id" in idx_names
    finally:
        engine.dispose()

    command.downgrade(cfg, "0009")
    engine = create_engine(url)
    try:
        insp = inspect(engine)
        assert tables.isdisjoint(set(insp.get_table_names()))
    finally:
        engine.dispose()

    command.upgrade(cfg, "head")
    engine = create_engine(url)
    try:
        insp = inspect(engine)
        assert tables.issubset(set(insp.get_table_names()))
    finally:
        engine.dispose()
