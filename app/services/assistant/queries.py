"""Project authenticated business reads into bounded, versioned tool results."""

import hashlib
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from app.models import assistant as m
from app.models.assistant import learning as records
from app.services.assistant.catalog import failure
from app.services.learning.source_admission import learning_book_id

CONTEXT = "/api/learning/context"
PAGE_TEXT_LIMIT = 12_000
FRAGMENT_LIMIT = 3_000


class QueryCursor:
    def __init__(self, action, *filters):
        scope = json.dumps([action.name, *filters], separators=(",", ":"))
        self.scope = hashlib.sha256(scope.encode()).hexdigest()[:24]
        self.value = action.cursor

    def read(self, *types):
        if self.value is None:
            return None
        payload = json.loads(self.value)
        if (
            not isinstance(payload, list)
            or len(payload) != len(types) + 1
            or payload[0] != self.scope
        ):
            raise ValueError("Invalid continuation")
        if any(type(value) is not kind for value, kind in zip(payload[1:], types)):
            raise ValueError("Invalid continuation")
        return payload[1:]

    def next(self, *position):
        return json.dumps(
            [self.scope, *position], ensure_ascii=False, separators=(",", ":")
        )


def _params(names, values):
    return dict(zip(names, values)) if values is not None else {}


def _next(cursor, page, *keys):
    position = [page.get(key) for key in keys]
    return (
        cursor.next(*position) if all(value is not None for value in position) else None
    )


def _fragments(rows, index, offset, limit):
    entries = []
    remaining = PAGE_TEXT_LIMIT
    while index < len(rows) and len(entries) < limit and remaining:
        row = rows[index]
        text = row["text"]
        if offset > len(text) or (offset and offset == len(text)):
            raise ValueError("Invalid fragment offset")
        chunk = text[offset : offset + min(remaining, FRAGMENT_LIMIT)]
        if chunk:
            end = offset + len(chunk)
            entries.append(
                {
                    **row,
                    "text": chunk,
                    "offset": offset,
                    "complete": offset == 0 and end == len(text),
                }
            )
            remaining -= len(chunk)
            if end < len(text):
                offset = end
                continue
        index += 1
        offset = 0
    return entries, (index, offset) if index < len(rows) else None


def _position(cursor, revision, row_count, start):
    previous = cursor.read(str, int, int)
    if previous is None:
        return start, 0
    old_revision, index, offset = previous
    if old_revision != revision:
        return None
    if not 0 <= index < row_count or offset < 0:
        raise ValueError("Invalid fragment position")
    return index, offset


