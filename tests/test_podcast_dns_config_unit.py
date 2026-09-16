import ipaddress

import pytest
from pydantic import ValidationError

from app.config import Settings


def test_trusted_dns_cidrs_default_to_empty(monkeypatch):
    monkeypatch.delenv("PODCAST_TRUSTED_DNS_CIDRS", raising=False)

    assert Settings(_env_file=None).PODCAST_TRUSTED_DNS_CIDRS == []


@pytest.mark.parametrize("source", ["environment", "dotenv"])
def test_trusted_dns_cidrs_load_json_array_from_environment(
    monkeypatch, tmp_path, source
):
    monkeypatch.delenv("PODCAST_TRUSTED_DNS_CIDRS", raising=False)
    value = '[" 198.18.0.0/16 ","198.19.0.0/16","2001:db8::/32","198.18.0.0/16"]'
    env_file = None
    if source == "environment":
        monkeypatch.setenv("PODCAST_TRUSTED_DNS_CIDRS", value)
    else:
        env_file = tmp_path / ".env"
        env_file.write_text(f"PODCAST_TRUSTED_DNS_CIDRS='{value}'\n", encoding="utf-8")

    settings = Settings(_env_file=env_file)

    assert settings.PODCAST_TRUSTED_DNS_CIDRS == [
        ipaddress.ip_network("198.18.0.0/16"),
        ipaddress.ip_network("198.19.0.0/16"),
        ipaddress.ip_network("2001:db8::/32"),
    ]


def test_trusted_dns_cidrs_accept_explicit_list_and_empty_json_array():
    settings = Settings(_env_file=None, PODCAST_TRUSTED_DNS_CIDRS=["198.18.0.0/15"])
    assert settings.PODCAST_TRUSTED_DNS_CIDRS == [ipaddress.ip_network("198.18.0.0/15")]
    assert (
        Settings(
            _env_file=None, PODCAST_TRUSTED_DNS_CIDRS="[]"
        ).PODCAST_TRUSTED_DNS_CIDRS
        == []
    )


@pytest.mark.parametrize(
    "value",
    [
        "",
        "198.18.0.0/16,198.19.0.0/16",
        '"198.18.0.0/15"',
        "{}",
        "null",
        '["198.18.0.0/15",]',
        '["198.18.0.0/15", "not-a-cidr"]',
        '["198.18.0.0/15", null]',
        '["198.18.0.0/15", 123]',
        '["198.18.0.0/15", true]',
        '["198.18.0.0/15", ""]',
        '["198.18.0.27"]',
        '["198.18.0.1/16"]',
        '["198.18.0.0/33"]',
        '["2001:db8::1/32"]',
        '["2001:db8::/129"]',
    ],
)
def test_trusted_dns_cidrs_reject_invalid_configuration_at_settings_load(
    monkeypatch, value
):
    monkeypatch.setenv("PODCAST_TRUSTED_DNS_CIDRS", value)

    with pytest.raises(ValidationError, match="PODCAST_TRUSTED_DNS_CIDRS"):
        Settings(_env_file=None)
