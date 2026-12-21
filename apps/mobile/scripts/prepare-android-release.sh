#!/usr/bin/env bash
# EAS builds the direct APK on a fresh worker. Gradle compiles the dictionary
# reader from source for each Expo ABI; the archive contains no host binaries.
set -euo pipefail
if [[ ${EAS_BUILD_PLATFORM:-} != android || ${EAS_BUILD_PROFILE:-} != github-release ]]; then
  exit 0
fi

if ! command -v rustup >/dev/null; then
  # Bootstrap only on the official Linux x64 worker, from a pinned Rust release.
  [[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Install rustup on this build host.' >&2; exit 1; }
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  curl --fail --silent --show-error --retry 3 --proto '=https' \
    https://static.rust-lang.org/rustup/archive/1.28.2/x86_64-unknown-linux-gnu/rustup-init \
    -o "$dir/rustup-init"
  echo "20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c  $dir/rustup-init" | sha256sum --check
  chmod +x "$dir/rustup-init"
  "$dir/rustup-init" -y --no-modify-path --default-toolchain none
  export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
  set-env PATH "$PATH"
fi

rustup toolchain install 1.98.1 --profile minimal --no-self-update \
  --target aarch64-linux-android,armv7-linux-androideabi,i686-linux-android,x86_64-linux-android
