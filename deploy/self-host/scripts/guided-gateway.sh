#!/bin/sh
set -eu

# The outer proxy may terminate TLS. Pass the configured origin to App, not a
# scheme or host inferred from an untrusted request. Existing Gateway images
# already ship these proxy locations and the original entrypoint.
case "${NOQUITLINGO_GUIDED_AUTHORITY:-}" in
    ''|*[!a-zA-Z0-9.:-]*) echo 'Invalid guided public authority.' >&2; exit 1 ;;
esac
sed -i \
    -e 's/proxy_set_header X-Forwarded-Proto \$scheme;/proxy_set_header X-Forwarded-Proto https;/g' \
    -e 's/proxy_set_header Host \$host;/proxy_set_header Host '"${NOQUITLINGO_GUIDED_AUTHORITY}"';/g' \
    /etc/nginx/includes/server-locations.conf
exec /usr/local/bin/noquitlingo-gateway "$@"
