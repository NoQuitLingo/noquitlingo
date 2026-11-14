from pathlib import Path

import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast.episode_reads import get_episode_content
from app.services.transcription import aligned_asr_engine as aligned
from app.services.transcription.schemas import TranscriptionResult

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("engine_id", ["qwen3_asr", "cohere_transcribe"])
@pytest.mark.asyncio
async def test_aligned_text_survives_publication_and_player_response(
    client, db_session, monkeypatch, tmp_path: Path, engine_id: str
):
    # Only the GPU model seam is faked in the fast gate. These tokens reflect the
    # pinned aligner's removal of internal punctuation, not idealised word tokens.
    transcript = "“Hello!” It’s a well-known fact. Ready?"
    tokens = ["Hello", "Its", "a", "wellknown", "fact", "Ready"]

    class Aligner:
        def align(self, _path, text):
            assert text == transcript
            return [
                aligned._AlignedWord(token, index * 0.5, (index + 1) * 0.5)
                for index, token in enumerate(tokens)
            ]

        def close(self):
            pass

    monkeypatch.setattr(aligned, "_create_aligner", lambda _dtype: Aligner())
    monkeypatch.setattr(aligned, "_release_cuda_memory", lambda: None)
    chunk_path = tmp_path / "chunk.wav"
    chunk_path.touch()
    segments = aligned.AlignedAsrEngine(engine_id)._align_chunks(
        [aligned._PreparedChunk(chunk_path, 0.0, 3.0)], [transcript], object()
    )
    result = TranscriptionResult(segments, transcript, 3.0, "en")
    aligned._validate_result(result)
    expected_texts = ["“Hello!”", "It’s a well-known fact.", "Ready?"]
    assert [segment.text for segment in segments] == expected_texts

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
    assert [block["text"] for block in blocks] == expected_texts
    assert [(block["start_time"], block["end_time"]) for block in blocks] == [
        (segment.start_time, segment.end_time) for segment in segments
    ]
