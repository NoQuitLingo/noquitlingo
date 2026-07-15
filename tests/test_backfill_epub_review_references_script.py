from pathlib import Path

import pytest

from scripts.backfill_epub_review_references import (
    parse_args,
    validate_legacy_database_name,
)


def test_backfill_cli_defaults_to_dry_run_and_requires_explicit_expectations():
    args = parse_args(
        [
            "--legacy-database-name",
            "review_recovery_20260715",
            "--snapshot",
            "v2.jsonl",
            "--snapshot",
            "v3.jsonl",
        ]
    )

    assert args.apply is False
    assert args.snapshots == [Path("v2.jsonl"), Path("v3.jsonl")]
    assert args.expected_unresolved_review_items == 0
    assert args.expected_unresolved_content_review_items == 0
    assert args.merge_pristine_content_review_conflicts is False


def test_backfill_cli_requires_explicit_pristine_conflict_merge_flag():
    args = parse_args(
        [
            "--legacy-database-name",
            "review_recovery_20260715",
            "--snapshot",
            "v2.jsonl",
            "--merge-pristine-content-review-conflicts",
        ]
    )

    assert args.merge_pristine_content_review_conflicts is True


def test_backfill_cli_rejects_current_or_unsafe_database_names():
    assert (
        validate_legacy_database_name(
            "review_recovery_20260715",
            current_database_name="lumoralingo",
        )
        == "review_recovery_20260715"
    )
    with pytest.raises(ValueError, match="must differ"):
        validate_legacy_database_name(
            "lumoralingo",
            current_database_name="lumoralingo",
        )
    with pytest.raises(ValueError, match="letters, digits, and underscores"):
        validate_legacy_database_name(
            "lumoralingo;drop database",
            current_database_name="lumoralingo",
        )
