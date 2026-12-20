from pathlib import Path

import pytest
from sqlalchemy.engine import make_url

from scripts.run_mobile_learning_mutation_e2e import (
    SuiteError,
    assert_empty_progress,
    assert_persisted_clear_progress,
    build_isolated_environment,
    build_target_database_url,
    discover_fixture_source_id,
    generate_database_name,
    parse_postgres_admin_url,
    redact_database_url,
    require_owned_database_name,
)


def test_postgres_admin_url_is_normalized_without_reusing_configured_database():
    admin_url = parse_postgres_admin_url(
        "postgresql://runner:secret@127.0.0.1:5432/developer_data"
    )

    assert admin_url.drivername == "postgresql+asyncpg"
    assert admin_url.database == "postgres"
    assert admin_url.username == "runner"
    assert admin_url.password == "secret"

    database_name = generate_database_name("a1b2c3d4e5f6")
    target_url = build_target_database_url(admin_url, database_name)
    assert target_url.database == "lumoralingo_maestro_e2e_a1b2c3d4e5f6"
    assert target_url.password == "secret"


def test_postgres_admin_url_rejects_non_postgres_and_remote_hosts_by_default():
    with pytest.raises(SuiteError, match="must use PostgreSQL"):
        parse_postgres_admin_url("sqlite+aiosqlite:///developer.db")

    with pytest.raises(SuiteError, match="loopback"):
        parse_postgres_admin_url(
            "postgresql+asyncpg://runner:secret@database.internal:5432/testing"
        )

    remote = parse_postgres_admin_url(
        "postgresql://runner:secret@database.internal:5432/testing",
        allow_remote=True,
    )
    assert remote.host == "database.internal"


def test_owned_database_name_is_strictly_generated_and_cleanup_guarded():
    name = generate_database_name("0123456789ab")
    assert name == "lumoralingo_maestro_e2e_0123456789ab"
    assert require_owned_database_name(name) == name

    for unsafe_name in [
        "lumoralingo_practice",
        "lumoralingo_maestro_e2e_",
        "lumoralingo_maestro_e2e_not-hex",
        "lumoralingo_maestro_e2e_0123456789ab_extra",
        'lumoralingo_maestro_e2e_0123"; DROP DATABASE postgres; --',
    ]:
        with pytest.raises(SuiteError, match="owned database"):
            require_owned_database_name(unsafe_name)


def test_database_url_diagnostics_always_redact_password():
    url = make_url(
        "postgresql+asyncpg://runner:super-secret@localhost:5432/"
        "lumoralingo_maestro_e2e_0123456789ab"
    )

    rendered = redact_database_url(url)

    assert "super-secret" not in rendered
    assert "***" in rendered
    assert "lumoralingo_maestro_e2e_0123456789ab" in rendered


