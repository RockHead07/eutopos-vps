import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { createServer, request as httpRequest, validateHeaderValue } from "node:http";
import { request as httpsRequest } from "node:https";

const assets = new Map([
  ["/", ["./index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["./index.html", "text/html; charset=utf-8"]],
  ["/spike.js", ["./spike.js", "text/javascript; charset=utf-8"]],
  ["/lib.mjs", ["./lib.mjs", "text/javascript; charset=utf-8"]],
  ["/playcanvas.mjs", ["../node_modules/playcanvas/build/playcanvas.mjs", "text/javascript; charset=utf-8"]],
]);

const routes = new Set(["POST /localize", "POST /localize-multi", "GET /navgraph", "GET /occluder.bin"]);
const requestHeaders = ["content-type", "content-length", "accept", "accept-encoding", "if-none-match"];
const responseHeaders = ["content-type", "content-length", "content-encoding", "etag", "vary"];

function selectHeaders(headers, names) {
  return Object.fromEntries(names.filter((name) => headers[name] !== undefined).map((name) => [name, headers[name]]));
}

function readConfig(tokenFile) {
  try {
    const { base_url, client_id, client_secret } = JSON.parse(readFileSync(tokenFile, "utf8").replace(/^\uFEFF/, ""));
    const base = new URL(base_url);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash ||
        typeof client_id !== "string" || !client_id.trim() || typeof client_secret !== "string" || !client_secret.trim()) {
      throw new Error();
    }
    validateHeaderValue("CF-Access-Client-Id", client_id);
    validateHeaderValue("CF-Access-Client-Secret", client_secret);
    return { base, client_id, client_secret };
  } catch {
    throw new Error("Konfigurasi proxy tidak dapat digunakan.");
  }
}

function serveAsset(res, [path, type]) {
  const stream = createReadStream(path instanceof URL || path.startsWith(".") ? new URL(path, import.meta.url) : path);
  stream.once("open", () => {
    res.writeHead(200, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    stream.pipe(res);
  });
  stream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(404).end("Aset tidak ditemukan.");
  });
  res.once("close", () => stream.destroy());
}

// Hasil build dashboard (web/out, trailingSlash) untuk menguji /nav/ di HP sebelum PR. Path di luar staticDir,
// berkas yang tidak ada, dan ekstensi yang tidak dikenal dijawab 404.
const staticTypes = new Map([
  [".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"], [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"], [".json", "application/json"], [".txt", "text/plain; charset=utf-8"],
  [".glb", "model/gltf-binary"], [".png", "image/png"], [".svg", "image/svg+xml"], [".ico", "image/x-icon"], [".woff2", "font/woff2"], [".wasm", "application/wasm"],
]);

function staticAsset(staticDir, url) {
  if (!staticDir) return null;
  let path;
  try {
    path = decodeURIComponent(url.split("?")[0]);
  } catch {
    return null;
  }
  if (path.includes("\\") || path.split("/").includes("..")) return null;
  const root = resolve(staticDir);
  const candidates = path.endsWith("/") ? [join(path, "index.html")] : [path, join(path, "index.html")];
  for (const candidate of candidates) {
    const file = resolve(root, "." + candidate);
    if (file !== root && !file.startsWith(root + sep)) return null;
    const type = staticTypes.get(extname(file));
    try {
      if (type && statSync(file).isFile()) return [file, type];
    } catch {
      // berkas tidak ada: coba kandidat berikutnya
    }
  }
  return null;
}

// Spike diagnosis: simpan badan permintaan /localize (multipart berisi JPEG dan intrinsik) dan jawabannya.
// Hanya aktif bila dumpDir diisi; folder harus di luar repo karena foto bisa memuat orang.
function dumpLocalize(req, res, dumpDir) {
  if (!dumpDir || req.method !== "POST" || !["/localize", "/localize-multi"].includes(req.url)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const sent = [];
  const got = [];
  req.on("data", (chunk) => sent.push(chunk));
  const kind = req.url === "/localize" ? "single" : "multi";
  req.on("end", () => writeFileSync(join(dumpDir, `${stamp}-${kind}-req.multipart`), Buffer.concat(sent)));
  res.on("pipe", (reply) => reply.on("data", (chunk) => got.push(chunk)));
  res.once("finish", () => writeFileSync(join(dumpDir, `${stamp}-${kind}-resp.json`), Buffer.concat(got)));
}

function forward(req, res, config) {
  dumpLocalize(req, res, config.dumpDir);
  const url = new URL(config.base);
  url.pathname = url.pathname.replace(/\/+$/, "") + req.url;
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = send(url, {
    method: req.method,
    headers: {
      ...selectHeaders(req.headers, requestHeaders),
      "CF-Access-Client-Id": config.client_id,
      "CF-Access-Client-Secret": config.client_secret,
    },
  }, (reply) => {
    res.writeHead(reply.statusCode, { ...selectHeaders(reply.headers, responseHeaders), "cache-control": "no-store" });
    reply.on("error", () => res.destroy());
    res.once("close", () => reply.destroy());
    reply.pipe(res);
  });
  upstream.setTimeout(30_000, () => upstream.destroy());
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) res.writeHead(502).end("Server VPS tidak dapat dihubungi.");
  });
  req.on("error", () => upstream.destroy());
  res.once("close", () => upstream.destroy());
  req.pipe(upstream);
}

export function createProxy({ tokenFile, dumpDir, staticDir }) {
  const config = { ...readConfig(tokenFile), dumpDir };
  if (dumpDir) mkdirSync(dumpDir, { recursive: true });
  return createServer((req, res) => {
    const host = req.headers.host;
    const origin = req.headers.origin;
    if (!/^localhost(?::\d+)?$/.test(host ?? "") || (origin && origin !== `http://${host}`)) {
      res.writeHead(404).end();
      return;
    }
    // Query halaman (misalnya ?mode=multi) hanya dibaca klien; aset dicocokkan dari path-nya saja.
    let asset = req.method === "GET" && assets.get(req.url.split("?")[0]);
    if (asset) serveAsset(res, asset);
    else if (routes.has(`${req.method} ${req.url}`)) forward(req, res, config);
    else if (req.method === "GET" && (asset = staticAsset(staticDir, req.url))) serveAsset(res, asset);
    else res.writeHead(404).end();
  });
}

if (import.meta.main) {
  try {
    const proxy = createProxy({
      tokenFile: process.env.EUTOPOS_TOKEN_FILE, dumpDir: process.env.SPIKE_DUMP_DIR, staticDir: process.env.SPIKE_STATIC_DIR,
    });
    const port = process.env.PORT === undefined ? 8443 : Number(process.env.PORT);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error();
    proxy.once("error", () => {
      console.error("Proxy gagal mendengarkan koneksi.");
      process.exitCode = 1;
    });
    proxy.listen(port, "localhost", () => console.log(`Proxy WebXR siap di port ${proxy.address().port}.`));
  } catch {
    console.error("Proxy gagal dimulai. Periksa konfigurasi dan port.");
    process.exitCode = 1;
  }
}
