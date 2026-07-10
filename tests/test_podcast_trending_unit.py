from app.services.content.podcast.podcast_trending import (
    enrich_trending_results_from_lookup,
)


def test_enrich_trending_results_uses_lookup_feed_and_high_resolution_artwork():
    results = [
        {
            "itunes_id": "1200361736",
            "rss_url": None,
            "artwork_url": "https://cdn.example.com/100x100bb.png",
        },
        {
            "itunes_id": "214089682",
            "rss_url": None,
            "artwork_url": "https://cdn.example.com/170x170bb.png",
        },
    ]

    enrich_trending_results_from_lookup(
        results,
        [
            {
                "collectionId": 1200361736,
                "feedUrl": "https://example.com/daily.xml",
                "artworkUrl600": "https://cdn.example.com/daily-600.jpg",
            },
            {
                "collectionId": 214089682,
                "feedUrl": "https://example.com/fresh-air.xml",
            },
        ],
    )

    assert results == [
        {
            "itunes_id": "1200361736",
            "rss_url": "https://example.com/daily.xml",
            "artwork_url": "https://cdn.example.com/daily-600.jpg",
        },
        {
            "itunes_id": "214089682",
            "rss_url": "https://example.com/fresh-air.xml",
            "artwork_url": "https://cdn.example.com/170x170bb.png",
        },
    ]
