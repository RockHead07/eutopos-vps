import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createProxy } from "./proxy.mjs";

const id = "dummy-client";
const secret = "dummy-secret-for-local-tests";
const received = [];
let directory, upstream, proxy, base;

async function listen(server) {
  server.listen(0, "localhost");
  await once(server, "listening");
  return `http://localhost:${server.address().port}`;
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "eutopos-webxr-"));
  upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.writeHead(200, {
      "content-type": "application/json",
      "cf-access-client-id": id,
      "cf-access-client-secret": secret,
      "set-cookie": `session=${secret}`,
    });
    res.end(JSON.stringify({ path: req.url }));
  });
  const upstreamUrl = await listen(upstream);
  const tokenFile = join(directory, "dummy.json");
  await writeFile(tokenFile, JSON.stringify({ base_url: upstreamUrl, client_id: id, client_secret: secret }));
  proxy = createProxy({ tokenFile });
  base = await listen(proxy);
});

after(async () => {
  for (const server of [proxy, upstream]) {
    if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  if (directory) {
    await unlink(join(directory, "dummy.json"));
    await rmdir(directory);
  }
});

test("forwardsAllowedApiRequestsAndKeepsTokensUpstream", async () => {
  const form = new FormData();
  form.append("image", new Blob(["dummy jpeg"], { type: "image/jpeg" }), "frame.jpg");
  form.append("fx", "480");
  for (const [method, path] of [["POST", "/localize"], ["GET", "/navgraph"], ["GET", "/occluder.bin"]]) {
    const response = await fetch(base + path, { method, body: method === "POST" ? form : undefined });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cf-access-client-id"), null);
    assert.equal(response.headers.get("cf-access-client-secret"), null);
    assert.equal(response.headers.get("set-cookie"), null);
    const body = await response.text();
    assert.ok(!body.includes(secret));
    assert.deepEqual(JSON.parse(body), { path });
    const forwarded = received.at(-1);
    assert.equal(forwarded.path, path);
    assert.equal(forwarded.method, method);
    assert.equal(forwarded.headers["cf-access-client-id"], id);
    assert.equal(forwarded.headers["cf-access-client-secret"], secret);
    if (method === "POST") {
      assert.match(forwarded.headers["content-type"], /^multipart\/form-data; boundary=/);
      assert.match(forwarded.body, /name="image"; filename="frame.jpg"/);
      assert.match(forwarded.body, /dummy jpeg/);
    }
  }
});

test("rejectsOtherMethodsPathsAndCrossOriginRequests", async () => {
  const before = received.length;
  for (const [method, path, headers] of [
    ["GET", "/localize"], ["POST", "/navgraph"], ["POST", "/occluder.bin"],
    ["GET", "/api/versions"], ["GET", "/navgraph?unexpected"], ["GET", "/proxy.mjs"],
    ["POST", "/localize", { origin: "http://untrusted.invalid" }],
  ]) {
    const response = await fetch(base + path, { method, headers });
    assert.equal(response.status, 404, `${method} ${path}`);
    await response.text();
  }
  assert.equal(received.length, before);
});

test("servesOnlyTheSpikeStaticAssets", async () => {
  for (const [path, type, match] of [
    ["/", "text/html", "Mulai AR"],
    ["/?mode=multi", "text/html", "Mulai AR"],
    ["/index.html", "text/html", "Unduh log"],
    ["/spike.js", "text/javascript", "captureFrame"],
    ["/lib.mjs", "text/javascript", "intrinsicsFromProjection"],
    ["/playcanvas.mjs", "text/javascript", "PlayCanvas"],
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers.get("content-type")?.startsWith(type));
    const body = await response.text();
    assert.ok(body.includes(match));
    assert.ok(!body.includes(secret));
  }
});

// Build dashboard (web/out) bisa diuji di HP lewat proxy yang sama sebelum PR: halaman statis dari staticDir,
// API tetap diteruskan dengan token di sisi PC.
test("servesTheDashboardExportFromStaticDirWithoutEscapingIt", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "eutopos-out-"));
  await mkdir(join(outDir, "nav"));
  await mkdir(join(outDir, "_next"));
  await writeFile(join(outDir, "nav", "index.html"), "<p>halaman nav</p>");
  await writeFile(join(outDir, "_next", "chunk.js"), "export const chunk = 1;");
  await mkdir(join(outDir, "models"));
  await writeFile(join(outDir, "models", "pin.glb"), "glTF");
  const tokenFile = join(directory, "dummy.json");
  const staticProxy = createProxy({ tokenFile, staticDir: outDir });
  const staticBase = await listen(staticProxy);
  try {
    for (const [path, type, match] of [
      ["/nav/", "text/html", "halaman nav"],
      ["/nav/?target=Lift", "text/html", "halaman nav"],
      ["/nav", "text/html", "halaman nav"],
      ["/_next/chunk.js", "text/javascript", "chunk"],
      ["/models/pin.glb", "model/gltf-binary", "glTF"],
    ]) {
      const response = await fetch(staticBase + path);
      assert.equal(response.status, 200, path);
      assert.ok(response.headers.get("content-type")?.startsWith(type), path);
      assert.ok((await response.text()).includes(match), path);
    }
    const before = received.length;
    const api = await fetch(staticBase + "/navgraph");
    assert.equal(api.status, 200);
    assert.deepEqual(await api.json(), { path: "/navgraph" });
    assert.equal(received.length, before + 1);
    for (const path of ["/tidak-ada/", "/%2e%2e/dummy.json", "/..%2fdummy.json", "/nav/../../dummy.json"]) {
      const response = await fetch(staticBase + path);
      assert.equal(response.status, 404, path);
      assert.ok(!(await response.text()).includes(secret), path);
    }
  } finally {
    await new Promise((resolve) => staticProxy.close(resolve));
    await rm(outDir, { recursive: true, force: true });
  }
});
