// Tes helper murni pemeriksaan WebXR AR dan deteksi jalur pengunjung.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkWebXrArSupport, isVisitorPath } from "./support.ts";

test("checkWebXrArSupport returns unsupported when xr is missing", async () => {
  assert.equal(await checkWebXrArSupport(null), "unsupported");
  assert.equal(await checkWebXrArSupport(undefined), "unsupported");
});

test("checkWebXrArSupport returns supported only when immersive-ar resolves true", async () => {
  let requestedMode = "";
  const result = await checkWebXrArSupport({
    async isSessionSupported(mode) {
      requestedMode = mode;
      return true;
    },
  });
  assert.equal(requestedMode, "immersive-ar");
  assert.equal(result, "supported");
});

test("checkWebXrArSupport returns unsupported when immersive-ar resolves false", async () => {
  const result = await checkWebXrArSupport({
    async isSessionSupported() {
      return false;
    },
  });
  assert.equal(result, "unsupported");
});

test("checkWebXrArSupport returns unsupported on synchronous throw or rejected promise", async () => {
  const syncThrow = await checkWebXrArSupport({
    isSessionSupported() {
      throw new Error("sync failure");
    },
  });
  assert.equal(syncThrow, "unsupported");

  const asyncReject = await checkWebXrArSupport({
    async isSessionSupported() {
      throw new Error("async failure");
    },
  });
  assert.equal(asyncReject, "unsupported");
});

test("isVisitorPath matches only /nav and its subpaths", () => {
  assert.equal(isVisitorPath("/nav"), true);
  assert.equal(isVisitorPath("/nav/"), true);
  assert.equal(isVisitorPath("/nav/test"), true);

  assert.equal(isVisitorPath("/navgraph"), false);
  assert.equal(isVisitorPath("/"), false);
  assert.equal(isVisitorPath("/maps/"), false);
  assert.equal(isVisitorPath(""), false);
  assert.equal(isVisitorPath(null), false);
  assert.equal(isVisitorPath(undefined), false);
});
