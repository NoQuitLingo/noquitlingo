"""Explicit offline approval, exact inventory and safe operator failures."""

import logging

import pytest
from pydantic import ValidationError

from app.services.content.audiobook.transcript_migration import (
    TranscriptMigrationManifest,
)
from scripts import migrate_retained_transcripts as cli


def _dry():
    return [
        "--manifest",
        "reviewed.json",
        "--source-root",
        "sources",
        "--journal",
        "new-run",
    ]


def _item():
    return {
        "item_id": 1,
        "publication_id": "retained",
        "path": "book/original.srt",
        "policy": "local-subtitle-v1",
        "sha256": "a" * 64,
        "size_bytes": 0,
    }


def test_dry_run_is_the_default_and_does_not_acknowledge_mutation():
    args = cli.parse_args(_dry())
    assert not args.apply and not args.rollback and not args.acknowledge_offline
    assert args.expected_fingerprint is None
    assert args.manifest.name == "reviewed.json"


@pytest.mark.parametrize("mode", ["--apply", "--rollback"])
def test_mutation_uses_only_the_approved_journal(mode):
    args = cli.parse_args(
        [
            mode,
            "--journal",
            "run",
            "--expected-fingerprint",
            "b" * 64,
            "--acknowledge-offline",
        ]
    )
    assert args.source_root is None and args.manifest is None


@pytest.mark.parametrize(
    "values",
    [
        [],
        ["--journal", "private"],
        ["--apply", "--journal", "private"],
        ["--rollback", "--journal", "private", "--expected-fingerprint", "a" * 64],
        [
            "--apply",
            "--journal",
            "private",
            "--expected-fingerprint",
            "bad-private-value",
            "--acknowledge-offline",
        ],
        [*_dry(), "--acknowledge-offline"],
        [*_dry(), "--expected-fingerprint", "a" * 64],
        [
            *_dry(),
            "--apply",
            "--acknowledge-offline",
            "--expected-fingerprint",
            "a" * 64,
        ],
        ["--manifest", ".env", "--source-root", "private", "--journal", "private"],
    ],
)
def test_bad_arguments_never_echo_paths_or_unknown_values(values, capsys):
    with pytest.raises(SystemExit) as error:
        cli.parse_args(values)
    assert error.value.code == 2
    assert capsys.readouterr().err == "transcript_migration.invalid_arguments\n"


@pytest.mark.parametrize(
    "change",
    [
        {"item_id": True},
        {"item_id": "1"},
        {"item_id": 0},
        {"publication_id": ""},
        {"path": ""},
        {"policy": "latest"},
        {"policy": None},
        {"sha256": "a" * 63},
        {"sha256": "A" * 64},
        {"size_bytes": True},
        {"size_bytes": -1},
        {"size_bytes": "0"},
        {"newest": True},
    ],
)
def test_inventory_requires_exact_typed_controls(change):
    with pytest.raises(ValidationError):
        TranscriptMigrationManifest.model_validate(
            {
                "version": 1,
                "owner_id": 1,
                "items": [{**_item(), **change}],
            }
        )


def test_no_duplicate_publication_but_shared_file_is_explicitly_allowed():
    item = _item()
    with pytest.raises(ValidationError):
        TranscriptMigrationManifest.model_validate(
            {"version": 1, "owner_id": 1, "items": [item, item]}
        )
    parsed = TranscriptMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [item, {**item, "publication_id": "other-chapter"}],
        }
    )
    assert len(parsed.items) == 2 and parsed.items[0].path == parsed.items[1].path


@pytest.mark.parametrize(
    "exception,expected",
    [
        (RuntimeError("private://secret@host/path"), "operation_failed"),
        (KeyboardInterrupt(), "interrupted"),
    ],
)
def test_native_and_config_failures_remain_safe(
    monkeypatch, capsys, exception, expected
):
    async def fail(args):
        raise exception

    monkeypatch.setattr(cli, "run", fail)
    previous = logging.root.manager.disable
    try:
        assert cli.main(_dry()) == 1
        assert (
            capsys.readouterr().out
            == '{"code": "transcript_migration.' + expected + '"}\n'
        )
    finally:
        logging.disable(previous)
    assert logging.root.manager.disable == previous
