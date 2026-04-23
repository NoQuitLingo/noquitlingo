from __future__ import annotations

from dataclasses import dataclass
import math


_COMMON_REPRESENTATIVE_WORDS = (
    "hello",
    "beautiful",
    "simmer",
    "work",
    "run",
)

_COMMON_BATCH_WORDS = (
    "hello",
    "beautiful",
    "apple",
    "book",
    "house",
    "water",
    "music",
    "friend",
    "study",
    "learn",
    "simmer",
    "work",
    "run",
    "get",
    "set",
    "take",
    "make",
    "go",
    "come",
    "turn",
    "bring",
    "break",
    "hold",
    "light",
    "change",
    "point",
    "play",
    "open",
    "close",
    "right",
)


@dataclass(frozen=True)
class BenchmarkIntegrityCase:
    word: str
    min_entries: int = 0
    min_senses: int = 0
    min_examples: int = 0
    min_phrasal_verbs: int = 0


@dataclass(frozen=True)
class BenchmarkSourceCorpus:
    representative_cases: tuple[BenchmarkIntegrityCase, ...]
    batch_words: tuple[str, ...]

    @property
    def representative_words(self) -> tuple[str, ...]:
        return tuple(case.word for case in self.representative_cases)

    @property
    def representative_cases_by_word(self) -> dict[str, BenchmarkIntegrityCase]:
        return {case.word: case for case in self.representative_cases}

    @property
    def parser_fixture_words(self) -> tuple[str, ...]:
        return self.representative_words


@dataclass(frozen=True)
class BenchmarkCorpus:
    sources: dict[str, BenchmarkSourceCorpus]


def _percentile(samples: list[float], percentile: float) -> float:
    if not samples:
        return 0.0
    if percentile <= 0:
        return min(samples)
    if percentile >= 100:
        return max(samples)

    ordered = sorted(samples)
    index = math.ceil((percentile / 100) * len(ordered)) - 1
    index = max(0, min(index, len(ordered) - 1))
    return ordered[index]


def summarize_samples(samples: list[float]) -> dict[str, float | int]:
    if not samples:
        return {
            "count": 0,
            "min_ms": 0.0,
            "p50_ms": 0.0,
            "p95_ms": 0.0,
            "max_ms": 0.0,
            "mean_ms": 0.0,
        }

    ordered = sorted(samples)
    return {
        "count": len(ordered),
        "min_ms": ordered[0],
        "p50_ms": _percentile(ordered, 50),
        "p95_ms": _percentile(ordered, 95),
        "max_ms": ordered[-1],
        "mean_ms": sum(ordered) / len(ordered),
    }


_COLLINS_REPRESENTATIVE_CASES = (
    BenchmarkIntegrityCase(word="hello", min_senses=2, min_examples=2),
    BenchmarkIntegrityCase(word="beautiful", min_senses=2, min_examples=2),
    BenchmarkIntegrityCase(
        word="simmer", min_senses=2, min_examples=2, min_phrasal_verbs=1
    ),
    BenchmarkIntegrityCase(
        word="work", min_senses=5, min_examples=5, min_phrasal_verbs=1
    ),
    BenchmarkIntegrityCase(
        word="run", min_senses=5, min_examples=5, min_phrasal_verbs=3
    ),
)

_LDOCE_REPRESENTATIVE_CASES = (
    BenchmarkIntegrityCase(word="hello", min_entries=1, min_senses=3, min_examples=3),
    BenchmarkIntegrityCase(
        word="beautiful", min_entries=1, min_senses=2, min_examples=2
    ),
    BenchmarkIntegrityCase(
        word="simmer", min_entries=1, min_senses=2, min_examples=2, min_phrasal_verbs=1
    ),
    BenchmarkIntegrityCase(
        word="work", min_entries=1, min_senses=8, min_examples=8, min_phrasal_verbs=3
    ),
    BenchmarkIntegrityCase(
        word="run", min_entries=1, min_senses=8, min_examples=8, min_phrasal_verbs=3
    ),
)


def get_benchmark_corpus() -> BenchmarkCorpus:
    return BenchmarkCorpus(
        sources={
            "collins": BenchmarkSourceCorpus(
                representative_cases=_COLLINS_REPRESENTATIVE_CASES,
                batch_words=_COMMON_BATCH_WORDS,
            ),
            "ldoce": BenchmarkSourceCorpus(
                representative_cases=_LDOCE_REPRESENTATIVE_CASES,
                batch_words=_COMMON_BATCH_WORDS,
            ),
        }
    )
