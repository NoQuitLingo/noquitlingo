from .contracts import DictionaryBackend, DictionaryQueryService, DictionarySource
from .html import decode_dictionary_definition, process_dictionary_html

__all__ = [
    "DictionaryBackend",
    "DictionaryQueryService",
    "DictionarySource",
    "decode_dictionary_definition",
    "process_dictionary_html",
]
