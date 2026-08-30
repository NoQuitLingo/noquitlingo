from pathlib import Path

import pytest

from scripts.diagnose_realtime_captions import read_canonical_pcm


def test_tracked_smoke_fixture_is_normalized_to_caption_protocol_audio():
    fixture = Path(__file__).resolve().parents[2] / "verification" / "reference.wav"

    pcm, duration_seconds = read_canonical_pcm(fixture)

    assert len(pcm) == 76_800
    assert duration_seconds == pytest.approx(2.4)
