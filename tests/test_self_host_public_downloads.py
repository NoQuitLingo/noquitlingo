from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile

import pytest

from scripts import promote_self_host_release as promote
from scripts.build_self_host_downloads import build_downloads

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / "deploy" / "self-host"
ORIGIN = "https://github.com/NoQuitLingo/noquitlingo/releases"
POINTER = (
    "https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/main/"
    "deploy/self-host/stable-version"
)
RELEASE = f"{ORIGIN}/download/v1.2.3"


@pytest.fixture
def release_keys(tmp_path):
    if shutil.which("openssl") is None:
        pytest.skip("OpenSSL is required for release signing")
    private = tmp_path / "release.key"
    public = tmp_path / "release.pub"
    subprocess.run(
        ["openssl", "genpkey", "-algorithm", "ED25519", "-out", private], check=True
    )
    subprocess.run(
        ["openssl", "pkey", "-in", private, "-pubout", "-out", public], check=True
    )
    return private, public


def descriptor(
    directory: Path,
    arch: str,
    *,
    version="v1.2.3",
    pinned=True,
    app_repository="noquitlingo/app",
) -> Path:
    directory.mkdir()
    repositories = {
        "app": app_repository,
        "gateway": "noquitlingo/gateway",
        "postgres": "example/postgres",
    }
    images = {
        name: {
            "ref": f"docker.io/{repositories[name]}:{version}-{arch}"
            + ("@sha256:" + letter * 64 if pinned else ""),
            "image_id": "sha256:" + letter * 63 + "f",
        }
        for name, letter in zip(("app", "gateway", "postgres"), "abc", strict=True)
    }
    images["postgres"]["major"] = 17
    manifest = {
        "manifest_version": 2,
        "runtime_contract": "single-host-v1",
        "release": {
            "version": version,
            "source_commit": "1" * 40,
            "source_dirty": False,
            "created_at": "2026-01-01T00:00:00Z",
            "platform": f"linux/{arch}",
        },
        "runtime": {"minimum_noquitlingo_version": "1.0.0"},
        "images": images,
        "database": {"alembic_revision": "0123456789ab"},
    }
    (directory / "release-manifest.json").write_text(
        json.dumps(manifest), encoding="utf-8"
    )
    bootstrap = {
        "RELEASE_VERSION": version,
        "RELEASE_PLATFORM": f"linux/{arch}",
        "RUNTIME_CONTRACT": "single-host-v1",
        "MINIMUM_NOQUITLINGO_VERSION": "1.0.0",
        "APP_IMAGE_REF": images["app"]["ref"],
        "APP_IMAGE_ID": images["app"]["image_id"],
        "GATEWAY_IMAGE_REF": images["gateway"]["ref"],
        "GATEWAY_IMAGE_ID": images["gateway"]["image_id"],
        "DEFAULT_POSTGRES_IMAGE": images["postgres"]["ref"],
        "DEFAULT_POSTGRES_IMAGE_ID": images["postgres"]["image_id"],
        "POSTGRES_MAJOR": "17",
        "ALEMBIC_REVISION": "0123456789ab",
    }
    (directory / "release-bootstrap.env").write_text(
        "".join(f"{key}={value}\n" for key, value in bootstrap.items()),
        encoding="utf-8",
    )
    return directory


@pytest.fixture
def assets(tmp_path, release_keys):
    output = tmp_path / "assets"
    build_downloads(
        output,
        release_keys[0],
        [descriptor(tmp_path / arch, arch) for arch in ("amd64", "arm64")],
    )
    return output


