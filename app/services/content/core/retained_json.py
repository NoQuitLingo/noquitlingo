"""Content-only JSON publication. Callers supply a domain allowlist projection.

Never pass credentials, provider state or a raw endpoint payload to this helper.
Authorization and source-revision admission still happen in the domain owner.
"""

import hashlib
import json
import re
from urllib.parse import quote

from fastapi import Response
from fastapi.concurrency import run_in_threadpool

from app.language_core.material import LANGUAGE_FIELDS, language_fields
from app.services.content.core.local_retention import local_retention_headers


def retained_json_key(kind: str, source_id: str) -> str:
    encoded = quote(source_id, safe="-_.!~*'()")
    return f"{kind}/{encoded}/v1"


async def retained_json_response(
    payload: dict, *, key: str, revision: str, if_none_match: str | None = None
):
    def encode():
        body = json.dumps(
            payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
        return body, f'"{hashlib.sha256(body).hexdigest()}"'

    body, etag = await run_in_threadpool(encode)
    headers = {
        **local_retention_headers(key=key, revision=revision),
        "ETag": etag,
        "X-Content-Type-Options": "nosniff",
    }
    candidates = [
        value.strip().removeprefix("W/") for value in (if_none_match or "").split(",")
    ]
    if etag in candidates or "*" in candidates:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/json", headers=headers)


def visual_manifest(payload: dict) -> dict:
    metadata = payload["metadata"]
    result = {
        "id": payload["id"],
        "source_type": payload["source_type"],
        "title": payload["title"],
        "metadata": {
            key: metadata[key]
            for key in (
                "document_revision",
                "document_asset_path",
                "document_delivery_url",
                "pdf_load_policy",
                "reading_direction",
                "page_count",
                "image_delivery_urls",
            )
            if key in metadata
        },
    }
    if metadata.get("language_revision") == metadata["document_revision"]:
        result["metadata"].update(language_fields(metadata))
    result["metadata"]["page_refs"] = [
        {
            key: page[key]
            for key in (
                "index",
                "asset_path",
                "thumbnail_asset_path",
                "thumbnail_media_type",
                "width",
                "height",
            )
            if key in page
        }
        for page in metadata["page_refs"]
    ]
    return result


def audio_core(payload: dict) -> dict:
    metadata = payload.get("metadata") or {}
    # Remote playback URLs and user cursor/permission state remain live-owned.
    result = {
        "id": payload["id"],
        "source_type": payload["source_type"],
        "title": payload["title"],
        "blocks": [
            {
                key: block[key]
                for key in (
                    "type",
                    "text",
                    "start_time",
                    "end_time",
                    "timed_spans",
                    "sentences",
                    "block_id",
                    "anchor_id",
                )
                if block.get(key) is not None
            }
            for block in payload.get("blocks", [])
        ],
        "metadata": {
            key: metadata[key]
            for key in (
                "audio_language",
                *LANGUAGE_FIELDS,
                "episode_id",
                "feed_id",
                "feed_title",
                "book_title",
                "author",
                "published_at",
                "duration_seconds",
                "track_id",
                "book_id",
                "track_index",
                "track_count",
                "tracks",
                "media_revision",
                "source_revision",
                "subtitle_revision",
                "transcript_revision",
                "start_time",
                "end_time",
                "managed",
            )
            if metadata.get(key) is not None
        },
    }
    if payload.get("language"):
        result["language"] = payload["language"]
    if payload["source_type"] == "audiobook":
        book = quote(str(metadata["book_id"]), safe="")
        result["audio_url"] = (
            f"/api/content/audiobook/{book}/audio?track={metadata['track_index']}"
        )
        fragment = str(payload.get("audio_url") or "").partition("#")[2]
        if re.fullmatch(r"t=\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?)?", fragment):
            result["audio_url"] += f"#{fragment}"
    if "tracks" in result["metadata"]:
        result["metadata"]["tracks"] = [
            {key: track[key] for key in ("index", "title") if key in track}
            for track in result["metadata"]["tracks"]
        ]
    revision = hashlib.sha256(
        json.dumps(result, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    result["metadata"]["local_content_revision"] = revision
    return result
