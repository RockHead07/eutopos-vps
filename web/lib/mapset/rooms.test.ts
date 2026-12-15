import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, type MapSetAssets } from "../api.ts";
import { hasChange, publishBlock, publishFailure, roomChange, roomToG, roomToM, settleRooms } from "./rooms.ts";

const room = { id: 7, name: "A", x: 6, y: 1.5 };
const other = { ...room, id: 8, name: "B" };

test("roomToM and roomToG use the displayed pose and round G to millimetres", () => {
  const pose = { tx: 12, ty: 0, tz: 0.05, yaw_deg: 90 };
  const [x, y] = roomToM(room, pose);
  assert.ok(Math.hypot(x - 10.5, y - 6) < 1e-9);
  assert.deepEqual(roomToG([10.5, 6], pose), [6, 1.5]);
  assert.deepEqual(roomToG([10.50041, 6.00064], pose), [6.001, 1.5]);
  let seed = 28;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 100; i++) {
    const draft = { tx: rand() * 10, ty: rand() * 20, tz: rand(), yaw_deg: rand() * 360 };
    const p = { x: rand() * 20, y: rand() * -20 };
    const [gx, gy] = roomToG(roomToM(p, draft), draft);
    assert.ok(Math.hypot(p.x - gx, p.y - gy) <= 0.001);
  }
});

test("roomChange counts one edit per ID and handles missing publication", () => {
  const published: MapSetAssets["walkable"] = {
    origin: [0, 0], width: 1, height: 1, cell_m: 1, bits: "AQ==",
    targets: [room, other].map(r => ({ ...r, id: `R${r.id}` })),
  };
  const same = roomChange([other, room], published);
  assert.deepEqual(same, { added: 0, changed: 0, removed: 0 });
  assert.equal(hasChange(same), false);
  const edited = roomChange([{ ...room, name: "C", y: 0 }, { ...other, id: 9 }], published);
  assert.deepEqual(edited, { added: 1, changed: 1, removed: 1 });
  assert.ok(hasChange(edited));
  assert.deepEqual(roomChange([room, other], null), { added: 2, changed: 0, removed: 0 });
});

test("publishBlock allows only a fresh mesh bake", () => {
  assert.equal(publishBlock({ source: "mesh", bake_state: "fresh" }), null);
  for (const bake_state of ["stale", "missing", null] as const) {
    assert.equal(publishBlock({ source: "mesh", bake_state }), "editor3d.mapset.roomsNeedBake");
  }
  assert.equal(publishBlock({ source: "scan", bake_state: null }), "editor3d.mapset.roomsScan");
});

test("publishFailure explains stale bake and missing room conflicts only", () => {
  assert.equal(publishFailure(new ApiError("bake is stale: bake again", 409)), "editor3d.mapset.roomsNeedBake");
  assert.equal(publishFailure(new ApiError("add a room first", 409)), "editor3d.failure.publishNoRoom");
  assert.equal(publishFailure(new ApiError("add a room first", 500)), "editor3d.failure.publish");
  assert.equal(publishFailure(new Error()), "editor3d.failure.publish");
});

test("settleRooms ignores a late response after a local edit", () => {
  const local = [room], incoming = [other];
  assert.equal(settleRooms(local, incoming, 2, 2), incoming);
  assert.equal(settleRooms(local, incoming, 2, 3), local);
});