def test_github_release_assets_are_complete_and_repeatable(
    tmp_path, assets, release_keys
):
    names = {
        "compose.yml",
        "noquitlingo-install.sh",
        "runtime.tar.gz",
        "release-linux-amd64.tar.gz",
        "release-linux-arm64.tar.gz",
        "stable",
    }
    assert {path.name for path in assets.iterdir()} == names | {"SHA256SUMS"}
    checksums = (assets / "SHA256SUMS").read_bytes()
    assert checksums == b"".join(
        f"{hashlib.sha256((assets / name).read_bytes()).hexdigest()}  {name}\n".encode()
        for name in sorted(names)
    )
    compose = (assets / "compose.yml").read_text(encoding="utf-8")
    assert "noquitlingo/app:v1.2.3" in compose
    assert "noquitlingo/gateway:v1.2.3" in compose
    assert "RELEASE_VERSION: v1.2.3" in compose
    archive = assets / "runtime.tar.gz"
    script = (assets / "noquitlingo-install.sh").read_text(encoding="utf-8")
    assert f"{ORIGIN}/download/v1.2.3/runtime.tar.gz" in script
    assert hashlib.sha256(archive.read_bytes()).hexdigest() in script
    assert "To install NoQuitLingo, run: sudo noquitlingo install" in script
    with tarfile.open(archive, "r:gz") as bundle:
        assert all(member.isfile() for member in bundle)
        trust = bundle.extractfile("release-source").read()
        assert trust.splitlines() == [
            ORIGIN.encode("ascii"),
            *release_keys[1].read_bytes().splitlines(),
        ]
        assert {
            "install-runtime.sh",
            "compose.guided.yml",
            "scripts/guided-install.sh",
            "scripts/guided-gateway.sh",
        } <= set(bundle.getnames())
        assert b"PRIVATE KEY" not in trust
    repeat = tmp_path / "repeat"
    build_downloads(repeat, release_keys[0], [tmp_path / "arm64", tmp_path / "amd64"])
    assert (repeat / "SHA256SUMS").read_bytes() == checksums
    with pytest.raises(ValueError, match="empty output"):
        build_downloads(
            assets, release_keys[0], [tmp_path / "amd64", tmp_path / "arm64"]
        )


def test_promote_verifies_public_files_against_the_trusted_channel(
    assets, release_keys, monkeypatch
):
    files = {path.name: path.read_bytes() for path in assets.iterdir()}
    release = {
        "tag_name": "v1.2.3",
        "id": 42,
        "immutable": True,
        "draft": False,
        "prerelease": False,
        "published_at": "2026-01-01T00:00:00Z",
        "assets": [
            {
                "name": name,
                "size": len(data),
                "state": "uploaded",
                "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
            }
            for name, data in files.items()
        ],
    }
    monkeypatch.setattr(promote, "download", lambda tag, name: files[name])
    published = promote.published_assets("v1.2.3", release, 42)
    with pytest.raises(ValueError, match="public key"):
        promote.verify_downloads("v1.2.3", "1" * 40, published)
    public = release_keys[1].read_bytes().replace(b"\r\n", b"\n")
    monkeypatch.setattr(
        promote, "PUBLIC_KEY_SHA256", hashlib.sha256(public).hexdigest()
    )
    promote.verify_downloads("v1.2.3", "1" * 40, published)
    with pytest.raises(ValueError, match="Wrong source"):
        promote.verify_downloads("v1.2.3", "2" * 40, published)
    files["stable"] += b"\n"
    with pytest.raises(ValueError, match="Public asset mismatch"):
        promote.published_assets("v1.2.3", release, 42)


def test_only_complete_published_stable_server_releases_are_eligible():
    release = {
        "tag_name": "v1.2.3",
        "id": 42,
        "draft": False,
        "prerelease": False,
        "immutable": True,
        "published_at": "2026-01-01T00:00:00Z",
        "assets": [],
    }
    for change in (
        {"draft": True},
        {"prerelease": True},
        {"immutable": False},
        {"id": 43},
    ):
        with pytest.raises(ValueError, match="published, immutable"):
            promote.published_assets("v1.2.3", release | change, 42)
    with pytest.raises(ValueError, match="asset set"):
        promote.published_assets("v1.2.3", release, 42)


