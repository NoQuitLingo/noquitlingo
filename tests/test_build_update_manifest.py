"""Build-time contract for the release bundles staged by GitHub Actions."""

import hashlib
import json
import tarfile
import zipfile

import pytest
from pydantic import ValidationError

from scripts import build_update_manifest as builder

DIGEST = dict(size=128, sha256="1" * 64, sha512="A" * 86 + "==")


def test_windows_manifest_requires_the_exact_installer_and_its_blockmap():
    name = "noquitlingo-desktop-1.3.0-beta.2-win-x64.exe"
    payload = dict(
        platform="windows",
        arch="x64",
        distribution="nsis",
        version="1.3.0-beta.2",
        channel="preview",
        commit="a" * 40,
        highlights={},
        installer=dict(name=name, **DIGEST),
        assets=[
            dict(name=name + ".blockmap", **DIGEST),
            dict(name="latest.yml", **DIGEST),
        ],
    )
    manifest = builder.UpdateManifest.model_validate(payload)
    assert manifest.tag == "desktop-v1.3.0-beta.2"
    assert json.loads(manifest.model_dump_json()) == {
        **payload,
        "build": None,
        "minimum_server_version": None,
    }
    payload["assets"][0]["name"] = name.replace("beta.2", "beta.1") + ".blockmap"
    with pytest.raises(ValidationError, match="Unexpected release files"):
        builder.UpdateManifest.model_validate(payload)


def test_android_manifest_binds_apk_and_checksum_to_the_mobile_release_build():
    name = "noquitlingo-android-v1.3.0-30-arm64-v8a.apk"
    payload = dict(
        platform="android",
        arch="arm64-v8a",
        distribution="apk",
        version="1.3.0",
        build=30,
        channel="stable",
        minimum_server_version="1.2.0",
        commit="a" * 40,
        highlights={"en-US": ["New release"]},
        installer=dict(name=name, **DIGEST),
        assets=[dict(name=name + ".sha256", **DIGEST)],
    )
    manifest = builder.UpdateManifest.model_validate(payload)
    assert manifest.tag == "mobile-v1.3.0"
    assert json.loads(manifest.model_dump_json()) == payload
    with pytest.raises(ValidationError, match="Unexpected release files"):
        builder.UpdateManifest.model_validate(payload | {"build": 31})
    with pytest.raises(ValidationError, match="Unexpected release files"):
        builder.UpdateManifest.model_validate(payload | {"arch": "x86_64"})
    with pytest.raises(ValidationError, match="Unsupported update target"):
        builder.UpdateManifest.model_validate(payload | {"arch": "x64"})


def test_android_release_stages_only_one_complete_signed_build(tmp_path, monkeypatch):
    inputs = dict(
        platform="android",
        distribution="apk",
        version="1.3.0",
        channel="stable",
        commit="a" * 40,
        highlights={},
    )
    abis = ["arm64-v8a", "armeabi-v7a", "x86_64"]
    archive = tmp_path / "artifacts.tar.gz"
    with tarfile.open(archive, "w:gz") as tar:
        for abi in reversed(abis):
            path = tmp_path / f"app-{abi}-release.apk"
            with zipfile.ZipFile(path, "w") as apk:
                for library in (
                    "reactnative",
                    "hermesvm",
                    "onnxruntime",
                    "noquitlingo_mdict_reader",
                ):
                    apk.writestr(f"lib/{abi}/lib{library}.so", b"library")
            tar.add(path, arcname=f"outputs/release/{path.name}")

    codes = {abi: 30 for abi in abis}

    def output(command, *, text):
        if command[0].name == "apksigner":
            return f"Signer #1 certificate SHA-256 digest: {builder.ANDROID_SIGNER}\n"
        return (
            f"package: name='com.noquitlingo.practice' versionCode='{codes.get(command[-1].stem, 30)}' versionName='1.3.0'\n"
            "uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'\n"
        )

    monkeypatch.setattr(builder.subprocess, "check_output", output)
    stage = tmp_path / "stage"
    stage.mkdir()
    document = builder.stage_android(archive, tmp_path, inputs, stage)
    assert document["schema"] == "noquitlingo.android.v1"
    assert [m["arch"] for m in document["targets"]] == abis
    for abi, target in zip(abis, document["targets"], strict=True):
        name = f"noquitlingo-android-v1.3.0-30-{abi}.apk"
        digest = hashlib.sha256(
            (tmp_path / f"app-{abi}-release.apk").read_bytes()
        ).hexdigest()
        assert target["installer"]["sha256"] == digest
        assert (
            stage / (name + ".sha256")
        ).read_bytes() == f"{digest}  {name}\n".encode()

    codes["arm64-v8a"] = 31
    with pytest.raises(ValueError, match="different version codes"):
        builder.stage_android(archive, tmp_path, inputs, tmp_path)
    with pytest.raises(ValueError, match="Expected only"):
        builder.verify_android_apk(
            tmp_path / "app-x86_64-release.apk", tmp_path, "1.3.0", "arm64-v8a"
        )


def test_tag_build_requires_exact_source_version_and_one_matching_notes_entry(
    monkeypatch,
):
    notes = []
    files = {
        "apps/desktop/package.json": {"version": "1.3.0-beta.2"},
        "packages/shared/src/releaseNotes/releases.json": notes,
    }
    monkeypatch.setattr(builder, "read_json", files.__getitem__)
    monkeypatch.setattr(builder.subprocess, "check_output", lambda *a, **kw: "a" * 40)
    monkeypatch.setenv("GITHUB_SHA", "a" * 40)
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")
    monkeypatch.setenv("GITHUB_REF", "refs/tags/desktop-v1.3.0")
    with pytest.raises(ValueError, match="exact source-version tag"):
        builder.release_inputs("desktop")

    monkeypatch.setenv("GITHUB_REF", "refs/tags/desktop-v1.3.0-beta.2")
    with pytest.raises(ValueError, match="one release notes entry"):
        builder.release_inputs("desktop")

    highlights = {"en-US": ["New preview"]}
    notes.append({"versions": {"desktop": "1.3.0-beta.2"}, "highlights": highlights})
    tag, inputs = builder.release_inputs("desktop")
    assert tag == "desktop-v1.3.0-beta.2"
    assert inputs["channel"] == "preview"
    assert inputs["highlights"] == highlights

    notes.append(notes[0])
    with pytest.raises(ValueError, match="one release notes entry"):
        builder.release_inputs("desktop")
