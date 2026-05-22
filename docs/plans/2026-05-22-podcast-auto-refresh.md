# Podcast Auto Refresh Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add configurable backend periodic refresh for subscribed podcast RSS feeds with a 12-hour default interval.

**Architecture:** Extend `PodcastFeedService` with a batch refresh method and a loop runner that owns due-feed selection, per-feed failure isolation, and interval sleeping. Wire the loop from `app/app_factory.py` behind new `Settings` values.

**Tech Stack:** FastAPI lifespan, SQLAlchemy async ORM, pytest-asyncio, existing podcast RSS parsing/upsert service.

---

### Task 1: Batch Refresh Behavior

**Files:**
- Modify: `tests/test_podcast_feed_service_unit.py`
- Modify: `app/services/content/podcast_feed_service.py`

**Step 1: Write failing tests**

Add tests for `PodcastFeedService.refresh_due_subscribed_feeds`:

```python
@pytest.mark.asyncio
async def test_refresh_due_subscribed_feeds_refreshes_due_subscribed_feeds(monkeypatch):
    service = PodcastFeedService()
    # fake DB returns a due feed with subscription count > 0
    # monkeypatch refresh_feed_by_id to record feed IDs
    # assert refreshed count and feed IDs

@pytest.mark.asyncio
async def test_refresh_due_subscribed_feeds_continues_after_feed_failure(monkeypatch):
    service = PodcastFeedService()
    # fake DB returns two due feeds
    # first refresh raises, second succeeds
    # assert one success and no raised exception
```

**Step 2: Verify tests fail**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py -k refresh_due_subscribed_feeds -v`

Expected: FAIL because `refresh_due_subscribed_feeds` is not implemented.

**Step 3: Implement minimal service methods**

Add `refresh_feed_by_id(db, feed_id)` for shared feed refresh without requiring a user subscription check, and add `refresh_due_subscribed_feeds(db, *, max_age_seconds)` that selects feeds joined to subscriptions and filters by `last_fetched_at`.

**Step 4: Verify tests pass**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py -k refresh_due_subscribed_feeds -v`

Expected: PASS.

### Task 2: Periodic Runner and Settings

**Files:**
- Modify: `tests/test_podcast_feed_service_unit.py`
- Modify: `app/config.py`
- Modify: `app/services/content/podcast_feed_service.py`
- Modify: `app/services/content/podcast_service.py`
- Modify: `app/app_factory.py`

**Step 1: Write failing tests**

Add a test for one loop iteration using injected sleep/session seams where possible, or unit-test the runner's single-pass helper.

**Step 2: Verify tests fail**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py -k auto_refresh -v`

Expected: FAIL because runner/settings are not implemented.

**Step 3: Implement minimal settings and startup wiring**

Add settings with defaults:

```python
PODCAST_AUTO_REFRESH_ENABLED: bool = True
PODCAST_AUTO_REFRESH_INTERVAL_SECONDS: int = 12 * 60 * 60
PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS: int = 300
```

Wire a background task from `lifespan` only when enabled.

**Step 4: Verify tests pass**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py -k "refresh_due_subscribed_feeds or auto_refresh" -v`

Expected: PASS.

### Task 3: Documentation and Final Verification

**Files:**
- Modify: `docs/playbooks/podcast-system-runtime.md`

**Step 1: Document runtime contract**

Add a short section describing the backend auto-refresh task and config names.

**Step 2: Run focused tests**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py tests/test_podcast_feed_routes_unit.py -v`

Expected: PASS.

**Step 3: Optional broader backend gate**

Run: `uv run pytest tests --ignore=tests/e2e -m "not external and not manual"`

Expected: PASS, or report any unrelated failures.

**Commit Note:** Do not commit unless the user explicitly asks for a commit.
