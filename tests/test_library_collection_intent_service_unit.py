import asyncio
import json
from datetime import datetime, timezone
from contextlib import asynccontextmanager

import pytest
from sqlalchemy import select

from app.models.content.source_subscription_schemas import (
    LibraryCollectionAIPendingApplyRequest,
)
from app.models.core.ai_consent_schemas import AiConsentUpdate
from app.models.orm import (
    ContentSource,
    LibraryCollectionIntent,
    LibraryEntry,
    SourceItem,
    UserLibraryCollection,
)
from app.services.content.subscription import library_collection_intent_service
from app.services.content.subscription import library_collection_service
from app.services.core.ai_consent import current_disclosures, update_ai_consent
from app.services.core.llm import llm_service


@pytest.fixture(autouse=True)
async def collection_preview_sessions(db_session, monkeypatch):
    from app.core.db import get_async_session_factory
    from app.main import app

    @asynccontextmanager
    async def session_context():
        yield db_session

    # Preview routes check the real consent grant for the configured route.
    # Only the classifier is faked; the fixture does not replace that check.
    monkeypatch.setattr(llm_service, "async_client", object())
    monkeypatch.setattr(llm_service, "base_url", "https://api.deepseek.com/v1")
    monkeypatch.setattr(llm_service, "model_name", "library-unit-fixture")
    monkeypatch.setattr(llm_service, "fallback_client", None)
    disclosure = current_disclosures()["library"]
    await update_ai_consent(
        db_session,
        "default_user",
        AiConsentUpdate(
            feature="library", enabled=True, disclosure_version=disclosure.version
        ),
    )
    app.dependency_overrides[get_async_session_factory] = lambda: session_context
    yield
    app.dependency_overrides.pop(get_async_session_factory, None)


class FakeLLMService:
    model_name = "configured-test-model"

    def __init__(self, *responses: str | Exception):
        self.responses = list(responses)
        self.calls: list[dict] = []

    def get_async_client(self):
        return object()

    async def create_primary_json_completion(self, **kwargs):
        self.calls.append(kwargs)
        if not self.responses:
            raise AssertionError("Unexpected AI classification call")
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


class AssignmentConcurrencyLLMService:
    model_name = "configured-test-model"

    def __init__(self):
        self.call_count = 0
        self.in_flight = 0
        self.max_in_flight = 0

    def get_async_client(self):
        return object()

    async def create_primary_json_completion(self, **kwargs):
        self.call_count += 1
        self.in_flight += 1
        self.max_in_flight = max(self.max_in_flight, self.in_flight)
        try:
            await asyncio.sleep(0.01)
            payload = json.loads(kwargs["messages"][1]["content"])
            return json.dumps(
                {
                    "assignments": [
                        {
                            "item_id": book["item_id"],
                            "collection_keys": ["candidate:1"],
                        }
                        for book in payload["books"]
                    ]
                }
            )
        finally:
            self.in_flight -= 1


class CompactAssignmentLLMService:
    model_name = "configured-test-model"

    def __init__(self):
        self.calls: list[dict] = []

    def get_async_client(self):
        return object()

    async def create_primary_json_completion(self, **kwargs):
        self.calls.append(kwargs)
        payload = json.loads(kwargs["messages"][1]["content"])
        collection_key = payload["available_collections"][0]["collection_key"]
        return json.dumps(
            {
                "assignments": [
                    {"i": book["item_id"], "c": [collection_key]}
                    for book in payload["books"]
                ]
            }
        )


async def _add_reading_source(db_session) -> ContentSource:
    source = ContentSource(
        source_id=library_collection_intent_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    return source


def _book(
    source: ContentSource,
    *,
    item_id: str,
    title: str,
    author: str,
    summary: str,
    owner_user_id: str | None = None,
) -> SourceItem:
    detail = {
        "author": author,
        "lang": "en",
        "source_format": "epub",
        "published_at": "2024-01-02",
        "library_folder_key": f"Library/{title}",
        "library_rel_path": f"books/{title}/book.epub",
        "source_path": f"C:/private/{title}/book.epub",
        "full_text": f"PRIVATE BODY FOR {title}",
    }
    if owner_user_id is None:
        detail["local_book_id"] = item_id
    else:
        detail["source_format"] = "plain_text"
        detail["owner_user_id"] = owner_user_id
    return SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title=title,
        summary=summary,
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json=detail,
    )


async def _include_books(db, *item_ids):
    ids = list(
        await db.scalars(select(SourceItem.id).where(SourceItem.item_id.in_(item_ids)))
    )
    assert len(ids) == len(item_ids)
    db.add_all(
        LibraryEntry(user_id="default_user", source_item_id=item_id) for item_id in ids
    )
    await db.flush()


def _apply_payload(preview_payload: dict) -> dict:
    return {
        "source_id": preview_payload["source_id"],
        "instruction": preview_payload["instruction"],
        "inventory_fingerprint": preview_payload["inventory_fingerprint"],
        "collections": [
            {
                "title": collection["title"],
                "summary": collection["summary"],
                "item_ids": collection["item_ids"],
            }
            for collection in preview_payload["collections"]
        ],
    }


