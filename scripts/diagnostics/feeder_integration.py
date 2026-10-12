"""Manual live RSS feeder diagnostic, not a pytest suite."""

import asyncio
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).parents[2]))

from app.services.content.core.content_feeder import content_feeder


async def main() -> int:
    failures = 0
    for sentence_index in (0, 1):
        try:
            content = await content_feeder.get_next_content(
                rss_url="https://www.economist.com/the-world-this-week/rss.xml",
                article_idx=0,
                sentence_idx=sentence_index,
            )
            if content is None or not content.text.strip():
                raise ValueError("Feeder returned no sentence")
            print(f"Sentence {sentence_index}: OK ({len(content.text)} characters)")
        except Exception as error:
            failures += 1
            print(f"Sentence {sentence_index}: FAILED ({type(error).__name__})")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
