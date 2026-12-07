from tests.test_mapset_api import JSON, add_member, create_group
from tests.test_mapset_api import client as client

STAIRS = {
    "name": "Test Stair",
    "kind": "stairs",
    "a": {"area_id": "origin", "x": 5.0, "y": 1.0, "z": 0.0},
    "b": {"area_id": "member", "x": 2.0, "y": 3.0, "z": 1.0},
    "bidirectional": True,
    "cost_factor": 1.0,
}


def setup_link(client):
    group = create_group(client)
    member = add_member(client, group["id"])
    return f"/api/map-sets/{group['id']}/links", member


def test_link_round_trip(client):
    url, _ = setup_link(client)
    response = client.post(url, json=STAIRS)
    assert response.status_code == 201
    link = response.json()
    assert link == {**STAIRS, "id": link["id"]}
    assert client.get(url).json() == [link]
    path = f"/api/map-set-links/{link['id']}"
    changed = client.patch(path, json={"kind": "elevator", "b": {"z": 2.0}})
    assert changed.status_code == 200
    assert changed.json()["kind"] == "elevator"
    assert changed.json()["b"] == {**STAIRS["b"], "z": 2.0}
    assert client.delete(path, headers=JSON).status_code == 204
    assert client.get(url).json() == []


def test_link_endpoints_must_be_members(client):
    url, _ = setup_link(client)
    payload = {**STAIRS, "b": {**STAIRS["b"], "area_id": "third"}}
    assert client.post(url, json=payload).status_code == 409


def test_link_endpoints_must_differ(client):
    url, _ = setup_link(client)
    assert client.post(url, json={**STAIRS, "b": STAIRS["a"]}).status_code == 422


def test_link_rejects_nonpositive_cost(client):
    url, _ = setup_link(client)
    assert client.post(url, json={**STAIRS, "cost_factor": 0}).status_code == 422


def test_removing_entry_removes_its_links(client):
    url, member = setup_link(client)
    assert client.post(url, json=STAIRS).status_code == 201
    assert client.delete(f"/api/map-set-entries/{member['id']}", headers=JSON).status_code == 204
    assert client.get(url).json() == []
