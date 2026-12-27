import pytest

from tests.helpers.postgres import postgres_test_url


def test_postgres_selection_is_explicit_and_shared(monkeypatch):
    monkeypatch.setenv(
        "NOQUITLINGO_TEST_POSTGRES_URL", "  postgresql+asyncpg://localhost/rehearsal  "
    )
    assert postgres_test_url() == "postgresql+asyncpg://localhost/rehearsal"


def test_unconfigured_opt_in_skips_but_required_rehearsal_fails(monkeypatch):
    monkeypatch.delenv("NOQUITLINGO_TEST_POSTGRES_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://production.example/application")
    monkeypatch.setenv("REVIEW_POSTGRES_TEST_URL", "postgresql://localhost/legacy_test")
    with pytest.raises(pytest.skip.Exception, match="NOQUITLINGO_TEST_POSTGRES_URL"):
        postgres_test_url()
    with pytest.raises(pytest.fail.Exception, match="NOQUITLINGO_TEST_POSTGRES_URL"):
        postgres_test_url(required=True)
