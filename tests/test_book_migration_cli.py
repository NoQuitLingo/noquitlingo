"""Operator arguments are explicit, finite and never echo private input."""

import logging

import pytest
from pydantic import ValidationError

from app.services.content.core.book_migration import BookMigrationManifest
from scripts import migrate_retained_books as cli


def test_default_is_explicit_new_dry_run():
    args = cli.parse_args(
        [
            "--manifest",
            "inventory.json",
            "--source-root",
            "sources",
            "--journal",
            "new-run",
        ]
    )
    assert not args.apply and not args.rollback
    assert args.manifest.name == "inventory.json"


@pytest.mark.parametrize("mode", ["--apply", "--rollback"])
def test_apply_and_rollback_require_same_reviewed_journal(mode):
    args = cli.parse_args(
        [
            mode,
            "--journal",
            "reviewed",
            "--acknowledge-offline",
            "--expected-fingerprint",
            "a" * 64,
        ]
    )
    assert args.manifest is args.source_root is None


@pytest.mark.parametrize(
    "values",
    [
        [],
        ["--journal", "private-run"],
        ["--apply", "--journal", "private-run"],
        ["--rollback", "--journal", "private-run", "--expected-fingerprint", "a" * 64],
        [
            "--apply",
            "--journal",
            "private-run",
            "--expected-fingerprint",
            "a" * 64,
            "--acknowledge-offline",
            "--manifest",
            "private.json",
        ],
        ["--manifest", ".env", "--source-root", "private", "--journal", "private-run"],
        [
            "--manifest",
            "private.json",
            "--source-root",
            "private",
            "--journal",
            "private-run",
            "--acknowledge-offline",
        ],
    ],
)
def test_bad_arguments_never_echo_private_paths(values, capsys):
    with pytest.raises(SystemExit) as error:
        cli.parse_args(values)
    assert error.value.code == 2
    assert capsys.readouterr().err == "book_migration.invalid_arguments\n"


def test_manifest_refuses_duplicate_items_and_wrong_domain_inputs():
    item = {
        "kind": "epub",
        "item_id": 1,
        "original": "original.epub",
        "render": "original.epub",
        "canonical": "old.json.gz",
    }
    for items in (
        [item, item],
        [{**item, "kind": "pdf"}],
        [{**item, "kind": "comic"}],
        [{"kind": "comic", "item_id": 1, "original": "book.cbz"}],
        [
            {
                "kind": "pdf",
                "item_id": 1,
                "original": "book.pdf",
                "page_map": "pages.json",
            }
        ],
        [{**item, "item_id": True}],
        [{"kind": "audiobook", "item_id": 1}],
        [{**item, "kind": "audiobook", "audio_map": "reviewed.json"}],
        [{**item, "audio_map": "reviewed.json"}],
    ):
        with pytest.raises(ValidationError):
            BookMigrationManifest.model_validate(
                {"version": 1, "owner_id": 1, "items": items}
            )


def test_audiobook_manifest_requires_only_the_reviewed_component_map():
    manifest = BookMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [
                {"kind": "audiobook", "item_id": 1, "audio_map": "reviewed.json"}
            ],
        }
    )
    assert manifest.items[0].audio_map == "reviewed.json"
    assert manifest.items[0].original is None


def test_unknown_failure_does_not_render_database_or_provider_message(
    monkeypatch, capsys
):
    async def fail(args):
        raise RuntimeError("private://credentials@host/path")

    monkeypatch.setattr(cli, "run", fail)
    previous = logging.root.manager.disable
    try:
        assert (
            cli.main(
                [
                    "--manifest",
                    "inventory.json",
                    "--source-root",
                    "sources",
                    "--journal",
                    "new-run",
                ]
            )
            == 1
        )
        assert (
            capsys.readouterr().out == '{"code": "book_migration.operation_failed"}\n'
        )
    finally:
        logging.disable(previous)
    assert logging.root.manager.disable == previous
