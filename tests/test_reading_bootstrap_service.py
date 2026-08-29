from app.services.content.core.reading_bootstrap_service import (
    build_reader_bootstrap,
)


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