def _pending_apply_payload(preview_payload: dict) -> dict:
    pending_item_ids = {
        item_id
        for collection in [
            *preview_payload["existing_collections"],
            *preview_payload["proposed_collections"],
        ]
        for item_id in collection["item_ids"]
    }
    pending_item_ids.update(
        item["item_id"] for item in preview_payload["unclassified_items"]
    )
    return {
        "source_id": preview_payload["source_id"],
        "inventory_fingerprint": preview_payload["inventory_fingerprint"],
        "collection_fingerprint": preview_payload["collection_fingerprint"],
        "pending_item_ids": sorted(pending_item_ids),
        "existing_assignments": [
            {
                "collection_key": collection["collection_key"],
                "item_ids": collection["item_ids"],
            }
            for collection in preview_payload["existing_collections"]
        ],
        "proposed_collections": [
            {
                "title": collection["title"],
                "summary": collection["summary"],
                "item_ids": collection["item_ids"],
            }
            for collection in preview_payload["proposed_collections"]
        ],
    }


def _single_collection_preview_responses(
    *,
    title: str,
    summary: str,
    assignments: dict[str, list[str]],
) -> tuple[str, str, str]:
    taxonomy = json.dumps({"collections": [{"title": title, "summary": summary}]})
    assignment_payload = json.dumps(
        {
            "assignments": [
                {"item_id": item_id, "collection_keys": collection_keys}
                for item_id, collection_keys in assignments.items()
            ]
        }
    )
    return taxonomy, assignment_payload, assignment_payload


@pytest.mark.asyncio
async def test_assignment_batches_and_verifier_use_bounded_concurrency(monkeypatch):
    fake_llm = AssignmentConcurrencyLLMService()
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    monkeypatch.setattr(
        library_collection_intent_service,
        "_ASSIGNMENT_MAX_CONCURRENCY",
        4,
    )
    contexts = [
        library_collection_intent_service._BookContext(
            item_id=f"book-{index:03d}",
            title=f"Book {index}",
            author=None,
            summary=None,
            language="en",
            source_format="epub",
            published_at=None,
            folder_label=None,
        )
        for index in range(161)
    ]

    (
        assignments,
        quality,
    ) = await library_collection_intent_service._generate_verified_assignments(
        instruction="Classify by genre",
        categories=[
            {
                "collection_key": "candidate:1",
                "title": "Fiction",
                "criterion": "Fiction books.",
            }
        ],
        contexts=contexts,
        primary_mode="preview_primary",
        review_mode="preview_review",
        initial_warnings=[],
    )

    assert fake_llm.call_count == 6
    assert fake_llm.max_in_flight == 4
    assert assignments == {context.item_id: {"candidate:1"} for context in contexts}
    assert quality.status == "verified"


@pytest.mark.asyncio
async def test_pending_assignments_only_propose_when_no_confirmed_category_fits(
    monkeypatch,
):
    def reply(disputed_categories):
        return json.dumps(
            {
                "assignments": [
                    {"i": "mixed", "c": ["nature", "outdoors", "gardens"]},
                    {"i": "new", "c": ["gardens"]},
                    {"i": "disputed", "c": disputed_categories},
                    {"i": "none", "c": []},
                ]
            }
        )

    fake_llm = FakeLLMService(reply(["nature", "gardens"]), reply(["gardens"]))
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    (
        assignments,
        quality,
    ) = await library_collection_intent_service._generate_verified_assignments(
        instruction="Group books by subject, allowing compatible overlaps",
        categories=[
            {
                "collection_key": key,
                "title": title,
                "criterion": f"Books about {title.lower()}",
                "kind": kind,
            }
            for key, title, kind in (
                ("nature", "Nature", "confirmed"),
                ("outdoors", "Outdoors", "confirmed"),
                ("gardens", "Gardening", "proposed"),
            )
        ],
        contexts=[
            library_collection_intent_service._BookContext(
                item_id=key,
                title=f"Guide {index}",
                author=None,
                summary=None,
                language="en",
                source_format="epub",
                published_at=None,
                folder_label=None,
            )
            for index, key in enumerate(("mixed", "new", "disputed", "none"), 1)
        ],
        primary_mode="pending_primary",
        review_mode="pending_review",
        initial_warnings=[],
    )

    assert assignments == {
        "mixed": {"nature", "outdoors"},
        "new": {"gardens"},
        "disputed": set(),
        "none": set(),
    }
    assert quality.fallback_item_ids == ["disputed"]


