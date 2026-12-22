"""The producer compares its index to a committed, independently usable pin."""

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile

import pytest

from scripts import sync_language_extension as language


def git(repo, *args):
    return subprocess.check_output(["git", *args], cwd=repo)


@pytest.fixture
def repo(tmp_path, monkeypatch):
    for key in list(os.environ):
        if key.startswith("GIT_"):
            monkeypatch.delenv(key)
    git(tmp_path, "init", "-q")
    git(tmp_path, "config", "user.name", "Pin Test")
    git(tmp_path, "config", "user.email", "pin@example.invalid")
    git(tmp_path, "config", "core.hooksPath", str(tmp_path / "empty-hooks"))
    git(tmp_path, "config", "commit.gpgSign", "false")
    return tmp_path


def test_pack_checks_the_hook_index_but_sync_uses_working_sources(repo, monkeypatch):
    monkeypatch.setattr(language, "ROOT", repo)
    monkeypatch.setenv("GIT_INDEX_FILE", str(repo / ".git" / "hook-index"))
    generator = repo / "scripts/generate-language-core.py"
    generator.parent.mkdir()
    generator.touch()
    source = repo / "packages/language-core/src/index.ts"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"staged\n")
    git(repo, "add", "scripts", "packages")
    source.write_bytes(b"working\r\n")

    def pack(directory, command, flag, destination):
        (Path(destination) / "snapshot.tgz").write_bytes(
            (directory / "src/index.ts").read_bytes()
        )

    monkeypatch.setattr(language, "pnpm", pack)
    assert language.pack_core(staged=True)[1] == b"staged\n"
    assert language.pack_core(staged=False)[1] == b"working\n"


def archive(content):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        entry = tarfile.TarInfo("package/dist/index.js")
        entry.size = len(content)
        tar.addfile(entry, io.BytesIO(content))
    return buffer.getvalue()


def write_lock(repo, spec, data):
    integrity = base64.b64encode(hashlib.sha512(data).digest()).decode()
    (repo / "pnpm-lock.yaml").write_text(f"""\
importers:
  .:
    dependencies:
      '@noquitlingo/language-core':
        specifier: {spec}
        version: {spec}
packages:
  '@noquitlingo/language-core@{spec}':
    resolution: {{integrity: sha512-{integrity}, tarball: {spec}}}
    version: 0.1.0
snapshots:
  '@noquitlingo/language-core@{spec}': {{}}
""")


def stage(repo, data):
    digest = hashlib.sha256(data).hexdigest()[:12]
    path = f"vendor/noquitlingo-language-core-0.1.0-{digest}.tgz"
    (repo / path).write_bytes(data)
    (repo / "package.json").write_text(
        json.dumps(
            {
                "name": "noquitlingo-browser-word-highlighter",
                "dependencies": {"@noquitlingo/language-core": f"file:{path}"},
            }
        )
    )
    write_lock(repo, f"file:{path}", data)
    git(repo, "add", "vendor", "package.json", "pnpm-lock.yaml")


@pytest.fixture
def extension(repo):
    (repo / "vendor").mkdir()
    stage(repo, archive(b"old"))
    git(repo, "commit", "-qm", "old pin")
    return repo


def test_extension_pin_requires_committed_archive_and_matching_lock(
    extension, monkeypatch
):
    candidate = archive(b"updated")
    stage(extension, candidate)
    # Hook-local Git variables must not redirect the sibling repository read.
    with monkeypatch.context() as hook:
        hook.setenv("GIT_DIR", str(extension / "different-repo"))
        with pytest.raises(ValueError, match="Extension HEAD"):
            language.check_committed(extension, candidate)
    git(extension, "commit", "-qm", "new pin")
    language.check_committed(extension, candidate)

    lock = extension / "pnpm-lock.yaml"
    lock.write_text(lock.read_text().replace("sha512-", "sha512-invalid"))
    git(extension, "commit", "-qam", "corrupt lock integrity")
    with pytest.raises(ValueError, match="lockfile"):
        language.check_committed(extension, candidate)


def test_failed_extension_tests_restore_the_clean_pin(extension, monkeypatch):
    candidate = archive(b"updated")

    def pnpm(repo, *args):
        if "--lockfile-only" in args:
            manifest = json.loads((repo / "package.json").read_bytes())
            spec = manifest["dependencies"]["@noquitlingo/language-core"]
            write_lock(repo, spec, candidate)
        elif "vitest" in args:
            raise subprocess.CalledProcessError(1, "vitest")

    monkeypatch.setattr(language, "pnpm", pnpm)
    with pytest.raises(subprocess.CalledProcessError, match="vitest"):
        language.sync(extension, "noquitlingo-language-core-0.1.0", candidate)
    assert not git(extension, "status", "--porcelain")
