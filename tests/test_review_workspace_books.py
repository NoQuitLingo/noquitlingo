"""Book pagination bundles complete matching chapter lists without reader IO."""

from uuid import UUID

import pytest

from app.models.learning.review_workspace_schemas import (
    ReviewWorkspaceEntry,
    ReviewWorkspaceSource,
    ReviewWorkspaceTask,
    ReviewWorkspaceUnit,
)
from app.services.learning.review_workspace_service import (
    WorkspaceCursorChanged,
    WorkspaceProjection,
    browse_page,
)


@pytest.fixture
def workspace():
    projection = WorkspaceProjection({}, {}, [])
    # Same titles must not merge distinct books. More than 100 chapters must
    # remain inside one book item, not become another transport page.
    for book, size in ((2, 2), (1, 107)):
        source_id = f"book:{book}"
        projection.sources[source_id] = ReviewWorkspaceSource(
            id=source_id,
            title="Same title",
            index_initial="S",
            sort_key="same title",
            unit_count=size,
            entry_count=size,
            eligible_task_count=size,
        )
        for index in reversed(range(size)):
            unit_id = f"unit:{book}:{index}"
            projection.units[unit_id] = ReviewWorkspaceUnit(
                id=unit_id,
                source_id=source_id,
                source_title="Same title",
                title=f"Chapter {index}",
                source_type="epub",
                unit_index=index,
                entry_count=1,
                eligible_task_count=1,
                preview="",
            )
            target_id = str(UUID(int=book * 1000 + index + 1))
            task = ReviewWorkspaceTask(
                learning_language="en",
                key=f"reading_target:{target_id}",
                kind="reading_target",
                item_id=target_id,
                source_id=source_id,
                unit_id=unit_id,
                eligible=True,
            )
            projection.entries.append(
                ReviewWorkspaceEntry(
                    id=task.key,
                    task=task,
                    kind="word",
                    text="needle" if (book, index) in ((1, 106), (2, 0)) else "word",
                    context=f"Context {book}:{index}",
                )
            )
    return projection


def test_book_cursor_counts_books_and_bundles_every_chapter(workspace):
    other_book_key = f"reading_target:{UUID(int=2001)}"
    first = browse_page(
        workspace, view="books", limit=1, probe_task_keys=[other_book_key]
    )
    assert (first.total_count, first.entry_count, first.eligible_task_count) == (
        2,
        109,
        109,
    )
    assert [book.id for book in first.items] == ["book:1"]
    book = first.items[0]
    assert (book.unit_count, book.entry_count, book.eligible_task_count) == (
        107,
        107,
        107,
    )
    assert [unit.id for unit in book.units] == [f"unit:1:{i}" for i in range(107)]
    assert book.units[-1].preview == "Context 1:106"
    assert first.contributions[0].counted is True  # Includes owners off this page.
    assert first.next_cursor is not None

    last = browse_page(workspace, view="books", limit=1, cursor=first.next_cursor)
    assert [book.id for book in last.items] == ["book:2"]
    assert [unit.id for unit in last.items[0].units] == ["unit:2:0", "unit:2:1"]
    assert last.next_cursor is None
    assert last.total_count == 2
    assert last.version == first.version


def test_book_search_and_selection_keep_only_matching_chapters(workspace):
    matched = browse_page(workspace, view="books", query="needle")
    assert (matched.total_count, matched.entry_count, matched.eligible_task_count) == (
        2,
        2,
        2,
    )
    assert [(book.id, [unit.id for unit in book.units]) for book in matched.items] == [
        ("book:1", ["unit:1:106"]),
        ("book:2", ["unit:2:0"]),
    ]
    assert all(book.unit_count == book.entry_count == 1 for book in matched.items)
    selected = browse_page(workspace, view="books", source_id="book:2")
    assert selected.total_count == 1
    assert selected.items[0].unit_count == 2
    unit = browse_page(workspace, view="books", unit_id="unit:1:106")
    assert [row.id for row in unit.items[0].units] == ["unit:1:106"]
    assert browse_page(workspace, view="books", query="absent").items == []
    # Content search must not narrow the separate alphabet/source directory.
    directory = browse_page(workspace, view="sources", query="needle")
    assert [source.unit_count for source in directory.items] == [107, 2]


def test_book_search_index_counts_sources_before_pagination_and_selection(workspace):
    workspace.sources["book:2"].index_initial = "Z"
    # Two matching entries from book 1 still count as one source.
    next(
        entry for entry in workspace.entries if entry.task.unit_id == "unit:1:0"
    ).text = "needle"

    page = browse_page(workspace, view="books", query="needle", limit=1)
    assert [book.id for book in page.items] == ["book:1"]
    assert page.next_cursor is not None
    assert len(page.initials) == 27
    assert {letter: count for letter, count in page.initials.items() if count} == {
        "S": 1,
        "Z": 1,
    }
    tail = browse_page(
        workspace, view="books", query="needle", limit=1, cursor=page.next_cursor
    )
    assert [book.id for book in tail.items] == ["book:2"]
    assert tail.initials == page.initials

    selected = browse_page(
        workspace, view="books", query="Context 2:0", source_id="book:1"
    )
    assert selected.items == []
    assert selected.initials["Z"] == 1
    assert selected.initials["S"] == 0

    empty = browse_page(workspace, view="books", query="not present")
    assert empty.initials == dict.fromkeys("ABCDEFGHIJKLMNOPQRSTUVWXYZ#", 0)
    directory = browse_page(workspace, view="sources", query="not present")
    assert directory.initials == {"S": 1, "Z": 1}


def test_book_cursor_rejects_other_views_and_changed_chapter_content(workspace):
    first = browse_page(workspace, view="books", limit=1)
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(workspace, view="units", cursor=first.next_cursor)
    workspace.entries[-1].context = "Changed chapter preview"
    with pytest.raises(WorkspaceCursorChanged):
        browse_page(workspace, view="books", cursor=first.next_cursor)
