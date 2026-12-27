from .collins import (
    CollinsParser,
    collins_parser,
    extract_collins_cross_reference,
)
from .ldoce import LDOCEParser, ldoce_parser

__all__ = [
    "CollinsParser",
    "collins_parser",
    "extract_collins_cross_reference",
    "LDOCEParser",
    "ldoce_parser",
]
