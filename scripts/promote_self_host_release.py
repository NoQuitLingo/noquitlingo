#!/usr/bin/env python3
"""Verify one published server release and update only the local download pointers."""

from __future__ import annotations

import argparse
import base64
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile

if __package__:
    from .build_self_host_downloads import PLATFORMS, RELEASES, sha256
    from .self_host_runtime import RUNTIME_SOURCE, RUNTIME_VERSION_RE
else:
    from build_self_host_downloads import PLATFORMS, RELEASES, sha256
    from self_host_runtime import RUNTIME_SOURCE, RUNTIME_VERSION_RE

VERSION_FILE = RUNTIME_SOURCE / "stable-version"
# SHA-256 of the trusted public PEM in the reviewed v1.0.1 and v1.0.2 Runtimes.
# A release must not be able to introduce its own signing authority.
PUBLIC_KEY_SHA256 = "12ae70c0173cdad9951ff188602881c3d105ea7d37f2b3118d5b9cf0ce59ea5b"
ARCHIVES = {p: f"release-{p.replace('/', '-')}.tar.gz" for p in PLATFORMS}
INSTALLER = "noquitlingo-install.sh"
ASSETS = {
    "compose.yml",
    INSTALLER,
    "runtime.tar.gz",
    "stable",
    "SHA256SUMS",
    *ARCHIVES.values(),
}


def version_key(tag: str) -> tuple[int, ...]:
    if not tag.startswith("v") or not RUNTIME_VERSION_RE.fullmatch(tag[1:]):
        raise ValueError("Expected a stable server tag vX.Y.Z")
    return tuple(map(int, tag[1:].split(".")))


def download(tag: str, name: str) -> bytes:
    return subprocess.check_output(
        [
            "curl",
            "--disable",
            "--fail",
            "--silent",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-time",
            "90",
            "--retry",
            "2",
            "--retry-all-errors",
            "--max-filesize",
            "2097152" if name == "runtime.tar.gz" else "65536",
            f"{RELEASES}/download/{tag}/{name}",
        ],
    )


def published_assets(
    tag: str, release: dict, release_id: int | None
) -> dict[str, bytes]:
    version_key(tag)
    if (
        release["tag_name"] != tag
        or (release_id is not None and release["id"] != release_id)
        or release["draft"]
        or release["prerelease"]
        or not release["published_at"]
        or not release["immutable"]
    ):
        raise ValueError("Expected the published, immutable stable server release")
    assets = release["assets"]
    if len(assets) != len(ASSETS) or {a["name"] for a in assets} != ASSETS:
        raise ValueError("Unexpected server release asset set")
    files = {}
    for asset in assets:
        name = asset["name"]
        data = download(tag, name)
        if (
            asset["state"] != "uploaded"
            or not data
            or len(data) != asset["size"]
            or asset["digest"] != f"sha256:{sha256(data)}"
        ):
            raise ValueError(f"Public asset mismatch: {name}")
        files[name] = data
    return files


def member(data: bytes, name: str) -> bytes:
    # Never install or run anything from the candidate release in this job.
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        info = archive.getmember(name)
        if not info.isfile() or info.size > 65536:
            raise ValueError(f"Invalid release member: {name}")
        return archive.extractfile(info).read()


def verify_downloads(tag: str, commit: str, files: dict[str, bytes]) -> None:
    checksums = "".join(
        f"{sha256(files[name])}  {name}\n" for name in sorted(ASSETS - {"SHA256SUMS"})
    )
    if files["SHA256SUMS"] != checksums.encode():
        raise ValueError("Invalid SHA256SUMS")
    runtime = files["runtime.tar.gz"]
    origin, key = member(runtime, "release-source").split(b"\n", 1)
    if origin != RELEASES.encode() or sha256(key) != PUBLIC_KEY_SHA256:
        raise ValueError("Unexpected Runtime release source or public key")
    if (
        f"archive_url='{RELEASES}/download/{tag}/runtime.tar.gz'".encode()
        not in files[INSTALLER]
        or f"archive_sha256='{sha256(runtime)}'".encode() not in files[INSTALLER]
    ):
        raise ValueError("Installer does not pin the published Runtime")
    compose = files["compose.yml"].decode().splitlines()
    for value in (
        f"noquitlingo/app:{tag}",
        f"noquitlingo/gateway:{tag}",
        f"RELEASE_VERSION: {tag}",
    ):
        if not any(line.endswith(value) for line in compose):
            raise ValueError("Compose does not reference the published version")

    signature, index = files["stable"].split(b"\n", 1)
    rows = ["noquitlingo-release-index-v2", tag]
    for platform, name in ARCHIVES.items():
        rows.append(f"{platform} {sha256(files[name])}")
    if index != ("\n".join(rows) + "\n").encode():
        raise ValueError("Signed index does not match the tag and platform archives")
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        (folder / "key.pem").write_bytes(key)
        (folder / "index").write_bytes(index)
        (folder / "signature").write_bytes(base64.b64decode(signature, validate=True))
        subprocess.run(
            [
                "openssl",
                "pkeyutl",
                "-verify",
                "-pubin",
                "-inkey",
                "key.pem",
                "-rawin",
                "-in",
                "index",
                "-sigfile",
                "signature",
            ],
            cwd=folder,
            check=True,
        )
    for platform, name in ARCHIVES.items():
        release = json.loads(member(files[name], "release-manifest.json"))["release"]
        if (
            release["source_dirty"]
            or release["source_commit"] != commit
            or release["version"] != tag
            or release["platform"] != platform
        ):
            raise ValueError(f"Wrong source or target for {platform}")


def promotion_changes(tag: str) -> dict[Path, bytes]:
    current = VERSION_FILE.read_text(encoding="ascii").removesuffix("\n")
    if version_key(tag) < version_key(current):
        raise ValueError(f"Refusing to move stable backwards from {current} to {tag}")
    changes = {VERSION_FILE: f"{tag}\n".encode()}
    guided = RUNTIME_SOURCE / "README.md"
    for path in [*Path().glob("README*.md"), guided]:
        data = path.read_bytes()
        links = {f"download/{current}/{INSTALLER}": 1}
        if path == guided:
            links[f"tag/{current})"] = 1
        else:
            links[f"download/{current}/compose.yml"] = 3
        for suffix, expected in links.items():
            url = f"{RELEASES}/{suffix}".encode()
            if data.count(url) != expected:
                raise ValueError(f"Check the server download links in {path}")
            data = data.replace(url, url.replace(current.encode(), tag.encode()))
        changes[path] = data
    return changes


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--release-id", type=int)
    args = parser.parse_args()
    changes = promotion_changes(args.tag)
    commit = subprocess.check_output(
        ["git", "rev-parse", "--verify", f"refs/tags/{args.tag}^{{commit}}"], text=True
    ).strip()
    subprocess.run(["git", "merge-base", "--is-ancestor", commit, "HEAD"], check=True)
    release = json.loads(
        subprocess.check_output(
            ["gh", "api", f"repos/NoQuitLingo/noquitlingo/releases/tags/{args.tag}"]
        )
    )
    files = published_assets(args.tag, release, args.release_id)
    verify_downloads(args.tag, commit, files)
    for path, data in changes.items():
        if path.read_bytes() != data:
            path.write_bytes(data)
    print(f"Verified {args.tag} at {commit}; server download links ready.")


if __name__ == "__main__":
    main()
