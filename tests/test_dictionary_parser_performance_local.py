import os
from pathlib import Path
from time import perf_counter

import pytest

from noquitlingo_dictionary.parsers.ldoce import ldoce_parser


RUN_LOCAL_DICTIONARY_PERF = os.getenv("RUN_LOCAL_DICTIONARY_PERF") == "1"
pytestmark = pytest.mark.skipif(
    not RUN_LOCAL_DICTIONARY_PERF,
    reason="set RUN_LOCAL_DICTIONARY_PERF=1 to run local dictionary performance tests",
)

FIXTURES_DIR = Path(__file__).parent / "fixtures"


def _load_large_synthetic_fixture(word: str) -> str:
    fixture = (FIXTURES_DIR / f"ldoce_{word}.html").read_text(encoding="utf-8")
    filler = "".join(
        f'<div class="synthetic-noise" data-index="{index}">'
        "Original parser performance padding with no dictionary content."
        "</div>"
        for index in range(2_000)
    )
    return f"{fixture}{filler}"


@pytest.mark.parametrize(
    ("word", "threshold_ms"),
    (("run", 1200.0), ("work", 1200.0)),
)
def test_ldoce_large_entry_cold_parse_stays_under_threshold(
    word: str, threshold_ms: float
):
    html = _load_large_synthetic_fixture(word)

    # Use a unique probe word so parser cache hits do not hide cold-path cost.
    probe_word = f"{word}-perf-threshold"
    started_at = perf_counter()
    result = ldoce_parser.parse(html, probe_word)
    elapsed_ms = (perf_counter() - started_at) * 1000

    assert result.found is True
    assert elapsed_ms < threshold_ms, (
        f"expected cold parse for {word!r} under {threshold_ms:.0f}ms, got {elapsed_ms:.2f}ms"
    )
