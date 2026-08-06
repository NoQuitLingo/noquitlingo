import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.models.orm import ContentSource, SourceItem


SCRIPT_PATH = (
    Path(__file__).resolve().parents[1] / "scripts" / "validate_epub_parse_quality.py"
)


def _load_script_module():
    spec = importlib.util.spec_from_file_location(
        "validate_epub_parse_quality", SCRIPT_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _Provider:
    def get_block_sentence_count(self, article):
        return article["sentence_count"]

    def _is_filename_like_title(self, title):
        return str(title).endswith(".html")

    def _is_generated_title(self, title):
        return title == "Contents"

    def _is_front_matter_unit(self, article):
        return article.get("title") == "Contents"


class _SessionContext:
    def __init__(self, session):
        self._session = session

    async def __aenter__(self):
        return self._session

    async def __aexit__(self, exc_type, exc, traceback):
        return False


def test_validate_epub_parse_quality_parse_args():
    module = _load_script_module()

    args = module.parse_args(["--limit", "5", "--format", "json", "--strict"])

    assert args.limit == 5
    assert args.format == "json"
    assert args.strict is True


def test_validate_epub_parse_quality_summarizes_production_candidate():
    module = _load_script_module()
    report = {
        "quality_status": "ready_with_warnings",
        "warnings": ["generated_units"],
        "metrics": {"useful_unit_count": 2},
        "semantic_counts": {"image": 1},
    }
    candidate = SimpleNamespace(
        source_item_id="stable-book",
        article_count=3,
        entries=({"source_id": "epub:stable-book@u7:0"},),
        parse_quality_status="ready_with_warnings",
        parse_report=report,
    )

    summary = module.summarize_parse_result(
        provider=_Provider(),
        item={
            "item_id": "book",
            "title": "Book",
            "filename": "book.epub",
            "active_index": {"status": "indexed", "unit_count": 1},
            "persisted_candidate": {
                "status": "failed",
                "error": "replacement failed",
            },
        },
        articles=[
            {
                "title": "Contents",
                "sentence_count": 0,
                "content_profile": "prose",
                "raw_images": [],
                "blocks": [],
            },
            {
                "title": "chapter1.html",
                "sentence_count": 8,
                "content_profile": "mixed",
                "raw_images": [{"path": "figure.jpg"}],
                "blocks": [{"type": "image", "image_path": "figure.jpg"}],
            },
            {
                "title": "Chapter Two",
                "sentence_count": 3,
                "content_profile": "prose",
                "raw_images": [],
                "blocks": [],
            },
        ],
        report=report,
        candidate=candidate,
    )

    assert summary["title"] == "Book"
    assert summary["status"] == "ready_with_warnings"
    assert summary["article_count"] == 3
    assert summary["useful_unit_count"] == 2
    assert summary["index_entry_count"] == 1
    assert summary["image_event_count"] == 1
    assert summary["image_block_count"] == 1
    assert summary["raw_image_count"] == 1
    assert summary["profile_counts"] == {"mixed": 1, "prose": 2}
    assert summary["max_sentence_count"] == 8
    assert summary["filename_title_count"] == 1
    assert summary["generated_unit_count"] == 1
    assert summary["warnings"] == ["generated_units"]
    assert summary["first_titles"] == ["Contents", "chapter1.html", "Chapter Two"]
    assert summary["active_index"] == {"status": "indexed", "unit_count": 1}
    assert summary["persisted_candidate"]["status"] == "failed"
    assert summary["hard_failures"] == []


@pytest.mark.asyncio
async def test_load_active_epub_items_includes_books_without_units(
    db_session, monkeypatch
):
    module = _load_script_module()
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Reading",
        status="active",
        detail_json={},
    )
    db_session.add(source)
    await db_session.flush()
    zero_unit_epub = SourceItem(
        source_db_id=source.id,
        item_id="zero-unit",
        title="Zero Unit",
        item_type="book",
        status="active",
        detail_json={
            "source_format": "epub",
            "filename": "zero-unit.epub",
            "index_status": "failed",
            "index_error": "zero index entries",
            "epub_artifact_candidate": {
                "status": "failed",
                "error": "candidate failed",
            },
        },
    )
    pdf = SourceItem(
        source_db_id=source.id,
        item_id="document.pdf",
        title="PDF",
        item_type="book",
        status="active",
        detail_json={"source_format": "pdf", "filename": "document.pdf"},
    )
    db_session.add_all([zero_unit_epub, pdf])
    await db_session.flush()
    monkeypatch.setattr(
        module,
        "AsyncSessionLocal",
        lambda: _SessionContext(db_session),
    )

    items = await module.load_active_epub_items()

    assert [item["item_id"] for item in items] == ["zero-unit"]
    assert items[0]["active_index"] == {
        "status": "failed",
        "unit_count": 0,
        "artifact_key": None,
        "error": "zero index entries",
        "parse_quality_status": None,
        "parse_report": {},
    }
    assert items[0]["persisted_candidate"] == {
        "status": "failed",
        "error": "candidate failed",
    }


def test_validate_epub_parse_quality_strict_failures_are_actionable():
    module = _load_script_module()
    summary = {
        "status": "degraded",
        "article_count": 160,
        "index_entry_count": 0,
        "candidate_error": (
            "EPUB produced zero indexable units: articles=160 "
            "quality=degraded useful_units=0"
        ),
    }

    assert module.hard_failure_reasons(summary) == [
        "candidate_error",
        "parsed_articles_without_index_entries",
    ]
    assert (
        module.strict_failure_count(
            [{**summary, "hard_failures": module.hard_failure_reasons(summary)}]
        )
        == 1
    )


def test_validate_epub_parse_quality_table_labels_candidate_columns(capsys):
    module = _load_script_module()

    module.print_table([])

    assert capsys.readouterr().out.splitlines()[0].split("\t") == [
        "status",
        "articles",
        "useful",
        "index_entries",
        "images",
        "active_index",
        "candidate",
        "title",
    ]
