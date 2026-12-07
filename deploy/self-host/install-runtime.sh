#!/usr/bin/env bash
set -euo pipefail

source_root=${1:-$(dirname "$(readlink -f -- "${BASH_SOURCE[0]}")")}
source_root=$(readlink -f -- "$source_root")
lumora_root=${LUMORA_ROOT:-/opt/lumoralingo}
lumora_bin=${LUMORA_BIN_PATH:-/usr/local/bin/lumora}
runtimes_root="$lumora_root/runtimes"
active_runtime="$lumora_root/active-runtime"

command -v flock >/dev/null 2>&1 || {
  echo "flock is required." >&2
  exit 1
}
mkdir -p -- "$lumora_root"
exec 9>>"$lumora_root/.lifecycle.lock"
flock -w 600 9 || {
  echo "Timed out waiting for another Lumora lifecycle command." >&2
  exit 1
}

[[ ! -f "$lumora_root/shared/deployment/pending.json" ]] || {
  echo "A backend deployment is unfinished; run lumora drain before replacing the Runtime." >&2
  exit 1
}

[[ ! -f "$lumora_root/shared/pgbackrest/cleanup-incomplete" ]] || {
  echo "Off-host backup cleanup is incomplete; verify its worker has stopped and release its reservation before installing a Runtime." >&2
  exit 1
}

for required in \
  runtime-version \
  lumora \
  compose.rolling.yml \
  compose.gateway-blue.yml \
  compose.gateway-green.yml \
  scripts/bluegreen.py \
  compose.yml \
  compose.https.yml \
  compose.config.yml \
  compose.override.yml.example \
  .env.example \
  scripts/backup.sh \
  scripts/database.py \
  scripts/recovery.py \
  compose.pgbackrest.yml \
  scripts/pgbackrest.sh \
  scripts/pgbackrest.py; do
  [[ -f "$source_root/$required" ]] || {
    echo "Missing Lumora runtime file: $source_root/$required" >&2
    exit 1
  }
done

release_source="$lumora_root/release-source"
if [[ -f "$source_root/release-source" && ( -e "$release_source" || -L "$release_source" ) ]]; then
  if [[ -L "$release_source" || ! -f "$release_source" ]] || \
    ! cmp -s -- "$source_root/release-source" "$release_source"; then
    echo "An online release source is already configured; refusing to replace it." >&2
    exit 1
  fi
fi

version=$(tr -d '[:space:]' < "$source_root/runtime-version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "Invalid Lumora runtime version: $version" >&2
  exit 1
}

version_is_less() {
  local left=$1 right=$2
  [[ "$left" != "$right" ]] &&
    [[ "$(printf '%s\n%s\n' "$left" "$right" | sort -V | head -n 1)" == "$left" ]]
}

selected_version=$version
if [[ -L "$active_runtime" && -f "$active_runtime/runtime-version" ]]; then
  active_version=$(tr -d '[:space:]' < "$active_runtime/runtime-version")
  if version_is_less "$version" "$active_version"; then
    selected_version=$active_version
  fi
fi

if [[ -f "$source_root/release-source" && "$selected_version" != "$version" ]]; then
  echo "Lumora runtime $selected_version is already installed; use its matching installer." >&2
  exit 1
fi

