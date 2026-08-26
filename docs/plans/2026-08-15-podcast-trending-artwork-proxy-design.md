# Podcast Trending Artwork Backend Proxy Design

**Date:** 2026-08-15

**Status:** Implemented and locally verified; production rollout checks pending

**Scope:** Route Trending Podcast thumbnails through the active LumoraLingo
backend, reuse and bound the existing podcast artwork file cache, and prewarm
only the scheduled US global/ALL top 50. Search artwork remains direct.

**Supersedes in part:** `docs/plans/2026-05-21-podcast-artwork-cache-design.md`
clauses that keep Trending artwork direct. Its Search, Feed, and Episode decisions
remain valid.

## 1. Decision

V1 is deliberately small:

1. `GET /api/podcast/trending` keeps `artwork_url` and adds an optional relative
   `artwork.thumbnail_url`.
2. The thumbnail URL is added only in the Trending HTTP response mapper, after
   the existing Discovery cache, URL normalization, and subscription enrichment.
3. The URL contains a signed payload scoped to the fixed Discovery `thumb` use.
4. `GET /api/podcast/discovery/artwork` verifies that payload and calls the
   existing `get_or_create_podcast_artwork_variant(source_url, variant="thumb")`.
5. The scheduled Apple refresh best-effort prewarms only the US global/ALL top
   50 after its metadata is cached. Category charts and global ranks 51-100
   remain lazy.
6. The shared Podcast artwork file cache is bounded by 30 days since its last
   backend read/prewarm and 512 MiB, with startup and daily cleanup modeled on
   the existing Comic page cache cleanup.
7. The Trending list request itself performs no image I/O. Web keeps its existing
   three-request queue and Mobile keeps its current ordered artwork candidates.
8. Search, Feed, Episode, subscription persistence, Gateway configuration, and
   existing cache formats remain unchanged.

V1 adds no database row, migration, new cache, independent prewarm job,
on-demand single-flight, on-demand process-wide semaphore, outer route timeout,
metrics system, feature flag, expiring token, or Gateway image cache.

## 2. Existing Caches and the Integration Boundary

The existing caches solve different problems:

| Layer                        | Current behavior                                                                                                            | V1 use                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Apple chart cache            | Process-local 12-hour metadata cache plus `USER_HOME/cache/podcast-trending-v1.json` last-known-good snapshot.              | Reused unchanged. Stores source metadata, including `artwork_url`. |
| Apple automatic refresher    | Loads the snapshot at startup, waits one hour, then refreshes US global/category charts every 12 hours.                     | Keeps its cadence; schedules artwork only for global/ALL top 50.   |
| Podcast Index response cache | Bounded process-local TTL/LRU response cache with request single-flight.                                                    | Reused unchanged if Podcast Index is an enabled fallback.          |
| Podcast artwork cache        | File cache keyed by exact source URL and variant under `CONTENT_ROOT/cache/covers/podcast/`, with a 15-minute failure mark. | Reused by prewarm/route and gains shared age/size cleanup.         |
| Artwork prewarm coordinator  | Best-effort Feed/Episode prewarm with two workers and a six-second per-source bound.                                        | Reused through a global top-50 scheduling entry point.             |
| Browser image cache          | Successful artwork responses are public-cacheable for seven days.                                                           | Reused through a deterministic signed URL.                         |

The required ordering is:

```text
provider response
  -> Apple/Podcast Index metadata cache
  -> provider-neutral normalization
  -> per-user subscription enrichment
  -> Trending HTTP mapper adds signed thumbnail URL
```

The following must never be written into the Apple snapshot, Podcast Index
response cache, or provider-neutral Discovery model:

- a capability token;
- `/api/podcast/discovery/artwork`;
- an active-backend origin.

This is the main consequence of the existing automatic Trending cache: signed
backend URLs are response decoration, not cached provider data. A cached or
restored chart entry receives a token generated with the current `SECRET_KEY`.
Rotating the secret therefore requires no snapshot migration.

The Apple snapshot still stores metadata only. The refresher cadence, category
set, and snapshot schema do not change. `apple_charts.py` gains only an injected
best-effort scheduling hook after the global metadata fetch; the artwork prewarm
coordinator gains a bounded top-50 entry point. No change is planned in
`discovery/cache.py`.

## 3. End-to-End Flow