def test_server_promotion_keeps_documented_downloads_in_sync(monkeypatch):
    monkeypatch.chdir(ROOT)
    current = (RUNTIME / "stable-version").read_text(encoding="ascii").strip()
    assert all(
        path.read_bytes() == data
        for path, data in promote.promotion_changes(current).items()
    )
    target = f"v{int(current[1:].split('.')[0]) + 1}.0.0"
    changes = promote.promotion_changes(target)
    assert changes[Path("deploy/self-host/stable-version")] == f"{target}\n".encode()
    for path in [*ROOT.glob("README*.md"), RUNTIME / "README.md"]:
        data = changes[path.relative_to(ROOT)]
        assert f"{ORIGIN}/download/{target}/noquitlingo-install.sh".encode() in data
        assert f"{ORIGIN}/download/{current}/".encode() not in data
        assert f"{ORIGIN}/latest".encode() not in data
        if path.parent == ROOT:
            assert f"{ORIGIN}/download/{target}/compose.yml".encode() in data
    for tag in ("mobile-v1.2.3", "desktop-v1.2.3", "v1.2.3-beta.1", "v0.0.0"):
        with pytest.raises(ValueError):
            promote.promotion_changes(tag)


@pytest.fixture
def runtime(tmp_path, assets):
    source = tmp_path / "runtime-source"
    with tarfile.open(assets / "runtime.tar.gz") as bundle:
        bundle.extractall(source, filter="data")
    return source


@pytest.mark.skipif(os.name == "nt", reason="The Runtime targets Linux")
def test_installer_moves_only_the_official_source_with_the_same_key(tmp_path, runtime):
    host = tmp_path / "host"
    host.mkdir()
    source = host / "release-source"
    expected = (runtime / "release-source").read_bytes()
    legacy = expected.replace(
        ORIGIN.encode(),
        b"https://raw.githubusercontent.com/NoQuitLingo/noquitlingo/refs/heads/self-host-downloads",
    )
    env = {
        "NOQUITLINGO_ROOT": str(host),
        "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin/cli"),
    }

    def install():
        return subprocess.run(
            ["bash", "install-runtime.sh"], cwd=runtime, env=env, capture_output=True
        )

    for other in (legacy.replace(b"NoQuitLingo/", b"another/"), legacy + b"changed\n"):
        source.write_bytes(other)
        assert install().returncode != 0
        assert source.read_bytes() == other
    source.write_bytes(legacy)
    result = install()
    assert result.returncode == 0, result.stderr
    assert source.read_bytes() == expected


@pytest.mark.skipif(os.name == "nt", reason="The Runtime targets Linux")
def test_packaged_guide_works_offline_without_reading_host_settings(tmp_path, runtime):
    host = tmp_path / "host"
    binary = tmp_path / "bin/noquitlingo"
    env = {"NOQUITLINGO_ROOT": str(host), "NOQUITLINGO_BIN_PATH": str(binary)}
    subprocess.run(["bash", "install-runtime.sh"], cwd=runtime, env=env, check=True)

    def guide():
        return subprocess.run(
            [str(binary), "guide"], env=env, text=True, capture_output=True, timeout=5
        )

    before = guide()
    assert before.returncode == 0, before.stderr
    assert not (host / "shared").exists()
    features, setup = before.stdout.split("Configure AI Services")
    assert re.findall(r"^  \d+\. (.+)$", features, re.M) == [
        "Text AI",
        "Live Assistant",
        "Podcast Clip & Transcription",
        "Podcast Subtitles",
        "Dictation",
    ]
    assert "API_KEY=" not in features
    assert f"sudoedit {host}/shared/.env" in setup
    assert "LLM_PRIMARY_BASE_URL=<your-api-base-url>" in setup
    assert "LIVE_ASSISTANT_ENABLED_MODELS=gpt-realtime-2.1-mini,gemini-4-live" in setup
    assert "ASR_MAIN_WORKSPACE_HOST=example-workspace.region.maas.aliyuncs.com" in setup
    assert (
        "sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app"
        in setup
    )

    # A pending deployment must not block help. Opening the FIFO for reading
    # would hang until the timeout, even if the CLI never prints its contents.
    (host / "shared/deployment").mkdir(parents=True)
    (host / "shared/deployment/pending.json").touch()
    os.mkfifo(host / "shared/.env")
    env["OPENAI_API_KEY"] = "fixture-must-not-leak"
    after = guide()
    assert after.returncode == 0, after.stderr
    assert not after.stderr
    assert after.stdout == before.stdout
    assert (host / "shared/.env").is_fifo()


