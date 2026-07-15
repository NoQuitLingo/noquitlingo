#!/usr/bin/env bash
set -euo pipefail

bundle_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$bundle_root"

fail() {
  echo "Error: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: bash scripts/rollback.sh [previous|<version>] [--yes]

Image rollback only: switches the preloaded App/Gateway release and preserves
PostgreSQL, user data, dictionary artifacts, TLS certificates, and backups.

Examples:
  bash scripts/rollback.sh previous
  bash scripts/rollback.sh 2026.07.14.1
  bash scripts/rollback.sh previous --yes
EOF
}

target=
auto_yes=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --yes)
      auto_yes=true
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    -*)
      usage >&2
      fail "Unknown option: $1"
      ;;
    *)
      [[ -z "$target" ]] || fail "Only one rollback target may be provided."
      target=$1
      ;;
  esac
  shift
done
target=${target:-previous}

command -v docker >/dev/null 2>&1 || fail "Docker is not installed."
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required."
[[ -f .env ]] || fail "Missing $bundle_root/.env"

set -a
# shellcheck disable=SC1091
source .env
set +a

for variable in RELEASE_VERSION POSTGRES_IMAGE DB_USER DB_PASSWORD DB_NAME; do
  [[ -n "${!variable:-}" ]] || fail "$variable must be set in .env."
done

validate_version() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] \
    || fail "Release version contains unsupported characters: $1"
}

compose() {
  bash scripts/compose.sh "$@"
}

app_image_repository=${APP_IMAGE:-lumoralingo/app}
gateway_image_repository=${GATEWAY_IMAGE:-lumoralingo/gateway}

running_service_version() {
  local service=$1
  local repository=$2
  local container_id image prefix
  container_id=$(compose ps -q "$service")
  [[ -n "$container_id" ]] || return 1
  image=$(docker inspect --format '{{.Config.Image}}' "$container_id")
  prefix="${repository}:"
  [[ "$image" == "$prefix"* ]] || return 1
  printf '%s\n' "${image#"$prefix"}"
}

configured_version=$RELEASE_VERSION
validate_version "$configured_version"

running_app_version=
running_gateway_version=
if detected_version=$(running_service_version app "$app_image_repository"); then
  running_app_version=$detected_version
fi
if detected_version=$(running_service_version gateway "$gateway_image_repository"); then
  running_gateway_version=$detected_version
fi
[[ -z "$running_app_version" ]] || validate_version "$running_app_version"
[[ -z "$running_gateway_version" ]] || validate_version "$running_gateway_version"

deployed_marker=
if [[ -f .deployed-release ]]; then
  deployed_marker=$(tr -d '[:space:]' < .deployed-release)
  validate_version "$deployed_marker"
fi

deployment_inconsistent=false
if [[ -n "$running_app_version" && -n "$running_gateway_version" ]]; then
  if [[ "$running_app_version" != "$running_gateway_version" ]]; then
    deployment_inconsistent=true
    echo "Warning: running App=$running_app_version and Gateway=$running_gateway_version do not match." >&2
  elif [[ "$running_app_version" != "$configured_version" ]]; then
    deployment_inconsistent=true
    echo "Warning: .env RELEASE_VERSION=$configured_version but the running release is $running_app_version." >&2
  fi
elif [[ -n "$running_app_version" || -n "$running_gateway_version" ]]; then
  deployment_inconsistent=true
  echo "Warning: only one versioned App/Gateway container is currently available." >&2
fi
if [[ -n "$deployed_marker" && "$deployed_marker" != "$configured_version" ]]; then
  deployment_inconsistent=true
  echo "Warning: .deployed-release=$deployed_marker differs from .env RELEASE_VERSION=$configured_version." >&2
fi

if [[ "$deployment_inconsistent" == true ]]; then
  [[ -n "$deployed_marker" ]] \
    || fail "Deployment state is inconsistent and no last-known-good .deployed-release exists."
  recovery_version=$deployed_marker
elif [[ -n "$running_app_version" && "$running_app_version" == "$running_gateway_version" ]]; then
  recovery_version=$running_app_version
else
  recovery_version=${deployed_marker:-$configured_version}
fi
validate_version "$recovery_version"

if [[ "$target" == previous ]]; then
  if [[ "$deployment_inconsistent" == true ]]; then
    # A failed or partial deploy leaves the last known-good marker behind.
    target_version=$deployed_marker
  else
    [[ -f .previous-release ]] \
      || fail "No .previous-release exists yet; provide an explicit version."
    target_version=$(tr -d '[:space:]' < .previous-release)
  fi
else
  target_version=$target
fi
validate_version "$target_version"
if [[ "$target_version" == "$recovery_version" && "$deployment_inconsistent" != true ]]; then
  fail "Target version is already running: $target_version"
fi

