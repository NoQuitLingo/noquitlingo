from pathlib import Path

import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast.episode_reads import get_episode_content
from app.services.transcription import aligned_asr_engine as aligned
from app.services.transcription.schemas import AudioInput

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    "engine_id", ["qwen3_asr", "cohere_transcribe", "cohere_transcribe_2_nano"]
)
@pytest.mark.asyncio
async def test_aligned_text_survives_publication_and_player_response(
    client, db_session, monkeypatch, tmp_path: Path, engine_id: str
):
    transcript = "“Hello!” It’s a well-known fact. Ready?"
    native = engine_id == "cohere_transcribe_2_nano"
    tokens = ["Hello", "Its", "a", "wellknown", "fact", "Ready"]
    words = [
        aligned._AlignedWord(token, index * 0.5, (index + 1) * 0.5)
        for index, token in enumerate(tokens)
    ]

    class Recognizer:
        def transcribe(self, _path):
            return (transcript, words) if native else transcript

        def close(self):
            pass

    class Aligner:
        def align(self, _path, text):
            assert text == transcript
            return words

        def close(self):
            pass

    def create_aligner(_dtype):
        assert not native, "Nano must not load the forced aligner"
        return Aligner()

    engine = aligned.AlignedAsrEngine(engine_id)
    monkeypatch.setattr(engine, "is_available", lambda: True)
    monkeypatch.setattr(engine, "_select_dtype", lambda: (object(), "float16"))
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(
        aligned,
        "_prepare_audio_chunks",
        lambda _path, directory, _ffmpeg: [
            aligned._PreparedChunk(directory / "chunk.wav", 0.0, 3.0)
        ],
    )
    monkeypatch.setattr(
        aligned, "_create_recognizer", lambda _spec, _dtype: Recognizer()
    )
    monkeypatch.setattr(aligned, "_create_aligner", create_aligner)
    monkeypatch.setattr(aligned, "_release_cuda_memory", lambda: None)
    source = tmp_path / "source.wav"
    source.touch()
    result = engine.transcribe(AudioInput.from_file(source))

    feed = PodcastFeed(
        rss_url=f"https://example.com/{engine_id}.xml", title="Alignment test"
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid=engine_id,
        title="Punctuation",
        audio_url="https://example.com/episode.mp3",
        duration_seconds=3,
    )
    db_session.add(episode)
    await db_session.flush()
    response = await client.post(
        f"/api/podcast/episode/{episode.id}/transcription-result",
        json=result.to_dict(),
    )
    assert response.status_code == 200, response.text
    episode = await get_episode_content(db_session, episode.id)
    assert episode.transcript_text == transcript
    assert episode.transcript_segments == result.to_dict()["segments"]

    player = await client.get(f"/api/content/player/podcast/{episode.id}")
    assert player.status_code == 200, player.text
    blocks = player.json()["blocks"]
    assert [
        (block["text"], block["start_time"], block["end_time"]) for block in blocks
    ] == [
        ("“Hello!”", 0.0, 0.5),
        ("It’s a well-known fact.", 0.5, 2.5),
        ("Ready?", 2.5, 3.0),
    ]
    assert blocks[1]["timed_spans"][2] == {
        "text_start": 7,
        "text_end": 17,
        "start_ms": 1500,
        "end_ms": 2000,
    }