async def _read_chapter(action: records.ReadChapter, get):
    core = await get(
        "/api/content/reading/core",
        {
            "source_id": action.source_id,
            "include_sentences": action.view == "sentences",
        },
    )
    revision = core["core_revision"]
    if core["id"] != action.source_id or (
        action.revision is not None and action.revision != revision
    ):
        return failure("stale", "target_changed")
    location = await get(f"{CONTEXT}/chapter-location", {"source_id": action.source_id})
    if location and core["source_type"] == "epub" and location["revision"] != revision:
        return failure("stale", "target_changed")
    location = records.ChapterLocation(
        **{
            **(location or {"source_id": action.source_id}),
            "revision": revision,
            "chapter_title": core["title"][:768] or "Untitled chapter",
        }
    )
    start = 0
    if action.view == "full_text":
        if action.around_sentence is not None or action.expected_sentence is not None:
            return failure("failed", "invalid_arguments")
        rows = [{"text": core["full_text"]}]
    else:
        rows = [
            {
                "sentence_index": row["index"],
                "block_id": row.get("block_id"),
                "anchor_id": row.get("anchor_id"),
                "text": row["text"],
            }
            for row in core["sentences"] or []
        ]
        if action.around_sentence is not None:
            anchor = next(
                (
                    i
                    for i, row in enumerate(rows)
                    if row["sentence_index"] == action.around_sentence
                ),
                None,
            )
            if anchor is None or (
                action.expected_sentence is not None
                and rows[anchor]["text"] != action.expected_sentence
            ):
                return failure("stale", "target_changed")
            start = max(0, anchor - min(2, (action.limit - 1) // 2))
        elif action.expected_sentence is not None:
            return failure("failed", "invalid_arguments")
    cursor = QueryCursor(action, action.source_id, action.view)
    position = _position(cursor, revision, len(rows), start)
    if position is None:
        return failure("stale", "target_changed")
    entries, after = _fragments(rows, *position, action.limit)
    return records.ChapterRead(
        name=action.name,
        location=location,
        sentence_count=core["sentence_count"],
        view=action.view,
        around_sentence=action.around_sentence,
        entries=[records.ChapterFragment(**row) for row in entries],
        next_cursor=cursor.next(revision, *after) if after else None,
    )


async def _read_transcript(action: records.PodcastTranscript, get):
    source = await get(f"{CONTEXT}/podcast-transcript-source/{action.episode_id}", {})
    revision = source["revision"]
    if action.revision is not None and action.revision != revision:
        return failure("stale", "target_changed")
    cursor = QueryCursor(action, action.episode_id)
    metadata = {
        "name": action.name,
        "episode_id": action.episode_id,
        "episode_title": source["title"][:768] or "Untitled episode",
        "feed_title": source["feed_title"][:768] or None,
        "revision": revision,
        "position_sec": action.position_sec,
    }
    if not revision or revision == "missing":
        if action.cursor is not None:
            return failure("stale", "target_changed")
        return records.TranscriptRead(
            **metadata, available=False, entries=[], next_cursor=None
        )
    try:
        content = await get(f"/api/content/player/podcast/{action.episode_id}", {})
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code != 400:
            raise
        if action.revision is not None or action.cursor is not None:
            return failure("stale", "target_changed")
        return records.TranscriptRead(
            **metadata, available=False, entries=[], next_cursor=None
        )
    if content["metadata"].get("transcript_revision") != revision:
        return failure("stale", "target_changed")
    rows = [
        {
            "index": index,
            "start_sec": max(0, block["start_time"]),
            "end_sec": block["end_time"],
            "text": block["text"],
        }
        for index, block in enumerate(content["blocks"])
        if block["type"] == "audio_segment"
        and block["text"].strip()
        and 0 <= block["start_time"] < block["end_time"] <= 604800
    ]
    start = 0
    if action.position_sec is not None and rows:
        anchor = next(
            (i for i, row in enumerate(rows) if row["end_sec"] > action.position_sec),
            len(rows) - 1,
        )
        start = max(0, anchor - min(2, (action.limit - 1) // 2))
    position = _position(cursor, revision, len(rows), start)
    if position is None:
        return failure("stale", "target_changed")
    entries, after = _fragments(rows, *position, action.limit)
    return records.TranscriptRead(
        **metadata,
        available=bool(rows),
        entries=[
            records.TranscriptFragment.model_validate(
                {k: v for k, v in row.items() if k != "complete"}
            )
            for row in entries
        ],
        next_cursor=cursor.next(revision, *after) if after else None,
    )


async def _read_learning_page(action, get):
    params = {"limit": action.limit}
    if isinstance(action, records.PodcastHistory):
        cursor = QueryCursor(action)
        params.update(_params(("before_at", "before_id"), cursor.read(str, int)))
        page = await get(f"{CONTEXT}/podcast-history", params)
        return records.ListeningHistory(
            name=action.name,
            entries=page["items"],
            next_cursor=_next(cursor, page, "next_at", "next_id"),
        )

    if action.source_id is not None:
        params["source_id"] = action.source_id
    params["learning_language"] = action.learning_language
    if isinstance(action, records.ListHighlights):
        query = action.query.strip()
        cursor = QueryCursor(action, action.learning_language, action.source_id, query)
        params.update(
            _params(("before_at", "before_id"), cursor.read(str, str)), query=query
        )
        page = await get(f"{CONTEXT}/highlights", params)
        return records.Highlights(
            learning_language=action.learning_language,
            name=action.name,
            entries=page["items"],
            next_cursor=_next(cursor, page, "next_at", "next_id"),
        )
    if isinstance(action, records.DueReviewWords):
        cursor = QueryCursor(action, action.learning_language, action.source_id)
        params.update(_params(("after_at", "after_id"), cursor.read(str, str)))
        page = await get(f"{CONTEXT}/due-words", params)
        return records.DueWords(
            learning_language=action.learning_language,
            name=action.name,
            entries=page["items"],
            next_cursor=_next(cursor, page, "next_at", "next_id"),
        )
    return await _read_word_activity(action, get, params)


def _project_lookup_log(row):
    source_id = row["source_id"]
    # Browser history can contain URLs. Send the saved title instead.
    if source_id and (len(source_id) > 256 or "/" in source_id or "\\" in source_id):
        source_id = None
    return records.VocabularyLookup(
        learning_language=row["learning_language"],
        item_type=row["item_type"],
        word=row["word"][:768],
        last_looked_up_at=row["last_looked_up_at"],
        lookup_count=row["lookup_count"],
        source_id=source_id or None,
        source_type=row["source_type"][:256] or None,
        source_title=(row.get("source_title") or "")[:768] or None,
        chapter_title=(row.get("chapter_title") or "")[:768] or None,
        context_sentence=(row.get("context_sentence") or "")[:768] or None,
    )


async def _read_word_activity(action: records.WordActivity, get, params):
    cursor = QueryCursor(
        action,
        "vocabulary_lookup_logs",
        action.learning_language,
        action.source_id,
        action.order,
    )
    if action.order == "most_clicked":
        params.update(_params(("after_count", "after_id"), cursor.read(int, int)))
        page = await get(f"{CONTEXT}/vocabulary-rankings", params)
        entries = page["items"]
        next_cursor = _next(cursor, page, "next_count", "next_id")
    else:
        params.update(
            _params(("before_created_at", "before_id"), cursor.read(str, int))
        )
        if action.source_id and learning_book_id(action.source_id) is not None:
            params["scope"] = "book"
        rows = await get("/api/vocabulary/logs", {**params, "limit": action.limit + 1})
        entries = [_project_lookup_log(row) for row in rows[: action.limit]]
        last = rows[action.limit - 1] if len(rows) > action.limit else None
        next_cursor = (
            cursor.next(last["last_looked_up_at"], last["id"]) if last else None
        )
    return records.WordsObserved(
        learning_language=action.learning_language,
        name=action.name,
        order=action.order,
        entries=entries,
        next_cursor=next_cursor,
    )


async def _find_highlight(action, get):
    page = await get(
        f"{CONTEXT}/highlights",
        {
            "query": action.query.strip(),
            "limit": 8,
            "learning_language": action.learning_language,
        },
    )
    entries = []
    for row in page["items"]:
        location = row["location"]
        if (
            row["kind"] not in {"word", "phrase", "sentence"}
            or row["sentence_index"] is None
            or not location["revision"]
            or not row["sentence"]
        ):
            continue
        target = m.Passage(
            kind="passage",
            source_id=location["source_id"],
            revision=location["revision"],
            sentence_index=row["sentence_index"],
            quote=row["sentence"],
        )
        entries.append(
            m.Evidence(term=row["text"], target=target, provenance="saved_review")
        )
    partial = page["next_at"] is not None or len(entries) < len(page["items"])
    return m.SearchResult(
        learning_language=action.learning_language,
        name=action.name,
        entries=entries,
        coverage="partial" if partial else "complete",
    )


async def _recorded_time(action, get):
    try:
        today = datetime.now(ZoneInfo(action.timezone)).date()
        start, end = (
            date.fromisoformat(action.start_date),
            date.fromisoformat(action.end_date),
        )
    except (ValueError, ZoneInfoNotFoundError):
        return failure("failed", "invalid_arguments")
    if (
        not start <= end <= today
        or (end - start).days > 30
        or (today - start).days >= 365
    ):
        return failure("failed", "invalid_arguments")
    page = await get(
        "/api/performance/study-time",
        {"days": max(7, (today - start).days + 1), "tz": action.timezone},
    )
    if page.get("meta", {}).get("db_error"):
        return failure("failed", "not_available")
    total = sum(
        int(row["total"])
        for row in page["daily"]
        if action.start_date <= row["date"] <= action.end_date
    )
    target = m.Statistics(
        kind="statistics",
        start_date=action.start_date,
        end_date=action.end_date,
        timezone=action.timezone,
    )
    return m.RecordedTime(
        name=action.name,
        recorded_seconds=total,
        coverage="recorded_activity_only",
        target=target,
    )


async def query_learning_records(action: m.ServerAction, get):
    try:
        if isinstance(action, m.StudyTime):
            data = await _recorded_time(action, get)
        elif isinstance(action, m.FindHighlight):
            data = await _find_highlight(action, get)
        elif isinstance(action, records.ReadChapter):
            data = await _read_chapter(action, get)
        elif isinstance(action, records.PodcastTranscript):
            data = await _read_transcript(action, get)
        else:
            data = await _read_learning_page(action, get)
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        if status in (401, 403):
            return failure("denied", "not_admitted")
        return failure(
            "failed", "invalid_arguments" if status == 422 else "not_available"
        )
    except ValueError:
        return failure("failed", "invalid_arguments")
    return (
        data
        if isinstance(data, m.Failure)
        else m.Success(status="succeeded", data=data)
    )


def bind_learning_queries(app, headers):
    # Only fixed, co-resident business routes receive the existing auth headers.
    async def execute(action, _user):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://localhost",
            headers=headers,
        ) as client:

            async def get(path, params):
                response = await client.get(path, params=params)
                response.raise_for_status()
                return response.json()

            return await query_learning_records(action, get)

    return execute
