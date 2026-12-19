import assert from "node:assert/strict";
import test from "node:test";
import type { NavModel, NavTarget } from "./navModel.ts";
import {
  acceptSupportResult,
  initialOrigin,
  resolvePanelPop,
  sessionAllowed,
  stripHistoryPanel,
} from "./overviewFlow.ts";

const makeTarget = (floorId: string, name: string): NavTarget => ({
  key: `${floorId}/a/${name}`,
  id: `${floorId}-${name}`,
  name,
  label: name,
  floorId,
  x: 1,
  y: 1,
});

const lowerTarget = makeTarget("lower", "Lobi");
const upperTarget = makeTarget("upper", "Lab");

const oneFloor: NavModel = {
  version: 2,
  mapSetRevision: "rev1",
  floors: [{ floorId: "lower", label: "Lantai 1", floorZ: 0, areaIds: ["a"], grid: null, targets: [lowerTarget] }],
  members: [],
  issues: [],
  connectors: [],
  stairGuidance: "text",
};

const twoFloors: NavModel = {
  version: 2,
  mapSetRevision: "rev2",
  floors: [
    { floorId: "lower", label: "Lantai 1", floorZ: 0, areaIds: ["a"], grid: null, targets: [lowerTarget] },
    { floorId: "upper", label: "Lantai 2", floorZ: 4, areaIds: ["b"], grid: null, targets: [upperTarget] },
  ],
  members: [],
  issues: [],
  connectors: [],
  stairGuidance: "text",
};

const emptyModel: NavModel = {
  version: 2,
  mapSetRevision: "rev0",
  floors: [],
  members: [],
  issues: [],
  connectors: [],
  stairGuidance: "text",
};

test("directory does not require XR", () => {
  // Tanpa target terpilih, sesi AR tidak pernah diizinkan meski dukungan unsupported atau checking.
  assert.equal(sessionAllowed("unsupported", false, null, null), false);
  assert.equal(sessionAllowed("checking", false, null, "lower"), false);
  assert.equal(sessionAllowed("checking", false, upperTarget, "lower"), false);
});

test("destination cannot pick origin", () => {
  assert.equal(initialOrigin(twoFloors), null);
  assert.equal(initialOrigin(oneFloor), oneFloor.floors[0].floorId);
  assert.equal(initialOrigin(emptyModel), null);
  assert.equal(sessionAllowed("supported", false, upperTarget, null), false);
  assert.equal(sessionAllowed("supported", false, upperTarget, "lower"), true);
});

test("unsupported can preview only in explicit preview mode", () => {
  assert.equal(sessionAllowed("unsupported", false, upperTarget, "lower"), false);
  assert.equal(sessionAllowed("unsupported", true, upperTarget, "lower"), true);
  assert.equal(sessionAllowed("checking", true, upperTarget, "lower"), true);
  assert.equal(sessionAllowed("unsupported", true, upperTarget, null), false);
});

test("session reset when selection closes", () => {
  assert.equal(sessionAllowed("supported", false, null, "lower"), false);
  assert.equal(sessionAllowed("supported", true, null, "lower"), false);
  assert.equal(sessionAllowed("unsupported", true, null, "lower"), false);
});

test("resolvePanelPop distinguishes active session entries from stale reload and forward entries", () => {
  // Normal 2-step: Lihat semua (101) -> Detail (102) -> Back ke Lihat semua (101) -> Back ke Home (null).
  assert.deepEqual(resolvePanelPop({ panel: "featured", seq: 101 }, { featuredSeq: 101, detailSeq: 102 }), {
    next: { featuredSeq: 101, detailSeq: null },
    closeDetail: true,
    closeFeatured: false,
    replaceStale: false,
  });
  assert.deepEqual(resolvePanelPop(null, { featuredSeq: 101, detailSeq: null }), {
    next: { featuredSeq: null, detailSeq: null },
    closeDetail: false,
    closeFeatured: true,
    replaceStale: false,
  });

  // Reload/Forward: detail aktif (202) lalu Back mendarat di marker detail lama (1) -> tutup detail & bersihkan state usang.
  assert.deepEqual(resolvePanelPop({ panel: "detail", seq: 1 }, { featuredSeq: null, detailSeq: 202 }), {
    next: { featuredSeq: null, detailSeq: null },
    closeDetail: true,
    closeFeatured: false,
    replaceStale: true,
  });

  // Forward ke detail lama (1) saat di Home -> tetap di Home & bersihkan state usang.
  assert.deepEqual(resolvePanelPop({ panel: "detail", seq: 1 }, { featuredSeq: null, detailSeq: null }), {
    next: { featuredSeq: null, detailSeq: null },
    closeDetail: false,
    closeFeatured: false,
    replaceStale: true,
  });

  // Back ke marker featured lama (1) setelah reload -> jangan munculkan Lihat semua usang.
  assert.deepEqual(resolvePanelPop({ panel: "featured", seq: 1 }, { featuredSeq: null, detailSeq: null }), {
    next: { featuredSeq: null, detailSeq: null },
    closeDetail: false,
    closeFeatured: false,
    replaceStale: true,
  });
  assert.deepEqual(resolvePanelPop({ panel: "featured", seq: 1 }, { featuredSeq: null, detailSeq: 205 }), {
    next: { featuredSeq: null, detailSeq: null },
    closeDetail: true,
    closeFeatured: false,
    replaceStale: true,
  });
});

test("stripHistoryPanel removes only __eutoposNav and preserves Next state", () => {
  const prev = {
    __NA: true,
    __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: ["nav"] },
    __eutoposNav: { panel: "detail", seq: 1 },
  };
  const stripped = stripHistoryPanel(prev);
  assert.deepEqual(stripped, {
    __NA: true,
    __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: ["nav"] },
  });
  assert.equal("__eutoposNav" in stripped, false);
  assert.deepEqual(stripHistoryPanel(null), {});
});

test("acceptSupportResult rejects stale checks after leaving or switching target", () => {
  assert.equal(acceptSupportResult(5, 5, true), true);
  // Meninggalkan detail (hasTarget=false) atau token sudah maju menolak hasil lama (baik true maupun false).
  assert.equal(acceptSupportResult(5, 5, false), false);
  assert.equal(acceptSupportResult(6, 5, true), false);
  // Retry baru (token 7) selesai lebih dulu diterima, retry lama (token 5) belakangan ditolak.
  assert.equal(acceptSupportResult(7, 7, true), true);
  assert.equal(acceptSupportResult(7, 5, true), false);
});
