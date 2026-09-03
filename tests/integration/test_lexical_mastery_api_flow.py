from __future__ import annotations

import pytest
from sqlalchemy import func, select

from app.models.orm import UserMasteredLexicalItem

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_lexical_mastery_http_api_is_canonical_and_idempotent(
    client,
    db_session,
):
    first_response = await client.put(
        "/api/vocabulary/mastery",
        json={"text": "  ＤＯＮ’T\u00a0STOP  ", "mastered": True},
    )
    assert first_response.status_code == 200
    assert first_response.json() == {
        "canonical_text": "don't stop",
        "item_type": "phrase",
        "mastered": True,
    }

    repeated_response = await client.put(
        "/api/vocabulary/mastery",
        json={"text": "DON'T\tSTOP", "mastered": True},
    )
    assert repeated_response.status_code == 200
    assert repeated_response.json() == first_response.json()

    row_count = await db_session.scalar(
        select(func.count())
        .select_from(UserMasteredLexicalItem)
        .where(
            UserMasteredLexicalItem.user_id == "default_user",
            UserMasteredLexicalItem.item_type == "phrase",
            UserMasteredLexicalItem.canonical_text == "don't stop",
        )
    )
    assert row_count == 1

    removed_response = await client.put(
        "/api/vocabulary/mastery",
        json={"text": "don't stop", "mastered": False},
    )
    assert removed_response.status_code == 200
    assert removed_response.json()["mastered"] is False

    repeated_remove_response = await client.put(
        "/api/vocabulary/mastery",
        json={"text": "don't stop", "mastered": False},
    )
    assert repeated_remove_response.status_code == 200
    assert repeated_remove_response.json() == removed_response.json()

    remaining_count = await db_session.scalar(
        select(func.count()).select_from(UserMasteredLexicalItem)
    )
    assert remaining_count == 0


@pytest.mark.asyncio
async def test_lexical_mastery_http_api_rejects_empty_canonical_text(client):
    response = await client.put(
        "/api/vocabulary/mastery",
        json={"text": "\u2003\u00a0", "mastered": True},
    )

    assert response.status_code == 422
    error = response.json()
    assert error["error"] == "request.validation"
    assert error["message"] == "Request validation failed."
    assert "Lexical item text must not be empty" not in response.text
