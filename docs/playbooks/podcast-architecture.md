# Podcast Architecture & Discovery Provider Strategy

Podcast discovery is a provider-neutral backend boundary. Apple and Podcast Index
are adapters used to find Publisher RSS URLs; they are not playback, episode, or
subscription fact sources. After subscription, Publisher RSS plus the persisted
`PodcastFeed`/`PodcastEpisode` graph remains authoritative.

## Provider-Neutral Discovery Boundary

- API, Web, Mobile, and shared packages consume `PodcastDiscoveryEntry`; they do not consume raw Apple/Podcast Index payloads or auth fields.
- A result's business identity is normalized `rss_url`. Apple/Podcast Index IDs are optional provider metadata and must not be used as React keys or subscription identity.
- Stable product category slugs are mapped to provider-specific category values inside adapters. Legacy Apple numeric IDs are compatibility input only.
- `PODCAST_DISCOVERY_ENABLED_PROVIDERS` is the single provider-selection seam. Search invokes every listed adapter within one total deadline, merges successful result sets in configuration order, and deduplicates by normalized RSS URL. A partial provider failure does not hide the other provider's results; an all-provider failure is surfaced.
- Trending is intentionally single-source: Apple charts are preferred when enabled, and the next enabled provider is used only after an eligible technical failure. Apple storefront ranking and Podcast Index global ranking are not mixed into one chart.
- Provider credentials, signing, retries, cache directives, response bounds, normalization, and typed failures stay behind `app/services/content/podcast/discovery/`.
- The production-safe provider configuration remains Apple-only until Podcast Index external terms and credentials are approved. See [Environment Configuration](environment-configuration.md).
- Discovery request safety and the backend-only enablement boundary are documented in [Environment Configuration](environment-configuration.md) and [Podcast System Runtime](podcast-system-runtime.md).

## Apple RSS API Strategy (Hybrid Approach)

We use a **Hybrid Strategy** combining Apple's Legacy V1 API and the modern V2 API to achieve the best of both worlds (Category filtering + Stability).

### 1. The "Genre Filtering" Pitfall

- **Problem**: The modern V2 API (`rss.applemarketingtools.com`) **ignores** the `genre` query parameter for Top Charts. It always returns the Global Top Podcasts regardless of the genre ID provided.
- **Solution**: We MUST use the **Legacy V1 API** (`itunes.apple.com/us/rss/...`) for category-specific requests.
- **Verification**:
  - `V2 (Global)`: `https://rss.applemarketingtools.com/api/v2/us/podcasts/top/100/podcasts.json` (Works)
  - `V2 (Genre)`: `.../top/100/podcasts.json?genre=1301` (IGNORES GENRE, returns Global)
  - `V1 (Genre)`: `https://itunes.apple.com/us/rss/toppodcasts/limit=100/genre=1301/json` (WORKS, returns Arts category)

### 2. API Limits & Stability

- **V2 API Limit**: The V2 API throws a **500 Internal Server Error** if `limit > 100`. Do not request more than 100 items.
- **V1 API Limit**: The V1 API supports up to **200** items.
- **Recommendation**: We set our internal `CACHE_SIZE = 100` as a safe common denominator.

### 3. Data Normalization

The two APIs return drastically different JSON structures. The Apple discovery adapter includes a normalization layer to handle both before returning the provider-neutral model:

| Feature    | V1 (Legacy)                  | V2 (Modern)              |
| :--------- | :--------------------------- | :----------------------- |
| **Root**   | `feed.entry` (List or Dict)  | `feed.results` (List)    |
| **Title**  | `im:name.label`              | `name`                   |
| **Artist** | `im:artist.label`            | `artistName`             |
| **Images** | `im:image` (List of objects) | `artworkUrl100` (String) |
| **ID**     | `id.attributes.im:id`        | `id`                     |

### 4. RSS URL Lookup (The "Missing Link")

Both Top Charts APIs often **omit the direct RSS Feed URL**, providing only the iTunes ID.

- **Solution**: We perform a secondary "Lookup" call.
- **Optimization**: We use **Batch Lookup** (comma-separated IDs) to resolve 100+ RSS URLs in a single HTTP request (max ~150 IDs per request safe limit).
- **Endpoint**: `https://itunes.apple.com/lookup?id=ID1,ID2,ID3...`
- **Actionability Contract**: Trending results must complete lookup enrichment before they are returned or cached. Retry transient lookup failures, discard unresolved entries, and never expose low-resolution cards without an RSS URL because clients cannot open or subscribe to them.
- **Artwork Contract**: Prefer `artworkUrl600` from the lookup response over the 100px/170px chart artwork.

