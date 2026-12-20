#!/usr/bin/env bash
set -euo pipefail

# Certbot runs directory hooks for unrelated certificates on this host too.
[[ ${RENEWED_LINEAGE:-} == /etc/letsencrypt/live/* ]] || exit 0
active=/etc/nginx/proxy-manager/active.conf
[[ -L $active ]] || exit 0
revision=$(dirname "$(readlink -f "$active")")
grep -Fq -- "ssl_certificate $RENEWED_LINEAGE/fullchain.pem;" "$revision"/hosts/*.conf || exit 0
nginx -t
systemctl reload nginx
