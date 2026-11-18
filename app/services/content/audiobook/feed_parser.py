"""Bounded RSS audiobook normalization with stable reconciliation identities."""

from __future__ import annotations

from dataclasses import dataclass, replace
import hashlib
import html
import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlsplit
from xml.sax import SAXParseException

from bs4 import BeautifulSoup
import feedparser

from app.services.content.podcast.podcast_feed_parsing import parse_duration
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    validate_podcast_url,
)

MAX_PLAYABLE_ENTRIES = 4096
MAX_TITLE_CHARS = 300
MAX_DESCRIPTION_CHARS = 4000
_SENSITIVE_QUERY_KEYS = frozenset(
    {
        "access_token",
        "api_key",
        "apikey",
        "auth",
        "key",
        "password",
        "private_token",
        "signature",
        "token",
    }
)
_SUPPORTED_AUDIO_SUFFIXES = (".aac", ".m4a", ".m4b", ".mp3", ".ogg", ".wav")


class AudiobookFeedParseError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class ParsedAudiobookChapter:
    upstream_identity: str
    preview_id: str
    document_order: int
    display_order: int
    explicit_episode: int | None
    title: str
    enclosure_url: str
    enclosure_identity: str
    mime_type: str | None
    file_size_bytes: int | None
    duration_seconds: int | None


@dataclass(frozen=True, slots=True)
class ParsedAudiobookFeed:
    request_url: str
    request_identity: str
    final_url: str
    final_identity: str
    revision: str
    title: str
    author: str | None
    publisher: str | None
    description: str | None
    language: str | None
    cover_url: str | None
    website_url: str | None
    chapters: tuple[ParsedAudiobookChapter, ...]
    source_entry_count: int
    unsupported_entry_count: int
    ordering_basis: str
    ordering_ambiguous: bool

    @property
    def duration_complete(self) -> bool:
        return bool(self.chapters) and all(
            chapter.duration_seconds is not None for chapter in self.chapters
        )

    @property
    def known_duration_seconds(self) -> int | None:
        values = [
            chapter.duration_seconds
            for chapter in self.chapters
            if chapter.duration_seconds is not None
        ]
        return sum(values) if values else None


def _bounded_plain_text(value: Any, maximum: int) -> str | None:
    if value is None:
        return None
    raw = html.unescape(str(value))
    text = (
        BeautifulSoup(raw, "html.parser").get_text(" ", strip=True)
        if "<" in raw
        else raw
    )
    text = re.sub(r"\s+", " ", text).strip()
    return text[:maximum].strip() or None


def _validated_public_url(value: Any) -> tuple[str, str] | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        validated = validate_podcast_url(value, allow_private=False)
    except UnsafePodcastUrlError:
        return None
    try:
        query = parse_qsl(urlsplit(validated.value).query, keep_blank_values=True)
    except ValueError:
        return None
    if any(key.casefold() in _SENSITIVE_QUERY_KEYS for key, _value in query):
        return None
    return validated.value, validated.identity


def validate_audiobook_feed_url(value: str) -> tuple[str, str]:
    validated = _validated_public_url(value)
    if validated is None:
        raise AudiobookFeedParseError(
            "audiobook_feed_url_not_allowed",
            "Audiobook feeds must use a public HTTP or HTTPS URL without credentials.",
        )
    return validated


def _audio_enclosure(entry: Any) -> tuple[str, str, str | None, int | None] | None:
    candidates: list[Any] = []
    candidates.extend(entry.get("links", []) or [])
    candidates.extend(entry.get("enclosures", []) or [])
    seen: set[str] = set()
    for link in candidates:
        if not hasattr(link, "get"):
            continue
        href = link.get("href") or link.get("url")
        if not isinstance(href, str) or href in seen:
            continue
        seen.add(href)
        mime_raw = str(link.get("type") or "").strip().lower()
        rel = str(link.get("rel") or "").strip().lower()
        try:
            suffix = urlsplit(href).path.lower()
        except ValueError:
            continue
        if not mime_raw.startswith("audio/") and not (
            rel == "enclosure" and suffix.endswith(_SUPPORTED_AUDIO_SUFFIXES)
        ):
            continue
        validated = _validated_public_url(href)
        if validated is None:
            continue
        normalized_url, identity = validated
        try:
            raw_size = int(link.get("length")) if link.get("length") else None
        except (TypeError, ValueError):
            raw_size = None
        size = raw_size if raw_size is not None and raw_size > 0 else None
        return normalized_url, identity, mime_raw or None, size
    return None


