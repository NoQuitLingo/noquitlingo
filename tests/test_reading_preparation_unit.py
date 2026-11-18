import pickle
from pathlib import Path
import subprocess
import sys

from app.services.content.reading import pdf_import
from app.services.content.reading.pdf_import_summary import PdfImportSummary
from app.services.content.upload import reading_preparation


def test_preparation_import_keeps_pdf_execution_lazy_and_summary_types_resolvable():
    # Collection may already have imported PDF execution code in this process.
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            """
import pickle
import sys
from typing import get_type_hints
from app.services.content.upload.reading_preparation import ReadingPreparation
from app.services.content.reading.epub_import_builder import EpubImportSummary
from app.services.content.reading.pdf_import_summary import PdfImportSummary

# Preparation workers need pure contracts, not the API/ORM or AWS client stack.
assert "app.models.orm" not in sys.modules
assert "fastapi" not in sys.modules
assert "boto3" not in sys.modules
assert "app.services.content.reading.pdf_import" not in sys.modules
assert get_type_hints(ReadingPreparation)["summary"] == (
    EpubImportSummary | PdfImportSummary | None
)
assert "app.services.content.reading.pdf_import" not in sys.modules
# The old import/pickle lookup remains valid after moving the small result type.
from app.services.content.reading.pdf_import import PdfImportSummary as exported
assert exported is PdfImportSummary
assert pickle.loads(
    b"capp.services.content.reading.pdf_import\\nPdfImportSummary\\n."
) is PdfImportSummary
""",
        ],
        cwd=Path(__file__).resolve().parents[1],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_pdf_entry_point_forwards_the_complete_public_signature(monkeypatch, tmp_path):
    expected = PdfImportSummary("revision", "item", 2, "digest", 100)
    calls = []

    def build(source, output_dir, **kwargs):
        calls.append((source, output_dir, kwargs))
        return expected

    monkeypatch.setattr(pdf_import, "build_pdf_import_candidate", build)
    source, output_dir, cover = (
        tmp_path / "input.pdf",
        tmp_path / "candidate",
        tmp_path / "cover.png",
    )
    result = reading_preparation.build_pdf_import_candidate(
        source,
        output_dir,
        item_id="item",
        filename="input.pdf",
        title="Title",
        cover_path=cover,
    )
    assert result is expected
    assert calls == [
        (
            source,
            output_dir,
            {
                "item_id": "item",
                "filename": "input.pdf",
                "title": "Title",
                "cover_path": cover,
            },
        )
    ]
    assert pickle.loads(pickle.dumps(result)) == expected
