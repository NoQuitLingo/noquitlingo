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

compose_files=(-f compose.yml)
https_mode=${USE_HTTPS:-false}
case "${https_mode,,}" in
  true)
    if [[ ! -f compose.https.yml ]]; then
      echo "Missing $bundle_root/compose.https.yml while USE_HTTPS=true" >&2
      exit 1
    fi
    compose_files+=(-f compose.https.yml)
    ;;
  false|'') ;;
  *)
    echo "USE_HTTPS must be true or false." >&2
    exit 1
    ;;
esac
if [[ -f compose.override.yml ]]; then
  compose_files+=(-f compose.override.yml)
fi

exec docker compose --env-file .env "${compose_files[@]}" "$@"
