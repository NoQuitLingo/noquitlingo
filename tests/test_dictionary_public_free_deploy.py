from pathlib import Path

import yaml


PUBLIC_FREE_COMPOSE = Path("deploy/docker-compose.dictionary-public-free.yml")
PUBLIC_FREE_ENV = Path("deploy/.env.dictionary-public-free.example")


def _public_free_service() -> dict:
    compose = yaml.safe_load(PUBLIC_FREE_COMPOSE.read_text(encoding="utf-8"))
    services = compose["services"]
    assert set(services) == {"dictionary-service"}
    return services["dictionary-service"]


def test_public_free_compose_uses_entry_only_profile_guardrails() -> None:
    service = _public_free_service()
    environment = service["environment"]

    assert environment["DICTIONARY_SERVICE_PROFILE"] == "public-free"
    assert environment["DICTIONARY_ARTIFACTS_DIR"] == (
        "/app/dictionary-artifacts/public-free"
    )
    assert environment["DICTIONARY_PUBLIC_SOURCE_IDS"] == (
        "${DICTIONARY_PUBLIC_SOURCE_IDS:-free_ecdict,free_wiktextract_en}"
    )
    assert environment["DICTIONARY_LOCAL_IMPORT_ENABLED"] == "false"
    assert environment["DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS"] == ""


def test_public_free_compose_does_not_mount_private_dictionary_resources() -> None:
    raw_compose = PUBLIC_FREE_COMPOSE.read_text(encoding="utf-8")
    service = _public_free_service()

    assert "../resources" not in raw_compose
    assert "/app/resources" not in raw_compose
    assert service["environment"]["DICTIONARY_BASE_DIR"] == "/app/empty-dictionaries"

    volumes = service["volumes"]
    assert volumes == [
        {
            "type": "bind",
            "source": (
                "${PUBLIC_DICTIONARY_ARTIFACTS_HOST_DIR:-"
                "../dictionary-artifacts/public-free}"
            ),
            "target": "/app/dictionary-artifacts/public-free",
            "read_only": True,
        }
    ]


def test_public_free_compose_enables_pressure_and_abuse_controls() -> None:
    service = _public_free_service()
    environment = service["environment"]

    assert environment["DICTIONARY_RATE_LIMIT_ENABLED"] == (
        "${DICTIONARY_RATE_LIMIT_ENABLED:-true}"
    )
    assert environment["DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS"] == (
        "${DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS:-/livez,/readyz,/healthz}"
    )
    assert environment["DICTIONARY_SOURCE_CONCURRENCY_LIMIT"] == (
        "${DICTIONARY_SOURCE_CONCURRENCY_LIMIT:-64}"
    )
    assert environment["DICTIONARY_WARMUP_WORDS"] == (
        "${DICTIONARY_WARMUP_WORDS:-hello,run,go,get,make,take,set,work,light,point,spring}"
    )


def test_public_free_compose_uses_readiness_probe_and_localhost_bind() -> None:
    service = _public_free_service()

    assert service["read_only"] is True
    assert service["security_opt"] == ["no-new-privileges:true"]
    assert service["cap_drop"] == ["ALL"]
    assert service["ports"] == [
        (
            "${DICTIONARY_PUBLIC_SERVICE_BIND:-127.0.0.1}:"
            "${DICTIONARY_PUBLIC_SERVICE_PORT:-8011}:8011"
        )
    ]
    assert service["healthcheck"]["test"] == [
        "CMD",
        "curl",
        "-f",
        "http://localhost:8011/readyz",
    ]


def test_public_free_env_example_documents_artifact_root_and_audit() -> None:
    env_example = PUBLIC_FREE_ENV.read_text(encoding="utf-8")

    assert (
        "PUBLIC_DICTIONARY_ARTIFACTS_HOST_DIR=../dictionary-artifacts/public-free"
        in env_example
    )
    assert "scripts/audit_public_dictionary_release.py" in env_example
    assert "DICTIONARY_PUBLIC_SOURCE_IDS=free_ecdict,free_wiktextract_en" in env_example
    assert "DICTIONARY_RATE_LIMIT_ENABLED=true" in env_example
