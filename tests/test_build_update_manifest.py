"""Build-time contract for the release bundles staged by GitHub Actions."""

import json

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
    name = "noquitlingo-android-v1.3.0-30.apk"
    payload = dict(
        platform="android",
        arch="universal",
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
    with pytest.raises(ValidationError, match="Unsupported update target"):
        builder.UpdateManifest.model_validate(payload | {"arch": "x64"})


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
