#!/usr/bin/env bash
set -euo pipefail

artifact_dir=${1:-/artifacts}
bundle_name=${2:?Bundle filename is required}
expected_platform=${3:?Expected platform is required}
update_bundle_name=${4:-}
root=/opt/lumoralingo-smoke
env_file="$root/install.env"

assert_status_release() {
  local expected=$1
  local status_json=/tmp/lumora-status.json
  lumora status --json > "$status_json"
  local app_ref
  app_ref=$(sed -n 's/^APP_IMAGE_REF=//p' "$root/current/release-bootstrap.env")
  docker run --rm -i --entrypoint python "$app_ref" -c \
    'import json, sys; data = json.load(sys.stdin); assert data["current_release"] == sys.argv[1]; assert data["platform"] == sys.argv[2]; assert data["source_commit"]; assert data["expected_app_image_id"] == data["observed_app_image_id"]; assert data["expected_gateway_image_id"] == data["observed_gateway_image_id"]; assert data["ingress_healthy"] is True; assert isinstance(data["services"], list)' \
    "$expected" "$expected_platform" < "$status_json"
  echo "Status JSON verified for $expected."
}

mkdir -p "$root"
cp "$artifact_dir/lumora.env.example" "$env_file"
sed -i \
  -e 's/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=lumora-smoke/' \
  -e 's/^HTTP_PORT=.*/HTTP_PORT=18080/' \
  -e 's/^DB_PASSWORD=.*/DB_PASSWORD=smoke-database-password-2026/' \
  -e 's/^SECRET_KEY=.*/SECRET_KEY=smoke-application-secret-2026/' \
  -e "s|^DATA_ROOT=.*|DATA_ROOT=$root/shared/data|" \
  -e "s|^CACHE_ROOT=.*|CACHE_ROOT=$root/shared/cache|" \
  -e "s|^BACKUP_ROOT=.*|BACKUP_ROOT=$root/shared/backups|" \
  -e "s|^RESOURCE_DATA_PATH=.*|RESOURCE_DATA_PATH=$root/shared/data/resources|" \
  -e "s|^DICTIONARY_ARTIFACTS_PATH=.*|DICTIONARY_ARTIFACTS_PATH=$root/shared/data/dictionary-artifacts|" \
  "$env_file"
install_env_checksum=$(sha256sum "$env_file" | awk '{print $1}')

export LUMORA_ROOT=$root
export LUMORA_BIN_PATH=/usr/local/bin/lumora

bash "$artifact_dir/lumora" install "$artifact_dir/$bundle_name" --env-file "$env_file"
initial_version=$(sed -n 's/^RELEASE_VERSION=//p' "$root/current/release-bootstrap.env")
test "$(sha256sum "$root/shared/.env" | awk '{print $1}')" = "$install_env_checksum"
assert_status_release "$initial_version"
curl --fail --silent http://127.0.0.1:18080/health | grep -q '"db_connected":true'
curl --fail --silent http://127.0.0.1:18080/ | grep -qi '<html'

mkdir -p "$root/shared/data/tls"
printf 'app-sentinel\n' > "$root/shared/data/app/lifecycle-sentinel"
printf 'resource-sentinel\n' > "$root/shared/data/resources/lifecycle-sentinel"
printf 'dictionary-sentinel\n' > "$root/shared/data/dictionary-artifacts/lifecycle-sentinel"
printf 'cache-sentinel\n' > "$root/shared/cache/podcast/lifecycle-sentinel"
printf 'tls-sentinel\n' > "$root/shared/data/tls/lifecycle-sentinel"
printf 'services: {}\n' > "$root/shared/compose.override.yml"
env_checksum=$install_env_checksum

touch "$root/shared/maintenance/enabled"
if ! lumora compose exec -T gateway test -f /var/run/lumoralingo-maintenance/enabled; then
  echo "Gateway cannot see the maintenance marker." >&2
  ls -la "$root/shared/maintenance" >&2
  lumora compose exec -T gateway ls -la /var/run/lumoralingo-maintenance >&2
  exit 1
