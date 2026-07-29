import subprocess
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATHS = [
    REPO_ROOT / "packages" / "api" / "src" / "schema.d.ts",
    REPO_ROOT / "apps" / "web" / "src" / "types" / "schema.d.ts",
]


def test_generated_schema_destinations_are_byte_identical():
    schemas = [path.read_bytes() for path in SCHEMA_PATHS]
    assert schemas[0] == schemas[1]


def test_generated_schemas_are_fresh_from_current_backend():
    result = subprocess.run(
        ["node", "scripts/generate-api-types.mjs", "--check"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_generated_content_progress_schemas_include_plain_text():
    for schema_path in SCHEMA_PATHS:
        schema = schema_path.read_text(encoding="utf-8")
        assert 'source_type: "epub" | "comic" | "pdf" | "plain_text";' in schema
