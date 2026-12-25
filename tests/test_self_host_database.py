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
    from app.config import Settings

    database.render_environment(
        configuration(READING_PREVIEW_DIAGNOSTICS_ENABLED="true"),
        tmp_path,
        database.settings_environment_names(Settings),
    )
    actual = Settings(_env_file=None, **read_env(tmp_path / "app.env"))
    assert actual.PREVIEW_DIAGNOSTICS_ENABLED is True


def test_older_app_rejects_configured_asr_before_publishing_environment(tmp_path):
    with pytest.raises(ValueError, match="does not support ASR profiles"):
        database.render_environment(
            configuration(
                ASR_MAIN_PROVIDER="deepgram",
                ASR_MAIN_FEATURES="clip",
                ASR_MAIN_API_KEY="fixture-only",
            ),
            tmp_path,
            {"DATABASE_URL", "SECRET_KEY"},
        )
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(
    "changes",
    [
        {"ASR_MAIN_TOKEN": "private-fixture"},
        {"ASR_OTHER_PROVIDER": "deepgram", "ASR_OTHER_FEATURES": "clip"},
    ],
)
def test_invalid_profiles_are_rejected_before_publishing_files(tmp_path, changes):
    from app.config import Settings

    with pytest.raises(ValueError) as error:
        database.render_environment(
            configuration(
                ASR_MAIN_PROVIDER="deepgram",
                ASR_MAIN_FEATURES="clip",
                ASR_MAIN_API_KEY="private-fixture",
                **changes,
            ),
            tmp_path,
            database.settings_environment_names(Settings),
        )
    assert "private-fixture" not in str(error.value)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("split_clip", [False, True], ids=["one-profile", "split-clip"])
def test_only_selected_asr_profiles_reach_the_app(tmp_path, monkeypatch, split_clip):
    from app.config import Settings
    from app.services.asr import resolve_asr_route

    workspace = "fixture.cn-beijing.maas.aliyuncs.com"
    features = "live_cc,podcast_alignment,dictation,podcast_transcription"
    short = {}
    if split_clip:
        short = {
            "ASR_SHORT_PROVIDER": "deepgram",
            "ASR_SHORT_FEATURES": "clip",
            "ASR_SHORT_API_KEY": "short-fixture",
        }
    else:
        features += ",clip"
    database.render_environment(
        configuration(
            USAGE_ENFORCEMENT="self_hosted",
            ASR_MAIN_PROVIDER="aliyun",
            ASR_MAIN_WORKSPACE_HOST=workspace,
            ASR_MAIN_FILE_HOST="dashscope.aliyuncs.com",
            ASR_MAIN_API_KEY="fixture $$ # literal",
            ASR_MAIN_FEATURES=features,
            ASR_IDLE_PROVIDER="deepgram",
            ASR_IDLE_API_KEY="unused-fixture",
            **short,
        ),
        tmp_path,
        database.settings_environment_names(Settings),
    )
    app = read_env(tmp_path / "app.env")
    assert not any(name.startswith("ASR_IDLE_") for name in app)
    assert "unused-fixture" not in app.values()
    assert "ASR_PROFILES" not in app
    for service in ("admin", "migrator", "backup", "recovery"):
        env = read_env(tmp_path / f"{service}.env")
        assert not any(name.startswith("ASR_") for name in env)

    # Compose loads app.env as raw process values, not as a second dotenv file.
    for name, value in app.items():
        monkeypatch.setenv(name, value)
    settings = Settings(_env_file=None)
    for feature in features.split(","):
        route = resolve_asr_route(settings, feature)
        assert route.provider == "aliyun"
        assert route.api_key == "fixture $ # literal"
        expected = (
            "dashscope.aliyuncs.com"
            if feature == "podcast_transcription"
            else workspace
        )
        assert urlsplit(route.endpoint).hostname == expected
    if split_clip:
        clip = resolve_asr_route(settings, "clip")
        assert clip.provider == "deepgram"
        assert clip.api_key == "short-fixture"


def test_app_does_not_reload_credentials_or_routes_from_dotenv(tmp_path, monkeypatch):
    from app.config import Settings
    from app.services.asr import resolve_asr_route

    image_env = tmp_path / "image.env"
    image_env.write_text(
        "ASR_SHORT_API_KEY=dotenv-fixture\n"
        "ASR_EXTRA_PROVIDER=local\nASR_EXTRA_FEATURES=podcast_transcription\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("ASR_SHORT_API_KEY", "ambient-fixture")
    database.render_environment(
        configuration(
            ASR_SHORT_PROVIDER="deepgram",
            ASR_SHORT_FEATURES="clip",
            ASR_SHORT_API_KEY="",
            DEEPGRAM_API_KEY="tts-only-fixture",
            USAGE_ENFORCEMENT="self_hosted",
        ),
        tmp_path,
        database.settings_environment_names(Settings),
    )
    app = read_env(tmp_path / "app.env")
    assert app["ASR_SHORT_API_KEY"] == ""
    assert app["DEEPGRAM_API_KEY"] == "tts-only-fixture"
    assert app["NOQUITLINGO_ASR_PROCESS_ONLY"] == "1"
    for name, value in app.items():
        monkeypatch.setenv(name, value)
    settings = Settings(_env_file=image_env)
    assert resolve_asr_route(settings, "clip") is None
    assert resolve_asr_route(settings, "podcast_transcription") is None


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
