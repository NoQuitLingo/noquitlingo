from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import func, select, update

from app.core.datetime_utils import utc_now
from app.models.orm import (
    LibraryEntry,
    ReadingReviewTargetOrigin,
    ReviewSchedule,
    ReviewTransition,
)
from app.services.learning.lexical_mastery_service import set_lexical_mastery
from app.services.learning.reading_review_service import record_ordinary_reading_query
from app.services.learning.reading_target_review_service import enroll_target
from app.services.learning.review_workspace_service import (
    WorkspaceCursorChanged,
    browse_page,
    project_workspace,
    source_index,
)
from tests.review_test_factory import readable_review_source


@pytest.mark.parametrize(
    "title, override, expected",
    [
        ("《城市漫游》", None, "C"),
        ("山海之间", None, "S"),
        ("24 小时以后", None, "#"),
        ("Échos", None, "E"),
        ("重庆故事", "C", "C"),
        ("", None, "#"),
    ],
)
def test_source_initial_is_shared_and_deterministic(title, override, expected):
    assert source_index(title, override)[0] == expected


@pytest.mark.asyncio
async def test_workspace_counts_locations_separately_from_tasks_and_search(db_session):
    now = utc_now()
    _, first_book, first_unit = await readable_review_source(
        db_session, source_id="epub:first:0", user_id="u1"
    )
    _, second_book, _ = await readable_review_source(
        db_session, source_id="epub:second:0", user_id="u1"
    )
    await readable_review_source(db_session, source_id="epub:private:0", user_id="u2")
    lexical_targets = [
        await enroll_target(
            learning_language="en",
            db=db_session,
            user_id="u1",
            source_id="epub:first:0",
            sentence_index=1,
            sentence_text="A curious fox jumped over the fence.",
            kind=kind,
            text=text,
            enrolled_at=now - timedelta(days=2),
        )
        for kind, text in [("word", "curious"), ("phrase", "jumped over")]
    ]
    await enroll_target(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_id="epub:second:0",
        sentence_index=2,
        sentence_text="Tomorrow's sentence.",
        kind="sentence",
        text="Tomorrow's sentence.",
        enrolled_at=now,
    )
    private_target = await enroll_target(
        learning_language="en",
        db=db_session,
        user_id="u2",
        source_id="epub:private:0",
        sentence_index=0,
        sentence_text="Other account.",
        kind="sentence",
        text="Other account.",
        enrolled_at=now - timedelta(days=2),
    )
    waited = await record_ordinary_reading_query(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:first:0",
        sentence_index=3,
        sentence_text="The fox waited.",
        query="waited",
        title="Chapter",
        observed_at=now - timedelta(days=2),
        commit=False,
    )
    workspace = await project_workspace(db_session, "u1", "reading")
    sources = browse_page(workspace, view="sources", query="curious", limit=1)
    assert sources.total_count == 2  # Same title, different canonical parent.
    assert sources.entry_count == 4
    assert sources.eligible_task_count == 3
    assert sources.next_cursor
    second = browse_page(
        workspace, view="sources", query="curious", limit=1, cursor=sources.next_cursor
    )
    assert second.items[0].id != sources.items[0].id
    assert second.items[0].title == sources.items[0].title == "Book"
    assert {entry.task.unit_id for entry in workspace.entries} == {
        "epub:first:0",
        "epub:second:0",
    }
    chapter = browse_page(workspace, view="units", unit_id="epub:first:0")
    assert chapter.items[0].entry_count == 3
    assert chapter.items[0].eligible_task_count == 3
    assert len({target.schedule_id for target in [*lexical_targets, waited]}) == 3
    filtered = browse_page(workspace, view="entries", query="jumped over")
    assert (
        filtered.total_count == 2
    )  # Both locations share the matching saved sentence.
    assert filtered.eligible_task_count == 2
    tasks = browse_page(workspace, view="tasks", query="jumped over")
    assert [item.kind for item in tasks.items] == ["reading_target", "reading_target"]
    assert {item.item_id for item in tasks.items} == {
        target.id for target in lexical_targets
    }
    assert all(
        str(UUID(item.item_id)) == item.item_id
        and item.key == f"reading_target:{item.item_id}"
        for item in tasks.items
    )
    phrase_key = f"reading_target:{lexical_targets[1].id}"
    waited_key = f"reading_target:{waited.id}"
    missing_key = "reading_target:00000000-0000-0000-0000-000000000001"
    probed = browse_page(
        workspace,
        view="units",
        query="jumped over",
        limit=1,
        probe_task_keys=[phrase_key, waited_key, missing_key],
    )
    assert probed.eligible_task_count == 2
    assert [(proof.key, proof.counted) for proof in probed.contributions] == [
        (phrase_key, True),
        (waited_key, False),
        (missing_key, False),
    ]
    assert probed.contributions[0].task.cycle == 0
    assert (
        probed.version
        == browse_page(workspace, view="units", query="jumped over", limit=1).version
    )
    # Directory probes have the same search-independent membership as its counts.
    directory = browse_page(
        workspace,
        view="sources",
        query="no match",
        limit=1,
        probe_task_keys=[phrase_key, waited_key],
    )
    assert all(proof.counted for proof in directory.contributions)
    assert directory.total_count == 2
    assert directory.entry_count == sources.entry_count == 4
    assert directory.eligible_task_count == sources.eligible_task_count == 3
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    )
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(workspace, view="sources", cursor="not-a-cursor")
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(workspace, view="units", cursor=sources.next_cursor)

    # Unresolved history remains visible even when paused/Known or when the
    # original Unit row has been reused for a different book and generation.
    curious = lexical_targets[0]
    private_target.material_status = "unresolved"
    for target in (curious, waited):
        target.material_status = "unresolved"
        db_session.add(
            ReadingReviewTargetOrigin(
                user_id="u1",
                target_id=target.id,
                origin_key=f"reading:{target.id}",
                origin_kind="reading",
                legacy_item_id=1,
                migration_version="test",
                history_disposition="retained",
                schedule_snapshot={},
                resolution={"source_item_id": first_book.id},
            )
        )
    await db_session.execute(
        update(ReviewSchedule)
        .where(ReviewSchedule.id == curious.schedule_id)
        .values(status="paused")
    )
    await db_session.flush()
    for kind, text in (("word", "curious"), ("phrase", "jumped over")):
        await set_lexical_mastery(
            learning_language="en",
            item_type=kind,
            db=db_session,
            user_id="u1",
            text=text,
            mastered=True,
            commit=False,
            invalidate=False,
        )
    first_unit.source_item_id = second_book.id
    first_unit.unit_index = 1
    first_unit.progress_total = 0
    await db_session.flush()
    evidence = await project_workspace(db_session, "u1", "reading")
    book_id = f"book:{first_book.id}"
    historical_unit_id = f"historical:reading:{book_id}"
    historical = browse_page(evidence, view="entries", source_id=book_id)
    assert {entry.task.item_id for entry in historical.items} == {curious.id, waited.id}
    assert {entry.context for entry in historical.items} == {
        "A curious fox jumped over the fence.",
        "The fox waited.",
    }
    assert all(
        entry.material_status == "unresolved"
        and entry.sentence_index is None
        and entry.revision is None
        and not entry.task.eligible
        and entry.task.unit_id == historical_unit_id
        for entry in historical.items
    )
    unit = evidence.units[historical_unit_id]
    assert unit.material_status == "unresolved"
    assert unit.source_type == "historical_evidence"
    assert unit.revision is None
    assert (unit.entry_count, unit.eligible_task_count) == (2, 0)
    assert evidence.sources[book_id].material_status == "canonical"
    assert evidence.sources[book_id].title == first_book.title
    assert len(evidence.entries) == 3  # Other account and canonical Known stay hidden.
    filtered_evidence = browse_page(
        evidence,
        view="entries",
        query="fox",
        limit=1,
        probe_task_keys=[f"reading_target:{curious.id}", waited_key],
    )
    assert (filtered_evidence.entry_count, filtered_evidence.eligible_task_count) == (
        2,
        0,
    )
    assert filtered_evidence.next_cursor
    assert not any(proof.counted for proof in filtered_evidence.contributions)
    assert (
        browse_page(
            evidence,
            view="entries",
            query="fox",
            limit=1,
            cursor=filtered_evidence.next_cursor,
        )
        .items[0]
        .id
        != filtered_evidence.items[0].id
    )
    assert browse_page(evidence, view="tasks", source_id=book_id).items == []

    # Withdrawal hides book metadata, not the account's snapshots; deleting the
    # reused row cannot invalidate the immutable origin association either.
    await db_session.delete(first_unit)
    await db_session.execute(
        update(LibraryEntry)
        .where(
            LibraryEntry.user_id == "u1", LibraryEntry.source_item_id == first_book.id
        )
        .values(status="removed", removed_at=now)
    )
    await db_session.flush()
    withdrawn = await project_workspace(db_session, "u1", "reading")
    assert book_id not in withdrawn.sources
    fallback = withdrawn.sources["historical:reading"]
    assert fallback.material_status == "unresolved"
    assert fallback.cover_url is None
    assert (fallback.entry_count, fallback.eligible_task_count) == (2, 0)
    fallback_entries = browse_page(
        withdrawn, view="entries", source_id=fallback.id, query="fox"
    )
    assert {entry.id for entry in fallback_entries.items} == {
        entry.id for entry in historical.items
    }
    assert {entry.task.unit_id for entry in fallback_entries.items} == {
        "historical:reading:unresolved"
    }
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(
            withdrawn,
            view="entries",
            query="fox",
            limit=1,
            cursor=filtered_evidence.next_cursor,
        )

    # Restoring membership does not repair conflicting or non-integer lineage.
    await db_session.execute(
        update(LibraryEntry)
        .where(
            LibraryEntry.user_id == "u1", LibraryEntry.source_item_id == first_book.id
        )
        .values(status="active", removed_at=None)
    )
    for target, association in (
        (curious, second_book.id),
        (waited, str(first_book.id)),
    ):
        db_session.add(
            ReadingReviewTargetOrigin(
                user_id="u1",
                target_id=target.id,
                origin_key=f"reading:conflicting:{target.id}",
                origin_kind="reading",
                legacy_item_id=2,
                migration_version="test",
                history_disposition="retained",
                schedule_snapshot={},
                resolution={"source_item_id": association},
            )
        )
    await db_session.flush()
    ambiguous = await project_workspace(db_session, "u1", "reading")
    assert ambiguous.sources["historical:reading"].entry_count == 2
    assert book_id not in ambiguous.sources


@pytest.mark.asyncio
async def test_count_proof_version_changes_when_cycle_changes_without_count_change(
    db_session,
):
    now = utc_now()
    await readable_review_source(db_session, source_id="epub:cycle:0", user_id="u1")
    target = await enroll_target(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_id="epub:cycle:0",
        sentence_index=0,
        sentence_text="Still due.",
        kind="sentence",
        text="Still due.",
        enrolled_at=now - timedelta(days=2),
    )
    task_key = f"reading_target:{target.id}"
    before = browse_page(
        await project_workspace(db_session, "u1", "reading"),
        view="units",
        probe_task_keys=[task_key],
    )
    assert before.contributions[0].task.cycle == 0
    transition = ReviewTransition(
        schedule_id=target.schedule_id,
        rating="Good",
        answered_at=now,
        rating_mapper_version="test",
        scheduler_version="test",
    )
    db_session.add(transition)
    await db_session.flush()
    after = browse_page(
        await project_workspace(db_session, "u1", "reading"),
        view="units",
        probe_task_keys=[task_key],
    )
    assert after.eligible_task_count == before.eligible_task_count == 1
    assert after.version != before.version
    assert after.contributions[0].task.cycle == transition.id