```text
GET /api/podcast/trending
  -> existing provider metadata cache
  -> existing normalized Discovery entries
  -> existing subscription-state enrichment
  -> sign normalized artwork_url for fixed thumb use
  -> return artwork.thumbnail_url

scheduled Apple refresh every 12 hours
  -> fetch and persist US global/ALL metadata
  -> take global ranks 1-50, drop missing URLs, deduplicate exact artwork URLs
  -> schedule them on the existing best-effort prewarm coordinator
  -> continue category metadata refresh without category artwork prewarm

GET /api/podcast/discovery/artwork?token=...
  -> verify fixed-thumb payload
  -> get_or_create_podcast_artwork_variant(source_url, "thumb")
  -> cache hit: return WebP
  -> cache miss: existing safe download, convert, atomically cache, return WebP
```

The Web client asks for 100 Trending entries, but the current Discovery Runtime
caps responses at 50. The prewarm limit therefore matches the maximum default
ALL view instead of the Apple metadata cache's 100-entry capacity.

The prewarm scheduler returns immediately and must not determine whether chart
refresh succeeds. It reuses the existing two-worker, six-second-per-source
coordinator and the same `thumb` loader used by Feed/Episode prewarm. Existing
files are cheap cache hits. If the shared coordinator is otherwise idle, a fully
cold worst-case batch occupies the two workers for at most about 150 seconds,
while chart metadata is already available.

The list request still performs no image I/O. ALL normally hits prewarmed files;
category artwork, failed prewarm items, and changed source URLs are generated on
first client use.

The Trending prewarm stores only 320px WebP variants. One current top-50 set is
expected to be a few megabytes, but old source URLs remain in the shared cache as
the chart changes. The cache also contains Feed/Episode `thumb` and `large`
variants, so cleanup applies to the complete Podcast artwork directory rather
than trying to infer which feature owns a hash.

### Shared Artwork Cache Cleanup

The existing Podcast artwork cache has no successful-asset cleanup. It currently
removes only an expired `.failed` marker when that same URL is retried and an
in-process temporary file after an interrupted write. That is insufficient once
a scheduled prewarm produces files without a user request.

V1 mirrors the established Comic page cache lifecycle with Podcast-specific
limits:

```text
PODCAST_ARTWORK_CACHE_MAX_BYTES=536870912
PODCAST_ARTWORK_CACHE_MAX_AGE_DAYS=30
PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS=86400
PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED=true
```

A successful cache read refreshes that WebP file's mtime. Cleanup runs in a
worker thread, then:

1. scans only `CONTENT_ROOT/cache/covers/podcast/`;
2. removes WebP files whose mtime is older than 30 days;
3. if retained WebPs still exceed 512 MiB, removes the oldest mtimes until the
   retained WebP set is within the byte cap;
4. removes `.failed` markers older than the existing 15-minute failure TTL;
5. removes stale atomic-write `.tmp` files, but never a recent in-progress temp;
6. removes empty hash-prefix directories;
7. reports scanned, deleted, deleted-byte, and retained-byte counts without
   logging source URLs or hashes.

The lifespan task follows the Comic page cache timing: startup cleanup waits 120
seconds, then cleanup repeats every 24 hours. Setting an age or byte limit to
zero disables that individual constraint; disabling startup cleanup does not
disable the periodic task when its interval remains positive.

Concurrent deletion is safe for cache semantics. A read/delete race is treated
as a cache miss and regenerates the variant; a Windows file-in-use error leaves
the file for the next pass. Cleanup never touches podcast downloads, the Apple
metadata snapshot, local book/comic covers, or any path outside the Podcast
artwork root.

This is shared cache hygiene, not a Trending-only ownership or manifest system.
A recently used Feed/Episode image and every successfully prewarmed ALL image
refresh their own mtimes and remain eligible for normal cache hits.

## 4. Response Contract

Move `PodcastArtworkResource` above `PodcastDiscoveryEntry` and add the optional
field:

```python
class PodcastArtworkResource(BaseModel):
    thumbnail_url: Optional[str] = None
    image_url: Optional[str] = None
    version: Optional[str] = None


class PodcastDiscoveryEntry(BaseModel):
    title: str
    rss_url: str
    author: Optional[str] = None
    artwork_url: Optional[str] = None
    artwork: Optional[PodcastArtworkResource] = None
    # Existing fields remain unchanged.
```

The response mapper takes a small internal option such as
`include_backend_artwork=False`. `/trending` passes `True`; `/search` keeps the
default.

A Trending entry with normalized source artwork returns:

