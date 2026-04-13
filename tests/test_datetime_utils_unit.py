from datetime import UTC, datetime, timedelta

from app.core.datetime_utils import (
    ensure_utc_datetime,
    normalize_instant_for_ordering,
    utc_now,
)


def test_utc_now_returns_aware_utc_datetime():
    value = utc_now()

    assert value.tzinfo is UTC
    assert value.utcoffset() == timedelta(0)


def test_ensure_utc_datetime_upgrades_naive_to_utc_aware():
    value = datetime(2026, 4, 13, 9, 30, 0)

    normalized = ensure_utc_datetime(value)

    assert normalized == datetime(2026, 4, 13, 9, 30, 0, tzinfo=UTC)


def test_ensure_utc_datetime_converts_aware_value_to_utc():
    value = datetime(2026, 4, 13, 17, 30, 0, tzinfo=UTC)

    normalized = ensure_utc_datetime(value)

    assert normalized == value


def test_normalize_instant_for_ordering_handles_none_and_mixed_inputs():
    naive = datetime(2026, 4, 13, 9, 30, 0)
    aware = datetime(2026, 4, 13, 9, 29, 0, tzinfo=UTC)

    values = [
        normalize_instant_for_ordering(None),
        normalize_instant_for_ordering(aware),
        normalize_instant_for_ordering(naive),
    ]

    assert all(value.tzinfo is UTC for value in values)
    assert values[2] > values[1] > values[0]
