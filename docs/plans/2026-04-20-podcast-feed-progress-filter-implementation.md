# Podcast Feed Progress Filter Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add `All / Unfinished / Finished` filtering to the podcast feed detail episode list, with pagination happening over the filtered server result set instead of the raw feed result set.

**Architecture:** Extend the existing feed-detail query with a `progress_filter` parameter, apply the filter in `podcast_feed_service` count and page queries, forward the new parameter through the router and API clients, and add a small filter control plus optimistic visibility helper in `PodcastFeedDetailView`. Keep the response body unchanged and preserve `all` as the default behavior.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Pydantic, React 19, TypeScript, Vitest, pytest, pnpm

---

### Task 1: Add server-side progress filtering to podcast feed pagination

**Files:**
- Modify: `app/services/content/podcast_feed_service.py`
- Test: `tests/test_podcast_feed_service_unit.py`

**Step 1: Write the failing tests**

Add two unit tests in `tests/test_podcast_feed_service_unit.py` that record executed SQLAlchemy statements and verify the service adds the right predicate for each filter:

```python
class _RecordingDB(_FakeDB):
    def __init__(self, results):
        super().__init__(results)
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return await super().execute(stmt)


@pytest.mark.asyncio
async def test_get_feed_with_episodes_filters_finished_rows_in_count_and_page_queries():
    service = PodcastFeedService()
    feed = SimpleNamespace(id=1)
    episode = SimpleNamespace(
        id=9,
        guid="guid-9",
        title="Finished Episode",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=45,
        chapters=[],
        image_url=None,
        published_at=datetime.utcnow(),
        transcript_status="none",
    )
    state = SimpleNamespace(current_position_seconds=45.0, is_finished=True)
    db = _RecordingDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalar_one=1),
            _ExecResult(all_rows=[(episode, state)]),
        ]
    )

    data = await service.get_feed_with_episodes(
        db=db,
        user_id="u1",
        feed_id=1,
        limit=1,
        offset=0,
        query="",
        progress_filter="finished",
    )

    compiled = "\n".join(
        str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for stmt in db.statements[2:]
    ).lower()

    assert data["total_episodes"] == 1
    assert "is_finished" in compiled
    assert "true" in compiled


@pytest.mark.asyncio
async def test_get_feed_with_episodes_filters_unfinished_rows_in_count_and_page_queries():
    service = PodcastFeedService()
    feed = SimpleNamespace(id=1)
    episode = SimpleNamespace(
        id=10,
        guid="guid-10",
        title="Unfinished Episode",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=45,
        chapters=[],
        image_url=None,
        published_at=datetime.utcnow(),
        transcript_status="none",
    )
    db = _RecordingDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalar_one=1),
            _ExecResult(all_rows=[(episode, None)]),
        ]
    )

    data = await service.get_feed_with_episodes(
        db=db,
        user_id="u1",
        feed_id=1,
        limit=1,
        offset=0,
        query="",
        progress_filter="unfinished",
    )

    compiled = "\n".join(
        str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for stmt in db.statements[2:]
    ).lower()

    assert data["total_episodes"] == 1
    assert "is_finished" in compiled
    assert "false" in compiled or "is null" in compiled
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py -v`

Expected: FAIL because `get_feed_with_episodes(...)` does not accept `progress_filter` yet and does not apply any progress predicate.

**Step 3: Write the minimal implementation**

In `app/services/content/podcast_feed_service.py`, extend `get_feed_with_episodes(...)` to accept `progress_filter: str = "all"` and apply it to both the count query and the page query.

Minimal shape:

