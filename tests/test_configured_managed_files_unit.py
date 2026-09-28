import pytest
from pydantic import ValidationError

from app.config import Settings
from app.services.core import configured_managed_files as configured
from app.services.core.managed_storage import StorageError
from tests.helpers.managed_storage import fake_s3


def settings(tmp_path, **overrides):
    return Settings(
        _env_file=None,
        **{
            "USER_HOME": tmp_path / "home",
            "CONTENT_ROOT": str(tmp_path / "content"),
            "AWS_ACCESS_KEY_ID": "",
            "AWS_SECRET_ACCESS_KEY": "",
            "AWS_BUCKET_NAME": "",
            "AWS_ENDPOINT_URL": "",
            "AWS_REGION": "",
            **overrides,
        },
    )


def no_session():
    pytest.fail("Construction must not access a database or provider")


@pytest.mark.asyncio
async def test_local_is_default_and_needs_no_s3_credentials(tmp_path):
    files = await configured.create_managed_files(settings(tmp_path), no_session)
    root = files.materializations.root
    assert files.storage.default == "local"
    assert files.storage.s3 is None
    assert root.exists()
    assert files.materializations.budget.used_bytes == 0
    assert files.workspaces.budget is files.materializations.budget
    workspace_root = files.workspaces.root
    assert workspace_root.exists()
    await files.aclose()
    assert not root.exists()
    assert not workspace_root.exists()


@pytest.mark.asyncio
async def test_s3_is_validated_only_when_selected_or_fully_configured(tmp_path):
    with pytest.raises(StorageError, match="storage.invalid_configuration"):
        await configured.create_managed_files(
            settings(tmp_path, CONTENT_STORAGE_BACKEND="s3"), no_session
        )
    assert not (tmp_path / "content").exists()
    files = await configured.create_managed_files(
        settings(tmp_path, AWS_BUCKET_NAME="unused-partial"), no_session
    )
    await files.aclose()


@pytest.mark.asyncio
async def test_s3_configuration_does_not_contact_provider_at_startup(
    tmp_path, monkeypatch
):
    store, provider = fake_s3()
    monkeypatch.setattr(configured, "S3ObjectStore", lambda config: store)
    files = await configured.create_managed_files(
        settings(
            tmp_path,
            CONTENT_STORAGE_BACKEND="s3",
            AWS_BUCKET_NAME="synthetic-bucket",
            AWS_ENDPOINT_URL="https://s3.example.invalid",
            AWS_ACCESS_KEY_ID="synthetic",
            AWS_SECRET_ACCESS_KEY="synthetic",
        ),
        no_session,
    )
    assert files.storage.default == "s3"
    assert provider.calls == []
    await files.aclose()
    assert provider.closed


@pytest.mark.asyncio
async def test_cache_configuration_failure_is_local_and_explicit(tmp_path):
    with pytest.raises(StorageError, match="storage.invalid_configuration"):
        await configured.create_managed_files(
            settings(
                tmp_path,
                CONTENT_STORAGE_MEMORY_BYTES=1,
                CONTENT_STORAGE_READ_CACHE_BYTES=2,
            ),
            no_session,
        )
    assert not (tmp_path / "content").exists()
    with pytest.raises(ValidationError):
        settings(tmp_path, CONTENT_STORAGE_BACKEND="unknown")