mkdir -p -- "$runtimes_root"
target="$runtimes_root/$selected_version"
if [[ "$selected_version" == "$version" && ! -d "$target" ]]; then
  staging=$(mktemp -d "$runtimes_root/.runtime.XXXXXX")
  trap 'rm -rf -- "${staging:-}"' EXIT
  mkdir -p -- "$staging/scripts"
  copy_runtime_file() {
    local source=$1 target=$2
    # Runtime sources may come from a Windows checkout. Keep installed files
    # canonical so CRLF/LF does not create a false content drift.
    sed 's/\r$//' "$source" > "$target"
  }
  for required in \
    runtime-version \
    lumora \
    compose.rolling.yml \
    compose.gateway-blue.yml \
    compose.gateway-green.yml \
    compose.yml \
    compose.https.yml \
    compose.config.yml \
    compose.pgbackrest.yml \
    compose.override.yml.example \
    .env.example; do
    copy_runtime_file "$source_root/$required" "$staging/$required"
  done
  copy_runtime_file "$source_root/scripts/bluegreen.py" "$staging/scripts/bluegreen.py"
  copy_runtime_file "$source_root/scripts/backup.sh" "$staging/scripts/backup.sh"
  copy_runtime_file "$source_root/scripts/database.py" "$staging/scripts/database.py"
  copy_runtime_file "$source_root/scripts/recovery.py" "$staging/scripts/recovery.py"
  copy_runtime_file "$source_root/scripts/pgbackrest.py" "$staging/scripts/pgbackrest.py"
  copy_runtime_file "$source_root/scripts/pgbackrest.sh" "$staging/scripts/pgbackrest.sh"
  chmod 0755 "$staging" "$staging/scripts"
  chmod 0555 "$staging/lumora" "$staging/scripts/backup.sh" "$staging/scripts/pgbackrest.sh"
  mv -- "$staging" "$target"
  staging=
  trap - EXIT
fi

runtime_files_match() {
  local source=$1 target_file=$2
  cmp -s -- "$source" "$target_file" && return 0
  # Compare canonical text as a compatibility guard for CRLF checkouts.
  cmp -s \
    <(sed 's/\r$//' "$source") \
    <(sed 's/\r$//' "$target_file")
}

if [[ "$selected_version" == "$version" ]]; then
  for required in \
    runtime-version \
    lumora \
    compose.rolling.yml \
    compose.gateway-blue.yml \
    compose.gateway-green.yml \
    scripts/bluegreen.py \
    compose.yml \
    compose.https.yml \
    compose.config.yml \
    compose.override.yml.example \
    .env.example \
    scripts/backup.sh \
    scripts/database.py \
    scripts/recovery.py \
    compose.pgbackrest.yml \
    scripts/pgbackrest.sh \
    scripts/pgbackrest.py; do
    runtime_files_match "$source_root/$required" "$target/$required" || {
      echo "Lumora runtime $version already exists with different content in $required; bump runtime-version." >&2
      exit 1
    }
  done
fi

for required in \
  lumora \
  compose.rolling.yml \
  compose.gateway-blue.yml \
  compose.gateway-green.yml \
  scripts/bluegreen.py \
  compose.yml \
  compose.https.yml \
  compose.config.yml \
  scripts/backup.sh \
  scripts/database.py \
  scripts/recovery.py \
  compose.pgbackrest.yml \
  scripts/pgbackrest.sh \
  scripts/pgbackrest.py; do
  [[ -f "$target/$required" ]] || {
    echo "Installed Lumora runtime is incomplete: $target" >&2
    exit 1
  }
done

if [[ -f "$source_root/release-source" && ! -e "$release_source" ]]; then
  temporary_source=$(mktemp "$lumora_root/.release-source.XXXXXX")
  trap 'rm -f -- "$temporary_source"' EXIT
  cp -- "$source_root/release-source" "$temporary_source"
  chmod 0644 "$temporary_source"
  mv -T -- "$temporary_source" "$release_source"
  trap - EXIT
fi

temporary_runtime="$lumora_root/.active-runtime.tmp.$$"
rm -f -- "$temporary_runtime"
ln -s "runtimes/$selected_version" "$temporary_runtime"
mv -Tf -- "$temporary_runtime" "$active_runtime"

mkdir -p -- "$(dirname "$lumora_bin")"
temporary_bin="$(dirname "$lumora_bin")/.$(basename "$lumora_bin").tmp.$$"
rm -f -- "$temporary_bin"
ln -s "$active_runtime/lumora" "$temporary_bin"
mv -Tf -- "$temporary_bin" "$lumora_bin"

if [[ "$selected_version" == "$version" ]]; then
  echo "Installed Lumora runtime $version."
else
  echo "Kept newer Lumora runtime $selected_version; supplied version was $version."
fi
