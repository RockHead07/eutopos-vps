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
