from datetime import timedelta

import pytest
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.models.orm import ReviewTransition
from app.services.learning.reading_review_service import record_ordinary_reading_query
from app.services.learning.review_workspace_service import (
    WorkspaceCursorChanged,
    browse_page,
    project_workspace,
    source_index,
)
from tests.review_test_factory import readable_review_source, sentence_review_item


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
    await readable_review_source(db_session, source_id="epub:first:0", user_id="u1")
    await readable_review_source(db_session, source_id="epub:second:0", user_id="u1")
    await readable_review_source(db_session, source_id="epub:private:0", user_id="u2")
    db_session.add_all(
        [
            sentence_review_item(
                user_id="u1",
                source_id="epub:first:0",
                sentence_index=1,
                sentence_text="A curious fox jumped over the fence.",
                highlighted_items=["curious", "jumped over"],
                due_at=now - timedelta(days=1),
            ),
            sentence_review_item(
                user_id="u1",
                source_id="epub:second:0",
                sentence_index=2,
                sentence_text="Tomorrow's sentence.",
                due_at=now + timedelta(days=1),
            ),
            sentence_review_item(
                user_id="u2",
                source_id="epub:private:0",
                sentence_index=0,
                sentence_text="Other account.",
                due_at=now - timedelta(days=1),
            ),
        ]
    )
    await db_session.flush()
    await record_ordinary_reading_query(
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
    assert sources.eligible_task_count == 2
    assert sources.next_cursor
    second = browse_page(
        workspace, view="sources", query="curious", limit=1, cursor=sources.next_cursor
    )
    assert second.items[0].id != sources.items[0].id
    chapter = browse_page(workspace, view="units", unit_id="epub:first:0")
    assert chapter.items[0].entry_count == 3
    assert chapter.items[0].eligible_task_count == 2
    filtered = browse_page(workspace, view="entries", query="jumped over")
    assert (
        filtered.total_count == 2
    )  # Both locations share the matching saved sentence.
    assert filtered.eligible_task_count == 1
    tasks = browse_page(workspace, view="tasks", query="jumped over")
    assert [item.kind for item in tasks.items] == ["sentence"]
    sentence_key = tasks.items[0].key
    reading_key = next(
        entry.task.key for entry in workspace.entries if entry.task.kind == "reading"
    )
    probed = browse_page(
        workspace,
        view="units",
        query="jumped over",
        limit=1,
        probe_task_keys=[sentence_key, reading_key, "sentence:999999"],
    )
    assert probed.eligible_task_count == 1
    assert [(proof.key, proof.counted) for proof in probed.contributions] == [
        (sentence_key, True),
        (reading_key, False),
        ("sentence:999999", False),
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
        probe_task_keys=[sentence_key, reading_key],
    )
    assert all(proof.counted for proof in directory.contributions)
    assert directory.total_count == 2
    assert (
        await db_session.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    )
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(workspace, view="sources", cursor="not-a-cursor")
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(workspace, view="units", cursor=sources.next_cursor)


@pytest.mark.asyncio
async def test_count_proof_version_changes_when_cycle_changes_without_count_change(
    db_session,
):
    now = utc_now()
    await readable_review_source(db_session, source_id="epub:cycle:0", user_id="u1")
    item = sentence_review_item(
        user_id="u1",
        source_id="epub:cycle:0",
        sentence_index=0,
        sentence_text="Still due.",
        due_at=now - timedelta(days=1),
    )
    db_session.add(item)
    await db_session.flush()
    before = browse_page(
        await project_workspace(db_session, "u1", "reading"), view="units"
    )
    transition = ReviewTransition(
        schedule_id=item.schedule_id,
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
        probe_task_keys=[f"sentence:{item.id}"],
    )
    assert after.eligible_task_count == before.eligible_task_count == 1
    assert after.version != before.version
    assert after.contributions[0].task.cycle == transition.id
