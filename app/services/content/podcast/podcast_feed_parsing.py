from collections.abc import Mapping
from typing import Any, Dict, List, Optional


def parse_duration(duration_str: Optional[str]) -> Optional[int]:
    """Parse iTunes duration string (HH:MM:SS or seconds) to total seconds."""
    if not duration_str:
        return None

    try:
        if duration_str.isdigit():
            return int(duration_str)

        parts = duration_str.split(":")
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(parts[1])
        return None
    except (ValueError, TypeError):
        return None


def parse_chapters_source_url(entry: Any) -> Optional[str]:
    """Extract a Podcasting 2.0 ``podcast:chapters`` JSON URL.

    Feedparser normally exposes the namespaced element as
    ``podcast_chapters``. The colon-form and a few feedparser-version-specific
    shapes are accepted as a compatibility seam; URL validation belongs to the
    outbound chapter resolver, not the RSS parser.
    """

    if not hasattr(entry, "get"):
        return None
    raw = entry.get("podcast_chapters")
    if raw is None:
        raw = entry.get("podcast:chapters")
    if isinstance(raw, list):
        raw = next((item for item in raw if isinstance(item, Mapping)), None)
    if isinstance(raw, Mapping):
        raw = raw.get("url") or raw.get("href")
    if not isinstance(raw, str):
        return None
    value = raw.strip()
    return value or None


def parse_chapters(entry: Any) -> Optional[List[Dict[str, Any]]]:
    """Parse chapters from feed entry.

    Supports 'psc_chapters' (Podlove Simple Chapters) and 'googleplay_chapters'.
    """
    chapters = []

    if hasattr(entry, "psc_chapters"):
        psc_chapters = entry.psc_chapters
        if isinstance(psc_chapters, dict) and "chapters" in psc_chapters:
            for chap in psc_chapters["chapters"]:
                if isinstance(chap, dict):
                    start = chap.get("start")
                    title = chap.get("title")
                    image = chap.get("image")
                    link = chap.get("href")

                    if start and title:
                        chapters.append(
                            {
                                "start": start,
                                "title": title,
                                "image_url": image,
                                "link": link,
                            }
                        )
            return chapters

    if "psc_chapter" in entry:
        for chap in entry.psc_chapter:
            if isinstance(chap, dict):
                start = chap.get("start")
                title = chap.get("title")
                image = chap.get("image") or chap.get("href")
                link = chap.get("href")

                if start and title:
                    chapters.append(
                        {
                            "start": start,
                            "title": title,
                            "image_url": image,
                            "link": link,
                        }
                    )

    return chapters if chapters else None
