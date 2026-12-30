#!/usr/bin/env python3
"""Stage one self-host GitHub Release, without publishing it."""

from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import io
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

if __package__:
    from .self_host_metadata import (
        MetadataError,
        uses_official_images,
        validate_bootstrap,
        validate_release_manifest,
    )
    from .self_host_runtime import (
        INSTALLED_RUNTIME_FILES,
        RUNTIME_SOURCE,
        RUNTIME_VERSION_RE,
        canonical_runtime_bytes,
    )
else:
    from self_host_metadata import (
        MetadataError,
        uses_official_images,
        validate_bootstrap,
        validate_release_manifest,
    )
    from self_host_runtime import (
        INSTALLED_RUNTIME_FILES,
        RUNTIME_SOURCE,
        RUNTIME_VERSION_RE,
        canonical_runtime_bytes,
    )

PLATFORMS = ("linux/amd64", "linux/arm64")
PINNED_REF = re.compile(r"[a-z0-9][A-Za-z0-9._:/-]*@sha256:[0-9a-f]{64}")
RELEASES = "https://github.com/NoQuitLingo/noquitlingo/releases"
# X.509 SubjectPublicKeyInfo prefix for an Ed25519 public key (RFC 8410).
ED25519_SPKI = bytes.fromhex("302a300506032b6570032100")


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def public_key_pem(key: Path) -> bytes:
    der = subprocess.check_output(
        ["openssl", "pkey", "-in", str(key), "-pubout", "-outform", "DER"],
        stdin=subprocess.DEVNULL,
    )
    if not der.startswith(ED25519_SPKI) or len(der) != len(ED25519_SPKI) + 32:
        raise ValueError("The release source needs an Ed25519 public key.")
    return (
        b"-----BEGIN PUBLIC KEY-----\n"
        + base64.b64encode(der)
        + b"\n-----END PUBLIC KEY-----\n"
    )


def archive_bytes(files: dict[str, bytes]) -> bytes:
    stream = io.BytesIO()
    with gzip.GzipFile(fileobj=stream, mode="wb", mtime=0) as compressed:
        with tarfile.open(
            fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT
        ) as archive:
            for name, content in sorted(files.items()):
                info = tarfile.TarInfo(name)
                info.mode = 0o644
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))
    return stream.getvalue()


def runtime_assets(version: str, minimum: str, key: Path) -> dict[str, bytes]:
    runtime = (RUNTIME_SOURCE / "runtime-version").read_text(encoding="utf-8").strip()
    if not RUNTIME_VERSION_RE.fullmatch(runtime):
        raise ValueError("Invalid Runtime version.")
    if tuple(map(int, runtime.split("."))) < tuple(map(int, minimum.split("."))):
        raise ValueError(f"Release {version} requires Runtime >= {minimum}.")
    files = {
        name: canonical_runtime_bytes((RUNTIME_SOURCE / name).read_bytes())
        for name in (*INSTALLED_RUNTIME_FILES, "install-runtime.sh")
    }
    files["release-source"] = RELEASES.encode("ascii") + b"\n" + public_key_pem(key)
    data = archive_bytes(files)
    if len(data) > 2097152:
        raise ValueError("Runtime archive exceeds the installer download limit.")
    template = (RUNTIME_SOURCE / "install-public.sh").read_text(encoding="utf-8")
    if any(
        template.count(token) != 1 for token in ("@RUNTIME_URL@", "@RUNTIME_SHA256@")
    ):
        raise ValueError("Invalid public installer template.")
    # The installer can outlive this release's time as GitHub Latest.
    install = template.replace(
        "@RUNTIME_URL@", f"{RELEASES}/download/{version}/runtime.tar.gz"
    ).replace("@RUNTIME_SHA256@", sha256(data))
    return {"runtime.tar.gz": data, "noquitlingo-install.sh": install.encode("utf-8")}


def standalone_compose(version: str) -> bytes:
    template = Path("deploy/compose/compose.yml").read_text(encoding="utf-8")
    compose, count = re.subn(r"\$\{NOQUITLINGO_VERSION:-[^}]+\}", version, template)
    if count != 3 or "NOQUITLINGO_VERSION" in compose:
        raise ValueError("Unexpected standalone Compose version settings.")
    return compose.encode("utf-8")