@pytest.mark.asyncio
async def test_assignment_protocol_compacts_long_ids_and_maps_them_back(monkeypatch):
    fake_llm = CompactAssignmentLLMService()
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    item_ids = [
        "local-book-aaaaaaaaaaaaaaaa",
        "local-book-bbbbbbbbbbbbbbbb",
    ]
    collection_key = "intent:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:1"
    contexts = [
        library_collection_intent_service._BookContext(
            item_id=item_id,
            title=f"Book {index}",
            author=None,
            summary=None,
            language="en",
            source_format="epub",
            published_at=None,
            folder_label=None,
        )
        for index, item_id in enumerate(item_ids, start=1)
    ]

    (
        assignments,
        quality,
    ) = await library_collection_intent_service._generate_verified_assignments(
        instruction="Classify by genre",
        categories=[
            {
                "collection_key": collection_key,
                "title": "Fiction",
                "criterion": "Fiction books.",
            }
        ],
        contexts=contexts,
        primary_mode="preview_primary",
        review_mode="preview_review",
        initial_warnings=[],
    )

    assert assignments == {item_id: {collection_key} for item_id in item_ids}
    assert quality.status == "verified"
    assert len(fake_llm.calls) == 2
    for call in fake_llm.calls:
        payload = json.loads(call["messages"][1]["content"])
        assert [book["item_id"] for book in payload["books"]] == ["b1", "b2"]
        assert [
            collection["collection_key"]
            for collection in payload["available_collections"]
        ] == ["c1"]
        outbound_prompt = "\n".join(message["content"] for message in call["messages"])
        assert all(item_id not in outbound_prompt for item_id in item_ids)
        assert collection_key not in outbound_prompt
        assignment_schema = call["json_tool"]["parameters"]["properties"][
            "assignments"
        ]["items"]
        assert set(assignment_schema["properties"]) == {"i", "c"}
        assert assignment_schema["required"] == ["i", "c"]