def test_public_channel_requires_two_matching_digest_pinned_descriptors(
    tmp_path, release_keys
):
    amd = descriptor(tmp_path / "amd64", "amd64")
    arm_other_version = descriptor(tmp_path / "arm-other", "arm64", version="v1.2.4")
    arm_tag_only = descriptor(tmp_path / "arm-tag", "arm64", pinned=False)
    output = tmp_path / "assets"
    with pytest.raises(ValueError, match="same Release"):
        build_downloads(output, release_keys[0], [amd, arm_other_version])
    with pytest.raises(ValueError, match="immutable SHA-256"):
        build_downloads(output, release_keys[0], [amd, arm_tag_only])
    mixed = descriptor(tmp_path / "arm-mixed", "arm64", app_repository="example/app")
    with pytest.raises(ValueError, match="noquitlingo/app"):
        build_downloads(output, release_keys[0], [amd, mixed])
    assert not (output / "stable").exists()


@pytest.fixture
def shell(tmp_path):
    if os.name == "nt" or shutil.which("bash") is None:
        pytest.skip("The Runtime targets Linux")
    driver = tmp_path / "noquitlingo-library"
    code, entrypoint = (
        (RUNTIME / "noquitlingo").read_text(encoding="utf-8").rsplit('\nmain "$@"', 1)
    )
    assert not entrypoint.strip()
    driver.write_text(code + "\n", encoding="utf-8")
    host = tmp_path / "host"
    host.mkdir()

    def run(script, **extra):
        return subprocess.run(
            ["bash", "-c", 'source "$1"\n' + script, "bash", str(driver)],
            env=os.environ
            | {"NOQUITLINGO_ROOT": str(host), "NOQUITLINGO_RUNTIME_ROOT": str(RUNTIME)}
            | extra,
            cwd=tmp_path,
            capture_output=True,
            text=True,
            timeout=15,
        )

    return run, host


@pytest.fixture
def online(assets, runtime, shell):
    run, host = shell
    shutil.copyfile(runtime / "release-source", host / "release-source")

    # Substitute only transport and architecture; index verification uses real OpenSSL.
    def discover(arch, pointer=b"v1.2.3\n"):
        if pointer is not None:
            (assets / "stable-version").write_bytes(pointer)
        result = run(
            """
            uname() { [[ "$1" == -m ]]; printf '%s\\n' "$ARCH"; }
            curl() {
              while [[ "$1" != --output ]]; do shift; done
              printf '%s\\n' "$3" >> "$NOQUITLINGO_ROOT/requests"
              cp -- "$ASSETS/${3##*/}" "$2"
            }
            stage_release_descriptor '' "$NOQUITLINGO_ROOT"
            bootstrap_value "$STAGED_RELEASE" RELEASE_PLATFORM
            bootstrap_value "$STAGED_RELEASE" APP_IMAGE_REF
            """,
            ARCH=arch,
            ASSETS=str(assets),
        )
        return result, (host / "requests").read_text(encoding="utf-8").splitlines()

    return discover, assets, host


@pytest.mark.parametrize(
    ("machine", "platform", "pointer"),
    [("x86_64", "amd64", b"v1.2.3\n"), ("aarch64", "arm64", b"v1.2.3")],
)
def test_cli_selects_the_signed_descriptor_for_its_host(
    online, machine, platform, pointer
):
    discover, _, host = online
    result, requests = discover(machine, pointer)
    assert result.returncode == 0, result.stderr
    assert requests == [
        POINTER,
        f"{RELEASE}/stable",
        f"{RELEASE}/release-linux-{platform}.tar.gz",
    ]
    assert result.stdout.splitlines()[0] == f"linux/{platform}"
    assert f"app:v1.2.3-{platform}@sha256:" in result.stdout
    assert not list(host.glob(".release.*"))


def test_custom_source_discovers_its_own_stable_release(online):
    discover, _, host = online
    base = "https://example.org/releases"
    source = host / "release-source"
    source.write_bytes(source.read_bytes().replace(ORIGIN.encode(), base.encode()))
    result, requests = discover("x86_64", None)
    assert result.returncode == 0, result.stderr
    assert requests == [
        f"{base}/latest/download/stable",
        f"{base}/download/v1.2.3/release-linux-amd64.tar.gz",
    ]


