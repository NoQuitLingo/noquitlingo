# /// script
# requires-python = ">=3.13"
# dependencies = ["pydantic==2.13.4", "pyyaml==6.0.2"]
# ///
"""Preflight release inputs, stage a desktop installer or verify and stage the direct Android APKs."""

import argparse
import base64
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator
import yaml

ROOT = Path(__file__).resolve().parents[1]

Channel = Literal["stable", "preview"]
Platform = Literal["windows", "macos", "linux", "android"]
ANDROID_PACKAGE = "com.noquitlingo.practice"
ANDROID_SIGNER = "4825df4493a885f5f957b609bdcea97f64a51660fbef3088765ac4b7005dadae"
ANDROID_ABIS = ("arm64-v8a", "armeabi-v7a", "x86_64")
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
    arch: Literal["x64", "arm64", "arm64-v8a", "armeabi-v7a", "x86_64"]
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
        if self.platform == "android":
            supported = self.arch in ANDROID_ABIS and self.distribution == "apk"
        else:
            supported = (self.arch, self.distribution) == DESKTOP_TARGETS[
                self.platform
            ][:2]
        if not supported:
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
            installer = (
                f"noquitlingo-android-v{self.version}-{self.build}-{self.arch}.apk"
            )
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
        if config["android"]["package"] != ANDROID_PACKAGE:
            raise ValueError("Expected the NoQuitLingo Android package")
        minimum = config.get("extra", {}).get("minimumServerVersion")
        target = dict(platform="android", distribution="apk")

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


def verify_android_apk(path: Path, tools: Path, version: str, abi: str) -> int:
    # Pin the app signing certificate (not the Play AAB upload certificate).
    certificates = subprocess.check_output(
        [tools / "apksigner", "verify", "--print-certs", path], text=True
    )
    signers = re.findall(
        r"^Signer #\d+ certificate SHA-256 digest: (\w+)$", certificates, re.MULTILINE
    )
    if [s.lower() for s in signers] != [ANDROID_SIGNER]:
        raise ValueError(f"Unexpected APK signer for {abi}")
    metadata = subprocess.check_output(
        [tools / "aapt", "dump", "badging", path], text=True
    )
    package = re.search(
        r"^package: name='([^']+)' versionCode='([1-9]\d*)' versionName='([^']+)'",
        metadata,
        re.MULTILINE,
    )
    if (
        not package
        or package[1] != ANDROID_PACKAGE
        or package[3] != version
        or re.search(r"^application-debuggable", metadata, re.MULTILINE)
        or "uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'"
        not in metadata
    ):
        raise ValueError(f"Unexpected direct release identity or permissions for {abi}")
    with zipfile.ZipFile(path) as apk:
        architectures = {
            name.split("/")[1]
            for name in apk.namelist()
            if name.startswith("lib/") and name.endswith(".so")
        }
        if architectures != {abi}:
            raise ValueError(f"Expected only {abi} native code")
        for library in (
            "libreactnative.so",
            "libhermesvm.so",
            "libonnxruntime.so",
            "libnoquitlingo_mdict_reader.so",
        ):
            if apk.getinfo(f"lib/{abi}/{library}").file_size == 0:
                raise ValueError(f"Empty {abi} library: {library}")
        if apk.testzip() is not None:
            raise ValueError(f"Corrupt {abi} APK contents")
    return TypeAdapter(Build).validate_python(int(package[2]))


def stage_android(archive: Path, tools: Path, inputs: dict, stage: Path) -> dict:
    """Accept exactly one complete EAS build. Never extract archive paths or links."""
    expected = {f"app-{abi}-release.apk": abi for abi in ANDROID_ABIS}
    targets = {}
    build = None
    with tarfile.open(archive, "r|*") as bundle:
        for entry in bundle:
            if entry.isdir():
                continue
            abi = expected.pop(Path(entry.name).name, None)
            if not abi or not entry.isreg() or not 0 < entry.size <= 512 * 1024 * 1024:
                raise ValueError("Unexpected or duplicate EAS artifact")
            path = stage / f"{abi}.apk"
            with bundle.extractfile(entry) as src, path.open("xb") as dest:
                shutil.copyfileobj(src, dest)
            code = verify_android_apk(path, tools, inputs["version"], abi)
            if build is not None and code != build:
                raise ValueError("Android APKs have different version codes")
            build = code
            name = f"noquitlingo-android-v{inputs['version']}-{build}-{abi}.apk"
            installer = describe(path.rename(stage / name))
            checksum = stage / f"{name}.sha256"
            checksum.write_bytes(f"{installer.sha256}  {name}\n".encode("ascii"))
            targets[abi] = UpdateManifest(
                **inputs,
                arch=abi,
                build=build,
                installer=installer,
                assets=[describe(checksum)],
            ).model_dump()
    if expected:
        raise ValueError(f"Missing Android APKs: {', '.join(expected.values())}")
    return {
        "schema": "noquitlingo.android.v1",
        "targets": [targets[abi] for abi in ANDROID_ABIS],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("client", choices=("desktop", "android"))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Preflight before building")
    mode.add_argument("--output", type=Path, help="New directory for this bundle only")
    parser.add_argument("--installer", type=Path)
    parser.add_argument(
        "--apk-archive", type=Path, help="EAS additional build artifacts"
    )
    parser.add_argument(
        "--build-tools", type=Path, help="Android SDK build-tools directory"
    )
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

    android = args.client == "android"
    if android:
        if not args.apk_archive or not args.build_tools or args.installer:
            parser.error("Android requires --apk-archive and --build-tools")
    else:
        if not args.installer or args.apk_archive or args.build_tools:
            parser.error("Desktop requires --installer")
        name = f"noquitlingo-desktop-{version}-{DESKTOP_TARGETS[inputs['platform']][2]}"
        if args.installer.name != name:
            parser.error(f"Expected {name}")

    with tempfile.TemporaryDirectory(dir=args.output.parent) as directory:
        stage = Path(directory)
        if android:
            document = stage_android(args.apk_archive, args.build_tools, inputs, stage)
            payload = json.dumps(document, indent=2, ensure_ascii=False)
        else:
            shutil.copyfile(args.installer, stage / name)
            installer = describe(stage / name)
            assets = (
                windows_assets(args.installer.parent, stage, installer, version)
                if inputs["platform"] == "windows"
                else []
            )
            payload = UpdateManifest(
                **inputs, installer=installer, assets=assets
            ).model_dump_json(indent=2)
        (stage / "update-manifest.json").write_bytes((payload + "\n").encode("utf-8"))
        stage.rename(args.output)
    print(f"Staged {tag} in {args.output}")


if __name__ == "__main__":
    main()