fi
maintenance_status=$(curl --silent --output /tmp/maintenance-response --write-out '%{http_code}' http://127.0.0.1:18080/)
if [[ "$maintenance_status" != 503 ]]; then
  echo "Expected maintenance HTTP 503, observed $maintenance_status." >&2
  cat /tmp/maintenance-response >&2
  exit 1
fi
if ! grep -q 'temporarily unavailable for maintenance' /tmp/maintenance-response; then
  echo "Maintenance response body did not match the contract." >&2
  cat /tmp/maintenance-response >&2
  exit 1
fi
rm "$root/shared/maintenance/enabled"

# Variables expand inside the PostgreSQL container.
# shellcheck disable=SC2016
lumora compose exec -T postgres sh -c \
  'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "CREATE TABLE smoke_restore_marker (value text NOT NULL); INSERT INTO smoke_restore_marker VALUES ('\''before-backup'\'');"' \
  >/dev/null
lumora backup
restore_backup=$(find "$root/shared/backups" -maxdepth 1 -type f -name '*-manual.sql.gz' -print | sort | tail -n 1)
test -n "$restore_backup"

test -L "$root/current"
test -f "$root/current/release-manifest.json"
test -f "$root/shared/backups/"*.sql.gz
test -f "$root/shared/backups/"*.sql.gz.manifest.json

if [[ -n "$update_bundle_name" ]]; then
  # Variables expand inside the PostgreSQL container.
  # shellcheck disable=SC2016
  lumora compose exec -T postgres sh -c \
    'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "UPDATE smoke_restore_marker SET value = '\''after-backup'\'';"' \
    >/dev/null

  lumora update "$artifact_dir/$update_bundle_name" --dry-run
  lumora update "$artifact_dir/$update_bundle_name" --yes
  update_version=$(sed -n 's/^RELEASE_VERSION=//p' "$root/current/release-bootstrap.env")
  test "$update_version" != "$initial_version"
  assert_status_release "$update_version"

  lumora rollback --dry-run
  lumora rollback --yes
  assert_status_release "$initial_version"

  lumora update "$artifact_dir/$update_bundle_name" --yes
  assert_status_release "$update_version"
  lumora restore "$restore_backup" --yes
  assert_status_release "$initial_version"
  # Variables expand inside the PostgreSQL container.
  # shellcheck disable=SC2016
  restored_marker=$(lumora compose exec -T postgres sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "SELECT value FROM smoke_restore_marker"')
  test "$restored_marker" = before-backup
fi

test "$(cat "$root/shared/data/app/lifecycle-sentinel")" = app-sentinel
test "$(cat "$root/shared/data/resources/lifecycle-sentinel")" = resource-sentinel
test "$(cat "$root/shared/data/dictionary-artifacts/lifecycle-sentinel")" = dictionary-sentinel
test "$(cat "$root/shared/cache/podcast/lifecycle-sentinel")" = cache-sentinel
test "$(cat "$root/shared/data/tls/lifecycle-sentinel")" = tls-sentinel
test "$(sha256sum "$root/shared/.env" | awk '{print $1}')" = "$env_checksum"
test "$(cat "$root/shared/compose.override.yml")" = 'services: {}'

tls_root="$root/shared/data/tls"
mkdir -p "$tls_root"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -keyout "$tls_root/privkey.pem" -out "$tls_root/fullchain.pem" >/dev/null 2>&1
sed -i \
  -e 's/^USE_HTTPS=.*/USE_HTTPS=true/' \
  -e 's/^HTTPS_PORT=.*/HTTPS_PORT=18443/' \
  -e 's/^HTTPS_SERVER_NAME=.*/HTTPS_SERVER_NAME=localhost/' \
  -e "s|^TLS_CERTS_PATH=.*|TLS_CERTS_PATH=$tls_root|" \
  "$root/shared/.env"
lumora compose up -d --no-build --remove-orphans
https_ready=false
for _ in $(seq 1 60); do
  if curl --fail --insecure --silent https://127.0.0.1:18443/health | grep -q '"db_connected":true'; then
    https_ready=true
    break
  fi
  sleep 2
done
if [[ "$https_ready" != true ]]; then
  echo "HTTPS Gateway did not become ready." >&2
  lumora compose logs --tail=100 gateway app >&2
  exit 1
fi
redirect_headers=$(curl --silent --dump-header - --output /dev/null http://127.0.0.1:18080/)
printf '%s' "$redirect_headers" | grep -q '^HTTP/1.1 308'
printf '%s' "$redirect_headers" | grep -qi '^Location: https://localhost:18443/'

if [[ -n "$update_bundle_name" ]]; then
  echo "Self-host Bundle lifecycle smoke passed."
else
  echo "Self-host Bundle fresh-install smoke passed."
fi
