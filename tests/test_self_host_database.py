"""The App receives literal backend settings and only its own DB credential."""

import importlib.util
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest


SOURCE = Path(__file__).resolve().parents[1] / "deploy/self-host/scripts/database.py"
spec = importlib.util.spec_from_file_location("self_host_database", SOURCE)
database = importlib.util.module_from_spec(spec)
spec.loader.exec_module(database)


def configuration(**changes):
    values = {
        "DB_USER": "bootstrap_admin",
        "DB_PASSWORD": "administrator-only $ # ' value",
        "DB_NAME": "lumora",
        "SECRET_KEY": "application-only $ # ' value",
        "PODCAST_INDEX_API_SECRET": "provider-only $$$$ literal",
        "BACKUP_ROOT": "/private/backups",
        **changes,
    }
    return {"services": {"configuration": {"environment": values}}}


def read_env(path):
    return dict(
        line.split("=", 1) for line in path.read_text(encoding="utf-8").splitlines()
    )


def test_service_environments_isolate_credentials_and_reuse_role_passwords(tmp_path):
    fields = {
        "SECRET_KEY",
        "PODCAST_INDEX_API_SECRET",
        "DATABASE_URL",
        "DB_PASSWORD",
        "PGBACKREST_IMAGE",
        "PGBACKREST_SECRET",
    }
    document = configuration(
        PGBACKREST_IMAGE="tools:fixture", PGBACKREST_SECRET="repository-only-fixture"
    )
    database.render_environment(document, tmp_path, fields)
    credentials = json.loads((tmp_path / "roles.json").read_text(encoding="utf-8"))
    first = {
        name: (tmp_path / name).read_bytes()
        for name in (
            "app.env",
            "migrator.env",
            "backup.env",
            "admin.env",
            "recovery.env",
        )
    }
    database.render_environment(document, tmp_path, fields)
    assert all(
        (tmp_path / name).read_bytes() == content for name, content in first.items()
    )
    app = read_env(tmp_path / "app.env")
    migrator = read_env(tmp_path / "migrator.env")
    backup = read_env(tmp_path / "backup.env")
    admin = read_env(tmp_path / "admin.env")
    assert set(app) == {"SECRET_KEY", "PODCAST_INDEX_API_SECRET", "DATABASE_URL"}
    assert (
        app["SECRET_KEY"]
        == document["services"]["configuration"]["environment"]["SECRET_KEY"]
    )
    assert app["PODCAST_INDEX_API_SECRET"] == "provider-only $$ literal"
    assert urlsplit(app["DATABASE_URL"]).username == "lumora_runtime"
    assert set(migrator) == {"DATABASE_URL"}
    assert urlsplit(migrator["DATABASE_URL"]).username == "lumora_migrator"
    assert backup["PGUSER"] == "lumora_backup"
    assert admin["PGUSER"] == "bootstrap_admin"
    assert len(set(credentials["passwords"].values())) == 3
    assert admin["PGPASSWORD"] not in first["app.env"].decode()
    assert backup["PGPASSWORD"] not in first["app.env"].decode()
    assert credentials["passwords"]["migrator"] not in first["app.env"].decode()
    if os.name != "nt":
        assert tmp_path.stat().st_mode & 0o777 == 0o700
        assert all(path.stat().st_mode & 0o777 == 0o600 for path in tmp_path.iterdir())


@pytest.mark.parametrize(
    "changes",
    [
        {
            "DATABASE_URL": "postgresql+asyncpg://bootstrap_admin:secret@external:5432/lumora"
        },
        {"SECRET_KEY": "first\nsecond"},
    ],
)
def test_unrepresentable_configuration_is_rejected_before_publishing_files(
    tmp_path, changes
):
    with pytest.raises(ValueError):
        database.render_environment(configuration(**changes), tmp_path, {"SECRET_KEY"})
    assert list(tmp_path.iterdir()) == []


def test_settings_validation_aliases_are_kept_in_service_environment(tmp_path):
    from pydantic import AliasChoices, BaseModel, Field

    class BackendSettings(BaseModel):
        DEEPSEEK_MODEL_NAME: str = Field(
            default="default-model",
            validation_alias=AliasChoices("DEEPSEEK_MODEL_NAME", "MODEL_NAME"),
        )
        PREVIEW_DIAGNOSTICS_ENABLED: bool = Field(
            default=False,
            validation_alias=AliasChoices(
                "PREVIEW_DIAGNOSTICS_ENABLED", "READING_PREVIEW_DIAGNOSTICS_ENABLED"
            ),
        )

    database.render_environment(
        configuration(
            MODEL_NAME="configured-model", READING_PREVIEW_DIAGNOSTICS_ENABLED="true"
        ),
        tmp_path,
        database.settings_environment_names(BackendSettings),
    )
    actual = BackendSettings.model_validate(read_env(tmp_path / "app.env"))
    assert actual.DEEPSEEK_MODEL_NAME == "configured-model"
    assert actual.PREVIEW_DIAGNOSTICS_ENABLED is True


def test_service_environment_forwards_only_supported_aliyun_routing_setting(tmp_path):
    from app.config import Settings

    base_url = "https://test-workspace.ap-southeast-1.maas.aliyuncs.com/api/v1"
    database.render_environment(
        configuration(
            TRANSCRIPTION_ALIYUN_BASE_URL=base_url,
            DASHSCOPE_HTTP_BASE_URL="https://unused.invalid/api/v1",
        ),
        tmp_path,
        database.settings_environment_names(Settings),
    )
    app = read_env(tmp_path / "app.env")
    assert app["TRANSCRIPTION_ALIYUN_BASE_URL"] == base_url
    assert "DASHSCOPE_HTTP_BASE_URL" not in app


