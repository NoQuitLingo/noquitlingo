"""Release policy and the anonymous vs publisher HTTP boundary."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr, ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.api.routers.core.updates import router
from app.config import settings
from app.core.db import get_db
from app.models.core.update_schemas import UpdateCheckRequest, UpdateManifest
from app.services.core.update_selection import PublishedRelease, select_update

MIRROR = "NoQuitLingo/noquitlingo"
ANDROID = dict(platform="android", arch="universal", distribution="apk")
INSTALLED = dict(
    **ANDROID, installed_version="1.2.0", installed_build=20, deployment="self_hosted"
)


def release(version, build, minimum=None):
    name = f"noquitlingo-android-v{version}-{build}.apk"
    digest = dict(size=128, sha256="1" * 64, sha512="A" * 86 + "==")
    return PublishedRelease(
        UpdateManifest(
            **ANDROID,
            version=version,
            channel="preview" if "-beta." in version else "stable",
            build=build,
            commit="a" * 40,
            minimum_server_version=minimum,
            highlights={"en-US": [version]},
            installer=dict(name=name, **digest),
            assets=[dict(name=name + ".sha256", **digest)],
        ),
        MIRROR,
    )


def decision(*releases, **options):
    return select_update(
        UpdateCheckRequest(**(INSTALLED | options)),
        releases,
        default="stable",
        enabled=["stable", "preview"],
    )


def test_windows_manifest_requires_the_exact_installer_and_its_blockmap():
    name = "noquitlingo-desktop-1.3.0-beta.2-win-x64.exe"
    digest = dict(size=128, sha256="1" * 64, sha512="A" * 86 + "==")
    payload = dict(
        platform="windows",
        arch="x64",
        distribution="nsis",
        version="1.3.0-beta.2",
        channel="preview",
        commit="a" * 40,
        highlights={},
        installer=dict(name=name, **digest),
        assets=[
            dict(name=name + ".blockmap", **digest),
            dict(name="latest.yml", **digest),
        ],
    )
    assert UpdateManifest.model_validate(payload).tag == "desktop-v1.3.0-beta.2"
    payload["assets"][0]["name"] = name.replace("beta.2", "beta.1") + ".blockmap"
    with pytest.raises(ValidationError, match="Unexpected release files"):
        UpdateManifest.model_validate(payload)


def test_newest_compatible_release_and_notes_respect_channel_and_server():
    releases = [
        release("1.5.0", 50, "1.4.0"),
        release("1.3.0", 30),
        release("1.4.1-beta.2", 42),
        release("1.4.0", 40, "1.3.0"),
        release("1.4.1-beta.10", 43),
    ]
    stable = decision(*releases, backend_version="v1.3.1-native.1")
    assert stable.latest_version == "1.5.0"
    assert stable.latest_minimum_server_version == "1.4.0"
    assert stable.recommended.version == "1.4.0"
    assert [note.version for note in stable.notes] == ["1.4.0", "1.3.0"]
    preview = decision(*releases, backend_version="1.3.0", channel="preview")
    assert preview.recommended.version == "1.4.1-beta.10"
    assert (
        decision(
            *releases, backend_version="1.4.0", channel="preview"
        ).recommended.version
        == "1.5.0"
    )


def test_only_an_actionable_known_client_floor_requires_installation():
    candidate = release("1.3.0", 30)
    floor = dict(minimum_client_version="1.3.0")
    assert decision(candidate, backend_version="1.0.0", **floor).mandatory
    assert not decision(candidate, backend_version="unknown", **floor).mandatory
    blocked = decision(
        candidate, backend_version="1.0.0", minimum_client_version="1.4.0"
    )
    assert blocked.status == "client_too_old"
    assert blocked.recommended is None and not blocked.mandatory


def test_android_manifest_rejects_an_apk_and_checksum_for_another_build():
    payload = release("1.3.0", 30).manifest.model_dump()
    payload["build"] = 31
    with pytest.raises(ValidationError, match="Unexpected release files"):
        UpdateManifest.model_validate(payload)


def test_android_requires_both_newer_version_and_increasing_build():
    assert decision(release("1.3.0", 20)).recommended is None
    assert decision(release("1.1.0", 21)).recommended is None
    stable = release("1.3.0", 32)
    back_from_preview = decision(
        stable, installed_version="1.3.0-beta.2", installed_build=31
    )
    assert back_from_preview.recommended.version == "1.3.0"


@pytest.mark.asyncio
async def test_publication_requires_separate_authority_and_never_reuses_a_withdrawn_build(
    db_session, monkeypatch
):
    app = FastAPI()
    app.include_router(router)
    # A rejected request must roll back its own work, not earlier publications
    # inside the test fixture's outer rollback transaction.
    sessions = async_sessionmaker(
        db_session.bind, join_transaction_mode="create_savepoint"
    )

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    key = "test-only-" * 4
    monkeypatch.setattr(settings, "UPDATE_PUBLISHER_KEY", SecretStr(key))
    monkeypatch.setattr(settings, "UPDATE_CENTER_ENABLED", False)
    headers = {"Authorization": f"Bearer {key}", "X-Update-Mirror": MIRROR}
    payload = release("1.3.0", 30).manifest.model_dump()
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test/api/updates/"
    ) as client:
        assert (await client.post("check", json=INSTALLED)).status_code == 404
        monkeypatch.setattr(settings, "UPDATE_CENTER_ENABLED", True)
        assert (await client.post("publish", json=payload)).status_code == 401
        wrong_mirror = headers | {"X-Update-Mirror": "example/unrelated"}
        assert (
            await client.post("preflight", json=payload, headers=wrong_mirror)
        ).status_code == 409
        assert (await client.post("preflight", json=payload, headers=headers)).json()[
            "status"
        ] == "ready"
        assert (await client.post("check", json=INSTALLED)).json()[
            "recommended"
        ] is None
        for _ in range(2):
            assert (await client.post("publish", json=payload, headers=headers)).json()[
                "status"
            ] == "active"
        conflict = payload | {"commit": "b" * 40}
        assert (
            await client.post("publish", json=conflict, headers=headers)
        ).status_code == 409
        offer = (await client.post("check", json=INSTALLED)).json()["recommended"]
        assert offer["installer"]["fallback_url"] == (
            "https://github.com/NoQuitLingo/noquitlingo/releases/download/android-v1.3.0/noquitlingo-android-v1.3.0-30.apk"
        )
        withdrawn = await client.post(
            "withdraw", json={"tag": "android-v1.3.0"}, headers=headers
        )
        assert withdrawn.json()["status"] == "withdrawn"
        assert (await client.post("check", json=INSTALLED)).json()[
            "recommended"
        ] is None
        assert (
            await client.post("publish", json=payload, headers=headers)
        ).status_code == 409
        preview = release("1.4.0-beta.1", 29).manifest.model_dump()
        assert (
            await client.post("preflight", json=preview, headers=headers)
        ).status_code == 409