def test_isolated_environment_replaces_state_and_disables_external_providers(
    tmp_path: Path,
):
    target_url = make_url(
        "postgresql+asyncpg://runner:secret@localhost:5432/"
        "lumoralingo_maestro_e2e_0123456789ab"
    )
    inherited = {
        "DATABASE_URL": "postgresql://production.example/real",
        "CONTENT_ROOT": "/real/content",
        "USER_HOME": "/real/home",
        "LLM_PRIMARY_API_KEY": "primary-secret",
        "LLM_PRIMARY_BASE_URL": "https://primary.invalid/v1",
        "LLM_PRIMARY_MODEL": "model-a",
        "LLM_FALLBACK_API_KEY": "fallback-secret",
        "LLM_FALLBACK_MODEL": "model-b",
        "LLM_FALLBACK_EXTRA_BODY": '{"option":true}',
        "GEMINI_API_KEY": "gemini-secret",
        "GOOGLE_API_KEY": "google-secret",
        "DASHSCOPE_API_KEY": "dashscope-secret",
        "ELEVENLABS_API_KEY": "elevenlabs-secret",
        "DEEPGRAM_API_KEY": "deepgram-secret",
        "PODCAST_INDEX_API_SECRET": "podcast-secret",
        "ASR_VOICE_PROVIDER": "xfyun",
        "ASR_VOICE_ACCESS_KEY_SECRET": "synthetic-voice-secret",
        "ASR_VOICE_FEATURES": "dictation",
        "ASR_CLIP_API_KEY": "synthetic-clip-key",
        "asr_hidden_endpoint": "https://unexpected.invalid",
        "LUMORALINGO_ASR_PROCESS_ONLY": "0",
        "SOME_UNRELATED_VALUE": "preserved",
    }

    child = build_isolated_environment(
        inherited,
        database_url=target_url,
        run_root=tmp_path,
        auth_secret="run-only-auth-secret",
    )

    assert make_url(child["DATABASE_URL"]).database == target_url.database
    assert Path(child["CONTENT_ROOT"]) == tmp_path / "content"
    assert Path(child["USER_HOME"]) == tmp_path / "user-home"
    assert child["SECRET_KEY"] == "run-only-auth-secret"
    assert child["SOME_UNRELATED_VALUE"] == "preserved"
    for role in ("PRIMARY", "FALLBACK"):
        assert child[f"LLM_{role}_BASE_URL"] == child[f"LLM_{role}_MODEL"] == ""
        assert child[f"LLM_{role}_API_KEY"] == ""
        assert child[f"LLM_{role}_EXTRA_BODY"] == "{}"
    assert child["COLLOCATION_PREFETCH_MAX_CONCURRENT"] == "0"
    assert child["TRANSCRIPTION_SERVICE_API_KEYS"] == "[]"
    assert child["TRANSCRIPTION_LOCAL_ENGINE"] == "disabled"
    assert child["LUMORALINGO_ASR_PROCESS_ONLY"] == "1"
    assert not any(key.upper().startswith("ASR_") for key in child)
    assert child["PODCAST_AUTO_REFRESH_ENABLED"] == "false"
    assert child["PODCAST_DISCOVERY_ENABLED_PROVIDERS"] == '["apple"]'

    leaked = {
        key: value
        for key, value in child.items()
        if (
            key.endswith("_API_KEY")
            or key.endswith("_API_SECRET")
            or key.endswith("_ACCESS_TOKEN")
        )
        and value
    }
    assert leaked == {}
    assert child["GOOGLE_API_KEY"] == ""


def test_fixture_discovery_requires_one_capable_fixture_unit():
    catalog = {
        "source_type": "epub",
        "items": [
            {
                "id": "local-book-deterministic",
                "filename": "local-cache/mobile-e2e-reading-fixture.epub",
                "title": "mobile-e2e-reading",
            }
        ],
    }
    units = {
        "item_id": "local-book-deterministic",
        "units": [
            {
                "source_id": "epub:mobile-e2e-reading.epub:0",
                "sentence_count": 5,
                "capabilities": {"supports_sentence_study": True},
            }
        ],
    }

    assert discover_fixture_source_id(catalog, units) == (
        "epub:mobile-e2e-reading.epub:0"
    )

    with pytest.raises(SuiteError, match="exactly one"):
        discover_fixture_source_id({"items": []}, units)

    ambiguous = {"items": [catalog["items"][0], dict(catalog["items"][0])]}
    with pytest.raises(SuiteError, match="exactly one"):
        discover_fixture_source_id(ambiguous, units)

    unsupported = {
        **units,
        "units": [
            {
                **units["units"][0],
                "capabilities": {"supports_sentence_study": False},
            }
        ],
    }
    with pytest.raises(SuiteError, match="Sentence Study-capable"):
        discover_fixture_source_id(catalog, unsupported)


def test_progress_contract_requires_clean_precondition_and_exact_clear_mutation():
    source_id = "epub:mobile-e2e-reading.epub:0"
    empty = {
        "source_id": source_id,
        "studied_count": 0,
        "clear_count": 0,
        "unclear_count": 0,
        "current_index": 0,
    }
    persisted = {
        "source_id": source_id,
        "studied_count": 1,
        "clear_count": 1,
        "unclear_count": 0,
        "current_index": 1,
    }

    assert_empty_progress(empty, source_id)
    assert_persisted_clear_progress(persisted, source_id)

    with pytest.raises(SuiteError, match="empty Sentence Study progress"):
        assert_empty_progress(persisted, source_id)

    for key, bad_value in [
        ("studied_count", 2),
        ("clear_count", 0),
        ("unclear_count", 1),
        ("current_index", 0),
        ("source_id", "another-source"),
    ]:
        malformed = {**persisted, key: bad_value}
        with pytest.raises(SuiteError, match="persisted Clear mutation"):
            assert_persisted_clear_progress(malformed, source_id)
