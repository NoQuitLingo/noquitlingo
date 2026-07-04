from pathlib import Path


def test_generated_content_progress_schemas_include_plain_text():
    repo_root = Path(__file__).resolve().parents[1]
    schema_paths = [
        repo_root / "packages" / "api" / "src" / "schema.d.ts",
        repo_root / "apps" / "web" / "src" / "types" / "schema.d.ts",
    ]

    for schema_path in schema_paths:
        schema = schema_path.read_text(encoding="utf-8")
        assert 'source_type: "epub" | "comic" | "pdf" | "plain_text";' in schema