recovery_app_image="${app_image_repository}:${recovery_version}"
recovery_gateway_image="${gateway_image_repository}:${recovery_version}"
target_app_image="${app_image_repository}:${target_version}"
target_gateway_image="${gateway_image_repository}:${target_version}"

docker image inspect "$recovery_app_image" "$recovery_gateway_image" >/dev/null \
  || fail "Last-known-good images must remain loaded for automatic recovery."
docker image inspect "$target_app_image" "$target_gateway_image" >/dev/null \
  || fail "Target App/Gateway images are not loaded: $target_version"
docker image inspect "$POSTGRES_IMAGE" >/dev/null \
  || fail "Configured PostgreSQL image is not loaded: $POSTGRES_IMAGE"

echo "Configured release: $configured_version"
if [[ -n "$running_app_version" || -n "$running_gateway_version" ]]; then
  echo "Observed App/Gateway: ${running_app_version:-missing}/${running_gateway_version:-missing}"
fi
echo "Recovery release: $recovery_version"
echo "Target release:  $target_version"
echo "PostgreSQL image will remain unchanged: $POSTGRES_IMAGE"
echo "This does not downgrade the database schema."
if [[ "$auto_yes" != true ]]; then
  read -r -p "Continue with image rollback? (y/N) " reply \
    || fail "Rollback cancelled."
  [[ "$reply" =~ ^[Yy]$ ]] || fail "Rollback cancelled."
fi

echo "Creating a pre-rollback database backup..."
compose run --rm --no-deps \
  -e "BACKUP_LABEL=pre-rollback-from-${configured_version}-to-${target_version}" \
  -e "RELEASE_VERSION=${recovery_version}" \
  --entrypoint /bin/sh backup-cron \
  /usr/local/bin/lumoralingo-backup

backup_root=${BACKUP_ROOT:-./backups}
config_backup_dir="$backup_root/config"
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
env_snapshot="${config_backup_dir}/.env.${timestamp}-before-rollback"
umask 077
mkdir -p "$config_backup_dir"
cp .env "$env_snapshot"
chmod 600 "$env_snapshot"
echo "Saved runtime configuration: $env_snapshot"

update_release_version() {
  local version=$1
  local temporary_env
  temporary_env=$(mktemp .env.rollback.XXXXXX)
  awk -v version="$version" '
    BEGIN { updated = 0 }
    /^RELEASE_VERSION=/ {
      print "RELEASE_VERSION=" version
      updated = 1
      next
    }
    { print }
    END {
      if (!updated) {
        print "RELEASE_VERSION=" version
      }
    }
  ' .env > "$temporary_env"
  mv "$temporary_env" .env
}

wait_for_health() {
  local service=$1
  local timeout_seconds=${2:-180}
  local deadline=$((SECONDS + timeout_seconds))

  while (( SECONDS < deadline )); do
    local container_id status
    container_id=$(compose ps -q "$service")
    if [[ -n "$container_id" ]]; then
      status=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container_id")
      if [[ "$status" == healthy || "$status" == running ]]; then
        return 0
      fi
      if [[ "$status" == unhealthy || "$status" == exited || "$status" == dead ]]; then
        compose logs --tail=100 "$service" >&2 || true
        return 1
      fi
    fi
    sleep 2
  done

  compose logs --tail=100 "$service" >&2 || true
  return 1
}

switch_release() {
  compose config --quiet || return 1
  compose up -d --no-build --remove-orphans || return 1
  wait_for_health dictionary-service 180 || return 1
  wait_for_health app 300 || return 1
  wait_for_health gateway 180 || return 1
  compose exec -T gateway nginx -t || return 1
  bash scripts/health-check.sh || return 1
}

restore_previous_release() {
  echo "Restoring last-known-good release $recovery_version..." >&2
  cp "$env_snapshot" .env
  chmod 600 .env
  update_release_version "$recovery_version"
  switch_release
}

restore_needed=false

handle_signal() {
  trap - HUP INT TERM
  if [[ "$restore_needed" == true ]]; then
    restore_previous_release || true
  fi
  exit 130
}
trap handle_signal HUP INT TERM

restore_needed=true
update_release_version "$target_version"

if ! switch_release; then
  echo "Target release failed verification." >&2
  if restore_previous_release; then
    echo "Last-known-good release $recovery_version has been restored." >&2
  else
    echo "Automatic recovery failed; restore $env_snapshot manually and inspect container logs." >&2
  fi
  exit 1
fi

restore_needed=false
trap - HUP INT TERM
if [[ "$target_version" != "$recovery_version" ]]; then
  printf '%s\n' "$recovery_version" > .previous-release
fi
printf '%s\n' "$target_version" > .deployed-release

echo "Rollback complete: $configured_version -> $target_version"
echo "Configuration backup: $env_snapshot"
