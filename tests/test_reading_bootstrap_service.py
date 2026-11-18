from app.services.content.core.reading_bootstrap_service import (
    build_reader_bootstrap,
    fetch_indexed_reader_navigation,
)

import pytest


def test_reader_bootstrap_projects_bounded_neighbors_and_lookup_summary():
    payload = {
        "id": "epub:book@u8:2",
        "metadata": {
            "toc": [
                {
                    "id": "part",
                    "title": "Part",
                    "children": [
                        {
                            "id": "one",
                            "title": "One",
                            "source_id": "epub:book@u8:1",
                            "children": [],
                        },
                        {
                            "id": "two",
                            "title": "Two",
                            "source_id": "epub:book@u8:2",
                            "children": [],
                        },
                    ],
                },
                {
                    "id": "three",
                    "title": "Three",
                    "source_id": "epub:book@u8:3",
                    "children": [],
                },
            ]
        },
    }

    result = build_reader_bootstrap(
        payload=payload,
        source_id="epub:alias:2",
        core_revision="sha256:core",
        study_revision="content:7",
        lookup_count=42,
        lookup_count_capped=True,
    )

    assert result == {
        "schema_version": 1,
        "navigation": {
            "previous": {
                "source_id": "epub:book@u8:1",
                "title": "One",
            },
            "next": {
                "source_id": "epub:book@u8:3",
                "title": "Three",
            },
        },
        "lookup": {"count": 42, "capped": True},
        "revisions": {"core": "sha256:core", "study": "content:7"},
    }


def test_reader_bootstrap_fails_closed_to_empty_navigation_for_bad_toc():
    result = build_reader_bootstrap(
        payload={"id": "epub:book:0", "metadata": {"toc": "bad"}},
        source_id="epub:book:0",
        core_revision="core",
        study_revision="study",
        lookup_count=-5,
        lookup_count_capped=False,
    )

    assert result["navigation"] == {"previous": None, "next": None}
    assert result["lookup"] == {"count": 0, "capped": False}


def test_reader_bootstrap_deduplicates_repeated_toc_source_ids():
    result = build_reader_bootstrap(
        payload={
            "id": "epub:book:1",
            "metadata": {
                "toc": [
                    {"id": "one", "title": "One", "source_id": "epub:book:0"},
                    {
                        "id": "one-alias",
                        "title": "One duplicate",
                        "source_id": "epub:book:0",
                    },
                    {"id": "two", "title": "Two", "source_id": "epub:book:1"},
                ]
            },
        },
        source_id="epub:book:1",
        core_revision="core",
        study_revision="study",
        lookup_count=0,
        lookup_count_capped=False,
    )

    assert result["navigation"]["previous"] == {
        "source_id": "epub:book:0",
        "title": "One",
    }


@pytest.mark.parametrize(
    "navigation",
    [
        {"previous": None, "next": None},
        {"previous": None, "next": {"source_id": "epub:book@u8:1", "title": "Next"}},
    ],
)
def test_indexed_navigation_never_traverses_unused_toc(navigation):
    class DeferredToc(list):
        def __iter__(self):
            raise AssertionError("indexed bootstrap must not flatten shared context")

    result = build_reader_bootstrap(
        payload={"id": "epub:book@u8:0", "metadata": {"toc": DeferredToc()}},
        source_id="epub:alias:0",
        core_revision="core",
        study_revision="study",
        lookup_count=1,
        lookup_count_capped=False,
        indexed_navigation=navigation,
    )
    assert result["navigation"] == navigation
    assert result["lookup"] == {"count": 1, "capped": False}


@pytest.mark.asyncio
async def test_indexed_reader_navigation_projects_generated_unit_neighbors():
    class Result:
        @staticmethod
        def one_or_none():
            return type(
                "Row",
                (),
                {
                    "previous_source_id": "epub:book@u8:3",
                    "previous_title": "Previous generated unit",
                    "next_source_id": "epub:book@u8:5",
                    "next_title": "Next generated unit",
                },
            )()

    class Database:
        @staticmethod
        async def execute(_statement):
            return Result()

    navigation = await fetch_indexed_reader_navigation(
        Database(),  # type: ignore[arg-type]
        "epub:book@u8:4",
    )

    assert navigation == {
        "previous": {
            "source_id": "epub:book@u8:3",
            "title": "Previous generated unit",
        },
        "next": {
            "source_id": "epub:book@u8:5",
            "title": "Next generated unit",
        },
    }
