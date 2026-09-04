from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


REVISION_A = "sha256:" + "a" * 64
REVISION_B = "sha256:" + "b" * 64


def _load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "c7e2a9d4f601_bind_pdf_derivatives_to_revision.py"
    )
    spec = spec_from_file_location("bind_pdf_derivatives_to_revision", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _create_parent_schema(connection: sa.Connection) -> None:
    metadata = sa.MetaData()
    sa.Table(
        "source_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("checksum", sa.Text),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
    )
    sa.Table(
        "source_item_units",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_item_id", sa.Integer, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
    )
    sa.Table(
        "content_annotations",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
    )
    ocr_results = sa.Table(
        "content_ocr_results",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("target_kind", sa.Text, nullable=False),
        sa.Column("target_id", sa.Text, nullable=False),
        sa.Column("schema_version", sa.Integer, nullable=False),
        sa.Column("engine_signature", sa.Text, nullable=False),
        sa.Column("normalization_signature", sa.Text, nullable=False),
        sa.Column("result_json", sa.JSON, nullable=False),
        sa.Column("generated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "user_id",
            "source_id",
            "target_kind",
            "target_id",
            "schema_version",
            "engine_signature",
            "normalization_signature",
            name="uq_content_ocr_results_versioned_target",
        ),
    )
    sa.Index(
        "idx_content_ocr_results_lookup",
        ocr_results.c.user_id,
        ocr_results.c.source_id,
        ocr_results.c.target_kind,
        ocr_results.c.target_id,
    )
    metadata.create_all(connection)


def _run_migration(connection: sa.Connection, operation) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        operation()


def _insert_original_ocr_row(connection: sa.Connection) -> None:
    connection.execute(
        sa.text(
            """
            INSERT INTO content_ocr_results (
                id, user_id, source_type, source_id, target_kind, target_id,
                schema_version, engine_signature, normalization_signature,
                result_json, generated_at
            ) VALUES (
                1, 'u1', 'pdf', 'pdf:book-1:0', 'page', '0',
                1, 'engine:v1', 'normalizer:v1',
                '{"status": "ready"}', '2026-01-01 00:00:00'
            )
            """
        )
    )


def test_upgrade_backfills_accessible_legacy_pdf_highlight_revision():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        connection.execute(
            sa.text("INSERT INTO source_items (id, checksum) VALUES (1, :revision)"),
            {"revision": REVISION_A},
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO source_item_units (
                    id, source_item_id, source_id, source_type
                ) VALUES (1, 1, 'pdf:book-1:0', 'pdf')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO content_annotations (
                    id, user_id, source_type, source_id
                ) VALUES (1, 'u1', 'pdf', 'pdf:book-1:0')
                """
            )
        )
        _insert_original_ocr_row(connection)

        _run_migration(connection, migration.upgrade)

        annotation_revision = connection.execute(
            sa.text("SELECT document_revision FROM content_annotations WHERE id = 1")
        ).scalar_one()
        ocr_revision, result_json = connection.execute(
            sa.text(
                "SELECT document_revision, result_json "
                "FROM content_ocr_results WHERE id = 1"
            )
        ).one()

    assert annotation_revision == REVISION_A
    assert ocr_revision == REVISION_A
    assert json.loads(result_json)["document_revision"] == REVISION_A


def test_upgrade_leaves_ambiguous_legacy_pdf_highlight_unversioned():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        connection.execute(
            sa.text(
                "INSERT INTO source_items (id, checksum) VALUES "
                "(1, :revision_a), (2, :revision_b)"
            ),
            {"revision_a": REVISION_A, "revision_b": REVISION_B},
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO source_item_units (
                    id, source_item_id, source_id, source_type
                ) VALUES
                    (1, 1, 'pdf:book-1:0', 'pdf'),
                    (2, 2, 'pdf:book-1:0', 'pdf')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO content_annotations (
                    id, user_id, source_type, source_id
                ) VALUES (1, 'u1', 'pdf', 'pdf:book-1:0')
                """
            )
        )

        _run_migration(connection, migration.upgrade)
        annotation_revision = connection.execute(
            sa.text("SELECT document_revision FROM content_annotations WHERE id = 1")
        ).scalar_one()

    assert annotation_revision is None


def test_upgrade_leaves_malformed_active_revision_unversioned():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    malformed_revision = "sha256:" + "g" * 64
    with engine.begin() as connection:
        _create_parent_schema(connection)
        connection.execute(
            sa.text("INSERT INTO source_items (id, checksum) VALUES (1, :revision)"),
            {"revision": malformed_revision},
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO source_item_units (
                    id, source_item_id, source_id, source_type
                ) VALUES (1, 1, 'pdf:book-1:0', 'pdf')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO content_annotations (
                    id, user_id, source_type, source_id
                ) VALUES (1, 'u1', 'pdf', 'pdf:book-1:0')
                """
            )
        )
        _insert_original_ocr_row(connection)

        _run_migration(connection, migration.upgrade)
        annotation_revision = connection.execute(
            sa.text("SELECT document_revision FROM content_annotations WHERE id = 1")
        ).scalar_one()
        ocr_revision, result_json = connection.execute(
            sa.text(
                "SELECT document_revision, result_json "
                "FROM content_ocr_results WHERE id = 1"
            )
        ).one()

    assert annotation_revision is None
    assert ocr_revision == "unversioned"
    assert "document_revision" not in json.loads(result_json)


def test_downgrade_deduplicates_revision_variants_before_old_unique_key():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        _insert_original_ocr_row(connection)
        _run_migration(connection, migration.upgrade)
        connection.execute(
            sa.text(
                "UPDATE content_ocr_results SET document_revision = :revision WHERE id = 1"
            ),
            {"revision": REVISION_A},
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO content_ocr_results (
                    id, user_id, source_type, source_id, target_kind, target_id,
                    document_revision, schema_version, engine_signature,
                    normalization_signature, result_json, generated_at
                ) VALUES (
                    2, 'u1', 'pdf', 'pdf:book-1:0', 'page', '0',
                    :revision, 1, 'engine:v1', 'normalizer:v1',
                    '{"status": "ready"}', '2026-02-01 00:00:00'
                )
                """
            ),
            {"revision": REVISION_B},
        )

        _run_migration(connection, migration.downgrade)

        rows = (
            connection.execute(
                sa.text("SELECT id FROM content_ocr_results ORDER BY id")
            )
            .scalars()
            .all()
        )
        columns = {
            column["name"]
            for column in sa.inspect(connection).get_columns("content_ocr_results")
        }

    assert rows == [2]
    assert "document_revision" not in columns
