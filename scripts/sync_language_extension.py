"""Pack language-core for the standalone extension, or check its committed pin."""

import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

import yaml

ROOT = Path(__file__).resolve().parents[1]
CORE = Path("packages/language-core")
PACKAGE = "@noquitlingo/language-core"
GENERATOR = "scripts/generate-language-core.py"
PIN = re.compile(r"file:vendor/noquitlingo-language-core-[\w.+-]+-[a-f0-9]{12}\.tgz")


def git(repo, *args):
    # A commit hook can receive a temporary GIT_INDEX_FILE. Honor it only in
    # the producer; inherited GIT_DIR must never redirect a sibling HEAD read.
    env = (
        None
        if repo == ROOT
        else {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    )
    return subprocess.check_output(["git", *args], cwd=repo, env=env)


def pnpm(directory, *args):
    executable = shutil.which("pnpm")
    if not executable:
        raise SystemExit("pnpm is required to package language-core.")
    subprocess.run([executable, *args], cwd=directory, check=True)


def pack_core(staged):
    # A fresh build excludes stale dist files. The source snapshot also lets
    # the generator check both runtimes without touching either checkout.
    inputs = [
        CORE.as_posix(),
        GENERATOR,
        ".python-version",
        "app/language_core/_generated.py",
        "LICENSE",
    ]
    extra = [] if staged else ["--others", "--exclude-standard"]
    files = git(ROOT, "ls-files", "-z", "--cached", *extra, "--", *inputs)
    scratch = ROOT / ".tmp"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch, prefix="language-pack-") as tmp:
        root = Path(tmp)
        for name in files.decode().split("\0"):
            if not name or (not staged and not (ROOT / name).is_file()):
                continue
            data = (
                git(ROOT, "cat-file", "blob", f":{name}")
                if staged
                else (ROOT / name).read_bytes()
            )
            dest = root / CORE / name if name == "LICENSE" else root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            # Normalize text checkouts (including the root license) across hosts.
            dest.write_bytes(data if b"\0" in data else data.replace(b"\r\n", b"\n"))
        subprocess.run([sys.executable, GENERATOR, "--check"], cwd=root, check=True)
        pnpm(root / CORE, "pack", "--pack-destination", tmp)
        (archive,) = root.glob("*.tgz")
        return archive.stem, archive.read_bytes()


def payload(data):
    # Ignore gzip/tar metadata differences between packing hosts, not files.
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        files = {}
        for entry in archive:
            if not entry.isfile() or entry.name in files:
                raise ValueError(f"Unexpected language package entry: {entry.name}")
            files[entry.name] = archive.extractfile(entry).read()
        return files


def read_pin(repo, revision=None):
    def read(path):
        return (
            git(repo, "cat-file", "blob", f"{revision}:{path}")
            if revision
            else (repo / path).read_bytes()
        )

    manifest = json.loads(read("package.json"))
    if manifest["name"] != "noquitlingo-browser-word-highlighter":
        raise ValueError(f"Not the NoQuitLingo extension: {repo}")
    spec = manifest["dependencies"][PACKAGE]
    if not PIN.fullmatch(spec):
        raise ValueError(f"Expected a checksum-named vendor archive for {PACKAGE}")
    data = read(spec.removeprefix("file:"))
    lock = yaml.safe_load(read("pnpm-lock.yaml"))
    dep = lock["importers"]["."]["dependencies"][PACKAGE]
    key = f"{PACKAGE}@{spec}"
    package = lock["packages"][key]
    resolution = package["resolution"]
    digest = hashlib.sha256(data).hexdigest()[:12]
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
    if not (
        spec
        == f"file:vendor/noquitlingo-language-core-{package['version']}-{digest}.tgz"
        and dep["specifier"] == dep["version"] == resolution["tarball"] == spec
        and resolution["integrity"] == integrity
        and key in lock["snapshots"]
    ):
        raise ValueError(
            "The extension package, vendor checksum and lockfile disagree."
        )
    return spec, data


