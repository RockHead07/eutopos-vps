import pytest
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, SQLModel, create_engine

from server.db import Area, MapSet, MapSetEntry, MapSetPose, MapSetRegistration, MapVersion
from tests.conftest import make_building


@pytest.fixture
def rows(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'mapset.db'}")
    SQLModel.metadata.create_all(engine)
    with Session(engine) as s:
        building = make_building(s)
        area = Area(id="origin", name="Origin", building_id=building.id)
        s.add(area)
        s.flush()
        version = MapVersion(area_id=area.id, version=1, path="synthetic")
        group = MapSet(
            building_id=building.id,
            slug="set",
            name="Set",
            origin_area_id=area.id,
            created_by="test",
        )
        s.add_all([version, group])
        s.flush()
        entry = MapSetEntry(map_set_id=group.id, area_id=area.id, label="Origin")
        s.add(entry)
        s.commit()
        yield s, group, entry, version
    engine.dispose()


def test_second_applied_pose_for_entry_is_rejected(rows):
    s, _, entry, version = rows
    fields = dict(
        entry_id=entry.id,
        tx=0,
        ty=0,
        tz=0,
        yaw_deg=0,
        map_version_id=version.id,
        align_hash="digest",
        source="manual",
        status="applied",
        created_by="test",
    )
    s.add(MapSetPose(**fields))
    s.commit()
    s.add(MapSetPose(**fields))
    with pytest.raises(IntegrityError):
        s.commit()


def test_area_cannot_join_two_map_sets(rows):
    s, group, entry, _ = rows
    other = MapSet(
        building_id=group.building_id,
        slug="other",
        name="Other",
        origin_area_id=entry.area_id,
        created_by="test",
    )
    s.add(other)
    s.flush()
    s.add(MapSetEntry(map_set_id=other.id, area_id=entry.area_id, label="Duplicate"))
    with pytest.raises(IntegrityError):
        s.commit()


def test_second_active_registration_is_rejected(rows):
    s, _, entry, version = rows
    fields = dict(entry_id=entry.id, map_version_id=version.id, created_by="test")
    s.add_all(
        [
            MapSetRegistration(**fields, status="done"),
            MapSetRegistration(**fields, status="queued"),
        ]
    )
    s.commit()
    s.add(MapSetRegistration(**fields, status="queued"))
    with pytest.raises(IntegrityError):
        s.commit()


def test_content_migration_preserves_members(tmp_path, monkeypatch):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import text

    url = f"sqlite:///{tmp_path / 'upgrade.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    cfg = Config("server/alembic.ini")
    command.upgrade(cfg, "0012")
    engine = create_engine(url)
    with Session(engine) as s:
        building = make_building(s)
        for area in ("a", "b"):
            s.add(Area(id=area, name=area, building_id=building.id))
        s.flush()
        s.execute(
            text("INSERT INTO map_set VALUES (1,:b,'set','Set','a','test',CURRENT_TIMESTAMP)"),
            {"b": building.id},
        )
        s.execute(
            text(
                "INSERT INTO map_set_entry VALUES (1,1,'a','A',2,CURRENT_TIMESTAMP),"
                "(2,1,'b','B',3,CURRENT_TIMESTAMP)"
            )
        )
        s.commit()
    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        assert conn.execute(text("SELECT slug,content_revision FROM map_set")).all() == [("set", 0)]
        assert conn.execute(
            text("SELECT area_id,revision,floor_id FROM map_set_entry ORDER BY id")
        ).all() == [("a", 2, None), ("b", 3, None)]
    engine.dispose()


def test_one_active_publication(rows):
    from server.db import MapSetPublication

    s, group, *_ = rows
    fields = dict(map_set_id=group.id, content_revision=1, payload={}, published_by="test")
    s.add_all([MapSetPublication(**fields, active=a) for a in (True, False, False)])
    s.commit()
    s.add(MapSetPublication(**fields, active=True))
    with pytest.raises(IntegrityError):
        s.commit()


def test_featured_migration_round_trip(tmp_path, monkeypatch):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import inspect, text

    url = f"sqlite:///{tmp_path / 'featured.db'}"
    monkeypatch.setenv("DATABASE_URL", url)
    cfg = Config("server/alembic.ini")
    command.upgrade(cfg, "0015")
    engine = create_engine(url)
    with Session(engine) as s:
        building = make_building(s)
        s.add(Area(id="a", name="a", building_id=building.id))
        s.flush()
        s.execute(
            text(
                "INSERT INTO map_set (id, building_id, slug, name, origin_area_id, "
                "created_by, created_at) "
                "VALUES (1, :b, 'set', 'Set', 'a', 'test', CURRENT_TIMESTAMP)"
            ),
            {"b": building.id},
        )
        s.execute(
            text(
                "INSERT INTO map_set_floor (id, map_set_id, name, order_index, floor_z) "
                "VALUES ('f1', 1, 'Lantai 1', 0, 0.0)"
            )
        )
        s.execute(
            text(
                "INSERT INTO map_set_poi (id, map_set_id, floor_id, name, category, aliases, x, y) "
                "VALUES ('p1', 1, 'f1', 'Lab', 'lab', '[\"L\"]', 1.0, 2.0)"
            )
        )
        s.commit()

    command.upgrade(cfg, "0016")
    with engine.begin() as conn:
        cols = {c["name"] for c in inspect(conn).get_columns("map_set_poi")}
        assert "featured" in cols
        assert conn.execute(text("SELECT id, featured FROM map_set_poi")).all() == [("p1", 0)]
        conn.execute(
            text(
                "INSERT INTO map_set_poi (id, map_set_id, floor_id, name, category, aliases, x, y) "
                "VALUES ('p2', 1, 'f1', 'Kantor', 'office', '[]', 3.0, 4.0)"
            )
        )
        assert conn.execute(text("SELECT id, featured FROM map_set_poi ORDER BY id")).all() == [
            ("p1", 0),
            ("p2", 0),
        ]

    command.downgrade(cfg, "0015")
    with engine.connect() as conn:
        cols = {c["name"] for c in inspect(conn).get_columns("map_set_poi")}
        assert "featured" not in cols
        assert conn.execute(
            text("SELECT id, name, category FROM map_set_poi ORDER BY id")
        ).all() == [("p1", "Lab", "lab"), ("p2", "Kantor", "office")]

    command.upgrade(cfg, "0016")
    with engine.connect() as conn:
        cols = {c["name"] for c in inspect(conn).get_columns("map_set_poi")}
        assert "featured" in cols
        assert conn.execute(text("SELECT id, featured FROM map_set_poi ORDER BY id")).all() == [
            ("p1", 0),
            ("p2", 0),
        ]
    engine.dispose()