```json
{
  "title": "Example Podcast",
  "rss_url": "https://publisher.example/feed.xml",
  "artwork_url": "https://image.example/show-600.jpg",
  "artwork": {
    "thumbnail_url": "/api/podcast/discovery/artwork?token=<capability>",
    "image_url": "https://image.example/show-600.jpg",
    "version": null
  },
  "categories": [],
  "is_subscribed": false
}
```

If `artwork_url` is missing or rejected during Discovery normalization,
`artwork` is null and no token is created.

Search does not receive a backend thumbnail. The shared optional field may
serialize as `"artwork": null`; V1 does not introduce a second Search schema only
to suppress that null. Search clients continue using `artwork_url`.

Compatibility remains additive:

- old clients ignore `artwork` and keep using `artwork_url`;
- updated clients prefer `artwork.thumbnail_url`;
- updated clients tolerate older backends where `artwork` is absent;
- provider adapters remain unaware of backend resource paths.

Regenerate checked-in API declarations and update the hand-maintained
`PodcastDiscoveryEntry` in `packages/api/src/endpoints/podcast.ts`.

## 5. Scoped Signed Payload

The existing generic `sign_url()` token is accepted by the legacy
`/api/podcast/proxy/image` route. Emitting an ordinary signed source URL would
also let that route fetch the original image, which is broader than this fixed
thumbnail capability.

V1 avoids a second cryptographic implementation by wrapping the existing helper
with a fixed payload prefix:

```python
_DISCOVERY_ARTWORK_THUMB_PREFIX = "podcast-discovery-artwork-thumb-v1:"


def sign_discovery_artwork_thumb_url(source_url: str) -> str:
    return sign_url(f"{_DISCOVERY_ARTWORK_THUMB_PREFIX}{source_url}")


def verify_discovery_artwork_thumb_token(token: str) -> str | None:
    payload = verify_signed_url(token)
    if not payload or not payload.startswith(_DISCOVERY_ARTWORK_THUMB_PREFIX):
        return None
    source_url = payload.removeprefix(_DISCOVERY_ARTWORK_THUMB_PREFIX)
    return source_url or None
```

Properties:

- the new route accepts only payloads with the fixed prefix;
- a legacy generic URL token is rejected by the new verifier;
- passing the new token to the legacy proxy produces a non-HTTP prefixed value,
  so the shared URL policy rejects it before outbound I/O;
- the new route strips the prefix and the artwork cache validates the recovered
  URL again;
- the token is deterministic for one URL and `SECRET_KEY`, preserving browser
  cache reuse;
- rotating `SECRET_KEY` invalidates old tokens; the next Trending response signs
  cached metadata again.

The token is a capability, not encryption. The original public URL remains in
`artwork_url` and `artwork.image_url`.

V1 does not add expiry, a dedicated signing key, or a key ring.

## 6. Image Route

The route accepts only a bounded token:

```python
@router.get("/discovery/artwork")
async def get_discovery_artwork(
    token: Annotated[str, Query(min_length=1, max_length=6144)],
):
    source_url = verify_discovery_artwork_thumb_token(token)
    if not source_url:
        return _podcast_artwork_unavailable_response()

    result = await get_or_create_podcast_artwork_variant(
        source_url,
        variant="thumb",
    )
    if result is None:
        return _podcast_artwork_unavailable_response()

    image_data, content_type = result
    return Response(
        content=image_data,
        media_type=content_type,
        headers={"Cache-Control": PODCAST_ARTWORK_CACHE_CONTROL},
    )
```

A missing, empty, or overlength query receives FastAPI's normal 422 validation
response before the loader runs. A length-valid token that fails verification,
URL validation, origin loading, or image generation returns:

```text
Status: 404
Cache-Control: no-store
```

Success returns:

```text
Status: 200
Content-Type: image/webp
Cache-Control: public, max-age=604800, stale-while-revalidate=86400
```

The route:

- accepts no raw `url`, `feed_id`, `rss_url`, caller-selected variant, request
  body, or alternate source header;
- requires no account access token;
- opens no `AsyncSession`;
- reuses the existing no-store 404 helper;
- adds no `Content-Disposition` header.

The existing artwork module remains authoritative for URL validation, public DNS
pinning, redirect checks, `PROXY_URL`, direct retry after a proxy transport
error, 10 MiB source limit, HTTP timeouts, thread-pool conversion, atomic write,
and the 15-minute failure cooldown.

