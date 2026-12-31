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
arch=$(node -p 'process.arch')
case "$arch" in
  arm64) mach_arch=arm64 ;;
  x64) mach_arch=x86_64 ;;
  *) echo "Unsupported macOS architecture: $arch" >&2; exit 1 ;;
esac
dmg="release/noquitlingo-desktop-$version-mac-$arch.dmg"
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

# macOS can report /var/... via TMPDIR. Create the test profiles under
# its physical path so the backend's no-symlink scratch checks stay intact.
TMPDIR=$(cd "${TMPDIR:-/tmp}" && pwd -P)
export TMPDIR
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
for purpose in NSMicrophoneUsageDescription NSCameraUsageDescription; do
  [[ -n $(plutil -extract "$purpose" raw "$plist") ]]
done
resources="$app/Contents/Resources"
helpers=("$resources/backend/noquitlingo-backend" "$resources/backend/noquitlingo-dictionary-service" "$resources/mdict/darwin/$arch/mdict-host" "$resources/comic-ocr/darwin-$arch/comic-ocr")
for executable in "$app/Contents/MacOS/NoQuitLingo" "${helpers[@]}"; do
  [[ -x "$executable" ]]
  # Classic lipo treats every argument after -verify_arch as an architecture.
  lipo "$executable" -verify_arch "$mach_arch"
done
# electron-builder signs native libraries in Resources along with the app.
worker="$resources/podcast-transcriber/darwin-$arch"
for library in "$worker"/*.dylib "$worker"/node_modules/@transcribe-cpp/*/*.dylib "$worker"/node_modules/@koromix/*/*/*.node; do
  lipo "$library" -verify_arch "$mach_arch"
  if [[ "$1" == --release ]]; then
    verify_signer "$library"
  else
    codesign --verify --strict "$library"
  fi
done
codesign --verify --deep --strict "$app"
if [[ "$1" == --release ]]; then
  verify_signer "$app"
  codesign --display --entitlements - --xml "$app" > "$tmp/entitlements.plist"
  for device in audio-input camera; do
    [[ $(/usr/libexec/PlistBuddy -c "Print :com.apple.security.device.$device" "$tmp/entitlements.plist") == true ]]
  done
  for helper in "${helpers[@]}"; do verify_signer "$helper"; done
  # Squirrel.Mac consumes a ZIP, not the DMG. Archive the signed copy before
  # any probes launch it, with the notarization ticket for offline installs.
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  verify_signer "$app"
  spctl --assess --type execute "$app"
  ditto -c -k --sequesterRsrc --keepParent "$app" "${dmg%.dmg}.zip"
fi

"${helpers[0]}" --sqlite-runtime-probe
node --input-type=module - "$resources" "${helpers[0]}" "${helpers[1]}" <<'JS'
import { verifyPackagedSidecars } from './scripts/verify-packaged-sidecars.mjs';
import { verifyPackagedTranscriber } from './scripts/verify-packaged-transcriber.mjs';
const [, , resources, backendSidecar, dictionarySidecar] = process.argv;
verifyPackagedTranscriber(resources, 'darwin', process.arch);
await verifyPackagedSidecars({ backendSidecar, dictionarySidecar });
JS
export NOQUITLINGO_PACKAGED_TEST_EXECUTABLE="$app/Contents/MacOS/NoQuitLingo"
if [[ "$1" == --release ]]; then
  node scripts/packaged-client.e2e.mjs --official
else
  node scripts/packaged-client.e2e.mjs
fi
node scripts/local-recovery.e2e.mjs
echo "Verified $dmg ($1)"