@pytest.mark.parametrize(
    "pointer",
    [
        None,
        b"",
        b"1.2.3",
        b"v1.02.3",
        b"v1.2.3-rc1",
        b"v1.2.3/../other",
        b"v1.2.3\r\n",
        b"v1.2.3\n\n",
        b"v1.2.3\nv1.2.4",
        b"v1.2.3\x00",
    ],
)
def test_invalid_or_unavailable_pointer_stops_before_index_download(online, pointer):
    discover, _, host = online
    result, requests = discover("x86_64", pointer)
    assert result.returncode != 0
    message = (
        "Could not download" if pointer is None else "Invalid stable version pointer"
    )
    assert message in result.stderr
    assert requests == [POINTER]
    assert not list(host.glob(".release.*"))


def test_signed_tag_must_match_pointer_before_archive_download(online):
    discover, _, _ = online
    result, requests = discover("x86_64", b"v1.2.4\n")
    assert result.returncode != 0
    assert "does not match the stable version pointer" in result.stderr
    assert requests == [POINTER, f"{ORIGIN}/download/v1.2.4/stable"]


@pytest.mark.parametrize(
    ("asset", "message"),
    [
        ("stable", "Could not verify the release index"),
        (
            "release-linux-amd64.tar.gz",
            "did not match the signed index",
        ),
    ],
)
def test_tampered_downloads_do_not_become_a_release(online, asset, message):
    discover, assets, host = online
    path = assets / asset
    path.write_bytes(path.read_bytes() + b"\n")
    result, requests = discover("x86_64")
    assert result.returncode != 0
    assert message in result.stderr
    assert requests[-1] == f"{RELEASE}/{asset}"
    assert not (host / "current").exists()
    assert not list(host.glob(".release.*"))


def test_generated_install_settings_survive_release_staging(shell, tmp_path):
    run, host = shell
    result = run(
        """
        uname() { echo x86_64; }
        stage_release_descriptor "$DESCRIPTOR" "$NOQUITLINGO_ROOT"
        settings="$STAGE_PARENT/noquitlingo.env"
        generate_install_env "$settings"
        install_staged_release
        mv -- "$settings" "$NOQUITLINGO_ROOT/generated.env"
        """,
        DESCRIPTOR=str(descriptor(tmp_path / "local", "amd64")),
    )
    assert result.returncode == 0, result.stderr
    path = host / "generated.env"
    values = path.read_text(encoding="utf-8")
    password = re.search(r"^DB_PASSWORD='([0-9a-f]{64})'$", values, flags=re.M)
    secret = re.search(r"^SECRET_KEY='([0-9a-f]{64})'$", values, flags=re.M)
    assert password and secret and password.group(1) != secret.group(1)
    assert not result.stdout and not result.stderr
    assert path.stat().st_mode & 0o777 == 0o600
    assert "HTTP_BIND_ADDRESS=127.0.0.1\n" in values
    assert f"DATA_ROOT={host}/shared/data\n" in values
    assert "DB_USER=noquitlingo\n" in values
    assert "DB_NAME=noquitlingo\n" in values
    assert (host / "releases" / "v1.2.3" / "release-manifest.json").is_file()
    assert not list(host.glob(".release.*"))


def test_image_identity_does_not_accept_an_unpinned_store_digest(shell):
    run, _ = shell
    result = run("""
        expected="sha256:$(printf '%064d' 1)"
        pinned="sha256:$(printf '%064d' 2)"
        different="sha256:$(printf '%064d' 3)"
        image_identity_matches 'example/app:local' "$expected" "$expected"
        image_identity_matches "example/app@$pinned" "$expected" "$pinned"
        if image_identity_matches 'example/app:local' "$expected" "$pinned" ||
           image_identity_matches "example/app@$pinned" "$expected" "$different"; then
          exit 1
        fi
        """)
    assert result.returncode == 0, result.stderr
