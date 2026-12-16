#!/bin/sh
# Validasi hasil render templat nginx setelah 20-envsubst-on-templates.sh.
# Jika EUTOPOS_VISITOR_PROXY salah tulis, jatuh ke 192.0.2.1/32 (gagal tertutup)
# agar kontainer tetap menyala dan sehat.
set -eu

if ! nginx -t 2>/dev/null; then
    echo "EUTOPOS_VISITOR_PROXY tidak sah, jatuh ke 192.0.2.1/32" >&2
    EUTOPOS_VISITOR_PROXY=192.0.2.1/32 envsubst '${EUTOPOS_VISITOR_PROXY}' \
        < /etc/nginx/templates/default.conf.template \
        > /etc/nginx/conf.d/default.conf
fi