def test_older_app_rejects_configured_asr_before_publishing_environment(tmp_path):
    previous_fields = {"DATABASE_URL", "SECRET_KEY", "DASHSCOPE_API_KEY"}
    asr_key = {"ASR_RENDER_API_KEY": "fixture-only"}
    with pytest.raises(
        ValueError, match="The selected App does not support REALTIME_ASR"
    ):
        database.render_environment(
            configuration(REALTIME_ASR='{"use_profiles_for":["dictation"]}', **asr_key),
            tmp_path,
            previous_fields,
        )
    assert list(tmp_path.iterdir()) == []

    database.render_environment(
        configuration(DASHSCOPE_API_KEY="legacy-fixture", **asr_key),
        tmp_path,
        previous_fields,
    )
    app = read_env(tmp_path / "app.env")
    assert app["DASHSCOPE_API_KEY"] == "legacy-fixture"
    assert "REALTIME_ASR" not in app and "ASR_RENDER_API_KEY" not in app


def test_only_referenced_asr_keys_reach_app_settings(tmp_path, monkeypatch):
    from app.config import Settings
    from app.services.voice.realtime_caption.configured import (
        ConfiguredRealtimeCaptionProfileResolver,
    )

    endpoint = "wss://renderer-fixture.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"
    raw = json.dumps(
        {
            "default_profile": "selected",
            "use_profiles_for": ["dictation"],
            "profiles": {
                "selected": {
                    "provider": "fun_asr",
                    "model": "fixture-model",
                    "endpoint": endpoint,
                    "api_key_env": "ASR_RENDER_API_KEY",
                },
                "invalid-db-ref": {"api_key_env": "DB_PASSWORD"},
                "invalid-case-ref": {"api_key_env": "ASR_lower_API_KEY"},
            },
        }
    )
    database.render_environment(
        configuration(
            REALTIME_ASR=raw,
            ASR_RENDER_API_KEY="fixture $$ # literal",
            ASR_UNREFERENCED_API_KEY="unreferenced",
            ASR_lower_API_KEY="invalid",
        ),
        tmp_path,
        database.settings_environment_names(Settings),
    )
    app = read_env(tmp_path / "app.env")
    assert {name for name in app if name.startswith("ASR_")} == {"ASR_RENDER_API_KEY"}
    assert "DB_PASSWORD" not in app
    for service in ("admin", "migrator", "backup", "recovery"):
        env = read_env(tmp_path / f"{service}.env")
        assert not any(
            name.startswith("ASR_") or name == "REALTIME_ASR" for name in env
        )

    # Compose uses format: raw for the rendered file. The App receives these
    # bytes as its process environment without another dotenv parse.
    for name, value in app.items():
        monkeypatch.setenv(name, value)
    resolver = ConfiguredRealtimeCaptionProfileResolver(Settings(_env_file=None))
    route = resolver.resolve("fixture-user", "dictation")
    assert route.settings.destination == (endpoint, "fixture-model")
    assert route.settings.api_key == "fixture $ # literal"


def test_recovery_environment_limits_source_credentials_and_keeps_local_mode(tmp_path):
    values = {
        "AWS_ACCESS_KEY_ID": "source-access-fixture",
        "AWS_SECRET_ACCESS_KEY": "source-secret-fixture",
        "AWS_BUCKET_NAME": "source-bucket-fixture",
        "AWS_ENDPOINT_URL": "https://source.invalid",
        "AWS_REGION": "us-east-1",
        "CONTENT_STORAGE_BACKEND": "s3",
    }
    document = configuration(**values)
    fields = set(values) | {"SECRET_KEY", "PODCAST_INDEX_API_SECRET"}
    database.render_environment(document, tmp_path, fields)
    recovery = read_env(tmp_path / "recovery.env")
    assert recovery["PGUSER"] == "lumora_backup"
    assert {key: recovery[key] for key in values if key.startswith("AWS_")} == {
        key: value for key, value in values.items() if key.startswith("AWS_")
    }
    assert "SECRET_KEY" not in recovery
    assert "PODCAST_INDEX_API_SECRET" not in recovery
    assert "DATABASE_URL" not in recovery
    for _ in range(2):
        database.render_environment(document, tmp_path, fields, local_recovery=True)
        app = read_env(tmp_path / "app.env")
        assert app["CONTENT_STORAGE_BACKEND"] == "local"
        assert all(app[key] == "" for key in values if key.startswith("AWS_"))
        exported = read_env(tmp_path / "recovery.env")
        assert all(exported[key] == "" for key in values if key.startswith("AWS_"))
        assert exported["PGUSER"] == "lumora_backup"


def test_saved_credentials_cannot_silently_switch_databases(tmp_path):
    database.render_environment(configuration(), tmp_path, {"SECRET_KEY"})
    before = (tmp_path / "roles.json").read_bytes()
    with pytest.raises(ValueError):
        database.render_environment(
            configuration(DB_NAME="different"), tmp_path, {"SECRET_KEY"}
        )
    assert (tmp_path / "roles.json").read_bytes() == before