## Podcasting 2.0 Chapters

- RSS parsing extracts the `podcast:chapters` URL but performs no network work in the parser.
- `PodcastChapterResolver` reuses the RSS system-hostname transport, checks every redirect, bounds the document to 2 MiB, validates JSON structure, and normalizes the standard fields (`startTime`, `title`, `url`, `img`, `toc`).
- Normalized entries use seconds (`start_time_seconds`) and retain `start` as the existing compatibility field. The source URL is persisted in `PodcastEpisode.chapters_source_url`; the resolved list is persisted in `PodcastEpisode.chapters`.
- Feed creation and refresh resolve only missing chapters or episodes whose source URL changed, before the reconciliation write transaction. Successful documents and short-lived failures use bounded process-local caching with request single-flight. Chapter UI/UX is a later client phase.
- Chapter fetching follows `PODCAST_ALLOW_PRIVATE_FEED_URLS` for literal-private and local-host URLs; hostname routing is delegated to the system network path. It does not make discovery or artwork targets private-network capable.

## Caching Strategy

To ensure instant response times and avoid hitting API rate limits:

1.  **Background Refresh**: The existing API-process `start_cache_refresher` task warms the Apple snapshot after startup and every 12 hours; requests can still refresh a cold or expired entry on demand.
2.  **Scope**: Global charts and all 22 supported Apple categories retain independent entries.
3.  **Memory Cache**: Apple trending data stays in the Apple service's process-local `_trending_cache`.
4.  **Last-Known-Good Snapshot**: Complete Apple global/category results are atomically persisted to `USER_HOME/cache/podcast-trending-v1.json`. A failed refresh must never overwrite it.
5.  **Fallback**: A cold service fetches upstream on demand. If upstream refresh fails after a snapshot was loaded, serve the stale complete Apple snapshot rather than unresolved chart rows.
6.  **Completeness**: Reject Apple cache and snapshot entries containing unresolved RSS URLs. Record the upstream request limit separately from the final actionable result count because Apple can omit RSS URLs for a small number of chart entries. Persist only provider-global data with `is_subscribed=false`; user subscription state remains database-derived per request.
7.  **Provider Isolation**: Podcast Index data never enters the Apple snapshot. Its cache is bounded and process-local. It honors usable upstream cache directives and falls back to the Apple-equivalent 12-hour TTL when the response provides none.

## Mobile Onboarding Catalog

Step 2 ships a checked-in US show list: the featured picks in **All** and up to
50 shows per category. Entering the step and changing categories do not fetch
categories, charts, or subscriptions. Saved subscription state is read locally;
submitted Search, Subscribe, and OPML import keep their existing API behavior.
Changing categories shows the new chart and keeps the typed text for another
explicit Search. Cover links load only after a row becomes visible. Uncached covers have a
placeholder offline. Do not add third-party cover files to the app bundle.

Refresh the catalog explicitly from a development backend. With a development
access token in `PODCAST_ONBOARDING_ACCESS_TOKEN`, run from the repo root:

```bash
node apps/mobile/scripts/refresh-onboarding-podcasts.mjs --output tmp/onboarding-podcasts-next.json
```

Use `--api-base` to select a different backend (default `http://127.0.0.1:8000`).
Use HTTPS for non-loopback development backends. The command preserves the
featured feeds and writes a new draft (it won't overwrite an existing file).
It keeps public show metadata and Apple CDN artwork links only, not account
state or backend artwork URLs. Review the charts and featured feeds before
replacing `apps/mobile/src/features/nav/data/onboardingPodcasts.json`, then run
`pnpm exec prettier --write apps/mobile/src/features/nav/data/onboardingPodcasts.json`.
Never fetch or regenerate the catalog during a build.

## Development Tips

- **Proxy Support**: All upstream calls respect the `PROXY_URL` env var.
- **SSL Issues**: Legacy iTunes endpoints may have strict/old SSL chains. The service implements retry logic (Standard -> Verify=False) to handle proxy/SSL handshake failures in strict environments.