```python
progress_filter = progress_filter if progress_filter in {"all", "unfinished", "finished"} else "all"

episode_filters = [PodcastEpisode.feed_id == feed_id]
if search_text:
    episode_filters.append(PodcastEpisode.title.ilike(pattern))

if progress_filter == "finished":
    episode_filters.append(UserEpisodeState.is_finished.is_(True))
elif progress_filter == "unfinished":
    episode_filters.append(
        or_(UserEpisodeState.id.is_(None), UserEpisodeState.is_finished.is_(False))
    )

count_stmt = (
    select(func.count(PodcastEpisode.id))
    .select_from(PodcastEpisode)
    .outerjoin(
        UserEpisodeState,
        and_(
            UserEpisodeState.episode_id == PodcastEpisode.id,
            UserEpisodeState.user_id == user_id,
        ),
    )
    .where(*episode_filters)
)

ep_stmt = (
    select(PodcastEpisode, UserEpisodeState)
    .outerjoin(
        UserEpisodeState,
        and_(
            UserEpisodeState.episode_id == PodcastEpisode.id,
            UserEpisodeState.user_id == user_id,
        ),
    )
    .where(*episode_filters)
    .order_by(PodcastEpisode.published_at.desc())
    .limit(limit)
    .offset(offset)
)
```

