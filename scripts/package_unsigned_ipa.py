"""Verify an unsigned iOS device build and stage a GitHub Release IPA, not an updater."""

import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def verify_bundle(bundle: Path, identifier: str, version: str) -> str:
    info = plistlib.loads((bundle / "Info.plist").read_bytes())
    if (
        info["CFBundleIdentifier"] != identifier
        or info["CFBundleShortVersionString"] != version
        or info["CFBundleSupportedPlatforms"] != ["iPhoneOS"]
    ):
        raise ValueError(f"Unexpected identity, version or platform: {bundle.name}")

    executable = bundle / info["CFBundleExecutable"]
    subprocess.run(["xcrun", "lipo", executable, "-verify_arch", "arm64"], check=True)
    signature = subprocess.run(["codesign", "-d", executable], capture_output=True)
    if (
        signature.returncode == 0
        or b"not signed at all" not in signature.stderr
        or (bundle / "_CodeSignature").exists()
    ):
        raise ValueError(f"Expected an unsigned executable: {bundle.name}")
    return info["CFBundleVersion"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="Release-iphoneos/NoQuitLingo.app")
    parser.add_argument("output", type=Path, help="New directory for IPA and checksum")
    args = parser.parse_args()
    app = args.app
    config = json.loads((ROOT / "apps/mobile/app.json").read_bytes())["expo"]
    version = config["version"]
    identifier = config["ios"]["bundleIdentifier"]
    extension = app / "PlugIns/NoQuitLingoLookup.appex"
    if list(app.rglob("*.appex")) != [extension] or any(app.rglob("*.mobileprovision")):
        raise ValueError(
            "Expected only the Share extension and no provisioning profiles"
        )
    build = verify_bundle(app, identifier, version)
    if verify_bundle(extension, f"{identifier}.lookup", version) != build:
        raise ValueError("Share extension build number differs from the app")
    if not (app / "main.jsbundle").stat().st_size:
        raise ValueError("Missing embedded release JavaScript")

    args.output.mkdir()
    ipa = args.output / f"noquitlingo-ios-v{version}-unsigned.ipa"
    with zipfile.ZipFile(ipa, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(app.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"Unexpected symlink in device app: {path.name}")
            archive.write(path, Path("Payload") / path.relative_to(app.parent))
    with zipfile.ZipFile(ipa) as archive:
        if archive.testzip() is not None:
            raise ValueError("IPA integrity check failed")
    with ipa.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    ipa.with_suffix(".ipa.sha256").write_text(
        f"{digest}  {ipa.name}\n", encoding="ascii"
    )
    print(f"{ipa.name}: {digest}")


if __name__ == "__main__":
    main()