def sign_index(index: bytes, key: Path) -> bytes:
    # Ed25519's one-shot OpenSSL interface requires a sized input file.
    with tempfile.TemporaryDirectory() as directory:
        document = Path(directory) / "index"
        document.write_bytes(index)
        signature = subprocess.check_output(
            [
                "openssl",
                "pkeyutl",
                "-sign",
                "-rawin",
                "-inkey",
                str(key),
                "-in",
                str(document),
            ],
            stdin=subprocess.DEVNULL,
        )
    if len(signature) != 64:
        raise ValueError("Sign the index with an Ed25519 private key.")
    return base64.b64encode(signature) + b"\n" + index


def build_downloads(output: Path, key: Path, descriptors: list[Path]) -> None:
    if key.resolve().is_relative_to(output.resolve()):
        raise ValueError("Keep the private key outside the output directory.")
    if output.exists() and any(output.iterdir()):
        raise ValueError("Use an empty output directory for each GitHub Release.")
    archives = {}
    identity = None
    for descriptor in descriptors:
        manifest_path = descriptor / "release-manifest.json"
        bootstrap_path = descriptor / "release-bootstrap.env"
        manifest = validate_release_manifest(manifest_path)
        bootstrap = validate_bootstrap(bootstrap_path, manifest)
        release = manifest["release"]
        if manifest["runtime_contract"] != "single-host-v1" or release["source_dirty"]:
            raise ValueError(
                "The online channel requires a clean single-host-v1 Release."
            )
        version = release["version"]
        if not RUNTIME_VERSION_RE.fullmatch(version.removeprefix("v")):
            raise ValueError("The stable channel requires a stable Release version.")
        platform = release["platform"]
        expected_identity = (
            version,
            release["source_commit"],
            bootstrap["MINIMUM_NOQUITLINGO_VERSION"],
            bootstrap["POSTGRES_MAJOR"],
            bootstrap["ALEMBIC_REVISION"],
        )
        if identity is not None and identity != expected_identity:
            raise ValueError("Both architectures must describe the same Release.")
        identity = expected_identity
        if platform in archives:
            raise ValueError(f"Duplicate {platform} Release descriptor.")
        if not uses_official_images(manifest["images"]):
            raise ValueError(
                f"{platform}: the public channel requires noquitlingo/app and noquitlingo/gateway."
            )
        for image in manifest["images"].values():
            if not PINNED_REF.fullmatch(image["ref"]):
                raise ValueError(
                    f"{platform}: online Release images must use immutable SHA-256 references."
                )
        files = {
            manifest_path.name: manifest_path.read_bytes(),
            bootstrap_path.name: bootstrap_path.read_bytes(),
        }
        if any(len(content) > 65536 for content in files.values()):
            raise ValueError(f"{platform}: Release descriptor exceeds the size limit.")
        archives[platform] = archive_bytes(files)
        if len(archives[platform]) > 65536:
            raise ValueError(f"{platform}: Release archive exceeds the download limit.")

    if set(archives) != set(PLATFORMS) or identity is None:
        raise ValueError(
            "Supply one Release descriptor for each of linux/amd64 and linux/arm64."
        )
    version, _, minimum, _, _ = identity
    assets = runtime_assets(version, minimum, key)
    assets["compose.yml"] = standalone_compose(version)
    rows = ["noquitlingo-release-index-v2", version]
    for platform in PLATFORMS:
        archive = archives[platform]
        rows.append(f"{platform} {sha256(archive)}")
        assets[f"release-{platform.replace('/', '-')}.tar.gz"] = archive
    assets["stable"] = sign_index(("\n".join(rows) + "\n").encode("ascii"), key)
    assets["SHA256SUMS"] = "".join(
        f"{sha256(data)}  {name}\n" for name, data in sorted(assets.items())
    ).encode("ascii")
    output.mkdir(parents=True, exist_ok=True)
    for name, data in assets.items():
        with (output / name).open("xb") as file:
            file.write(data)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--private-key", type=Path, required=True)
    parser.add_argument("descriptors", nargs=2, type=Path, metavar="RELEASE_DIRECTORY")
    args = parser.parse_args()
    try:
        build_downloads(args.output, args.private_key, args.descriptors)
    except (MetadataError, OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
