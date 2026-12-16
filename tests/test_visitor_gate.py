"""Pemeriksaan statis konfigurasi pintu khusus pengunjung (nginx visitor).

Memastikan kontainer visitor gagal tertutup, tidak membuka port, mematok versi image,
tidak mencatat alamat IP/kuki/query di log akses, membatasi daftar putih jalur,
dan tidak mengubah compose.yaml utama.
"""

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
COMPOSE_MAIN = ROOT / "deploy" / "compose.yaml"
COMPOSE_VISITOR = ROOT / "deploy" / "compose.visitor.yaml"
TEMPLATE = ROOT / "deploy" / "visitor" / "default.conf.template"
VALIDATE_SCRIPT = ROOT / "deploy" / "visitor" / "25-validate-visitor.sh"
DOCKERIGNORE = ROOT / ".dockerignore"
DOCKERFILE = ROOT / "deploy" / "Dockerfile"

WHITELIST_PATHS = [
    "/",
    "/nav",
    "/nav/",
    "/_next/static/",
    "/icons/",
    "/models/",
    "/route-style/",
    "/icon.png",
    "/v2/nav",
    "/v2/occluder.bin",
    "/navgraph",
    "/occluder.bin",
    "/v2/localize",
    "/v2/localize-multi",
    "/localize",
    "/localize-multi",
]


def _visitor_service() -> dict:
    data = yaml.safe_load(COMPOSE_VISITOR.read_text(encoding="utf-8"))
    return data["services"]["visitor"]


def test_compose_main_does_not_mention_visitor():
    text = COMPOSE_MAIN.read_text(encoding="utf-8")
    assert "visitor" not in text


def test_visitor_service_has_no_ports_has_healthcheck_and_restart():
    svc = _visitor_service()
    assert "ports" not in svc
    assert svc.get("healthcheck")
    assert svc.get("restart") == "unless-stopped"


def test_visitor_image_is_pinned_to_full_alpine_version():
    image = _visitor_service()["image"]
    assert not image.endswith(":latest")
    assert ":stable" not in image
    assert re.fullmatch(r"nginx:\d+\.\d+\.\d+-alpine", image), f"image tidak dipatok penuh: {image}"


def test_visitor_proxy_env_uses_default_not_required_and_filters_envsubst():
    env = _visitor_service()["environment"]
    proxy_val = env["EUTOPOS_VISITOR_PROXY"]
    assert ":?" not in proxy_val
    assert proxy_val == "${EUTOPOS_VISITOR_PROXY:-192.0.2.1/32}"
    assert env.get("NGINX_ENVSUBST_FILTER") == "^EUTOPOS_VISITOR_PROXY$"


def test_nginx_template_uses_lf_line_endings():
    raw = TEMPLATE.read_bytes()
    assert b"\r\n" not in raw


def test_nginx_template_hides_server_tokens_and_avoids_sensitive_access_log_fields():
    text = TEMPLATE.read_text(encoding="utf-8")
    assert "server_tokens off;" in text
    log_lines = [line for line in text.splitlines() if "log_format" in line or "access_log" in line]
    assert log_lines
    joined = "\n".join(log_lines)
    for forbidden in ("$remote_addr", "$http_cookie", "$request_uri", "$args"):
        assert forbidden not in joined, f"access_log tidak boleh memuat {forbidden}"


def test_nginx_template_checks_proxy_strips_identity_and_resolves_api_dynamically():
    text = TEMPLATE.read_text(encoding="utf-8")
    assert "geo $http_cf_connecting_ip" in text
    assert "${EUTOPOS_VISITOR_PROXY}" in text
    assert "resolver 127.0.0.11 valid=10s" in text
    assert "proxy_pass http://api:8000" not in text
    for header in ("Cf-Access-Jwt-Assertion", "Cookie", "Authorization"):
        assert f'proxy_set_header {header} "";' in text
    assert "absolute_redirect off;" in text
    assert "client_max_body_size 8m;" in text
    assert "client_body_buffer_size 8m;" in text
    assert "proxy_read_timeout 60s;" in text
    assert "rate=4r/s" in text
    assert "rate=6r/s" in text
    assert "limit_req_status 429;" in text
    assert "127.0.0.1:8081" in text


def test_nginx_template_contains_every_whitelisted_path():
    text = TEMPLATE.read_text(encoding="utf-8")
    for path in WHITELIST_PATHS:
        pattern = rf"location\s+(?:=|\^~)\s+{re.escape(path)}\s*\{{"
        assert re.search(pattern, text), f"jalur daftar putih hilang: {path}"


def test_visitor_uses_official_entrypoint_and_mounts_lf_validator_script():
    svc = _visitor_service()
    assert "command" not in svc
    volumes = svc.get("volumes", [])
    assert any("/docker-entrypoint.d/25-validate-visitor.sh" in str(entry) for entry in volumes)
    raw = VALIDATE_SCRIPT.read_bytes()
    assert raw.startswith(b"#!/bin/sh\n")
    assert b"\r\n" not in raw
    assert "!deploy/visitor/25-validate-visitor.sh" in DOCKERIGNORE.read_text(encoding="utf-8")
    assert "deploy/visitor/25-validate-visitor.sh" in DOCKERFILE.read_text(encoding="utf-8")


def test_nginx_template_blocks_control_chars_and_uses_literal_paths_for_exact_locations():
    text = TEMPLATE.read_text(encoding="utf-8")
    assert r'if ($uri ~ "[\x00-\x1f\x7f]")' in text
    assert "return 400;" in text
    exact_blocks = re.findall(r"location\s+=\s+(/\S*)\s*\{([^}]*)\}", text)
    assert exact_blocks
    for path, body in exact_blocks:
        if "proxy_pass" in body:
            assert "$uri" not in body, f"location = {path} tidak boleh memakai $uri"
            assert f"http://$api_upstream{path}$is_args$args;" in body
