# ruff: noqa: F811 -- shared isolated SQL and byte-adapter fixture
"""Real SQL eligibility, without parsing, provider calls or item JSON hydration."""

import pytest
from sqlalchemy import event, select

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.index.managed_build_candidates import stale_managed_builds
from app.services.content.index.managed_build_policy import current_managed_build_policy
from tests.helpers.content_publications import publications, publish_pdf  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


async def recorded(sessions, item_id, policy):
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        item.detail_json = {**item.detail_json, "managed_build_policy": policy}
        await db.commit()


@pytest.mark.asyncio
async def test_only_explicit_stale_policy_enters_shared_bounded_work(
    publications, tmp_path
):
    _, sessions, ids, provider = publications
    pub_a, _, _ = await publish_pdf(publications, tmp_path, item_id=ids[0])
    pub_b, _, spec = await publish_pdf(
        publications, tmp_path, item_id=ids[1], operation="other"
    )
    current = current_managed_build_policy("pdf").fingerprint
    await recorded(sessions, ids[0], current)
    await recorded(sessions, ids[1], "0" * 64)
    async with sessions() as db:
        db.add(LibraryEntry(user_id="bob", source_item_id=ids[1], status="active"))
        await db.commit()
    calls = len(provider.calls)
    hydrated = []

    def loaded(row, _context):
        hydrated.append(type(row).__name__)

    for model in (SourceItem, ContentPublication):
        event.listen(model, "load", loaded)
    try:
        async with sessions() as db:
            result = await stale_managed_builds(db, scope="all")
    finally:
        for model in (SourceItem, ContentPublication):
            event.remove(model, "load", loaded)
    assert len(result.candidates) == 1
    candidate = result.candidates[0]
    assert (candidate.item_id, candidate.publication_id, candidate.revision) == (
        ids[1],
        pub_b,
        spec.revision,
    )
    assert candidate.previous_policy == "0" * 64 and candidate.target_policy == current
    assert candidate.kind == "pdf" and pub_b != pub_a
    assert not result.has_more and result.after_item_id == ids[1]
    assert not hydrated and len(provider.calls) == calls
    async with sessions() as db:
        for scope in ("reading", "pdf"):
            assert (
                await stale_managed_builds(db, scope=scope)
            ).candidates == result.candidates
        for scope in ("visual-reading", "audiobook"):
            assert not (await stale_managed_builds(db, scope=scope)).candidates


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "policy", [None, "", "z" * 64, "0" * 65, {"unknown": "policy"}]
)
async def test_missing_or_invalid_history_is_not_permission_to_reparse(
    publications, tmp_path, policy
):
    _, sessions, ids, _ = publications
    await publish_pdf(publications, tmp_path)
    await recorded(sessions, ids[0], policy)
    async with sessions() as db:
        assert not (await stale_managed_builds(db, scope="reading")).candidates


@pytest.mark.asyncio
async def test_keyset_advances_even_across_malformed_fixed_length_policy(
    publications, tmp_path
):
    _, sessions, ids, _ = publications
    await publish_pdf(publications, tmp_path, item_id=ids[0])
    await publish_pdf(publications, tmp_path, item_id=ids[1], operation="other")
    await recorded(sessions, ids[0], "z" * 64)
    await recorded(sessions, ids[1], "0" * 64)
    async with sessions() as db:
        first = await stale_managed_builds(db, scope="all", limit=1)
        second = await stale_managed_builds(
            db, scope="all", limit=1, after_item_id=first.after_item_id
        )
        end = await stale_managed_builds(
            db, scope="all", limit=1, after_item_id=second.after_item_id
        )
    assert not first.candidates and first.has_more and first.after_item_id == ids[0]
    assert [c.item_id for c in second.candidates] == [ids[1]]
    assert not end.candidates and not end.has_more


@pytest.mark.asyncio
@pytest.mark.parametrize("boundary", ["item", "source", "publication", "membership"])
async def test_unavailable_or_unowned_publications_are_never_candidates(
    publications, tmp_path, boundary
):
    _, sessions, ids, _ = publications
    publication, _, _ = await publish_pdf(publications, tmp_path)
    await recorded(sessions, ids[0], "0" * 64)
    async with sessions() as db:
        item = await db.get(SourceItem, ids[0])
        if boundary == "item":
            item.status = "inactive"
        elif boundary == "source":
            (await db.get(ContentSource, item.source_db_id)).status = "inactive"
        elif boundary == "publication":
            (await db.get(ContentPublication, publication)).state = "retired"
        else:
            membership = await db.scalar(
                select(LibraryEntry).where(LibraryEntry.source_item_id == ids[0])
            )
            membership.status = "removed"
            membership.removed_at = utc_now()
        await db.commit()
    async with sessions() as db:
        assert not (await stale_managed_builds(db, scope="all")).candidates


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "options",
    [
        {"scope": "rss"},
        {"scope": "all", "limit": 0},
        {"scope": "all", "limit": 129},
        {"scope": "all", "limit": True},
        {"scope": "all", "after_item_id": -1},
        {"scope": "all", "after_item_id": True},
    ],
)
async def test_invalid_page_never_opens_sql(options):
    with pytest.raises(ValueError):
        await stale_managed_builds(None, **options)
