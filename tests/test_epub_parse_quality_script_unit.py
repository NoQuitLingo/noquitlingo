import importlib.util
from pathlib import Path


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


def test_validate_epub_parse_quality_parse_args():
    module = _load_script_module()

    args = module.parse_args(["--limit", "5", "--format", "json"])

    assert args.limit == 5
    assert args.format == "json"


def test_validate_epub_parse_quality_summarizes_articles():
    module = _load_script_module()
    report = {
        "quality_status": "ready_with_warnings",
        "warnings": ["generated_units"],
    }

    summary = module.summarize_parse_result(
        provider=_Provider(),
        item={"item_id": "book", "title": "Book", "filename": "book.epub"},
        articles=[
            {"title": "Contents", "sentence_count": 0},
            {"title": "chapter1.html", "sentence_count": 8},
            {"title": "Chapter Two", "sentence_count": 3},
        ],
        report=report,
    )

    assert summary["title"] == "Book"
    assert summary["status"] == "ready_with_warnings"
    assert summary["unit_count"] == 3
    assert summary["max_sentence_count"] == 8
    assert summary["filename_title_count"] == 1
    assert summary["generated_unit_count"] == 1
    assert summary["warnings"] == ["generated_units"]
    assert summary["first_titles"] == ["Contents", "chapter1.html", "Chapter Two"]


def test_validate_epub_parse_quality_table_labels_count_columns(capsys):
    module = _load_script_module()

    module.print_table([])

    assert capsys.readouterr().out.splitlines()[0].split("\t") == [
        "status",
        "units",
        "max_sent",
        "filename_titles",
        "generated_units",
        "title",
    ]
