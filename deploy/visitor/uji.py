"""Uji perilaku pintu khusus pengunjung dengan nginx sungguhan di Docker.

Menjalankan layanan ``visitor`` lewat ``deploy/compose.visitor.yaml`` yang asli
ditambah override sementara untuk server tiruan ``api`` dan pemetaan port acak.
Semua kontainer dan jaringan sementara dihapus pada blok ``finally``.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COMPOSE_VISITOR = ROOT / "deploy" / "compose.visitor.yaml"
MOCK_IMAGE = "python:3.12-alpine"
PROXY_CIDR = "203.0.113.0/24"
PROXY_IP = "203.0.113.10"
RAW_LOG_PATH = "/tmp/raw_requests.jsonl"

MOCK_API_SCRIPT = """\
import hashlib
import json
import socket
import threading

LOG_PATH = "/tmp/raw_requests.jsonl"
LOCK = threading.Lock()


def recv_http_request(conn):
    conn.settimeout(5.0)
    buf = b""
    while b"\\r\\n\\r\\n" not in buf:
        chunk = conn.recv(65536)
        if not chunk:
            break
        buf += chunk
    if b"\\r\\n\\r\\n" not in buf:
        return buf, b"", b""
    head, rest = buf.split(b"\\r\\n\\r\\n", 1)
    content_length = 0
    for line in head.split(b"\\r\\n")[1:]:
        if b":" in line:
            k, v = line.split(b":", 1)
            if k.strip().lower() == b"content-length":
                content_length = int(v.strip())
    body_chunks = [rest]
    received = len(rest)
    while received < content_length:
        chunk = conn.recv(min(65536, content_length - received))
        if not chunk:
            break
        body_chunks.append(chunk)
        received += len(chunk)
    body = b"".join(body_chunks)[:content_length]
    return head, body, head + b"\\r\\n\\r\\n"


def handle(conn):
    try:
        head, body, raw_head = recv_http_request(conn)
        if not head:
            return
        lines = head.decode("latin1").split("\\r\\n")
        parts = lines[0].split(" ", 2)
        method = parts[0] if len(parts) > 0 else ""
        target = parts[1] if len(parts) > 1 else ""
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        rec = {
            "method": method,
            "path": target,
            "headers": headers,
            "body_len": len(body),
            "body_sha256": hashlib.sha256(body).hexdigest(),
            "raw_head": raw_head.decode("latin1"),
        }
        with LOCK:
            with open(LOG_PATH, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec) + "\\n")
        payload = json.dumps(rec).encode("utf-8")
        if method == "HEAD":
            resp = (
                b"HTTP/1.1 200 OK\\r\\n"
                b"Content-Type: application/json\\r\\n"
                b"Content-Length: " + str(len(payload)).encode("ascii") + b"\\r\\n"
                b"Connection: close\\r\\n\\r\\n"
            )
        else:
            resp = (
                b"HTTP/1.1 200 OK\\r\\n"
                b"Content-Type: application/json\\r\\n"
                b"Content-Length: " + str(len(payload)).encode("ascii") + b"\\r\\n"
                b"Connection: close\\r\\n\\r\\n" + payload
            )
        conn.sendall(resp)
    finally:
        conn.close()


srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("0.0.0.0", 8000))
srv.listen(128)
while True:
    client, _ = srv.accept()
    threading.Thread(target=handle, args=(client,), daemon=True).start()
