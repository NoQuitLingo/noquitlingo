#!/usr/bin/env bash
set -euo pipefail

source_root=${1:-$(dirname "$(readlink -f -- "${BASH_SOURCE[0]}")")}
source_root=$(readlink -f -- "$source_root")
noquitlingo_root=${NOQUITLINGO_ROOT:-/opt/noquitlingo}
noquitlingo_bin=${NOQUITLINGO_BIN_PATH:-/usr/local/bin/noquitlingo}
runtimes_root="$noquitlingo_root/runtimes"
active_runtime="$noquitlingo_root/active-runtime"

command -v flock >/dev/null 2>&1 || {
  echo "flock is required." >&2
  exit 1
}
mkdir -p -- "$noquitlingo_root"
exec 9>>"$noquitlingo_root/.lifecycle.lock"
flock -w 600 9 || {
  echo "Timed out waiting for another NoQuitLingo lifecycle command." >&2
  exit 1
}

[[ ! -f "$noquitlingo_root/shared/deployment/pending.json" ]] || {
  echo "A backend deployment is unfinished; run noquitlingo drain before replacing the Runtime." >&2
  exit 1
}

[[ ! -f "$noquitlingo_root/shared/pgbackrest/cleanup-incomplete" ]] || {
  echo "Off-host backup cleanup is incomplete; verify its worker has stopped and release its reservation before installing a Runtime." >&2
  exit 1
}

runtime_files=(
  runtime-version noquitlingo .env.example compose.override.yml.example
  compose.yml compose.rolling.yml compose.gateway-blue.yml compose.gateway-green.yml
  compose.https.yml compose.guided.yml compose.config.yml compose.pgbackrest.yml
  scripts/bluegreen.py scripts/backup.sh scripts/database.py scripts/recovery.py
  scripts/pgbackrest.sh scripts/pgbackrest.py scripts/guided-install.sh scripts/guided-gateway.sh
)
for required in "${runtime_files[@]}"; do
  [[ -f "$source_root/$required" ]] || {
    echo "Missing NoQuitLingo runtime file: $source_root/$required" >&2
    exit 1
  }
done

release_source="$noquitlingo_root/release-source"
install_source=false
if [[ -f "$source_root/release-source" ]]; then
  if [[ ! -e "$release_source" && ! -L "$release_source" ]]; then
    install_source=true
  elif [[ -L "$release_source" || ! -f "$release_source" ]]; then
    echo "Invalid installed release source; refusing to replace it." >&2
    exit 1
  elif ! cmp -s -- "$source_root/release-source" "$release_source"; then
    # One-time move to GitHub Releases. Never change the installed trust key.
    if [[ "$(head -n 1 "$release_source")" == https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/self-host-downloads &&
          "$(head -n 1 "$source_root/release-source")" == https://github.com/NoQuitLingo/noquitlingo/releases ]] &&
      cmp -s <(tail -n +2 "$release_source") <(tail -n +2 "$source_root/release-source"); then
      install_source=true
    else
      echo "An online release source is already configured; refusing to replace it." >&2
      exit 1
    fi
  fi
fi

version=$(tr -d '[:space:]' < "$source_root/runtime-version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo "Invalid NoQuitLingo runtime version: $version" >&2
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
  echo "NoQuitLingo runtime $selected_version is already installed; use its matching installer." >&2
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
  for required in "${runtime_files[@]}"; do
    copy_runtime_file "$source_root/$required" "$staging/$required"
  done
  chmod 0755 "$staging" "$staging/scripts"
  chmod 0555 "$staging/noquitlingo" "$staging/scripts/backup.sh" "$staging/scripts/pgbackrest.sh"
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
  for required in "${runtime_files[@]}"; do
    runtime_files_match "$source_root/$required" "$target/$required" || {
      echo "NoQuitLingo runtime $version already exists with different content in $required; bump runtime-version." >&2
      exit 1
    }
  done
fi

for required in "${runtime_files[@]}"; do
  [[ -f "$target/$required" ]] || {
    echo "Installed NoQuitLingo runtime is incomplete: $target" >&2
    exit 1
  }
done

if [[ "$install_source" == true ]]; then
  temporary_source=$(mktemp "$noquitlingo_root/.release-source.XXXXXX")
  trap 'rm -f -- "$temporary_source"' EXIT
  cp -- "$source_root/release-source" "$temporary_source"
  chmod 0644 "$temporary_source"
  mv -T -- "$temporary_source" "$release_source"
  trap - EXIT
fi

temporary_runtime="$noquitlingo_root/.active-runtime.tmp.$$"
rm -f -- "$temporary_runtime"
ln -s "runtimes/$selected_version" "$temporary_runtime"
mv -Tf -- "$temporary_runtime" "$active_runtime"

mkdir -p -- "$(dirname "$noquitlingo_bin")"
temporary_bin="$(dirname "$noquitlingo_bin")/.$(basename "$noquitlingo_bin").tmp.$$"
rm -f -- "$temporary_bin"
ln -s "$active_runtime/noquitlingo" "$temporary_bin"
mv -Tf -- "$temporary_bin" "$noquitlingo_bin"

if [[ "$selected_version" == "$version" ]]; then
  echo "Installed NoQuitLingo runtime $version."
else
  echo "Kept newer NoQuitLingo runtime $selected_version; supplied version was $version."
fi
