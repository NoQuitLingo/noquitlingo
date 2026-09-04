"""Explicit realtime caption provider adapters."""

from .fun_asr import FunAsrRealtimeCaptionAdapter
from .voxtral import VoxtralRealtimeCaptionAdapter
from .xfyun import XfyunRealtimeCaptionAdapter

__all__ = [
    "FunAsrRealtimeCaptionAdapter",
    "VoxtralRealtimeCaptionAdapter",
    "XfyunRealtimeCaptionAdapter",
]