def check_committed(repo, candidate):
    revision = git(repo, "rev-parse", "HEAD").decode().strip()
    spec, data = read_pin(repo, revision)
    if data != candidate and payload(data) != payload(candidate):
        raise ValueError(
            f"Extension HEAD {revision[:12]} still pins different language-core files ({spec})."
        )
    print(f"Language-core matches extension HEAD {revision[:12]}: {spec}")


def verify_extension(repo):
    pnpm(repo, "install", "--frozen-lockfile", "--offline")
    pnpm(
        repo,
        "exec",
        "vitest",
        "run",
        "tests/unit/core-highlighter.test.ts",
        "tests/unit/local-wordbook.test.ts",
        "tests/unit/noquitlingo-api.test.ts",
        "tests/unit/build-extension.test.ts",
    )


def sync(repo, stem, candidate):
    old, data = read_pin(repo)
    if data != candidate and payload(data) != payload(candidate):
        old_path = old.removeprefix("file:")
        previous = repo / old_path
        if git(
            repo,
            "status",
            "--porcelain",
            "--",
            "package.json",
            "pnpm-lock.yaml",
            old_path,
        ):
            raise ValueError(
                "Commit or set aside pending extension dependency edits before syncing."
            )
        digest = hashlib.sha256(candidate).hexdigest()[:12]
        filename = f"vendor/{stem}-{digest}.tgz"
        new = f"file:{filename}"
        manifest = repo / "package.json"
        lock = repo / "pnpm-lock.yaml"
        original, original_lock = manifest.read_bytes(), lock.read_bytes()
        if not PIN.fullmatch(new) or original.count(old.encode()) != 1:
            raise ValueError("Cannot safely replace the extension language-core pin.")
        archive = repo / filename
        with archive.open("xb") as output:
            output.write(candidate)
        try:
            manifest.write_bytes(original.replace(old.encode(), new.encode()))
            pnpm(repo, "install", "--lockfile-only", "--offline")
            if read_pin(repo) != (new, candidate):
                raise ValueError("pnpm did not pin the new package.")
            verify_extension(repo)
            previous.unlink()
        except BaseException:
            # Leave a clean pin that can be synced again after a failed test.
            manifest.write_bytes(original)
            lock.write_bytes(original_lock)
            archive.unlink()
            try:
                pnpm(repo, "install", "--frozen-lockfile", "--offline")
            except (OSError, subprocess.CalledProcessError):
                print(
                    "Restored the pin. Reinstall extension dependencies.",
                    file=sys.stderr,
                )
            raise
        print(f"Updated extension dependency: {new}", flush=True)
    else:
        print(
            f"Extension working tree already pins the current package: {old}",
            flush=True,
        )
        verify_extension(repo)
    print(
        f"Review and commit any vendor archive, package.json and pnpm-lock.yaml changes in {repo} FIRST."
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Compare the main Git index to the extension's committed HEAD without updating it.",
    )
    args = parser.parse_args()
    repo = Path(
        os.environ.get(
            "NOQUITLINGO_EXTENSION_DIR", ROOT.parent / "noquitlingo-browser-extension"
        )
    ).resolve()
    if not (repo / ".git").exists() or repo == ROOT:
        raise SystemExit(
            f"Missing extension checkout at {repo}. Set NOQUITLINGO_EXTENSION_DIR to its repository root."
        )
    try:
        stem, candidate = pack_core(args.check)
        if args.check:
            check_committed(repo, candidate)
        else:
            sync(repo, stem, candidate)
    except (
        ValueError,
        KeyError,
        OSError,
        tarfile.TarError,
        yaml.YAMLError,
        subprocess.CalledProcessError,
    ) as exc:
        hint = (
            "Run pnpm language:sync-extension and commit the extension changes first."
            if args.check
            else "Check the extension checkout and installed dependencies."
        )
        raise SystemExit(
            f"Language-core synchronization failed: {exc}\n{hint}"
        ) from exc


if __name__ == "__main__":
    main()
