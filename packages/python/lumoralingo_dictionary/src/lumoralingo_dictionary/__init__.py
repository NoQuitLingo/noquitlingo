from .contracts import DictionaryBackend, DictionaryQueryService, DictionarySource
from .factories import create_local_query_service
from .html import decode_dictionary_definition, process_dictionary_html

__all__ = [
    "DictionaryBackend",
    "DictionaryQueryService",
    "DictionarySource",
    "create_local_query_service",
    "decode_dictionary_definition",
    "process_dictionary_html",
]
