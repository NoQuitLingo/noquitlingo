from __future__ import annotations

import sys
from pathlib import Path


def ensure_service_root_on_path() -> Path:
    service_root = Path(__file__).resolve().parents[1]
    service_root_str = str(service_root)
    if service_root_str not in sys.path:
        sys.path.insert(0, service_root_str)
    return service_root
