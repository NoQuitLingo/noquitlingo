#!/usr/bin/env bash
set -euo pipefail

bundle_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bundle_root"

fail() {
  echo "Error: $*" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || fail "Docker is not installed."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required."
[[ -f .env ]] || fail "Copy .env.example to .env and configure it first."

set -a
# shellcheck disable=SC1091
source .env
set +a

for variable in RELEASE_VERSION POSTGRES_IMAGE DB_USER DB_PASSWORD DB_NAME SECRET_KEY; do
  [[ -n "${!variable:-}" ]] || fail "$variable must be set in .env."
done

[[ "$RELEASE_VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] \
  || fail "RELEASE_VERSION contains unsupported characters."
[[ -f RELEASE_VERSION ]] || fail "Bundle metadata file RELEASE_VERSION is missing."
bundle_version=$(tr -d '[:space:]' < RELEASE_VERSION)
[[ "$RELEASE_VERSION" == "$bundle_version" ]] \
  || fail "RELEASE_VERSION must match the bundle version: $bundle_version"
[[ "$DB_PASSWORD" != change-me-* ]] || fail "DB_PASSWORD still uses a placeholder."
[[ "$SECRET_KEY" != change-me-* ]] || fail "SECRET_KEY still uses a placeholder."

previous_release=
if [[ -f .deployed-release ]]; then
  previous_release=$(tr -d '[:space:]' < .deployed-release)
  [[ "$previous_release" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] \
    || fail ".deployed-release contains an invalid version."
fi
backup_source_release=${previous_release:-$RELEASE_VERSION}

case "${USE_HTTPS:-false}" in
  true|TRUE|True) https_enabled=true ;;
  false|FALSE|False|'') https_enabled=false ;;
  *) fail "USE_HTTPS must be true or false." ;;
esac

data_root=${DATA_ROOT:-./data}
cache_root=${CACHE_ROOT:-./cache}
backup_root=${BACKUP_ROOT:-./backups}
resource_data_path=${RESOURCE_DATA_PATH:-./data/resources}
dictionary_artifacts_path=${DICTIONARY_ARTIFACTS_PATH:-./data/dictionary-artifacts}
tls_certs_path=${TLS_CERTS_PATH:-./data/tls}

mkdir -p \
  "$data_root/app/logs" \
  "$data_root/postgres" \
  "$cache_root/podcast" \
  "$backup_root" \
  "$resource_data_path" \
  "$dictionary_artifacts_path" \
  "$tls_certs_path"

if [[ "$https_enabled" == true ]]; then
  [[ "${HTTPS_SERVER_NAME:-}" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] \
    || fail "HTTPS_SERVER_NAME must be a single DNS hostname when USE_HTTPS=true."
  https_port=${HTTPS_PORT:-443}
  [[ "$https_port" =~ ^[0-9]+$ && ${#https_port} -le 5 ]] \
    || fail "HTTPS_PORT must be an integer from 1 to 65535."
  https_port_number=$((10#$https_port))
  (( https_port_number >= 1 && https_port_number <= 65535 )) \
    || fail "HTTPS_PORT must be an integer from 1 to 65535."

  validate_tls_relative_path() {
    local value=$1
    [[ "$value" =~ ^[A-Za-z0-9._/-]+$ ]] \
      || fail "TLS file paths contain unsupported characters."
    [[ "$value" != /* && "$value" != ".." && "$value" != ../* \
      && "$value" != */../* && "$value" != */.. ]] \
      || fail "TLS file paths must stay inside TLS_CERTS_PATH."
  }

  tls_certificate_file=${TLS_CERTIFICATE_FILE:-fullchain.pem}
  tls_private_key_file=${TLS_PRIVATE_KEY_FILE:-privkey.pem}
  validate_tls_relative_path "$tls_certificate_file"
  validate_tls_relative_path "$tls_private_key_file"
fi

image_archive="images/lumoralingo-${RELEASE_VERSION}.tar"
[[ -f "$image_archive" ]] || fail "Missing image archive: $image_archive"

[[ -f SHA256SUMS ]] || fail "Bundle checksum file SHA256SUMS is missing."
command -v sha256sum >/dev/null 2>&1 \
  || fail "sha256sum is required to verify the release bundle."
sha256sum --check SHA256SUMS

echo "Loading release images for $RELEASE_VERSION..."
docker load --input "$image_archive"

compose() {
  bash scripts/compose.sh "$@"
}

compose config --quiet

app_image="${APP_IMAGE:-lumoralingo/app}:${RELEASE_VERSION}"
gateway_image="${GATEWAY_IMAGE:-lumoralingo/gateway}:${RELEASE_VERSION}"
postgres_image="$POSTGRES_IMAGE"
docker image inspect "$app_image" "$gateway_image" "$postgres_image" >/dev/null

if [[ "$https_enabled" == true ]]; then
  echo "Checking TLS files through the merged Compose mount..."
  compose run --rm --no-deps --entrypoint /bin/sh gateway -ec '
    certificate_path="/etc/lumoralingo/tls/${TLS_CERTIFICATE_FILE:-fullchain.pem}"
    private_key_path="/etc/lumoralingo/tls/${TLS_PRIVATE_KEY_FILE:-privkey.pem}"
    [ -r "$certificate_path" ] || {
      echo "TLS certificate is not readable: $certificate_path" >&2
      exit 1
    }
    [ -r "$private_key_path" ] || {
      echo "TLS private key is not readable: $private_key_path" >&2
      exit 1
    }
  '
fi

wait_for_health() {
  local service=$1
  local timeout_seconds=${2:-180}
  local deadline=$((SECONDS + timeout_seconds))

  while (( SECONDS < deadline )); do
    local container_id
    container_id=$(compose ps -q "$service")
    if [[ -n "$container_id" ]]; then
      local status
      status=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container_id")
      if [[ "$status" == healthy || "$status" == running ]]; then
        return 0
      fi
      if [[ "$status" == unhealthy || "$status" == exited || "$status" == dead ]]; then
        compose logs --tail=100 "$service" >&2
        fail "$service entered state: $status"
      fi
    fi
    sleep 2
  done

  compose logs --tail=100 "$service" >&2
  fail "Timed out waiting for $service."
}

echo "Starting PostgreSQL..."
compose up -d --no-build postgres
wait_for_health postgres 180

echo "Creating a pre-migration backup..."
compose run --rm --no-deps \
  -e "BACKUP_LABEL=pre-migration-to-${RELEASE_VERSION}" \
  -e "RELEASE_VERSION=${backup_source_release}" \
  --entrypoint /bin/sh backup-cron \
  /usr/local/bin/lumoralingo-backup

echo "Applying database migrations..."
compose run --rm --no-deps app alembic upgrade head

echo "Starting release services..."
compose up -d --no-build --remove-orphans
wait_for_health dictionary-service 180
wait_for_health app 300
wait_for_health gateway 180

compose exec -T gateway nginx -t
bash scripts/health-check.sh

if [[ -n "$previous_release" && "$previous_release" != "$RELEASE_VERSION" ]]; then
  printf '%s\n' "$previous_release" > .previous-release
fi
printf '%s\n' "$RELEASE_VERSION" > .deployed-release
if [[ "$https_enabled" == true ]]; then
  if [[ "$https_port" == "443" ]]; then
    echo "LumoraLingo $RELEASE_VERSION is running at https://${HTTPS_SERVER_NAME}."
  else
    echo "LumoraLingo $RELEASE_VERSION is running at https://${HTTPS_SERVER_NAME}:${https_port}."
  fi
else
  echo "LumoraLingo $RELEASE_VERSION is running on HTTP port ${HTTP_PORT:-80}."
fi
