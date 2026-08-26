import importlib.util
from pathlib import Path
from types import SimpleNamespace


INDEX_NAME = "idx_source_items_local_shelf_page"


def _load_migration_module():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "7a8fbc15fcab_add_local_source_shelf_page_index.py"
    )
    spec = importlib.util.spec_from_file_location(
        "local_source_shelf_index_migration",
        path,
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _RecordingOperations:
    def __init__(self, dialect_name: str):
        self.bind = SimpleNamespace(dialect=SimpleNamespace(name=dialect_name))
        self.statements: list[str] = []

    def get_bind(self):
        return self.bind

    def execute(self, statement) -> None:
        self.statements.append(str(statement))


def test_local_source_shelf_index_migration_builds_postgresql_expression_index(
    monkeypatch,
):
    migration = _load_migration_module()
    operations = _RecordingOperations("postgresql")
    monkeypatch.setattr(migration, "op", operations)

    migration.upgrade()

    assert len(operations.statements) == 1
    create_sql = operations.statements[0]
    assert f"CREATE INDEX {INDEX_NAME}" in create_sql
    assert "detail_json ->> 'local_book_id'" in create_sql
    assert "detail_json ->> 'source_format'" in create_sql
    assert "detail_json ->> 'index_status'" in create_sql
    assert "created_at DESC NULLS LAST" in create_sql

    migration.downgrade()

    assert operations.statements[-1] == f"DROP INDEX IF EXISTS {INDEX_NAME}"


def test_local_source_shelf_index_migration_is_noop_outside_postgresql(monkeypatch):
    migration = _load_migration_module()
    operations = _RecordingOperations("sqlite")
    monkeypatch.setattr(migration, "op", operations)

    migration.upgrade()
    migration.downgrade()

    assert operations.statements == []
