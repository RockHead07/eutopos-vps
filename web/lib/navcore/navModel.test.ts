import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyAlignment, gToXr } from "./frame.ts";
import { loadNavModel, memberPoseToXr, modelFromNavgraph, modelFromNavV2 } from "./navModel.ts";
import { planRoute } from "./route.ts";

function fixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../../../tests/fixtures/${name}.json`, import.meta.url), "utf8"));
}
const v1 = () => fixture("navgraph_response");
const v2 = () => fixture("nav_v2_response");

test("v1 graph becomes one floor with identity pose", () => {
  const { floors, members } = modelFromNavgraph(v1());
  assert.equal(floors.length, 1);
  assert.equal(floors[0].floorId, "v1");
  assert.deepEqual(floors[0].targets.map(t => t.label), ["Lab"]);
  assert.equal(floors[0].floorZ, null);
  assert.equal(members.length, 1);
  assert.equal(members[0].mapVersion, 4);
  assert.equal(members[0].occluderUrl, "/occluder.bin");
  assert.deepEqual(members[0].pose, { tx: 0, ty: 0, tz: 0, yawDeg: 0 });
});

test("v1 broken grid keeps targets", () => {
  const raw = v1();
  raw.walkable.bits = "broken";
  const [floor] = modelFromNavgraph(raw).floors;
  assert.equal(floor.grid, null);
  assert.equal(floor.targets[0].name, "Lab");
});

test("v2 fixture routes across the seam", () => {
  const { floors, members } = modelFromNavV2(v2());
  assert.equal(floors.length, 1);
  assert.equal(members.length, 2);
  const { grid, targets } = floors[0];
  assert.ok(grid);
  const [a, b] = ["Ruang Induk", "Ruang Anggota"].map(name => targets.find(t => t.name === name)!);
  const route = planRoute(grid, [a.x, a.y], [b.x, b.y]);
  assert.ok(route && route.lengthM >= 4.9 && route.lengthM <= 5.4);
});

test("v2 keeps other floors when one grid is missing", () => {
  const raw = v2();
  raw.floors.push({ ...raw.floors[0], floor_id: "upper", walkable: null, issues: [{ kind: "grid_too_large" }] });
  raw.issues = [{ kind: "no_walkable" }];
  const { floors, issues } = modelFromNavV2(raw);
  assert.ok(floors[0].grid);
  assert.equal(floors[1].grid, null);
  assert.deepEqual(floors[1].targets, []);
  assert.deepEqual(issues, [...raw.issues, { kind: "grid_too_large", floor_id: "upper" }]);
});

test("v2 without floors is valid", () => {
  assert.deepEqual(modelFromNavV2({ ...v2(), floors: [] }).floors, []);
});

test("v2 rejects another contract version", () => {
  assert.throws(() => modelFromNavV2({ ...v2(), contract_version: 3 }));
  assert.throws(() => modelFromNavV2({ ...v2(), members: null }));
  assert.throws(() => modelFromNavV2({ ...v2(), floors: {} }));
});

test("targets with equal id and name stay distinct", () => {
  const raw = v2();
  const targets = raw.floors[0].walkable.targets;
  targets[1].name = "Tangga";
  targets.push({ ...targets[1], area_id: "origin" });
  const list = modelFromNavV2(raw).floors[0].targets;
  assert.deepEqual(list.map(t => t.label), ["Ruang Induk", "Tangga (Member)", "Tangga (Origin)"]);
  assert.deepEqual(list.slice(1).map(t => t.key), ["origin/member/R2", "origin/origin/R2"]);
});

test("loader falls back to v1 only on 404", async () => {
  const calls: string[] = [];
  const get = (status: number) => async (url: string) => {
    calls.push(url);
    return url === "/navgraph" ? Response.json(v1()) : Response.json(v2(), { status });
  };
  assert.equal((await loadNavModel(get(404))).version, 1);
  assert.deepEqual(calls.splice(0), ["/v2/nav", "/navgraph"]);
  await assert.rejects(loadNavModel(get(503)), /http_503/);
  assert.deepEqual(calls.splice(0), ["/v2/nav"]);
  assert.equal((await loadNavModel(get(200), true)).version, 1);
  assert.deepEqual(calls.splice(0), ["/navgraph"]);
  assert.equal((await loadNavModel(get(200))).version, 2);
  assert.deepEqual(calls, ["/v2/nav"]);
  await assert.rejects(loadNavModel(async () => { throw new Error("offline"); }), /offline/);
});

test("member pose maps G to M in XR axes", () => {
  const raw = v2();
  Object.assign(raw.members[1], { area_id: "a b", occluder: true });
  raw.members[1].pose.tz = 0.07;
  const [a, b] = modelFromNavV2(raw).members;
  assert.equal(a.occluderUrl, null);
  assert.equal(b.occluderUrl, "/v2/occluder.bin?area_id=a%20b");
  const xr = applyAlignment(memberPoseToXr(b.pose), gToXr([3.55, 0.45, 1.2]));
  [3.55, 1.27, -3.55].forEach((v, i) => assert.ok(Math.abs(xr[i] - v) < 1e-9));
});

test("floors without served maps are hidden", () => {
  const raw = v2();
  raw.floors.push({ ...raw.floors[0], floor_id: "empty", area_ids: [] });
  raw.floors[0].walkable.bits = "broken";
  const { floors } = modelFromNavV2(raw);
  assert.deepEqual(floors.map(f => f.floorId), ["origin"]);
  assert.equal(floors[0].grid, null);
});

test("connectors to hidden floors are dropped", () => {
  const raw = v2();
  raw.floors = ["A", "B", "C"].map(floor_id => ({ floor_id, area_ids: floor_id === "C" ? [] : [floor_id] }));
  const points = ["A", "B", "C"].map((floor_id, z) => ({ floor_id, x: 0, y: 1, z }));
  const lift = { id: "L", name: "Lift", kind: "elevator", points };
  raw.connectors = [lift, { ...lift, id: "M", points: points.slice(1) },
    { ...lift, id: "T", kind: "stairs", points: [points[0], points[2]] }];
  raw.stair_guidance = "arrows";
  const model = modelFromNavV2(raw);
  assert.deepEqual(model.connectors, [{ ...lift, points: [
    { floorId: "A", x: 0, y: 1, z: 0 }, { floorId: "B", x: 0, y: 1, z: 1 },
  ] }]);
  assert.equal(model.stairGuidance, "arrows");
  delete raw.connectors;
  delete raw.stair_guidance;
  for (const old of [modelFromNavV2(raw), modelFromNavgraph(v1())]) {
    assert.deepEqual(old.connectors, []);
    assert.equal(old.stairGuidance, "text");
  }
});
