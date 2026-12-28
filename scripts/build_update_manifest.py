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
import tempfile
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator
import yaml

ROOT = Path(__file__).resolve().parents[1]

Channel = Literal["stable", "preview"]
Platform = Literal["windows", "macos", "linux", "android"]
DESKTOP_TARGETS = {
    "windows": ("x64", "nsis", "win-x64.exe"),
    "macos": ("arm64", "zip", "mac-arm64.zip"),
    "linux": ("x64", "deb", "linux-amd64.deb"),
}
Version = Annotated[
    str,
    Field(
        max_length=80,
        pattern=r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.[1-9][0-9]*)?$",
    ),
]
Build = Annotated[int, Field(strict=True, ge=1, le=2100000000)]
Highlights = dict[
    Annotated[str, Field(pattern=r"^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$", max_length=24)],
    Annotated[
        list[Annotated[str, Field(min_length=1, max_length=1000)]], Field(max_length=20)
    ],
]


class UpdateFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")
    size: int = Field(strict=True, gt=0, le=2147483647)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    sha512: str = Field(pattern=r"^[A-Za-z0-9+/]{86}==$", description="Base64 SHA-512")


def release_tag(platform: Platform, version: str) -> str:
    family = "mobile" if platform == "android" else "desktop"
    return f"{family}-v{version}"


class UpdateManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    platform: Platform
    arch: Literal["x64", "arm64", "universal"]
    distribution: Literal["nsis", "zip", "deb", "apk"]
    version: Version
    build: Build | None = None
    channel: Channel
    minimum_server_version: Version | None = None
    commit: str = Field(pattern=r"^[0-9a-f]{40}$")
    highlights: Highlights = Field(max_length=32)
    installer: UpdateFile
    assets: list[UpdateFile] = Field(max_length=4)

    @property
    def tag(self) -> str:
        return release_tag(self.platform, self.version)

    @model_validator(mode="after")
    def supported_target(self) -> Self:
        expected = (
            ("universal", "apk")
            if self.platform == "android"
            else DESKTOP_TARGETS[self.platform][:2]
        )
        if (self.arch, self.distribution) != expected:
            raise ValueError("Unsupported update target")
        return self

    @model_validator(mode="after")
    def verify_assets(self) -> Self:
        if (self.channel == "preview") != ("-beta." in self.version):
            raise ValueError("Version and release channel disagree")
        if (self.platform == "android") != (self.build is not None):
            raise ValueError("Only Android requires a build number")
        names = {f.name for f in self.assets}
        if len(names) != len(self.assets) or self.installer.name in names:
            raise ValueError("Duplicate release files")
        if self.platform != "android":
            suffix = DESKTOP_TARGETS[self.platform][2]
            installer = f"noquitlingo-desktop-{self.version}-{suffix}"
            required = (
                {installer + ".blockmap", "latest.yml"}
                if self.platform == "windows"
                else set()
            )
        else:
            installer = f"noquitlingo-android-v{self.version}-{self.build}.apk"
            required = {installer + ".sha256"}
        if self.installer.name != installer or names != required:
            raise ValueError("Unexpected release files")
        return self


def read_json(path: str):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def release_inputs(client: str, platform: str = "windows") -> tuple[str, dict]:
    if client == "desktop":
        config = read_json("apps/desktop/package.json")
        minimum = config.get("noquitlingo", {}).get("minimumServerVersion")
        arch, distribution, _ = DESKTOP_TARGETS[platform]
        target = dict(platform=platform, arch=arch, distribution=distribution)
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
    parser.add_argument("--platform", choices=DESKTOP_TARGETS)
    args = parser.parse_args()
    if args.platform and args.client != "desktop":
        parser.error("--platform is desktop-only")
    tag, inputs = release_inputs(args.client, args.platform or "windows")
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
        name = f"noquitlingo-desktop-{version}-{DESKTOP_TARGETS[inputs['platform']][2]}"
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
        if inputs["platform"] == "windows":
            assets = windows_assets(args.installer.parent, stage, installer, version)
        elif args.client == "desktop":
            assets = []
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