V1 adds no outer timeout, single-flight, or semaphore. Concurrent cold requests
may duplicate work, but atomic publication protects file correctness. This is an
accepted capacity risk at the current scale, not an unrecognized behavior.

## 7. Client Behavior

### Web and Desktop

`PodcastChannelDiscovery` changes from direct `podcast.artwork_url` access to:

```ts
const imageUrl = resolveListCoverImageUrl(podcast);
```

The existing resolver prefers `artwork.thumbnail_url`, resolves a relative path
against the active backend, and uses the existing source fields when structured
artwork is absent.

Cards remain on `PodcastArtworkImage`, preserving the current global sliding
window of three active image loads, low fetch priority, dimensions, and
interaction behavior.

V1 does not add Web multi-source retry state. If the selected backend thumbnail
fails, Web keeps its current image-error behavior and does not start a new direct
provider request. Raw fallback applies when structured artwork is absent, such as
with an older backend.

Desktop uses the same resolver, so the relative path targets the selected Cloud,
Self-Hosted, or Local-Only backend rather than the Web bundle origin.

### Mobile

`resolvePodcastArtworkImageUrls()` already prefers
`artwork.thumbnail_url`, resolves it against the active backend, and retains
original artwork candidates. V1 keeps that behavior, including its existing
direct-source fallback after a backend-image error.

Removing Mobile's direct fallback is a separate strict-privacy decision.

## 8. Deliberate V1 Omissions

The independent audit identified possible hardening, but these items do not have
enough current evidence to justify their implementation cost.

| Deferred item                                 | Why deferred now                                                                                                      | Revisit when                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Category and global ranks 51-100 prewarm      | The default ALL response is capped at 50; prewarming the other 22 charts would fetch mostly unseen images.            | The product starts showing more global rows or prefetching a category. |
| Request single-flight                         | Most chart cards have distinct source URLs; atomic writes already protect cache correctness.                          | Duplicate same-source downloads are observed.                          |
| On-demand generation semaphore                | The background prewarm coordinator is already bounded; adding a second queue to user image requests lacks evidence.   | User-triggered artwork measurably saturates the thread pool.           |
| Extra outer route timeout                     | The downloader already has transport timeouts; the existing six-second bound applies only to best-effort prewarm.     | Client traces show unacceptable on-demand queue occupancy.             |
| Cache ownership table or per-feature manifest | Shared age/size cleanup is sufficient; tracking whether Trending, Feed, or Episode owns the same URL adds state.      | Cleanup evidence shows ownership-aware retention is necessary.         |
| Route metrics system                          | Existing failure logs, browser inspection, and disk inspection are sufficient for controlled rollout.                 | A concrete capacity decision cannot be made from available evidence.   |
| Gateway-specific asset location               | Web starts only three requests at once; the existing API limit is `20 r/s` with `burst=40`; no 429 has been observed. | A normal 50-card load produces Gateway 429 responses.                  |
| Expiring token or key ring                    | The capability covers one public URL already returned to the client; determinism improves browser cache.              | Scope broadens or replay abuse is observed.                            |
| Feature flag                                  | The field is additive and rollback requires no data change.                                                           | Rollout scale requires an immediate server-side kill switch.           |
| Lower decoded-pixel ceiling                   | Production Discovery is Apple-only by default and reuses current Pillow/byte safeguards.                              | Provider scope expands or memory profiling shows risky images.         |

The scoped payload wrapper is retained because it is a small boundary check, not
a new token system. The post-cache response mapping is retained because it is
required for correctness with the existing automatic Trending cache.

## 9. Security Invariants

- No route accepts a bare source URL.
- Only a signed payload with the fixed Discovery thumb prefix is accepted.
- A generic legacy URL token is rejected by the new route.
- A Discovery thumb token cannot make the legacy proxy perform outbound image
  I/O.
- The recovered source URL is validated again by the shared artwork module.
- Only HTTP/HTTPS public destinations are allowed.
- Credentials, loopback, private, link-local, metadata, and unsafe redirect
  targets remain blocked.
- `PODCAST_ALLOW_PRIVATE_FEED_URLS` does not widen artwork access.
- Source bytes and redirects remain bounded.
- Generated WebP is returned instead of source-controlled bytes.
- Conversion remains outside the event loop.
- New route/service logs do not explicitly record the token or complete source
  URL. Standard HTTP access-log policy remains deployment-owned; the self-host
  Gateway already logs `$uri` without query arguments and disables App access
  logs.
- The route has no account-token or database dependency.

