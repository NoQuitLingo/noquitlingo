#!/usr/bin/env bash
# Inspect a copy from the actual disk image, not electron-builder's staging app.
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-}" in
  --release) [[ "${CSC_NAME:-}" =~ ^[0-9A-F]{40}$ ]] || { echo 'Missing signing identity' >&2; exit 1; } ;;
  --rehearsal) ;;
  *) echo 'Expected --release or --rehearsal' >&2; exit 2 ;;
esac
version=$(node -p 'require("./package.json").version')
dmg="release/noquitlingo-desktop-$version-mac-arm64.dmg"
[[ -s "$dmg" ]] || { echo "Missing $dmg" >&2; exit 1; }

verify_signer() {
  codesign --verify --strict -R="anchor apple generic and certificate leaf = H\"$CSC_NAME\"" "$1"
  local details
  details=$(codesign --display --verbose=4 "$1" 2>&1)
  [[ "$details" == *'Authority=Developer ID Application:'* && "$details" == *'Timestamp='* ]] || {
    echo "Missing timestamped Developer ID signature: $1" >&2; exit 1;
  }
  if [[ "$1" != "$dmg" && "$details" != *'(runtime)'* ]]; then
    echo "Hardened runtime missing: $1" >&2; exit 1
  fi
}

hdiutil verify -quiet "$dmg"
if [[ "$1" == --release ]]; then
  verify_signer "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature "$dmg"
fi

tmp=$(mktemp -d)
mount="$tmp/volume"
app="$tmp/NoQuitLingo.app"
mounted=false
cleanup() {
  if $mounted; then hdiutil detach -quiet "$mount" || return 1; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -quiet -mountpoint "$mount" "$dmg"
mounted=true
ditto "$mount/NoQuitLingo.app" "$app"
hdiutil detach -quiet "$mount"
mounted=false

plist="$app/Contents/Info.plist"
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == com.noquitlingo.desktop ]]
[[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$version" ]]
resources="$app/Contents/Resources"
helpers=("$resources/backend/noquitlingo-backend" "$resources/backend/noquitlingo-dictionary-service" "$resources/mdict/darwin/arm64/mdict-host")
for executable in "$app/Contents/MacOS/NoQuitLingo" "${helpers[@]}"; do
  [[ -x "$executable" ]]
  lipo -verify_arch arm64 "$executable"
done
codesign --verify --deep --strict "$app"
if [[ "$1" == --release ]]; then
  verify_signer "$app"
  for helper in "${helpers[@]}"; do verify_signer "$helper"; done
  spctl --assess --type execute "$app"
fi

"${helpers[0]}" --sqlite-runtime-probe
node --input-type=module - "${helpers[0]}" "${helpers[1]}" <<'JS'
import { verifyPackagedSidecars } from './scripts/verify-packaged-sidecars.mjs';
const [, , backendSidecar, dictionarySidecar] = process.argv;
await verifyPackagedSidecars({ backendSidecar, dictionarySidecar });
JS
echo "Verified $dmg ($1)"
