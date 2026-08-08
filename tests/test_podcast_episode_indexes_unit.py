from app.models.content.podcast_orm import PodcastEpisode


def test_podcast_episode_model_declares_feed_published_index():
    index = next(
        (
            candidate
            for candidate in PodcastEpisode.__table__.indexes
            if candidate.name == "idx_podcast_episode_feed_published"
        ),
        None,
    )

    assert index is not None
    assert [column.name for column in index.columns] == ["feed_id", "published_at"]
    assert PodcastEpisode.__table__.c.chapters_source_url.nullable is True