Before broad production rollout, review applicable Apple artwork caching,
transformation, attribution, and linking terms. Review Podcast Index terms before
using it as a production Trending artwork source.

## 10. Implementation Map

| File or area                                                      | Planned change                                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `app/config.py`                                                   | Add Podcast artwork age, byte-cap, interval, and startup-cleanup settings.                  |
| `.env.example`                                                    | Document the four Podcast artwork cleanup settings and defaults.                            |
| `app/models/content/podcast_schemas.py`                           | Move `PodcastArtworkResource`; add optional Discovery `artwork`.                            |
| `app/api/routers/content_interfaces/podcast_common.py`            | Add fixed-prefix wrappers around existing `sign_url()` / `verify_signed_url()`.             |
| `app/api/routers/content_interfaces/podcast_feed_routes.py`       | Add fixed-thumb route; add structured artwork only in Trending mapping.                     |
| `app/services/content/podcast/discovery/apple_charts.py`          | Schedule only global ranks 1-50 after metadata persistence; leave categories metadata-only. |
| `app/services/content/podcast/discovery/apple.py`                 | Accept and pass through the injected global artwork scheduler.                              |
| `app/services/content/podcast/discovery/service.py`               | Wire the production Apple adapter to the existing prewarm service.                          |
| `app/services/content/podcast/podcast_artwork_cache_service.py`   | Refresh mtime on hit; add age/size/marker/temp cleanup with stats.                          |
| `app/services/content/podcast/podcast_artwork_prewarm_service.py` | Add a deduplicating top-50 entry point using the existing coordinator.                      |
| `app/app_factory.py`                                              | Start and own the startup/daily Podcast artwork cleanup task.                               |
| `app/main.py`, `app/services/core/access_log_filter.py`           | Redact the scoped capability from access and request-validation logs.                       |
| `packages/api/src/endpoints/podcast.ts`                           | Add optional structured artwork to the hand-maintained Discovery interface.                 |
| Generated API declarations                                        | Run `pnpm turbo gen:types`.                                                                 |
| `apps/web/src/components/podcast/PodcastChannelDiscovery.tsx`     | Use `resolveListCoverImageUrl()` while retaining `PodcastArtworkImage`.                     |
| Mobile                                                            | Consume generated type and extend focused resolver/card tests; no runtime algorithm change. |
| `docs/playbooks/podcast-system-runtime.md`                        | Record the implemented runtime contract.                                                    |

No behavior change is planned in:

- `app/services/content/podcast/discovery/cache.py`;
- Self-host Gateway configuration.

No Alembic migration is required.

## 11. Verification

### Backend

Prove with local fakes:

- a valid Trending entry retains `artwork_url` and gets a relative thumbnail;
- Search receives no backend thumbnail;
- missing or rejected artwork creates no token;
- the response mapper does not mutate the provider-neutral entry;
- an Apple metadata-cache hit still receives a current token;
- the Apple snapshot contains no token or backend route and remains unchanged;
- changing `SECRET_KEY` changes the token without changing cached metadata;
- scheduled refresh passes at most the first 50 global artwork URLs to prewarm;
- missing and duplicate global artwork URLs are skipped;
- no category artwork URL, non-US chart, or global rank after 50 is scheduled;
- prewarm scheduling happens after global metadata persistence and a scheduler
  failure does not fail or roll back chart refresh;
- prewarm calls the existing loader with exactly `variant="thumb"`;
- a successful artwork cache hit refreshes only that WebP's mtime;
- cleanup deletes WebPs older than 30 days and retains newer files;
- cleanup enforces the 512 MiB cap by deleting oldest retained WebPs first;
- cleanup removes expired failure markers, stale temp files, and empty
  directories without deleting recent failure markers or in-progress temps;
- zero age/byte settings disable only the corresponding constraint;
- missing roots, concurrent deletion, and file deletion errors are safe no-ops;
- cleanup never escapes the Podcast artwork root;
- the scoped token round-trips through its wrapper;
- a generic URL token is rejected by the new verifier;
- the scoped token sent to the legacy proxy is rejected before any outbound
  stream is opened;
- missing, empty, and oversized tokens return 422 without invoking the loader;
- malformed and tampered length-valid tokens return no-store 404;
- a valid token calls the loader with exactly `variant="thumb"`;
- signed private URLs are still rejected;
- success returns WebP with the existing public cache header;
- loader failure returns no-store 404;
- Uvicorn access and FastAPI validation logs redact the discovery-artwork capability value;
- the route exposes no raw URL, variant, account-token, or database input.

