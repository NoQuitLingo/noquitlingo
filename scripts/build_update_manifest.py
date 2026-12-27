# /// script
# requires-python = ">=3.13"
# dependencies = ["pydantic==2.13.4", "pyyaml==6.0.2"]
# ///
"""Preflight release inputs or stage one natively verified installer for Actions.

Run with uv. The workflows check the native version and signing identity before
staging; the Android build number is the versionCode read from that same APK.
"""

import argparse
import base64
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from pydantic import TypeAdapter
import yaml

ROOT = Path(__file__).resolve().parents[1]
# Use the wire contract without importing the backend ORM via app.models.
sys.path.insert(0, str(ROOT / "app/models/core"))
from update_schemas import (  # noqa: E402
    Highlights,
    UpdateFile,
    UpdateManifest,
    Version,
    release_tag,
)


def read_json(path: str):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def release_inputs(client: str) -> tuple[str, dict]:
    if client == "desktop":
        config = read_json("apps/desktop/package.json")
        minimum = config.get("noquitlingo", {}).get("minimumServerVersion")
        target = dict(platform="windows", arch="x64", distribution="nsis")
    else:
        config = read_json("apps/mobile/app.json")["expo"]
        if config["android"]["package"] != "com.noquitlingo.practice":
            raise ValueError("Expected the NoQuitLingo Android package")
        minimum = config.get("extra", {}).get("minimumServerVersion")
        target = dict(platform="android", arch="universal", distribution="apk")

    version = TypeAdapter(Version).validate_python(config["version"])
    tag = release_tag(target["platform"], version)
    official = os.getenv("GITHUB_EVENT_NAME") == "push"
    if official and os.environ["GITHUB_REF"] != f"refs/tags/{tag}":
        raise ValueError(f"Expected the exact source-version tag {tag}")
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", "HEAD"], cwd=ROOT, text=True
    ).strip()
    if commit != os.getenv("GITHUB_SHA", commit):
        raise ValueError("Checkout does not match the workflow commit")

    notes = [
        entry["highlights"]
        for entry in read_json("packages/shared/src/releaseNotes/releases.json")
        if entry["versions"].get(client) == version
    ]
    if len(notes) > 1 or (official and not notes):
        raise ValueError(f"Expected one release notes entry for {tag}")
    if not notes:
        print(f"Rehearsal without release notes for {tag}; tag builds require an entry")
    return tag, {
        **target,
        "version": version,
        "channel": "preview" if "-beta." in version else "stable",
        "minimum_server_version": TypeAdapter(Version | None).validate_python(minimum),
        "commit": commit,
        "highlights": TypeAdapter(Highlights).validate_python(
            notes[0] if notes else {}
        ),
    }


def describe(path: Path) -> UpdateFile:
    sha256 = hashlib.sha256()
    sha512 = hashlib.sha512()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            sha256.update(chunk)
            sha512.update(chunk)
    return UpdateFile(
        name=path.name,
        size=path.stat().st_size,
        sha256=sha256.hexdigest(),
        sha512=base64.b64encode(sha512.digest()).decode("ascii"),
    )


def verify_blockmap(path: Path, installer: Path) -> None:
    # electron-builder's external v2 map covers the complete NSIS file.
    with gzip.open(path, "rb") as stream:
        blockmap = json.load(stream)
    (file,) = blockmap["files"]
    if blockmap["version"] != "2" or file["offset"] != 0 or file["name"] != "file":
        raise ValueError("Unexpected Windows blockmap format")
    with installer.open("rb") as stream:
        for size, checksum in zip(file["sizes"], file["checksums"], strict=True):
            if not 0 < size <= 32768:
                raise ValueError("Invalid block size")
            chunk = stream.read(size)
            digest = hashlib.blake2b(chunk, digest_size=18).digest()
            if (
                len(chunk) != size
                or base64.b64encode(digest).decode("ascii") != checksum
            ):
                raise ValueError("Blockmap does not match installer bytes")
        if stream.read(1):
            raise ValueError("Blockmap does not cover the full installer")


def windows_assets(
    source: Path, stage: Path, installer: UpdateFile, version: str
) -> list[UpdateFile]:
    app_update = source / "win-unpacked/resources/app-update.yml"
    config = yaml.safe_load(app_update.read_bytes())
    if (
        config.get("provider") != "generic"
        or config.get("url")
        != f"https://github.com/NoQuitLingo/noquitlingo/releases/download/desktop-v{version}/"
        or config.get("channel") != "latest"
        or config.get("publisherName")
        or not config.get("updaterCacheDirName")
    ):
        raise ValueError("Expected an unsigned NSIS updater using the latest feed")

    # win.publish.channel is pinned to latest, including for beta versions.
    latest = stage / "latest.yml"
    shutil.copyfile(source / latest.name, latest)
    info = yaml.safe_load(latest.read_bytes())
    info.pop("releaseDate", None)
    if info != {
        "version": version,
        "files": [
            dict(url=installer.name, sha512=installer.sha512, size=installer.size)
        ],
        "path": installer.name,
        "sha512": installer.sha512,
    }:
        raise ValueError("Updater feed does not match the NSIS installer")

    blockmap = stage / f"{installer.name}.blockmap"
    shutil.copyfile(source / blockmap.name, blockmap)
    verify_blockmap(blockmap, stage / installer.name)
    return [describe(latest), describe(blockmap)]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("client", choices=("desktop", "android"))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Preflight before building")
    mode.add_argument("--output", type=Path, help="New directory for this bundle only")
    parser.add_argument("--installer", type=Path)
    parser.add_argument("--build", type=int, help="Verified Android versionCode")
    args = parser.parse_args()
    tag, inputs = release_inputs(args.client)
    version = inputs["version"]
    if args.check:
        print(f"{tag} ({inputs['channel']}) at {inputs['commit']}")
        if output := os.getenv("GITHUB_OUTPUT"):
            with open(output, "a", encoding="utf-8") as stream:
                stream.write(f"version={version}\ntag={tag}\n")
        return

    if not args.installer or (args.client == "android") != (args.build is not None):
        parser.error("Staging requires --installer and, for Android only, --build")
    if args.client == "desktop":
        name = f"noquitlingo-desktop-{version}-win-x64.exe"
        if args.installer.name != name:
            parser.error(f"Expected {name}")
    else:
        if args.installer.suffix != ".apk":
            parser.error("Expected an APK installer")
        name = f"noquitlingo-android-v{version}-{args.build}.apk"

    with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
        stage = Path(directory)
        shutil.copyfile(args.installer, stage / name)
        installer = describe(stage / name)
        if args.client == "desktop":
            assets = windows_assets(args.installer.parent, stage, installer, version)
        else:
            checksum = stage / f"{name}.sha256"
            checksum.write_bytes(f"{installer.sha256}  {name}\n".encode("ascii"))
            assets = [describe(checksum)]
        manifest = UpdateManifest(
            **inputs, build=args.build, installer=installer, assets=assets
        )
        (stage / "update-manifest.json").write_bytes(
            (manifest.model_dump_json(indent=2) + "\n").encode("utf-8")
        )
        stage.rename(args.output)
    print(f"Staged {manifest.tag}: {name} ({installer.size} bytes)")


if __name__ == "__main__":
    main()
