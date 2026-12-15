import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gateFix, gateNote, hintAreaId, nextOtherFloor, suggestedFloorId, type FixOrigin } from "./floorGate.ts";
import { modelFromNavgraph, modelFromNavV2 } from "./navModel.ts";

const raw = JSON.parse(readFileSync(new URL("../../../tests/fixtures/nav_v2_response.json", import.meta.url), "utf8"));
raw.members.push({ ...raw.members[0], area_id: "upper", floor_id: "upper", label: "Upper", floor_z: 4 },
  { ...raw.members[0], area_id: "empty", floor_id: null, label: "Empty", floor_z: null });
raw.floors.push({ ...raw.floors[0], floor_id: "upper", label: "Upper", area_ids: ["upper"], floor_z: 4 });
const model = modelFromNavV2(raw);
const v1 = modelFromNavgraph({});
const origin = (areaId: string): FixOrigin => ({ areaId, mapVersion: 1, mapSetRevision: model.mapSetRevision });
const check = (areaId: string) => gateFix(model, "origin", origin(areaId));

test("accepts a fix from any member on the active floor", () => {
  for (const id of ["origin", "member"]) {
    assert.equal(check(id).ok, true);
    assert.equal(check(id).member?.areaId, id);
  }
});

test("rejects a fix from another floor", () => {
  const gate = check("upper");
  assert.ok(!gate.ok);
  assert.equal(gate.reason, "lantai_lain");
  assert.equal(gate.member?.areaId, "upper");
  assert.equal(gate.member?.floorZ, 4);
  assert.equal(gateNote(gate, model), "Jawaban datang dari Upper, bukan lantai yang dipilih. Pin tetap.");
});

test("rejects a fix after the map set changed", () => {
  const gate = gateFix(model, "origin", { ...origin("unknown"), mapSetRevision: "old" });
  assert.ok(!gate.ok);
  assert.equal(gate.reason, "peta_berubah");
  assert.equal(gateNote(gate, model), "Peta di server berubah. Akhiri AR lalu muat ulang halaman.");
});

test("rejects unknown members and stale versions", () => {
  for (const fix of [origin("unknown"), { ...origin("origin"), mapVersion: 2 }]) {
    const gate = gateFix(model, "origin", fix);
    assert.ok(!gate.ok);
    assert.equal(gate.reason, "peta_tidak_dikenal");
  }
});

test("rejects a member without walkable area", () => {
  const gate = check("empty");
  assert.ok(!gate.ok);
  assert.equal(gate.reason, "tanpa_area_jalan");
  assert.equal(gateNote(gate, model), "Peta Empty belum punya area jalan.");
});

test("v1 always passes", () => {
  assert.deepEqual(gateFix(v1, "v1", origin("unrelated")), { ok: true, member: v1.members[0] });
});

test("suggests another floor after two fixes in a row", () => {
  const first = nextOtherFloor(null, check("upper"));
  assert.equal(suggestedFloorId(first), null);
  assert.equal(suggestedFloorId(nextOtherFloor(first, check("upper"))), "upper");
  assert.equal(nextOtherFloor(first, check("empty")), first);
  const reset = nextOtherFloor(first, check("member"));
  assert.equal(reset, null);
  assert.equal(suggestedFloorId(nextOtherFloor(reset, check("upper"))), null);
  const different = gateFix(model, "upper", origin("origin"));
  const alternate = nextOtherFloor(first, different);
  assert.equal(suggestedFloorId(alternate), null);
  assert.equal(suggestedFloorId(nextOtherFloor(alternate, check("upper"))), null);
});

test("hint prefers the last member on the active floor", () => {
  assert.equal(hintAreaId(model, "origin", "member"), "member");
  assert.equal(hintAreaId(model, "origin", "upper"), "origin");
  assert.equal(hintAreaId(model, "upper", null), "upper");
  assert.equal(hintAreaId(v1, "v1", "member"), null);
});

test("changed revision still requests reload when quality fails", async () => {
  const { gateAfterQuality } = await import("./floorGate.ts");
  const changed = { ...origin("origin"), mapSetRevision: "new" };
  const gate = gateAfterQuality(model, "origin", changed, false);
  assert.ok(gate && !gate.ok);
  assert.equal(gate.reason, "peta_berubah");
  assert.match(gateNote(gate, model), /muat ulang/);
  assert.equal(gateAfterQuality(model, "origin", origin("upper"), false), null);
  assert.equal(gateAfterQuality(model, "origin", { ...changed, mapSetRevision: null }, false), null);
  assert.deepEqual(gateAfterQuality(model, "origin", origin("upper"), true), check("upper"));
});