"""


def _run(
    cmd: list[str],
    *,
    env: dict[str, str] | None = None,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, env=env, text=True, capture_output=True, check=check)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def http_req(
    port: int,
    method: str,
    path: str,
    *,
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, str], bytes]:
    url = f"http://127.0.0.1:{port}{path}"
    hdrs = {"Host": "nav.example.org"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=body, headers=hdrs, method=method)
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as exc:
        data = exc.read()
        return exc.code, {k.lower(): v for k, v in exc.headers.items()}, data


def raw_http_req(
    port: int,
    method: str,
    raw_target: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 10.0,
) -> tuple[int, str, bytes]:
    lines = [f"{method} {raw_target} HTTP/1.1", "Host: nav.example.org"]
    if headers:
        for k, v in headers.items():
            lines.append(f"{k}: {v}")
    lines.append("Connection: close")
    wire = ("\r\n".join(lines) + "\r\n\r\n").encode("latin1")
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
        sock.sendall(wire)
        chunks: list[bytes] = []
        while True:
            chunk = sock.recv(65536)
            if not chunk:
                break
            chunks.append(chunk)
    raw = b"".join(chunks)
    head, _, body = raw.partition(b"\r\n\r\n")
    status_line = head.split(b"\r\n", 1)[0].decode("latin1") if head else ""
    parts = status_line.split(" ")
    code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    return code, status_line, body


def raw_large_post(
    port: int,
    path: str,
    body: bytes,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 30.0,
) -> tuple[int, bytes]:
    """Kirim POST besar lewat soket agar status 413 terbaca utuh meski server menutup koneksi."""
    hdrs = [
        f"POST {path} HTTP/1.1",
        "Host: nav.example.org",
        f"Content-Length: {len(body)}",
        "Connection: close",
    ]
    if headers:
        for k, v in headers.items():
            hdrs.append(f"{k}: {v}")
    head_bytes = ("\r\n".join(hdrs) + "\r\n\r\n").encode("latin1")
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
        sock.settimeout(timeout)
        sock.sendall(head_bytes)
        view = memoryview(body)
        sent = 0
        try:
            while sent < len(view):
                n = sock.send(view[sent : sent + 65536])
                if n <= 0:
                    break
                sent += n
        except (BrokenPipeError, ConnectionResetError, OSError):
            # Server boleh berhenti membaca badan setelah mengirim 413; tetap baca balasan HTTP-nya
            pass
        chunks: list[bytes] = []
        while True:
            try:
                chunk = sock.recv(65536)
            except (ConnectionResetError, OSError):
                break
            if not chunk:
                break
            chunks.append(chunk)
    raw = b"".join(chunks)
    resp_head, _, resp_body = raw.partition(b"\r\n\r\n")
    status_line = resp_head.split(b"\r\n", 1)[0].decode("latin1") if resp_head else ""
    parts = status_line.split(" ")
    code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    return code, resp_body


def _compose_env(proxy_value: str | None) -> dict[str, str]:
    env = dict(os.environ)
    if proxy_value is None:
        env.pop("EUTOPOS_VISITOR_PROXY", None)
    else:
        env["EUTOPOS_VISITOR_PROXY"] = proxy_value
    return env


def _write_override(
    path: Path,
    *,
    mock_script_path: Path | None = None,
    empty_hook_path: Path | None = None,
) -> None:
    lines = ["services:", "  visitor:", "    ports:", '      - "127.0.0.1:0:8080"']
    if empty_hook_path is not None:
        hook_str = empty_hook_path.as_posix()
        lines.extend(
            [
                "    volumes:",
                f"      - {hook_str}:/docker-entrypoint.d/99-empty-config.sh:ro",
            ]
        )
    if mock_script_path is not None:
        mock_str = mock_script_path.as_posix()
        lines.extend(
            [
                "  api:",
                f"    image: {MOCK_IMAGE}",
                '    command: ["python", "/mock_api.py"]',
                "    volumes:",
                f"      - {mock_str}:/mock_api.py:ro",
            ]
        )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


def _wait_health(cid: str, timeout: float = 40.0) -> str:
    deadline = time.monotonic() + timeout
    status = "unknown"
    while time.monotonic() < deadline:
        r = _run(["docker", "inspect", "-f", "{{.State.Health.Status}}", cid], check=False)
        status = r.stdout.strip()
        if status in ("healthy", "unhealthy"):
            return status
        time.sleep(1.0)
    return status


def _published_port(cid: str) -> int:
    out = _run(["docker", "port", cid, "8080/tcp"]).stdout.strip().splitlines()[0]
    return int(out.rsplit(":", 1)[1])


def _read_mock_log(api_cid: str) -> list[dict]:
    r = _run(["docker", "exec", api_cid, "cat", RAW_LOG_PATH], check=False)
    if r.returncode != 0 or not r.stdout.strip():
        return []
    return [json.loads(line) for line in r.stdout.strip().splitlines()]


def _check_proxy_env_case(
    label: str, proxy_value: str | None, empty_hook: Path | None
) -> tuple[bool, str]:
    proj = f"eutopos-visuji-{secrets.token_hex(4)}"
    env = _compose_env(proxy_value)
    with tempfile.TemporaryDirectory() as td:
        override = Path(td) / "override.yaml"
        _write_override(override, empty_hook_path=empty_hook)
        base = ["docker", "compose", "-p", proj, "-f", str(COMPOSE_VISITOR), "-f", str(override)]
        try:
            up = _run([*base, "up", "-d"], env=env, check=False)
            if up.returncode != 0:
                return False, f"compose up gagal ({up.stderr.strip()[:160]})"
            cid = _run([*base, "ps", "-q", "visitor"], env=env).stdout.strip()
            health = _wait_health(cid)
            if health != "healthy":
                return False, f"status health={health} (harus healthy)"
            port = _published_port(cid)
            for path in ("/", "/nav/", "/v2/nav", "/v2/localize"):
                method = "POST" if path == "/v2/localize" else "GET"
                code, _, _ = http_req(
                    port,
                    method,
                    path,
                    headers={"CF-Connecting-IP": PROXY_IP},
                    body=b"" if method == "POST" else None,
                )
                if code != 403:
                    return False, f"{method} {path} menjawab {code} (harus 403)"
            return True, "kontainer healthy dan semua jalur 403"
        finally:
            _run([*base, "down", "-v"], env=env, check=False)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Uji perilaku pintu pengunjung dengan nginx sungguhan."
    )
    parser.add_argument(
        "--empty-config",
        action="store_true",
        help="Pasang templat nginx kosong untuk memastikan semua pemeriksaan gagal (uji merah).",
    )
    args = parser.parse_args()

    results: list[tuple[str, bool, str]] = []

    def record(name: str, ok: bool, detail: str) -> None:
        results.append((name, ok, detail))
        tag = "LULUS" if ok else "GAGAL"
        print(f"[{tag}] {name}: {detail}", flush=True)

    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        mock_path = td_path / "mock_api.py"
        mock_path.write_text(MOCK_API_SCRIPT, encoding="utf-8", newline="\n")

        empty_hook: Path | None = None
        if args.empty_config:
            empty_hook = td_path / "99-empty-config.sh"
            # Ganti default.conf setelah render agar semua aturan pintu hilang (uji merah)
            empty_hook.write_text(
                "#!/bin/sh\n"
                "cat > /etc/nginx/conf.d/default.conf <<'EOF'\n"
                "server { listen 8080; location / { return 200 'kosong'; } }\n"
                "EOF\n",
                encoding="utf-8",
                newline="\n",
            )
            empty_hook.chmod(0o755)

        # 1. Uji healthy + gagal tertutup (403) untuk bawaan, kosong, dan rusak secara paralel
        env_cases = [
            ("env_bawaan_tak_disetel", None),
            ("env_kosong", ""),
            ("env_rusak", "bukan-alamat;"),
        ]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            futs = {
                name: pool.submit(_check_proxy_env_case, name, val, empty_hook)
                for name, val in env_cases
            }
            for name, _ in env_cases:
                ok, detail = futs[name].result()
                record(name, ok, detail)

        # 2. Jalankan stack utama memakai compose.visitor.yaml asli dengan proxy sah
        proj = f"eutopos-visuji-{secrets.token_hex(4)}"
        override = td_path / "override-main.yaml"
        _write_override(override, mock_script_path=mock_path, empty_hook_path=empty_hook)
        env = _compose_env(PROXY_CIDR)
        base = ["docker", "compose", "-p", proj, "-f", str(COMPOSE_VISITOR), "-f", str(override)]
        extra_containers: list[str] = []

        try:
            _run([*base, "up", "-d"], env=env)
            vis_cid = _run([*base, "ps", "-q", "visitor"], env=env).stdout.strip()
            api_cid = _run([*base, "ps", "-q", "api"], env=env).stdout.strip()
            port = _published_port(vis_cid)

            health = _wait_health(vis_cid)
            record(
                "env_sah_healthy",
                health == "healthy",
                f"status health={health} dengan EUTOPOS_VISITOR_PROXY={PROXY_CIDR}",
            )

            # Tunggu mock api siap menerima koneksi
            time.sleep(0.5)
            ok_headers = {
                "CF-Connecting-IP": PROXY_IP,
                "X-Forwarded-For": f"198.51.100.1, {PROXY_IP}",
            }

            # 3. GET / -> 302 Location: /nav/, HEAD / -> 302, POST / -> 405
            c_get, h_get, _ = http_req(port, "GET", "/", headers=ok_headers)
            c_head, h_head, _ = http_req(port, "HEAD", "/", headers=ok_headers)
            c_post, _, _ = http_req(port, "POST", "/", headers=ok_headers, body=b"")
            ok_root = (
                c_get == 302
                and h_get.get("location") == "/nav/"
                and c_head == 302
                and h_head.get("location") == "/nav/"
                and c_post == 405
            )
            record(
                "akar_redirect_302",
                ok_root,
                f"GET={c_get} Location={h_get.get('location')!r}, HEAD={c_head}, POST={c_post}",
            )

            # 4. Daftar putih GET/HEAD sampai ke api dengan jalur dan query utuh; POST dijawab 405
            get_paths = [
                "/nav",
                "/nav/",
                "/nav/index.html",
                "/_next/static/chunks/main.js",
                "/icons/pin.svg",
                "/models/arrow.glb",
                "/route-style/default.json",
                "/icon.png",
                "/v2/nav",
                "/v2/occluder.bin",
                "/navgraph",
                "/occluder.bin",
            ]
            bad_get: list[str] = []
            for p in get_paths:
                full = f"{p}?k=1&v=2"
                code, _, body = http_req(port, "GET", full, headers=ok_headers)
                if code != 200:
                    bad_get.append(f"GET {full}={code}")
                    continue
                try:
                    data = json.loads(body.decode("utf-8"))
                except Exception:
                    bad_get.append(f"GET {full}=bukan-json")
                    continue
                if data.get("method") != "GET" or data.get("path") != full:
                    bad_get.append(f"GET {full}->api({data.get('method')} {data.get('path')})")
                ch, _, _ = http_req(port, "HEAD", full, headers=ok_headers)
                if ch != 200:
                    bad_get.append(f"HEAD {full}={ch}")
                cp, _, _ = http_req(port, "POST", p, headers=ok_headers, body=b"x")
                if cp != 405:
                    bad_get.append(f"POST {p}={cp}(harus 405)")
            record(
                "daftar_putih_get_head",
                not bad_get,
                f"{len(get_paths)} jalur lulus (GET/HEAD 200 + query utuh, POST 405)"
                if not bad_get
                else "; ".join(bad_get[:5]),
            )

            # 5. Daftar putih POST sampai ke api dengan jalur dan query utuh; GET dijawab 405
            post_paths = ["/v2/localize", "/v2/localize-multi", "/localize", "/localize-multi"]
            bad_post: list[str] = []
            for p in post_paths:
                full = f"{p}?q=uji"
                code, _, body = http_req(port, "POST", full, headers=ok_headers, body=b"abc")
                if code != 200:
                    bad_post.append(f"POST {full}={code}")
                    continue
                try:
                    data = json.loads(body.decode("utf-8"))
                except Exception:
                    bad_post.append(f"POST {full}=bukan-json")
                    continue
                if (
                    data.get("method") != "POST"
                    or data.get("path") != full
                    or data.get("body_len") != 3
                ):
                    bad_post.append(f"POST {full}->api({data})")
                cg, _, _ = http_req(port, "GET", p, headers=ok_headers)
                if cg != 405:
                    bad_post.append(f"GET {p}={cg}(harus 405)")
            record(
                "daftar_putih_post",
                not bad_post,
                f"{len(post_paths)} jalur lulus (POST 200 + query utuh, GET 405)"
                if not bad_post
                else "; ".join(bad_post[:5]),
            )

            # 6. Jalur terlarang -> 404 dan tidak sampai ke api
            before_count = len(_read_mock_log(api_cid))
            denied_paths = [
                "/api/me",
                "/api/jobs",
                "/internal/tus",
                "/files/",
                "/health",
                "/docs",
                "/openapi.json",
                "/jobs/",
                "/maps/",
                "/mapset/",
                "/versions/1/localize",
                "/_next/",
            ]
            bad_denied: list[str] = []
            for p in denied_paths:
                code, _, _ = http_req(port, "GET", p, headers=ok_headers)
                if code != 404:
                    bad_denied.append(f"{p}={code}")
            after_count = len(_read_mock_log(api_cid))
            if after_count != before_count:
                bad_denied.append(f"api menerima {after_count - before_count} permintaan")
            record(
                "jalur_terlarang_404",
                not bad_denied,
                f"{len(denied_paths)} jalur ditolak 404, 0 sampai ke api"
                if not bad_denied
                else "; ".join(bad_denied[:5]),
            )

            # 7. Jalur samaran (Review Focus 1) lewat soket mentah -> 404/400 dan 0 sampai ke api
            before_count = len(_read_mock_log(api_cid))
            obfuscated = [
                "/nav/../api/jobs",
                "/nav/%2e%2e/api/jobs",
                "//api/jobs",
                "/v2/localize/../../internal/tus",
            ]
            bad_obf: list[str] = []
            for p in obfuscated:
                code, _, _ = raw_http_req(port, "GET", p, headers=ok_headers)
                if code != 404:
                    bad_obf.append(f"{p}={code}")
            after_count = len(_read_mock_log(api_cid))
            if after_count != before_count:
                bad_obf.append(f"api menerima {after_count - before_count} permintaan")
            record(
                "jalur_samaran_404",
                not bad_obf,
                f"{len(obfuscated)} bentuk samaran dijawab 404, 0 sampai ke api"
                if not bad_obf
                else "; ".join(bad_obf),
            )

            # 8. Karakter kendali (%0d%0a, %0a, %00) lewat soket mentah -> 400 dan 0 sisipan ke api
            before_log = _read_mock_log(api_cid)
            ctrl_payloads = [
                "/nav/%0d%0aX-Sisipan:%201",
                "/nav/%0aX-Sisipan:%201",
                "/nav/%00x",
            ]
            bad_ctrl: list[str] = []
            for p in ctrl_payloads:
                code, _, _ = raw_http_req(port, "GET", p, headers=ok_headers)
                if code != 400:
                    bad_ctrl.append(f"{p}={code}(harus 400)")
            after_log = _read_mock_log(api_cid)
            new_entries = after_log[len(before_log) :]
            if new_entries:
                bad_ctrl.append(f"api menerima {len(new_entries)} permintaan baru")
            for entry in new_entries:
                if "X-Sisipan" in entry.get("raw_head", ""):
                    bad_ctrl.append("header X-Sisipan masuk ke api")
            record(
                "tolak_sisipan_uri_raw",
                not bad_ctrl,
                "ketiga payload (%0d%0a, %0a, %00) ditolak 400, 0 byte sampai ke api"
                if not bad_ctrl
                else "; ".join(bad_ctrl),
            )

            # 9. CF-Connecting-IP kosong, salah, atau bukan proxy -> 403 di semua jalur
            bad_proxy_hdrs = [
                ("tanpa_header", {}),
                ("kosong", {"CF-Connecting-IP": ""}),
                ("bukan_ip", {"CF-Connecting-IP": "bukan-ip"}),
                ("ip_asing", {"CF-Connecting-IP": "198.51.100.5"}),
            ]
            bad_403: list[str] = []
            for label, hdr in bad_proxy_hdrs:
                for method, p in [
                    ("GET", "/"),
                    ("GET", "/nav/"),
                    ("GET", "/v2/nav"),
                    ("POST", "/v2/localize"),
                ]:
                    code, _, _ = http_req(
                        port,
                        method,
                        p,
                        headers=hdr,
                        body=b"" if method == "POST" else None,
                    )
                    if code != 403:
                        bad_403.append(f"{label} {method} {p}={code}")
            record(
                "tolak_non_proxy_403",
                not bad_403,
                "4 bentuk CF-Connecting-IP tak sah dijawab 403 di semua jalur"
                if not bad_403
                else "; ".join(bad_403[:5]),
            )

            # 10. Pengosongan header identitas (Review Focus 5)
            id_headers = {
                **ok_headers,
                "Cf-Access-Jwt-Assertion": "rahasia.jwt.token",
                "Cookie": "CF_Authorization=rahasia; session=admin",
                "Authorization": "Bearer rahasia-admin",
            }
            bad_id: list[str] = []
            for method, p in [("GET", "/v2/nav"), ("POST", "/v2/localize")]:
                code, _, body = http_req(
                    port,
                    method,
                    p,
                    headers=id_headers,
                    body=b"img" if method == "POST" else None,
                )
                if code != 200:
                    bad_id.append(f"{method} {p}={code}")
                    continue
                try:
                    data = json.loads(body.decode("utf-8"))
                except ValueError:
                    bad_id.append(f"{method} {p}=bukan-json")
                    continue
                got_hdrs = data.get("headers", {})
                for forbidden in ("cf-access-jwt-assertion", "cookie", "authorization"):
                    if got_hdrs.get(forbidden):
                        bad_id.append(f"{method} {p} membocorkan {forbidden}")
            record(
                "hapus_header_identitas",
                not bad_id,
                "Cf-Access-Jwt-Assertion, Cookie, dan Authorization tidak sampai ke api"
                if not bad_id
                else "; ".join(bad_id),
            )

            # 11. Batas laju per pengunjung: dua pengunjung di proxy sama dihitung terpisah
            # Isi A (13x), tunggu 2.1s agar global (6r/s) kosong tetapi A (4r/s) tersisa ~3.6,
            # lalu kirim 10x untuk A (kena 429 murni dari per-IP) dan 3x untuk B (semua 200).
            time.sleep(3.2)
            hdr_a = {"CF-Connecting-IP": PROXY_IP, "X-Forwarded-For": f"198.51.100.21, {PROXY_IP}"}
            hdr_b = {"CF-Connecting-IP": PROXY_IP, "X-Forwarded-For": f"198.51.100.22, {PROXY_IP}"}
            burst1_a = [
                http_req(port, "POST", "/v2/localize", headers=hdr_a, body=b"a")[0]
                for _ in range(13)
            ]
            time.sleep(2.1)
            burst2_a = [
                http_req(port, "POST", "/v2/localize", headers=hdr_a, body=b"a")[0]
                for _ in range(10)
            ]
            codes_b = [
                http_req(port, "POST", "/v2/localize", headers=hdr_b, body=b"b")[0]
                for _ in range(3)
            ]
            ok_per_ip = burst1_a.count(200) == 13 and 429 in burst2_a and codes_b == [200, 200, 200]
            record(
                "batas_laju_per_pengunjung",
                ok_per_ip,
                f"A tahap1 200:{burst1_a.count(200)}, tahap2 200:{burst2_a.count(200)} "
                f"429:{burst2_a.count(429)}; B 3x={codes_b}",
            )

            # 12. Pengunjung ganti-ganti X-Forwarded-For sisi kiri tetap kena 429 (Review Focus 2)
            time.sleep(3.2)
            spoof_1: list[int] = []
            for i in range(13):
                spoof_hdr = {
                    "CF-Connecting-IP": PROXY_IP,
                    "X-Forwarded-For": f"192.0.2.{i + 10}, 198.51.100.77, {PROXY_IP}",
                }
                spoof_1.append(
                    http_req(port, "POST", "/v2/localize", headers=spoof_hdr, body=b"s")[0]
                )
            time.sleep(2.1)
            spoof_2: list[int] = []
            for i in range(10):
                spoof_hdr = {
                    "CF-Connecting-IP": PROXY_IP,
                    "X-Forwarded-For": f"192.0.2.{i + 50}, 198.51.100.77, {PROXY_IP}",
                }
                spoof_2.append(
                    http_req(port, "POST", "/v2/localize", headers=spoof_hdr, body=b"s")[0]
                )
            codes_other = [
                http_req(
                    port,
                    "POST",
                    "/v2/localize",
                    headers={
                        "CF-Connecting-IP": PROXY_IP,
                        "X-Forwarded-For": f"198.51.100.88, {PROXY_IP}",
                    },
                    body=b"o",
                )[0]
                for _ in range(3)
            ]
            ok_spoof = (
                spoof_1.count(200) == 13 and 429 in spoof_2 and codes_other == [200, 200, 200]
            )
            record(
                "anti_palsu_xff",
                ok_spoof,
                f"XFF kiri berganti tahap1 200:{spoof_1.count(200)}, "
                f"tahap2 200:{spoof_2.count(200)} 429:{spoof_2.count(429)}; "
                f"pengunjung_lain 3x={codes_other}",
            )

            # 13. Batas laju global bekerja lintas pengunjung berbeda (tiap IP hanya 1 permintaan)
            time.sleep(3.2)
            global_codes: list[int] = []
            for i in range(18):
                ghdr = {
                    "CF-Connecting-IP": PROXY_IP,
                    "X-Forwarded-For": f"198.51.100.{100 + i}, {PROXY_IP}",
                }
                global_codes.append(
                    http_req(port, "POST", "/v2/localize", headers=ghdr, body=b"g")[0]
                )
            ok_global = global_codes.count(200) >= 1 and 429 in global_codes
            record(
                "batas_laju_global",
                ok_global,
                f"18 pengunjung -> 200:{global_codes.count(200)}, 429:{global_codes.count(429)}",
            )

            # 14. Ukuran badan: 7 MB diterima utuh, 9 MB ditolak 413
            time.sleep(3.2)
            body_7m = b"e" * (7 * 1024 * 1024)
            sha_7m = hashlib.sha256(body_7m).hexdigest()
            c7, resp7 = raw_large_post(
                port, "/v2/localize", body_7m, headers=ok_headers, timeout=30.0
            )
            ok_7m = False
            if c7 == 200:
                try:
                    d7 = json.loads(resp7.decode("utf-8"))
                    ok_7m = d7.get("body_len") == len(body_7m) and d7.get("body_sha256") == sha_7m
                except Exception:
                    ok_7m = False
            body_9m = b"f" * (9 * 1024 * 1024)
            c9, _ = raw_large_post(port, "/v2/localize", body_9m, headers=ok_headers, timeout=30.0)
            record(
                "batas_badan_7mb_9mb",
                ok_7m and c9 == 413,
                f"7MB={c7} (utuh={ok_7m}), 9MB={c9}",
            )

            # 15. Pemulihan saat api dibuat ulang dengan IP baru tanpa restart (Review Focus 3)
            vis_started_before = _run(
                ["docker", "inspect", "-f", "{{.State.StartedAt}}", vis_cid]
            ).stdout.strip()
            net_name = _run(
                [
                    "docker",
                    "inspect",
                    "-f",
                    "{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}",
                    api_cid,
                ]
            ).stdout.strip()
            old_ip = _run(
                [
                    "docker",
                    "inspect",
                    "-f",
                    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
                    api_cid,
                ]
            ).stdout.strip()
            # Buat api baru saat api lama masih memegang IP lamanya agar IP baru pasti berbeda
            new_api_name = f"{proj}-api-baru"
            _run(
                [
                    "docker",
                    "run",
                    "-d",
                    "--name",
                    new_api_name,
                    "--network",
                    net_name,
                    "--network-alias",
                    "api",
                    "-v",
                    f"{mock_path.as_posix()}:/mock_api.py:ro",
                    MOCK_IMAGE,
                    "python",
                    "/mock_api.py",
                ]
            )
            extra_containers.append(new_api_name)
            new_ip = _run(
                [
                    "docker",
                    "inspect",
                    "-f",
                    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
                    new_api_name,
                ]
            ).stdout.strip()
            _run(["docker", "rm", "-f", api_cid])
            t0 = time.monotonic()
            recovered = False
            elapsed = 0.0
            while time.monotonic() - t0 < 15.0:
                code, _, body = http_req(port, "GET", "/v2/nav?pulih=1", headers=ok_headers)
                if code == 200 and b"/v2/nav?pulih=1" in body:
                    recovered = True
                    elapsed = time.monotonic() - t0
                    break
                time.sleep(0.5)
            vis_started_after = _run(
                ["docker", "inspect", "-f", "{{.State.StartedAt}}", vis_cid]
            ).stdout.strip()
            ok_dns = recovered and old_ip != new_ip and vis_started_before == vis_started_after
            record(
                "pulih_ip_api_baru",
                ok_dns,
                f"IP lama={old_ip} -> IP baru={new_ip}, pulih={recovered} ({elapsed:.1f}s), "
                f"visitor_tak_restart={vis_started_before == vis_started_after}",
            )
        finally:
            if extra_containers:
                _run(["docker", "rm", "-f", *extra_containers], check=False)
            _run([*base, "down", "-v"], env=env, check=False)

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"RINGKASAN: {passed}/{total} pemeriksaan lulus", flush=True)
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
