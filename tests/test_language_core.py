import json
import subprocess
import sys
from pathlib import Path
from shutil import copy

from app import language_core as core

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = json.loads(
    (ROOT / "packages/language-core/fixtures/cases.json").read_text(encoding="utf-8")
)


def test_cross_platform_identity_and_evidence():
    for text, canonical in FIXTURES["canonical"]:
        assert core.canonicalize_text(text) == canonical
    for text, key, _, _, start, end in FIXTURES["ranges"]:
        item = next(t for t in core.tokenize(text) if t.start == start)
        assert (core.canonicalize_text(item.text), item.end) == (key, end)
    for raw, weights, parent, expected in FIXTURES["evidence"]:
        assert (
            core.resolve_content_language(
                raw, weights=weights, parent=parent
            ).content_language
            == expected
        )
    for text, expected in FIXTURES["samples"]:
        assert core.resolve_content_language(text=text).content_language == expected
    assert core.resolve_language_context("es-MX").learning_language is None
    assert core.resolve_language_context("und").learning_language == "en"
    assert core.resolve_language_context("eng-GB").learning_language == "en"
    assert [s.text for s in core.segment_sentences(" Dr. Doe left!  Hello.")] == [
        "Dr. Doe left!",
        "Hello.",
    ]


def test_generated_multilingual_config_is_isolated(tmp_path):
    script = ROOT / "scripts/generate-language-core.py"
    subprocess.run([sys.executable, script, "--test-output", tmp_path], check=True)
    copy(ROOT / "app/language_core/__init__.py", tmp_path / "app/language_core")
    subprocess.run(
        [
            sys.executable,
            "-I",
            "-c",
            """
import sys
sys.path.insert(0,sys.argv[1])
from app.language_core import *
assert resolve_language_context("es-MX").learning_language == "es"
assert resolve_language_context("fr").learning_language == "fr"
assert classify_item("今日は東京", "ja") == "phrase"
assert [s.text for s in tokenize("今日は東京", "ja")] == ["今日","は","東京"]
assert resolve_capability("speech","es",{"voice"}) is None
assert resolve_capability("lookup","es",{"processor"}) == "missing_resource"
""",
            str(tmp_path),
        ],
        check=True,
    )
    assert core.resolve_language_context("ja").learning_language is None
