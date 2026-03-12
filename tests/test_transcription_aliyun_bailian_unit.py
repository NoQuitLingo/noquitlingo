from app.services.transcription.aliyun_bailian import AliyunBailianTranscriptionEngine


def test_parse_transcription_payload_with_sentences():
    payload = {
        "properties": {"original_duration": 4087},
        "transcripts": [
            {
                "text": "Hello world.",
                "sentences": [
                    {"begin_time": 0, "end_time": 2000, "text": "Hello"},
                    {"begin_time": 2000, "end_time": 3800, "text": "world."},
                ],
            }
        ],
    }

    result = AliyunBailianTranscriptionEngine.parse_transcription_payload(payload)
    assert len(result.segments) == 2
    assert result.segments[0].start_time == 0.0
    assert result.segments[0].end_time == 2.0
    assert result.full_text == "Hello world."
    assert result.duration == 4.087


def test_parse_transcription_payload_fallback_text_only():
    payload = {
        "properties": {"original_duration": 2500},
        "transcripts": [{"text": "Fallback text"}],
    }

    result = AliyunBailianTranscriptionEngine.parse_transcription_payload(payload)
    assert len(result.segments) == 1
    assert result.segments[0].start_time == 0.0
    assert result.segments[0].end_time == 2.5
    assert result.full_text == "Fallback text"
