#!/usr/bin/env python3
"""Build static Runtime and signed release assets without publishing them."""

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
BASE_URL = re.compile(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:/[A-Za-z0-9._-]+)*")
# X.509 SubjectPublicKeyInfo prefix for an Ed25519 public key (RFC 8410).
ED25519_SPKI = bytes.fromhex("302a300506032b6570032100")


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def write_asset(path: Path, content: bytes, *, immutable: bool = False) -> None:
    if immutable and path.exists():
        if path.read_bytes() != content:
            raise ValueError(
                f"Release asset already exists with different bytes: {path}"
            )
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        file.write(content)
    try:
        temporary.chmod(0o644)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def public_key_pem(key: Path) -> bytes:
    der = subprocess.check_output(
        ["openssl", "pkey", "-pubin", "-in", str(key), "-outform", "DER"]
    )
    if not der.startswith(ED25519_SPKI) or len(der) != len(ED25519_SPKI) + 32:
        raise ValueError("The release source needs an Ed25519 public key.")
    return (
        b"-----BEGIN PUBLIC KEY-----\n"
        + base64.b64encode(der)
        + b"\n-----END PUBLIC KEY-----\n"
    )


def build_runtime(source: Path, output: Path, base_url: str, public_key: Path) -> None:
    base_url = base_url.rstrip("/")
    if not BASE_URL.fullmatch(base_url) or any(
        part in {".", ".."} for part in base_url.split("/")
    ):
        raise ValueError(
            "The release base URL must be an HTTPS URL without a query or fragment."
        )
    version = (source / "runtime-version").read_text(encoding="utf-8").strip()
    if not RUNTIME_VERSION_RE.fullmatch(version):
        raise ValueError("Invalid Runtime version.")
    install_script = source / "install-public.sh"
    template = install_script.read_text(encoding="utf-8")
    if any(
        template.count(token) != 1 for token in ("@RUNTIME_URL@", "@RUNTIME_SHA256@")
    ):
        raise ValueError("Invalid public installer template.")
    files = {
        name: canonical_runtime_bytes((source / name).read_bytes())
        for name in (*INSTALLED_RUNTIME_FILES, "install-runtime.sh")
    }
    files["release-source"] = (
        base_url.encode("ascii") + b"\n" + public_key_pem(public_key)
    )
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
    data = stream.getvalue()
    asset = f"runtime/noquitlingo-runtime-{version}.tar.gz"
    install = template.replace("@RUNTIME_URL@", f"{base_url}/{asset}").replace(
        "@RUNTIME_SHA256@", sha256(data)
    )
    write_asset(output / asset, data, immutable=True)
    write_asset(output / "install.sh", install.encode("utf-8"))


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


def build_release(output: Path, key: Path, descriptors: list[Path]) -> None:
    if key.resolve().is_relative_to(output.resolve()):
        raise ValueError("Keep the private key outside the output directory.")
    assets = {}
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
        if platform in assets:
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
        files = manifest_path.read_bytes(), bootstrap_path.read_bytes()
        if any(len(content) > 65536 for content in files):
            raise ValueError(
                f"{platform}: Release descriptor exceeds the download limit."
            )
        assets[platform] = files

    if set(assets) != set(PLATFORMS) or identity is None:
        raise ValueError(
            "Supply one Release descriptor for each of linux/amd64 and linux/arm64."
        )
    version = identity[0]
    rows = ["noquitlingo-release-index-v1", version]
    for platform in PLATFORMS:
        manifest, bootstrap = assets[platform]
        rows.append(f"{platform} {sha256(manifest)} {sha256(bootstrap)}")
    signed = sign_index(("\n".join(rows) + "\n").encode("ascii"), key)
    for platform, (manifest, bootstrap) in assets.items():
        directory = output / "releases" / version / platform.replace("/", "-")
        write_asset(directory / "release-manifest.json", manifest, immutable=True)
        write_asset(directory / "release-bootstrap.env", bootstrap, immutable=True)
    # Advance the channel only after both versioned descriptors exist.
    write_asset(output / "stable", signed)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    runtime = subparsers.add_parser(
        "runtime", help="build the Runtime archive and install.sh"
    )
    runtime.add_argument("--output", type=Path, required=True)
    runtime.add_argument("--base-url", required=True)
    runtime.add_argument("--public-key", type=Path, required=True)
    release = subparsers.add_parser(
        "release", help="build both descriptors and sign the stable index"
    )
    release.add_argument("--output", type=Path, required=True)
    release.add_argument("--private-key", type=Path, required=True)
    release.add_argument("descriptors", nargs=2, type=Path, metavar="RELEASE_DIRECTORY")
    args = parser.parse_args()
    try:
        if args.command == "runtime":
            build_runtime(RUNTIME_SOURCE, args.output, args.base_url, args.public_key)
        else:
            build_release(args.output, args.private_key, args.descriptors)
    except (MetadataError, OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
