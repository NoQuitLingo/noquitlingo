from .contracts import DictionaryBackend, DictionaryQueryService, DictionarySource
from .factories import create_local_query_service
from .benchmarking import (
    BenchmarkCorpus,
    BenchmarkIntegrityCase,
    BenchmarkSourceCorpus,
    get_benchmark_corpus,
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
    "create_local_query_service",
    "get_benchmark_corpus",
    "summarize_samples",
    "decode_dictionary_definition",
    "process_dictionary_html",
]