Keep the response shape exactly as it is today.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/services/content/podcast_feed_service.py tests/test_podcast_feed_service_unit.py
git commit -m "feat: filter podcast feed episodes by progress"
```

### Task 2: Wire the new query parameter through the backend route and client APIs

**Files:**
- Modify: `app/api/routers/content_interfaces/podcast_feed_routes.py`
- Modify: `apps/web/src/api/podcast.ts`
- Modify: `packages/api/src/endpoints/podcast.ts`
- Test: `tests/test_podcast_feed_routes_unit.py`

**Step 1: Write the failing test**

Add a route test in `tests/test_podcast_feed_routes_unit.py` to assert the route forwards `progress_filter`:

```python
@pytest.mark.asyncio
async def test_get_feed_detail_forwards_progress_filter(monkeypatch):
    async def fake_feed_with_episodes(db, user_id, feed_id, **kwargs):
        assert feed_id == 1
        assert kwargs["progress_filter"] == "unfinished"
        return {
            "feed": SimpleNamespace(
                id=feed_id,
                title="Feed",
                description=None,
                author=None,
                image_url=None,
                rss_url="rss",
                category=None,
            ),
            "episodes": [],
            "is_subscribed": True,
            "total_episodes": 0,
        }

    monkeypatch.setattr(
        router.podcast_service, "get_feed_with_episodes", fake_feed_with_episodes
    )

    detail = await router.get_feed_detail(
        1,
        q="",
        progress_filter="unfinished",
        user_id="u1",
        db=object(),
    )

    assert detail.feed.id == 1
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_podcast_feed_routes_unit.py -v`

Expected: FAIL because the route does not accept or forward `progress_filter` yet.

**Step 3: Write the minimal implementation**

In `app/api/routers/content_interfaces/podcast_feed_routes.py`, add the typed query parameter and forward it:

```python
async def get_feed_detail(
    feed_id: int,
    limit: int = 50,
    offset: int = 0,
    q: Optional[str] = None,
    progress_filter: Literal["all", "unfinished", "finished"] = "all",
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FeedDetailResponse:
    data = await podcast_service.get_feed_with_episodes(
        db,
        user_id,
        feed_id,
        limit=limit,
        offset=offset,
        query=q,
        progress_filter=progress_filter,
    )
```

In both client wrappers, add an optional `progressFilter` argument and append `progress_filter` when it is not `all`:

```ts
export async function getFeedDetail(
  feedId: number,
  limit = 50,
  offset = 0,
  query = "",
  progressFilter: "all" | "unfinished" | "finished" = "all",
) {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (query.trim()) params.set("q", query.trim());
  if (progressFilter !== "all") params.set("progress_filter", progressFilter);
  return apiGet(`${BASE_URL}/feed/${feedId}?${params.toString()}`);
}
```

If generated API types in this repo track the route signature, run:

```bash
pnpm turbo gen:types
```

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_podcast_feed_routes_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/api/routers/content_interfaces/podcast_feed_routes.py apps/web/src/api/podcast.ts packages/api/src/endpoints/podcast.ts tests/test_podcast_feed_routes_unit.py
git commit -m "feat: wire podcast feed progress filter"
```

### Task 3: Add the web filter UI and optimistic visibility logic

**Files:**
- Create: `apps/web/src/views/podcast/podcastFeedProgressFilter.ts`
- Create: `apps/web/src/views/podcast/podcastFeedProgressFilter.test.ts`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`

**Step 1: Write the failing tests**

Create `apps/web/src/views/podcast/podcastFeedProgressFilter.test.ts` with pure helper tests:

```ts
import { describe, expect, it } from "vitest";
import {
  matchesEpisodeProgressFilter,
  resolveEpisodeFinishedState,
} from "./podcastFeedProgressFilter";

describe("podcastFeedProgressFilter", () => {
  it("treats local finished state as finished even before server refresh", () => {
    const isFinished = resolveEpisodeFinishedState({
      episode: { id: 9, current_position: 20, is_finished: false, duration_seconds: 100 },
      isCurrentEpisode: false,
      currentTime: 0,
      duration: 0,
      localState: { current_position: 100, is_finished: true },
      finishedEpisodes: new Set<number>(),
    });

    expect(isFinished).toBe(true);
  });

  it("matches unfinished filter only for unfinished episodes", () => {
    expect(matchesEpisodeProgressFilter("unfinished", false)).toBe(true);
    expect(matchesEpisodeProgressFilter("unfinished", true)).toBe(false);
    expect(matchesEpisodeProgressFilter("finished", true)).toBe(true);
    expect(matchesEpisodeProgressFilter("finished", false)).toBe(false);
    expect(matchesEpisodeProgressFilter("all", true)).toBe(true);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web exec vitest run src/views/podcast/podcastFeedProgressFilter.test.ts`

Expected: FAIL because the helper file does not exist yet.

**Step 3: Write the minimal implementation**

Create `apps/web/src/views/podcast/podcastFeedProgressFilter.ts` with the smallest reusable logic extracted from the existing component:

```ts
export type EpisodeProgressFilter = "all" | "unfinished" | "finished";

export function matchesEpisodeProgressFilter(
  filter: EpisodeProgressFilter,
  isFinished: boolean,
): boolean {
  if (filter === "finished") return isFinished;
  if (filter === "unfinished") return !isFinished;
  return true;
}
```

Also move the current effective-finished calculation into `resolveEpisodeFinishedState(...)` so the component uses one shared source of truth for both styling and visibility.

In `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`:

- add state:

```ts
const [progressFilter, setProgressFilter] = useState<EpisodeProgressFilter>("all");
```

- include `progressFilter` in every `podcastApi.getFeedDetail(...)` call
- when `progressFilter` changes, reset the loaded list and offset, then reload page 1
- compute `visibleEpisodes` with the extracted helper
- render the three filter pills below the search box
- use `visibleEpisodes` for mapping and filtered empty states

Keep the existing card UI and progress styling intact.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/web exec vitest run src/views/podcast/podcastFeedProgressFilter.test.ts`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add apps/web/src/views/podcast/podcastFeedProgressFilter.ts apps/web/src/views/podcast/podcastFeedProgressFilter.test.ts apps/web/src/views/podcast/PodcastFeedDetailView.tsx
git commit -m "feat: add podcast feed progress filter"
```

### Task 4: Run focused verification and clean up any regressions

**Files:**
- No new source files expected
- Verification only

**Step 1: Run backend unit tests**

Run: `uv run pytest tests/test_podcast_feed_service_unit.py tests/test_podcast_feed_routes_unit.py -v`

Expected: PASS

**Step 2: Run frontend unit tests**

Run: `pnpm --filter @lumoralingo/web exec vitest run src/views/podcast/podcastFeedProgressFilter.test.ts src/views/podcast/PodcastFeedDetailView.transcript-action.test.tsx`

Expected: PASS

**Step 3: Regenerate API types if needed**

Run: `pnpm turbo gen:types`

Expected: generated schema files update only for the new route query parameter, or remain unchanged if the generator does not track query params.

**Step 4: Optional smoke verification in the web app**

Run: `pnpm turbo dev --filter=@lumoralingo/web`

Manually verify in `/podcast/:feedId`:

- `All` shows existing list behavior
- `Unfinished` pages over unfinished episodes, not sparse raw pages
- `Finished` shows only completed episodes
- search still works inside each filter
- `Load more` keeps the chosen filter

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add .
git commit -m "feat: add progress filtering to podcast feed detail"
```