def _positive_episode_number(entry: Any) -> int | None:
    raw = entry.get("itunes_episode")
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def _feed_image(feed: Any) -> str | None:
    for raw in (feed.get("image"), feed.get("itunes_image")):
        if isinstance(raw, dict):
            raw = raw.get("href") or raw.get("url")
        validated = _validated_public_url(raw)
        if validated is not None:
            return validated[0]
    return None


def _language(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower().replace("_", "-")
    if not normalized or len(normalized) > 35:
        return None
    if not re.fullmatch(r"[a-z]{2,8}(?:-[a-z0-9]{1,8})*", normalized):
        return None
    return normalized


def _author_and_title(feed: Any, raw_title: str) -> tuple[str, str | None, str | None]:
    publisher = _bounded_plain_text(
        (feed.get("publisher_detail") or {}).get("name")
        if isinstance(feed.get("publisher_detail"), dict)
        else feed.get("publisher"),
        MAX_TITLE_CHARS,
    )
    feed_author = _bounded_plain_text(
        feed.get("itunes_author") or feed.get("author"), MAX_TITLE_CHARS
    )
    if publisher is None:
        publisher = feed_author

    author = feed_author if feed_author and feed_author != publisher else None
    title = raw_title
    tags = {
        value
        for tag in (feed.get("tags") or [])
        if isinstance(tag, dict)
        for value in [_bounded_plain_text(tag.get("term"), MAX_TITLE_CHARS)]
        if value
    }
    # Some public-library feeds put their service name in author/publisher and
    # encode the actual creator in the conventional feed-title suffix. Prefer an
    # exact matching category when supplied, then accept the final ` by ` field;
    # never mine free-form descriptions for a creator.
    folded_title = raw_title.casefold()
    for tag in sorted(tags, key=len, reverse=True):
        marker = f" by {tag}".casefold()
        if (
            folded_title.endswith(marker)
            and tag.casefold() != (publisher or "").casefold()
        ):
            title = raw_title[: -len(marker)].strip() or raw_title
            author = tag
            break
    if author is None and " by " in folded_title:
        split_at = folded_title.rfind(" by ")
        candidate_title = raw_title[:split_at].strip()
        candidate_author = raw_title[split_at + 4 :].strip()
        if candidate_title and 1 <= len(candidate_author) <= MAX_TITLE_CHARS:
            title = candidate_title
            author = candidate_author
    return title, author, publisher


def normalize_audiobook_feed_document(
    document: bytes,
    *,
    request_url: str,
    final_url: str | None = None,
) -> ParsedAudiobookFeed:
    if not isinstance(document, bytes) or not document:
        raise AudiobookFeedParseError(
            "audiobook_feed_empty", "Audiobook feed response is empty."
        )
    request_value, request_identity = validate_audiobook_feed_url(request_url)
    final_value, final_identity = validate_audiobook_feed_url(
        final_url or request_value
    )

    parsed = feedparser.parse(document)
    feed = parsed.feed
    raw_entries = list(parsed.entries or [])
    if isinstance(parsed.get("bozo_exception"), SAXParseException) or (
        bool(getattr(parsed, "bozo", False)) and not feed and not raw_entries
    ):
        raise AudiobookFeedParseError(
            "audiobook_feed_malformed", "Audiobook feed could not be parsed."
        )
    if len(raw_entries) > MAX_PLAYABLE_ENTRIES:
        raise AudiobookFeedParseError(
            "audiobook_feed_too_many_entries",
            f"Audiobook feeds may contain at most {MAX_PLAYABLE_ENTRIES} entries.",
        )

    raw_title = _bounded_plain_text(feed.get("title"), MAX_TITLE_CHARS)
    if raw_title is None:
        raise AudiobookFeedParseError(
            "audiobook_feed_missing_title", "Audiobook feed has no title."
        )
    title, author, publisher = _author_and_title(feed, raw_title)

    chapters: list[ParsedAudiobookChapter] = []
    unsupported = 0
    identities: dict[str, tuple[str, str]] = {}
    for document_order, entry in enumerate(raw_entries):
        enclosure = _audio_enclosure(entry)
        if enclosure is None:
            unsupported += 1
            continue
        enclosure_url, enclosure_identity, mime_type, file_size = enclosure
        raw_guid = _bounded_plain_text(entry.get("id") or entry.get("guid"), 2048)
        upstream_identity = (
            "guid:" + hashlib.sha256(raw_guid.encode("utf-8")).hexdigest()
            if raw_guid
            else "enclosure:"
            + hashlib.sha256(enclosure_identity.encode("utf-8")).hexdigest()
        )
        title_value = _bounded_plain_text(entry.get("title"), MAX_TITLE_CHARS)
        chapter_title = title_value or f"Chapter {len(chapters) + 1}"
        material = (enclosure_identity, chapter_title)
        previous = identities.get(upstream_identity)
        if previous is not None:
            if previous != material:
                raise AudiobookFeedParseError(
                    "audiobook_feed_conflicting_identity",
                    "Audiobook feed contains conflicting entries with the same identity.",
                )
            continue
        identities[upstream_identity] = material
        duration = parse_duration(entry.get("itunes_duration"))
        chapters.append(
            ParsedAudiobookChapter(
                upstream_identity=upstream_identity,
                preview_id=hashlib.sha256(
                    upstream_identity.encode("utf-8")
                ).hexdigest()[:24],
                document_order=document_order,
                display_order=len(chapters),
                explicit_episode=_positive_episode_number(entry),
                title=chapter_title,
                enclosure_url=enclosure_url,
                enclosure_identity=enclosure_identity,
                mime_type=mime_type,
                file_size_bytes=file_size,
                duration_seconds=duration
                if duration is not None and duration >= 0
                else None,
            )
        )

    if not chapters:
        raise AudiobookFeedParseError(
            "audiobook_feed_no_supported_audio",
            "Audiobook feed has no supported public audio entries.",
        )

    episode_numbers = [chapter.explicit_episode for chapter in chapters]
    complete_numbering = all(value is not None for value in episode_numbers)
    unique_numbering = len(
        {value for value in episode_numbers if value is not None}
    ) == len(chapters)
    if complete_numbering and unique_numbering:
        ordered = sorted(chapters, key=lambda item: int(item.explicit_episode or 0))
        ordering_basis = "explicit_episode"
        ordering_ambiguous = False
    else:
        ordered = chapters
        ordering_basis = "document"
        ordering_ambiguous = any(value is not None for value in episode_numbers)

    ordered = [
        replace(chapter, display_order=display_order)
        for display_order, chapter in enumerate(ordered)
    ]

    website = _validated_public_url(feed.get("link"))
    revision_payload = {
        "title": title,
        "author": author,
        "publisher": publisher,
        "language": _language(feed.get("language")),
        "chapters": [
            {
                "identity": chapter.upstream_identity,
                "order": chapter.display_order,
                "title": chapter.title,
                "enclosure": chapter.enclosure_identity,
                "mime": chapter.mime_type,
                "size": chapter.file_size_bytes,
                "duration": chapter.duration_seconds,
            }
            for chapter in ordered
        ],
    }
    revision = hashlib.sha256(
        json.dumps(
            revision_payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()
    return ParsedAudiobookFeed(
        request_url=request_value,
        request_identity=request_identity,
        final_url=final_value,
        final_identity=final_identity,
        revision=revision,
        title=title,
        author=author,
        publisher=publisher,
        description=_bounded_plain_text(
            feed.get("summary") or feed.get("description") or feed.get("subtitle"),
            MAX_DESCRIPTION_CHARS,
        ),
        language=_language(feed.get("language")),
        cover_url=_feed_image(feed),
        website_url=website[0] if website is not None else None,
        chapters=tuple(ordered),
        source_entry_count=len(raw_entries),
        unsupported_entry_count=unsupported,
        ordering_basis=ordering_basis,
        ordering_ambiguous=ordering_ambiguous,
    )
