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

for required in \
  runtime-version \
  lumora \
  compose.yml \
  compose.https.yml \
  compose.override.yml.example \
  .env.example \
  scripts/backup.sh; do
  [[ -f "$source_root/$required" ]] || {
    echo "Missing Lumora runtime file: $source_root/$required" >&2
    exit 1
  }
done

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

mkdir -p -- "$runtimes_root"
target="$runtimes_root/$selected_version"
if [[ "$selected_version" == "$version" && ! -d "$target" ]]; then
  staging=$(mktemp -d "$runtimes_root/.runtime.XXXXXX")
  trap 'rm -rf -- "${staging:-}"' EXIT
  mkdir -p -- "$staging/scripts"
  cp -- \
    "$source_root/runtime-version" \
    "$source_root/lumora" \
    "$source_root/compose.yml" \
    "$source_root/compose.https.yml" \
    "$source_root/compose.override.yml.example" \
    "$source_root/.env.example" \
    "$staging/"
  cp -- "$source_root/scripts/backup.sh" "$staging/scripts/backup.sh"
  chmod 0755 "$staging" "$staging/scripts"
  chmod 0555 "$staging/lumora" "$staging/scripts/backup.sh"
  mv -- "$staging" "$target"
  staging=
  trap - EXIT
fi

if [[ "$selected_version" == "$version" ]]; then
  for required in \
    runtime-version \
    lumora \
    compose.yml \
    compose.https.yml \
    compose.override.yml.example \
    .env.example \
    scripts/backup.sh; do
    cmp -s -- "$source_root/$required" "$target/$required" || {
      echo "Lumora runtime $version already exists with different content; bump runtime-version." >&2
      exit 1
    }
  done
fi

for required in lumora compose.yml compose.https.yml scripts/backup.sh; do
  [[ -f "$target/$required" ]] || {
    echo "Installed Lumora runtime is incomplete: $target" >&2
    exit 1
  }
done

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