@pytest.mark.asyncio
async def test_shelf_get_never_invokes_ai_without_manual_request(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    await _include_books(db_session, "dune")
    fake_llm = FakeLLMService()
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    response = await client.get(
        "/api/content/local-source-library",
        params={"source_id": source.source_id},
    )

    assert response.status_code == 200
    assert fake_llm.calls == []


@pytest.mark.asyncio
async def test_pending_state_sync_does_not_write_when_item_ids_are_unchanged(
    db_session,
):
    source = await _add_reading_source(db_session)
    observed_at = datetime(2026, 1, 2, tzinfo=timezone.utc)
    state = LibraryCollectionIntent(
        user_id="default_user",
        source_db_id=source.id,
        source_id=source.source_id,
        instruction="Classify by genre",
        inventory_fingerprint="f" * 64,
        status="completed",
        model="configured-test-model",
        pending_item_ids_json=[],
        last_error=None,
        updated_at=observed_at,
    )
    intent_collection = UserLibraryCollection(
        user_id="default_user",
        source_db_id=source.id,
        source_id=source.source_id,
        collection_key="intent:genre:1",
        title="Science Fiction",
        summary="Speculative fiction.",
        match_rules_json={"item_ids": ["dune"]},
        origin=library_collection_service.INTENT_COLLECTION_ORIGIN,
        fingerprint="f" * 64,
        status="active",
    )
    unclassified = UserLibraryCollection(
        user_id="default_user",
        source_db_id=source.id,
        source_id=source.source_id,
        collection_key=library_collection_service.UNCLASSIFIED_COLLECTION_KEY,
        title="Unclassified",
        summary="Books awaiting classification.",
        match_rules_json={"item_ids": []},
        origin=library_collection_service.SYSTEM_COLLECTION_ORIGIN,
        fingerprint="f" * 64,
        status="active",
    )
    db_session.add_all([state, intent_collection, unclassified])
    await db_session.flush()

    status = await library_collection_intent_service.sync_pending_classification_state(
        db_session,
        user_id="default_user",
        source=source,
        active_item_ids={"dune"},
    )

    assert status is not None
    assert status.status == "completed"
    assert status.pending_item_count == 0
    assert status.updated_at == observed_at
    assert state.updated_at == observed_at
    assert not db_session.dirty


@pytest.mark.asyncio
async def test_preview_refines_previous_proposal_without_anchoring_the_verifier(
    client, db_session, monkeypatch
):
    source = await _add_reading_source(db_session)
    db_session.add_all(
        [
            _book(
                source,
                item_id="dune",
                title="Dune",
                author="Frank Herbert",
                summary="Science fiction.",
            ),
            _book(
                source,
                item_id="xunit",
                title="xUnit Test Patterns",
                author="Gerard Meszaros",
                summary="Software testing.",
            ),
        ]
    )
    await db_session.flush()
    await _include_books(db_session, "dune", "xunit")
    previous = {
        "instruction": "Group fiction books.",
        "collections": [
            {
                "title": "Fiction",
                "summary": "Fiction books.",
                "item_ids": ["dune", "removed-book"],
            }
        ],
        "unclassified_item_ids": ["xunit", "not-visible"],
    }
    taxonomy = {
        "collections": [
            {"title": "Fiction", "summary": "Fiction books."},
            {"title": "Software", "summary": "Software engineering and testing."},
        ]
    }
    assignments = {
        "assignments": [
            {"item_id": "dune", "collection_keys": ["candidate:1"]},
            {"item_id": "xunit", "collection_keys": ["candidate:2"]},
        ]
    }
    fake_llm = FakeLLMService(
        json.dumps(taxonomy), json.dumps(assignments), json.dumps(assignments)
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    instruction = "Keep fiction and cover the previously unclassified software books."
    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": instruction, "previous_preview": previous},
    )
    assert response.status_code == 200
    taxonomy_input = json.loads(fake_llm.calls[0]["messages"][1]["content"])
    assert taxonomy_input["instruction"] == instruction
    assert taxonomy_input["previous_preview"] == {
        "instruction": "Group fiction books.",
        "collections": [
            {"title": "Fiction", "summary": "Fiction books.", "item_ids": ["dune"]}
        ],
        "unclassified_item_ids": ["xunit"],
    }
    assert response.json()["unclassified_items"] == []
    for call in fake_llm.calls[1:]:
        assert "previous_preview" not in json.loads(call["messages"][1]["content"])


@pytest.mark.asyncio
async def test_preview_and_apply_do_not_impose_an_arbitrary_collection_count(
    client, db_session, monkeypatch
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    await _include_books(db_session, "dune")
    taxonomy = {
        "collections": [
            {"title": f"Category {index}", "summary": f"Reusable criterion {index}."}
            for index in range(1, 14)
        ]
    }
    assignments = {
        "assignments": [{"item_id": "dune", "collection_keys": ["candidate:13"]}]
    }
    fake_llm = FakeLLMService(
        json.dumps(taxonomy), json.dumps(assignments), json.dumps(assignments)
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Use as many useful collections as needed."},
    )
    assert response.status_code == 200
    preview = response.json()
    assert len(preview["collections"]) == 13
    assert preview["collections"][-1]["item_ids"] == ["dune"]
    applied = await client.post(
        "/api/content/library-collections/ai/apply", json=_apply_payload(preview)
    )
    assert applied.status_code == 200
    assert (
        len(
            [
                group
                for group in applied.json()["collections"]
                if group["origin"] == "intent_llm"
            ]
        )
        == 13
    )


@pytest.mark.asyncio
async def test_refinement_context_budget_fails_explicitly_before_ai(
    client, db_session, monkeypatch
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    await _include_books(db_session, "dune")
    fake_llm = FakeLLMService()
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    monkeypatch.setattr(
        library_collection_intent_service, "MAX_PREVIEW_CONTEXT_CHARS", 1400
    )
    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={
            "instruction": "Improve coverage.",
            "previous_preview": {
                "instruction": "Group by topic.",
                "collections": [
                    {
                        "title": f"Topic {index}",
                        "summary": "x" * 500,
                        "item_ids": ["dune"],
                    }
                    for index in range(3)
                ],
                "unclassified_item_ids": [],
            },
        },
    )
    assert response.status_code == 413
    assert fake_llm.calls == []


@pytest.mark.asyncio
async def test_pending_preview_and_apply_allow_new_topics_after_twelve_collections(
    monkeypatch,
):
    existing = [
        {
            "collection_key": f"intent:{index}",
            "title": f"Topic {index}",
            "criterion": f"Criterion {index}",
        }
        for index in range(13)
    ]
    fake_llm = FakeLLMService(
        json.dumps(
            {
                "collections": [
                    {"title": "Running", "summary": "Running training and fitness."}
                ]
            }
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    (
        groups,
        warnings,
    ) = await library_collection_intent_service._generate_pending_taxonomy(
        instruction="Group by topic.",
        existing_categories=existing,
        contexts=[
            library_collection_intent_service._BookContext(
                item_id="new",
                title="Marathon Training",
                author=None,
                summary="Running training.",
                language="en",
                source_format="epub",
                published_at=None,
                folder_label=None,
            )
        ],
    )
    assert [group["title"] for group in groups] == ["Running"]
    assert warnings == []
    payload = LibraryCollectionAIPendingApplyRequest(
        inventory_fingerprint="a" * 64,
        collection_fingerprint="b" * 64,
        pending_item_ids=["new"],
        existing_assignments=[
            {"collection_key": category["collection_key"], "item_ids": []}
            for category in existing
        ],
        proposed_collections=[
            {
                "title": "Running",
                "summary": "Running training and fitness.",
                "item_ids": ["new"],
            }
        ],
    )
    assignments, proposed, covered = (
        library_collection_intent_service._validate_pending_apply_decisions(
            pending_item_ids={"new"},
            intent_collections=[
                UserLibraryCollection(
                    collection_key=category["collection_key"], title=category["title"]
                )
                for category in existing
            ],
            existing_assignments=payload.existing_assignments,
            proposed_collections=payload.proposed_collections,
        )
    )
    assert len(assignments) == 13
    assert [group["title"] for group in proposed] == ["Running"]
    assert covered == {"new"}


@pytest.mark.asyncio
async def test_preview_repairs_invalid_taxonomy_and_falls_back_on_disagreement(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add_all(
        [
            _book(
                source,
                item_id="tree-house",
                title="Magic Tree House: Dinosaurs Before Dark",
                author="Mary Pope Osborne",
                summary="A Magic Tree House adventure.",
            ),
            _book(
                source,
                item_id="xunit",
                title="xUnit Test Patterns",
                author="Gerard Meszaros",
                summary="Patterns for refactoring automated test code.",
            ),
        ]
    )
    await db_session.flush()
    await _include_books(db_session, "tree-house", "xunit")
    invalid_taxonomy = [
        {"title": "All", "summary": "A reserved system collection."},
        {"title": "Fiction", "summary": "Fiction books."},
    ]
    fake_llm = FakeLLMService(
        json.dumps({"collections": invalid_taxonomy}),
        json.dumps(
            {
                "collections": [
                    {
                        "title": "Magic Tree House",
                        "summary": "Books in the Magic Tree House series.",
                    },
                    {
                        "title": "Software Engineering",
                        "summary": "Books about programming, testing, and software design.",
                    },
                ]
            }
        ),
        json.dumps(
            {
                "assignments": [
                    {
                        "item_id": "tree-house",
                        "collection_keys": ["candidate:1"],
                    },
                    {
                        "item_id": "xunit",
                        "collection_keys": ["candidate:1"],
                    },
                ]
            }
        ),
        json.dumps(
            {
                "assignments": [
                    {
                        "item_id": "tree-house",
                        "collection_keys": ["candidate:1"],
                    },
                    {
                        "item_id": "xunit",
                        "collection_keys": ["candidate:2"],
                    },
                ]
            }
        ),
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Create at most 12 useful topic or series collections."},
    )

    assert response.status_code == 200
    payload = response.json()
    assert [collection["title"] for collection in payload["collections"]] == [
        "Magic Tree House",
        "Software Engineering",
    ]
    assert payload["collections"][0]["item_ids"] == ["tree-house"]
    assert payload["collections"][1]["item_ids"] == []
    assert [item["item_id"] for item in payload["unclassified_items"]] == ["xunit"]
    assert payload["quality"] == {
        "status": "degraded",
        "checked_item_count": 2,
        "fallback_item_count": 1,
        "fallback_item_ids": ["xunit"],
        "warnings": [
            "The first taxonomy failed validation and was regenerated.",
            "1 book had inconsistent AI assignments; disputed memberships were left unclassified.",
        ],
    }
    assert len(fake_llm.calls) == 4


@pytest.mark.asyncio
async def test_preview_uses_primary_assignments_when_verifier_is_unavailable(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        json.dumps(
            {
                "collections": [
                    {
                        "title": "Science Fiction",
                        "summary": "Speculative fiction about science or technology.",
                    }
                ]
            }
        ),
        json.dumps(
            {
                "assignments": [
                    {
                        "item_id": "dune",
                        "collection_keys": ["candidate:1"],
                    }
                ]
            }
        ),
        RuntimeError("review provider unavailable"),
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    await _include_books(db_session, "dune")
    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Classify science fiction"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["collections"][0]["item_ids"] == ["dune"]
    assert payload["quality"] == {
        "status": "degraded",
        "checked_item_count": 0,
        "fallback_item_count": 1,
        "fallback_item_ids": ["dune"],
        "warnings": [
            "AI assignment verification was unavailable; primary assignments require manual review."
        ],
    }


@pytest.mark.asyncio
async def test_preview_keeps_valid_taxonomy_groups_when_repair_is_unavailable(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        json.dumps(
            {
                "collections": [
                    {
                        "title": f"Category {index}",
                        "summary": f"Criterion {index}",
                    }
                    for index in range(1, 14)
                ]
                + [{"title": "All", "summary": "A reserved system collection."}]
            }
        ),
        RuntimeError("taxonomy repair unavailable"),
        json.dumps(
            {
                "assignments": [
                    {"item_id": "dune", "collection_keys": []},
                ]
            }
        ),
        json.dumps(
            {
                "assignments": [
                    {"item_id": "dune", "collection_keys": []},
                ]
            }
        ),
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    await _include_books(db_session, "dune")
    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Use as many useful categories as needed"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert len(payload["collections"]) == 13
    assert payload["quality"] == {
        "status": "degraded",
        "checked_item_count": 1,
        "fallback_item_count": 0,
        "fallback_item_ids": [],
        "warnings": [
            "Taxonomy repair was unavailable; all 13 valid collections were used."
        ],
    }


@pytest.mark.asyncio
async def test_preview_leaves_all_books_unclassified_when_primary_assignment_is_invalid(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add_all(
        [
            _book(
                source,
                item_id="dune",
                title="Dune",
                author="Frank Herbert",
                summary="Science fiction.",
            ),
            _book(
                source,
                item_id="history",
                title="A Short History",
                author="Historian",
                summary="Nonfiction history.",
            ),
        ]
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        json.dumps(
            {
                "collections": [
                    {
                        "title": "Science Fiction",
                        "summary": "Speculative fiction about science or technology.",
                    }
                ]
            }
        ),
        json.dumps(
            {
                "assignments": [
                    {
                        "item_id": "dune",
                        "collection_keys": ["candidate:1"],
                    }
                ]
            }
        ),
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    await _include_books(db_session, "dune", "history")
    response = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Classify science fiction"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["collections"][0]["item_ids"] == []
    assert [item["item_id"] for item in payload["unclassified_items"]] == [
        "dune",
        "history",
    ]
    assert payload["quality"] == {
        "status": "degraded",
        "checked_item_count": 0,
        "fallback_item_count": 2,
        "fallback_item_ids": ["dune", "history"],
        "warnings": [
            "Primary AI assignments failed validation; all books were left unclassified."
        ],
    }

    applied = await client.post(
        "/api/content/library-collections/ai/apply",
        json=_apply_payload(payload),
    )
    assert applied.status_code == 200
    assert applied.json()["collections"][0]["item_count"] == 0
    assert applied.json()["unclassified_item_count"] == 2


@pytest.mark.asyncio
async def test_ai_collection_preview_and_apply_use_allowlisted_book_metadata(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add_all(
        [
            _book(
                source,
                item_id="dune",
                title="Dune",
                author="Frank Herbert",
                summary="A science fiction novel about Arrakis.",
            ),
            _book(
                source,
                item_id="history",
                title="A Short History",
                author="Historian",
                summary="A nonfiction history book.",
            ),
            _book(
                source,
                item_id="private-other-user",
                title="Private Notes",
                author="Other User",
                summary="Should never be sent.",
                owner_user_id="other-user",
            ),
        ]
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        *_single_collection_preview_responses(
            title="Science Fiction",
            summary="Fiction centered on speculative science or technology.",
            assignments={"dune": ["candidate:1"], "history": []},
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    await _include_books(db_session, "dune", "history")
    preview = await client.post(
        "/api/content/library-collections/ai/preview",
        json={
            "source_id": source.source_id,
            "instruction": "Put science fiction into its own collection",
        },
    )

    assert preview.status_code == 200
    preview_payload = preview.json()
    assert preview_payload["model"] == "configured-test-model"
    assert preview_payload["quality"] == {
        "status": "verified",
        "checked_item_count": 2,
        "fallback_item_count": 0,
        "fallback_item_ids": [],
        "warnings": [],
    }
    assert preview_payload["collections"][0]["item_count"] == 1
    assert [item["item_id"] for item in preview_payload["collections"][0]["items"]] == [
        "dune"
    ]
    assert [item["item_id"] for item in preview_payload["unclassified_items"]] == [
        "history"
    ]
    assert len(fake_llm.calls) == 3
    assert all(call["log_message_content"] is False for call in fake_llm.calls)
    assert fake_llm.calls[0]["json_tool"]["name"] == (
        "return_library_collection_taxonomy"
    )
    assert all(
        call["json_tool"]["name"] == "return_new_book_collection_assignments"
        for call in fake_llm.calls[1:]
    )
    outbound_prompt = "\n".join(
        message["content"] for call in fake_llm.calls for message in call["messages"]
    )
    assert "Dune" in outbound_prompt
    assert "Frank Herbert" in outbound_prompt
    assert "C:/private" not in outbound_prompt
    assert "PRIVATE BODY" not in outbound_prompt
    assert "private-other-user" not in outbound_prompt

    assert "proposal_id" not in preview_payload
    applied = await client.post(
        "/api/content/library-collections/ai/apply",
        json=_apply_payload(preview_payload),
    )

    assert applied.status_code == 200
    applied_payload = applied.json()
    assert applied_payload["classification_status"]["status"] == "completed"
    assert applied_payload["unclassified_item_count"] == 1
    collection_key = applied_payload["collections"][0]["collection_key"]

    collection_rows = list(
        (
            await db_session.execute(
                select(UserLibraryCollection)
                .where(UserLibraryCollection.user_id == "default_user")
                .where(UserLibraryCollection.source_id == source.source_id)
                .where(UserLibraryCollection.status == "active")
            )
        )
        .scalars()
        .all()
    )
    by_key = {row.collection_key: row for row in collection_rows}
    assert by_key[collection_key].match_rules_json == {"item_ids": ["dune"]}
    assert by_key[
        library_collection_service.UNCLASSIFIED_COLLECTION_KEY
    ].match_rules_json == {"item_ids": ["history"]}

    filtered = await client.get(
        "/api/content/local-source-library",
        params={"source_id": source.source_id, "collection_key": collection_key},
    )
    assert filtered.status_code == 200
    assert [item["item_id"] for item in filtered.json()["sources"][0]["items"]] == [
        "dune"
    ]


@pytest.mark.asyncio
async def test_apply_rejects_preview_after_bookshelf_changes(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        *_single_collection_preview_responses(
            title="Science Fiction",
            summary="Speculative science fiction.",
            assignments={"dune": ["candidate:1"]},
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    await _include_books(db_session, "dune")
    preview = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Classify by genre"},
    )
    preview_payload = preview.json()
    db_session.add(
        _book(
            source,
            item_id="foundation",
            title="Foundation",
            author="Isaac Asimov",
            summary="Science fiction.",
        )
    )
    await db_session.flush()

    await _include_books(db_session, "foundation")
    response = await client.post(
        "/api/content/library-collections/ai/apply",
        json=_apply_payload(preview_payload),
    )

    assert response.status_code == 409
    error = response.json()
    assert error == {
        "error": "resource.conflict",
        "message": "The request conflicts with current state.",
        "params": {},
        "retryable": False,
        "request_id": error["request_id"],
    }
    assert error["request_id"]
    assert "bookshelf changed" not in response.text.lower()
    intent = await db_session.scalar(
        select(LibraryCollectionIntent).where(
            LibraryCollectionIntent.user_id == "default_user"
        )
    )
    assert intent is None


@pytest.mark.asyncio
async def test_apply_rejects_client_supplied_unknown_book_ids(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        *_single_collection_preview_responses(
            title="Science Fiction",
            summary="Speculative science fiction.",
            assignments={"dune": ["candidate:1"]},
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)

    await _include_books(db_session, "dune")
    preview = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Classify by genre"},
    )
    apply_payload = _apply_payload(preview.json())
    apply_payload["collections"][0]["item_ids"].append("another-users-book")

    response = await client.post(
        "/api/content/library-collections/ai/apply",
        json=apply_payload,
    )

    assert response.status_code == 400
    error = response.json()
    assert error == {
        "error": "request.invalid",
        "message": "The request could not be completed.",
        "params": {},
        "retryable": False,
        "request_id": error["request_id"],
    }
    assert error["request_id"]
    assert "not on the current shelf" not in response.text.lower()
    intent = await db_session.scalar(
        select(LibraryCollectionIntent).where(
            LibraryCollectionIntent.user_id == "default_user"
        )
    )
    assert intent is None


@pytest.mark.asyncio
async def test_new_books_wait_for_manual_preview_then_join_existing_create_or_fallback(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        *_single_collection_preview_responses(
            title="Science Fiction",
            summary="Speculative fiction about science or technology.",
            assignments={"dune": ["candidate:1"]},
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    await _include_books(db_session, "dune")
    preview = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Classify my books by reusable genres"},
    )
    applied = await client.post(
        "/api/content/library-collections/ai/apply",
        json=_apply_payload(preview.json()),
    )
    science_key = applied.json()["collections"][0]["collection_key"]

    db_session.add_all(
        [
            _book(
                source,
                item_id="foundation",
                title="Foundation",
                author="Isaac Asimov",
                summary="A galactic science fiction novel.",
            ),
            _book(
                source,
                item_id="gardening",
                title="Practical Gardening",
                author="A Gardener",
                summary="Growing vegetables and caring for soil.",
            ),
            _book(
                source,
                item_id="receipt-notes",
                title="Receipt Notes",
                author="Unknown",
                summary="A few unrelated purchase notes.",
            ),
        ]
    )
    await db_session.flush()

    await _include_books(db_session, "foundation", "gardening", "receipt-notes")
    shelf = await client.get(
        "/api/content/local-source-library",
        params={"source_id": source.source_id},
    )

    assert shelf.status_code == 200
    assert len(fake_llm.calls) == 3
    assert shelf.json()["sources"][0]["classification_status"] == {
        "status": "awaiting_manual",
        "pending_item_count": 3,
        "model": "configured-test-model",
        "last_error": None,
        "updated_at": shelf.json()["sources"][0]["classification_status"]["updated_at"],
    }
    unclassified = await db_session.scalar(
        select(UserLibraryCollection).where(
            UserLibraryCollection.user_id == "default_user",
            UserLibraryCollection.collection_key
            == library_collection_service.UNCLASSIFIED_COLLECTION_KEY,
        )
    )
    assert unclassified.match_rules_json == {
        "item_ids": ["foundation", "gardening", "receipt-notes"]
    }

    # Even if both AI passes suggest both kinds of collection for Foundation,
    # the server's preview must round-trip through Apply without a conflict.
    assignment_response = json.dumps(
        {
            "assignments": [
                {"i": "b1", "c": ["c1", "c2"]},
                {"i": "b2", "c": ["c2"]},
                {"i": "b3", "c": []},
            ]
        }
    )
    fake_llm.responses.extend(
        [
            json.dumps(
                {
                    "collections": [
                        {
                            "title": "Gardening",
                            "summary": "Books about growing plants and caring for gardens.",
                        }
                    ]
                }
            ),
            assignment_response,
            assignment_response,
        ]
    )

    pending_preview = await client.post(
        "/api/content/library-collections/ai/pending/preview",
        json={"source_id": source.source_id},
    )

    assert pending_preview.status_code == 200
    pending_payload = pending_preview.json()
    pending_applied = await client.post(
        "/api/content/library-collections/ai/pending/apply",
        json=_pending_apply_payload(pending_payload),
    )
    assert pending_applied.status_code == 200, pending_applied.json()

    assert pending_payload["pending_item_count"] == 3
    assert pending_payload["quality"]["status"] == "verified"
    assert pending_payload["existing_collections"][0]["collection_key"] == science_key
    assert pending_payload["existing_collections"][0]["item_ids"] == ["foundation"]
    assert pending_payload["proposed_collections"][0]["title"] == "Gardening"
    assert pending_payload["proposed_collections"][0]["item_ids"] == ["gardening"]
    assert [item["item_id"] for item in pending_payload["unclassified_items"]] == [
        "receipt-notes"
    ]
    pending_prompt = "\n".join(
        message["content"]
        for call in fake_llm.calls[3:]
        for message in call["messages"]
    )
    assert "Foundation" in pending_prompt
    assert "Practical Gardening" in pending_prompt
    assert '"title": "Dune"' not in pending_prompt

    applied_payload = pending_applied.json()
    assert applied_payload["classification_status"]["status"] == "completed"
    assert applied_payload["classification_status"]["pending_item_count"] == 0
    by_title = {item["title"]: item for item in applied_payload["collections"]}
    assert by_title["Science Fiction"]["match_rules"]["item_ids"] == [
        "dune",
        "foundation",
    ]
    assert by_title["Gardening"]["match_rules"]["item_ids"] == ["gardening"]
    assert unclassified.match_rules_json == {"item_ids": ["receipt-notes"]}


@pytest.mark.asyncio
async def test_pending_preview_falls_back_to_unclassified_on_ai_disagreement(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        *_single_collection_preview_responses(
            title="Science Fiction",
            summary="Speculative fiction.",
            assignments={"dune": ["candidate:1"]},
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    await _include_books(db_session, "dune")
    initial_preview = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Only group clear science fiction"},
    )
    initial_apply = await client.post(
        "/api/content/library-collections/ai/apply",
        json=_apply_payload(initial_preview.json()),
    )
    science_key = initial_apply.json()["collections"][0]["collection_key"]

    db_session.add(
        _book(
            source,
            item_id="foundation",
            title="Foundation",
            author="Isaac Asimov",
            summary="A galactic novel.",
        )
    )
    await db_session.flush()
    await _include_books(db_session, "foundation")
    await client.get(
        "/api/content/local-source-library",
        params={"source_id": source.source_id},
    )
    fake_llm.responses.extend(
        [
            json.dumps({"collections": []}),
            json.dumps({"assignments": [{"i": "b1", "c": ["c1"]}]}),
            json.dumps({"assignments": [{"i": "b1", "c": []}]}),
        ]
    )

    response = await client.post(
        "/api/content/library-collections/ai/pending/preview",
        json={"source_id": source.source_id},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["existing_collections"][0]["collection_key"] == science_key
    assert payload["existing_collections"][0]["item_ids"] == []
    assert payload["proposed_collections"] == []
    assert [item["item_id"] for item in payload["unclassified_items"]] == ["foundation"]
    assert payload["quality"]["fallback_item_ids"] == ["foundation"]
    assert payload["quality"]["status"] == "degraded"


@pytest.mark.asyncio
async def test_pending_apply_rejects_preview_after_another_new_book_arrives(
    client,
    db_session,
    monkeypatch,
):
    source = await _add_reading_source(db_session)
    db_session.add(
        _book(
            source,
            item_id="dune",
            title="Dune",
            author="Frank Herbert",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    fake_llm = FakeLLMService(
        *_single_collection_preview_responses(
            title="Science Fiction",
            summary="Speculative fiction.",
            assignments={"dune": ["candidate:1"]},
        )
    )
    monkeypatch.setattr(library_collection_intent_service, "llm_service", fake_llm)
    await _include_books(db_session, "dune")
    initial_preview = await client.post(
        "/api/content/library-collections/ai/preview",
        json={"instruction": "Classify by genre"},
    )
    initial_apply = await client.post(
        "/api/content/library-collections/ai/apply",
        json=_apply_payload(initial_preview.json()),
    )
    science_key = initial_apply.json()["collections"][0]["collection_key"]

    db_session.add(
        _book(
            source,
            item_id="foundation",
            title="Foundation",
            author="Isaac Asimov",
            summary="Science fiction.",
        )
    )
    await db_session.flush()
    await _include_books(db_session, "foundation")
    assignment_response = json.dumps({"assignments": [{"i": "b1", "c": ["c1"]}]})
    fake_llm.responses.extend(
        [
            json.dumps({"collections": []}),
            assignment_response,
            assignment_response,
        ]
    )
    pending_preview = await client.post(
        "/api/content/library-collections/ai/pending/preview",
        json={"source_id": source.source_id},
    )
    pending_payload = pending_preview.json()
    assert pending_payload["existing_collections"][0]["collection_key"] == science_key

    db_session.add(
        _book(
            source,
            item_id="gardening",
            title="Gardening",
            author="A Gardener",
            summary="Growing plants.",
        )
    )
    await db_session.flush()
    await _include_books(db_session, "gardening")
    response = await client.post(
        "/api/content/library-collections/ai/pending/apply",
        json=_pending_apply_payload(pending_payload),
    )

    assert response.status_code == 409
    error = response.json()
    assert error == {
        "error": "resource.conflict",
        "message": "The request conflicts with current state.",
        "params": {},
        "retryable": False,
        "request_id": error["request_id"],
    }
    assert error["request_id"]
    assert "bookshelf changed" not in response.text.lower()
    state = await db_session.scalar(
        select(LibraryCollectionIntent).where(
            LibraryCollectionIntent.user_id == "default_user"
        )
    )
    assert state.status == "awaiting_manual"
    assert state.pending_item_ids_json == ["foundation", "gardening"]
