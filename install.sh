#!/usr/bin/env bash
# Packaged as install.sh with a fixed Runtime URL and checksum. Do not run from source.
set -euo pipefail

archive_url='https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/self-host-downloads/runtime/noquitlingo-runtime-1.0.33.tar.gz'
archive_sha256='82fb5339073f0f63f5681488e51942a938944c97199a897749751907aa214f05'

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[[ "$archive_url" == https://* && "$archive_sha256" =~ ^[0-9a-f]{64}$ ]] || \
  fail "Use the published NoQuitLingo installer, not the source template."
[[ "$(uname -s)" == Linux ]] || fail "NoQuitLingo Runtime requires a Linux host."
case "$(uname -m)" in
  x86_64|amd64|aarch64|arm64) ;;
  *) fail "NoQuitLingo Runtime supports x86-64 and Arm64 Linux hosts." ;;
esac
[[ "$EUID" == 0 ]] || fail "Run this installer with sudo bash."
for command in curl tar gzip sha256sum flock; do
  command -v "$command" >/dev/null 2>&1 || fail "$command is required."
done

umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT HUP TERM
curl --disable --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --connect-timeout 10 --max-time 120 --max-filesize 2097152 --output "$work/runtime.tar.gz" "$archive_url" \
  || fail "Could not download the NoQuitLingo Runtime. Check your connection and try again."
( cd "$work" && printf '%s  runtime.tar.gz\n' "$archive_sha256" | sha256sum --check --status ) || \
  fail "The NoQuitLingo Runtime checksum did not match. Download a fresh copy of the installer."
mkdir "$work/runtime"
tar -xzf "$work/runtime.tar.gz" -C "$work/runtime" --no-same-owner --no-same-permissions
bash "$work/runtime/install-runtime.sh" "$work/runtime"
printf '\nTo install NoQuitLingo, run: sudo noquitlingo install\n'
