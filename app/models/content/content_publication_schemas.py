"""Compatibility module alias preserving class identity and patched constants."""

import sys as _sys
from app.content_contracts import content_publication_schemas as _implementation

_sys.modules[__name__] = _implementation