```powershell
uv run pytest tests/test_podcast_common_unit.py tests/test_podcast_feed_routes_unit.py tests/test_podcast_trending_unit.py tests/test_podcast_discovery_adapters_unit.py tests/test_podcast_artwork_cache_service_unit.py tests/test_podcast_artwork_prewarm_service_unit.py -q
```

### Web, Mobile, and Types

Prove:

- Web prefers a structured relative thumbnail and resolves the active backend;
- Web uses raw artwork when structured artwork is absent;
- Web never exceeds three active image loads;
- the structured route does not gain an account access token;
- Mobile prefers the structured thumbnail and preserves its existing candidate
  order;
- generated and hand-maintained API types agree.

```powershell
pnpm turbo gen:types
pnpm --filter @lumoralingo/web test:ui -- src/components/podcast/PodcastChannelDiscovery.behavior.test.tsx
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/api test
```

Final gates:

```powershell
pnpm test:ci
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

Manual network verification must confirm:

- after one scheduled refresh and coordinator drain, the default ALL top 50
  normally hit the backend artwork file cache;
- a category not previously viewed still generates its artwork lazily;
- Trending requests `/api/podcast/discovery/artwork` on the active backend;
- Search still requests provider artwork directly;
- a repeated visit uses browser or backend cache and refreshes backend recency;
- a controlled cleanup removes old test assets, retains current ALL assets, and
  reports the expected retained bytes;
- a normal Trending/category load produces no Gateway 429 responses;
- no new route/service log explicitly records the token or complete source URL.

Record the artwork cache directory size before and after controlled cleanup and
prewarm so the configured age and byte bounds are validated against real files.

## 12. Rollout, Rollback, and Acceptance

Rollout order:

1. deploy the additive backend field, scoped image route, global top-50 prewarm
   hook, and bounded shared artwork cleanup;
2. run one controlled cleanup and verify age eviction, byte-cap eviction, path
   confinement, and retained-byte reporting;
3. force one controlled Apple refresh and verify that only ALL ranks 1-50 are
   scheduled without changing the metadata snapshot shape;
4. verify fixture tokens, the legacy-proxy rejection, cache-hit recency, and
   prewarm behavior;
5. deploy generated types and updated clients;
6. inspect Trending and Search network requests;
7. check cleanup/prewarm failures, Gateway 429s, and artwork cache size.

Older clients ignore the new field. Updated clients continue working with older
backends through `artwork_url`. No feature flag or coordinated migration is
required.

Rollback requires no data operation: clients can return to `artwork_url`, the
backend can stop emitting `artwork`, and generated WebP files remain valid for
Feed or Episode reuse.

V1 is accepted when:

- existing Apple/Podcast Index metadata caches remain unchanged and contain no
  capability or backend path;
- cached Trending metadata gets a current scoped thumbnail URL only during HTTP
  response mapping;
- the token cannot authorize legacy original-image proxy I/O;
- valid Trending artwork normally loads through the active backend;
- each scheduled refresh best-effort prewarms only US global/ALL ranks 1-50,
  deduplicated by exact source URL;
- prewarm failure cannot fail chart metadata refresh, and category artwork
  remains lazy;
- the shared Podcast artwork directory is cleaned at startup and daily, removing
  files not read or prewarmed for 30 days and enforcing a 512 MiB WebP cap;
- cache hits and successful prewarm refresh file recency, while cleanup failures do
  not affect image serving or chart refresh;
- Web keeps its three-request window and Mobile keeps its documented fallback
  order;
- cold generation safely creates a 320px WebP and warm requests avoid the
  origin;
- length-valid invalid capabilities and unavailable artwork return no-store 404;
- Search remains direct;
- no Feed, subscription, or other database row is created;
- controlled rollout shows no normal-load Gateway 429s;
- focused and final test gates pass;
- `docs/playbooks/podcast-system-runtime.md` is updated when implementation lands.

The complete V1 boundary is:

```text
scheduled US global metadata refresh
  -> existing coordinator prewarms deduplicated ranks 1-50 only
  -> existing artwork file cache

startup + daily cache lifecycle
  -> remove Podcast artwork unused for 30 days
  -> prune oldest retained files to 512 MiB

existing Trending metadata cache
  -> post-cache response mapping
  -> fixed-prefix signed payload
  -> one public fixed-thumb route
  -> prewarmed hit or existing lazy artwork generation
  -> existing client resolvers and Web queue
```
