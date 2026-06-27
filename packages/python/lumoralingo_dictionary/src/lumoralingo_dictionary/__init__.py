from .contracts import DictionaryBackend, DictionaryQueryService, DictionarySource
from .benchmarking import (
    BenchmarkCorpus,
    BenchmarkIntegrityCase,
    BenchmarkSourceCorpus,
    build_benchmark_corpus_diversity_report,
    get_benchmark_corpus,
    get_benchmark_word_profiles,
    get_benchmark_words,
    summarize_samples,
)
from .html import decode_dictionary_definition, process_dictionary_html

__all__ = [
    "DictionaryBackend",
    "DictionaryQueryService",
    "DictionarySource",
    "BenchmarkCorpus",
    "BenchmarkIntegrityCase",
    "BenchmarkSourceCorpus",
    "build_benchmark_corpus_diversity_report",
    "get_benchmark_corpus",
    "get_benchmark_word_profiles",
    "get_benchmark_words",
    "summarize_samples",
    "decode_dictionary_definition",
    "process_dictionary_html",
]
