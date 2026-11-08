"""Compatibility module alias preserving class identity and patched constants."""

import sys as _sys
from app.content_contracts import pdf_load_policy as _implementation

_sys.modules[__name__] = _implementation
