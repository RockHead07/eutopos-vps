"""Uji penjaga penulisan CLI untuk area anggota MapSet."""

import json

import pytest
from sqlmodel import Session, select

from server import manage
from server.db import Area, MapSet, MapSetEntry, MapVersion, active_version
from server.map_layout import required_files
from server.pipeline import run_dir
from tests.test_alignment import GOOD_ALIGN, GOOD_GRAPH
from tests.test_alignment import (
    quick_align_cli as quick_align_cli,
)
from tests.test_mapset_api import ADMIN, add_member, add_version, create_group
from tests.test_mapset_api import (
    client as client,
)


@pytest.fixture
def cli_member(client, tmp_path, monkeypatch):
    group = create_group(client)
    entry = add_member(client, group["id"])
    monkeypatch.setattr(manage, "engine_from_env", lambda: client.engine)
    monkeypatch.setenv("EUTOPOS_MAPS_ROOT", str(tmp_path / "maps"))
    return client.engine, entry["published_version"]["id"]


def run_cli(monkeypatch, *args):
    monkeypatch.setattr("sys.argv", ["manage", *args])
    manage.main()


def assert_guard_message(message):
    assert "test-set" in message
    assert "pose" in message and "basi" in message
    assert "editor MapSet" in message
    assert "--force" in message


def test_cli_publish_refuses_member_without_force(cli_member, monkeypatch):
    engine, old_id = cli_member
    with Session(engine) as s:
        vid = add_version(s, "member", 2, "candidate").id
        s.commit()
    with pytest.raises(SystemExit) as error:
        run_cli(monkeypatch, "publish", str(vid))
    assert error.value.code not in (None, 0)
    assert_guard_message(str(error.value))
    with Session(engine) as s:
        assert active_version(s, "member").id == old_id
        assert s.get(MapVersion, vid).status == "candidate"


def test_cli_publish_member_with_force(cli_member, monkeypatch, capsys):
    engine, old_id = cli_member
    with Session(engine) as s:
        vid = add_version(s, "member", 2, "candidate").id
        s.commit()
    run_cli(monkeypatch, "publish", str(vid), "--force")
    assert_guard_message(capsys.readouterr().out)
    with Session(engine) as s:
        assert active_version(s, "member").id == vid
        assert s.get(MapVersion, old_id).status == "retired"


def test_cli_align_refuses_member_without_force(cli_member, monkeypatch, tmp_path, capsys):
    engine, vid = cli_member
    map_dir = tmp_path / "maps" / "member" / "job-1"
    run = run_dir(map_dir)
    run.mkdir(parents=True)
    with Session(engine) as s:
        s.get(MapVersion, vid).path = str(map_dir)
        s.commit()
    destination = run / "align.json"
    original = json.dumps(GOOD_ALIGN)
    destination.write_text(original, encoding="utf-8")
    source = tmp_path / "updated.json"
    params = {**GOOD_ALIGN, "meter_from_model": {**GOOD_ALIGN["meter_from_model"], "scale": 2}}
    source.write_text(json.dumps(params), encoding="utf-8")
    args = ("align", "--version", str(vid))
    with pytest.raises(SystemExit) as error:
        run_cli(monkeypatch, *args, "--align", str(source))
    assert_guard_message(str(error.value))
    assert destination.read_text(encoding="utf-8") == original

    graph = tmp_path / "graph.json"
    graph.write_text(json.dumps(GOOD_GRAPH), encoding="utf-8")
    run_cli(monkeypatch, *args, "--navgraph", str(graph))
    output = capsys.readouterr().out
    assert "--force" not in output
    installed_graph = map_dir.parent / "navgraph.json"
    assert json.loads(installed_graph.read_text(encoding="utf-8")) == GOOD_GRAPH
    assert destination.read_text(encoding="utf-8") == original


def test_cli_register_publish_checks_membership_before_registering(
    cli_member, monkeypatch, tmp_path, capsys
):
    engine, old_id = cli_member
    map_dir = tmp_path / "new-map"
    for path in required_files(map_dir, 1024, 1024, 512):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    args = ("register", "member", "Member", str(map_dir), "--publish")
    with pytest.raises(SystemExit) as error:
        run_cli(monkeypatch, *args)
    assert_guard_message(str(error.value))
    with Session(engine) as s:
        versions = s.exec(select(MapVersion).where(MapVersion.area_id == "member")).all()
        assert [(v.id, v.status) for v in versions] == [(old_id, "published")]

    run_cli(monkeypatch, *args, "--force")
    stdout = capsys.readouterr().out
    assert_guard_message(stdout)
    assert stdout.count("--force") == 1
    with Session(engine) as s:
        assert active_version(s, "member").version == 2
        assert s.get(MapVersion, old_id).status == "retired"


def test_cli_quick_align_checks_membership_only_on_install(
    quick_align_cli, monkeypatch, tmp_path, capsys
):
    engine, vid, destination, argv = quick_align_cli
    with Session(engine) as s:
        area = s.get(Area, s.get(MapVersion, vid).area_id)
        group = MapSet(
            building_id=area.building_id,
            slug="test-set",
            name="Test Set",
            origin_area_id=area.id,
            created_by=ADMIN,
        )
        s.add(group)
        s.flush()
        s.add(MapSetEntry(map_set_id=group.id, area_id=area.id, label="Origin"))
        s.commit()

    with pytest.raises(SystemExit) as error:
        run_cli(monkeypatch, *argv[1:], "--install")
    assert_guard_message(str(error.value))
    assert not destination.exists()

    export = tmp_path / "export.json"
    run_cli(monkeypatch, *argv[1:], "--out", str(export))
    assert json.loads(export.read_text(encoding="utf-8"))["method"] == "known_distance"
    assert "--force" not in capsys.readouterr().out
    assert not destination.exists()

    run_cli(monkeypatch, *argv[1:], "--install", "--force")
    assert_guard_message(capsys.readouterr().out)
    assert json.loads(destination.read_text(encoding="utf-8"))["method"] == "known_distance"
