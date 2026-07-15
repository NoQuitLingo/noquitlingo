#!/usr/bin/env bash
set -euo pipefail

bundle_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bundle_root"

if [[ ! -f .env ]]; then
  echo "Missing $bundle_root/.env" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

compose() {
  bash scripts/compose.sh "$@"
}

compose ps
compose exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
app_readiness=$(compose exec -T app curl -fsS http://127.0.0.1:8000/readyz)
case "$app_readiness" in
  *'"db_connected":true'*) ;;
  *)
    echo "App is not database-ready: $app_readiness" >&2
    exit 1
    ;;
esac
dictionary_status=$(compose exec -T dictionary-service \
  curl -fsS http://127.0.0.1:8011/readyz)

https_mode=${USE_HTTPS:-false}
case "${https_mode,,}" in
  true)
    gateway_protocol=HTTPS
    gateway_readiness=$(compose exec -T gateway \
      wget --no-check-certificate -qO- https://127.0.0.1/health)
    ;;
  false|'')
    gateway_protocol=HTTP
    gateway_readiness=$(compose exec -T gateway \
      wget -qO- http://127.0.0.1/health)
    ;;
  *)
    echo "USE_HTTPS must be true or false." >&2
    exit 1
    ;;
esac
case "$gateway_readiness" in
  *'"db_connected":true'*) ;;
  *)
    echo "Gateway $gateway_protocol is not database-ready: $gateway_readiness" >&2
    exit 1
    ;;
esac

echo "App readiness: $app_readiness"
echo "Dictionary runtime: $dictionary_status"
echo "Gateway $gateway_protocol readiness: $gateway_readiness"
echo "Self-host deployment is healthy."
