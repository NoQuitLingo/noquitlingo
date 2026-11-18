"""Manual live provider diagnostic. Network/parse/empty-result failures exit nonzero."""

import asyncio
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).parents[2]))

from app.models.content.content_schemas import SourceType
from app.services.content.core.content_service import content_service


async def main() -> int:
    failures = 0
    requests = [
        (
            SourceType.PLAIN_TEXT,
            {
                "text": "Hello world. This is a test sentence. It works great!",
                "title": "Manual diagnostic",
            },
        ),
        (
            SourceType.RSS,
            {
                "url": "https://www.economist.com/the-world-this-week/rss.xml",
                "article_index": 0,
            },
        ),
        (
            SourceType.PODCAST,
            {
                "feed_url": "https://feeds.npr.org/510318/podcast.xml",
                "episode_index": 0,
            },
        ),
    ]
    for kind, arguments in requests:
        try:
            bundle = await content_service.get_content(kind, **arguments)
            if not bundle.id or (
                not bundle.audio_url
                if kind == SourceType.PODCAST
                else not bundle.sentences
            ):
                raise ValueError("Provider returned no meaningful content")
            print(f"{kind.value}: OK ({len(bundle.sentences)} sentences)")
        except Exception as error:
            failures += 1
            print(f"{kind.value}: FAILED ({type(error).__name__})")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
