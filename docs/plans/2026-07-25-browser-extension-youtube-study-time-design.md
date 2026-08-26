# Browser Extension YouTube Study Time Design

**Date:** 2026-07-25

**Status:** Implemented and verified in both working trees; production rollout and real-page Chrome/Edge checks remain operational follow-ups

**Scope:** LumoraLingo main repository + `lumoralingo-chrome-extension`

**Owners:** Browser Extension + Backend + Web + Mobile

## 1. Summary

Implementation completed the backend activity authority, Stats aggregation and Web/Mobile presentation, extension config V3 and playback accumulator, MV3 authenticated dispatch, privacy disclosure, synthetic E2E request capture, and extension V0.3.0 release metadata. Automated backend and frontend gates passed, and the extension's full non-strict `pnpm release:check` passed; its existing public-license owner decision remains unchanged. No production deployment or store publication is implied by this document status.

Record eligible YouTube playback time from the LumoraLingo browser extension and include it as an independent `youtube` series in the main application's Stats aggregation.

The first version reuses the existing best-effort daily content activity authority, `content_activity_daily`, instead of creating a session ledger. The extension periodically submits active wall-clock seconds through the authenticated `POST /api/content/activity` endpoint. Backend performance queries aggregate those rows into the existing overall and daily study-time responses, and Web/Mobile render the new series. V1 is deliberately conservative: when the extension cannot prove that an elapsed interval was eligible, it drops that interval rather than risking inflated or cross-account time.

The design intentionally stores no YouTube video ID, URL, title, channel, caption text, playback position, or playback rate. All YouTube activity for a user and local date uses one fixed source identity.

## 2. Confirmed Product Decisions

The repository owner confirmed the following scope:

1. **Activation:** Add an independent “Sync YouTube watch time” switch. It defaults to on for new installs, preserves an existing stored true/false choice, can be disabled at any time, and does not depend on site highlighting or the YouTube Caption Live switch.
2. **Counted playback:** Count only while the top-frame `/watch` document is visible or the bound video is in browser Picture-in-Picture. Exclude ads, buffering, pause, seek, and ended states. “Visible” is defined by the Page Visibility API; V1 does not attempt window-occlusion or user-attention detection.
3. **Reliability:** Reuse the existing daily aggregate. V1 is best-effort, conservatively drops unobservable intervals, and does not add an idempotent session/delta ledger.
4. **Route scope:** Support only the top frame of `https://www.youtube.com/watch` in V1.

## 3. Goals

- Add YouTube playback as a first-class study-time category in Stats.
- Count active elapsed wall-clock time rather than media-position movement.
- Keep tracking signed-in, user-configurable, and independent from caption highlighting.
- Reuse the extension's existing LumoraLingo authentication and token-refresh path.
- Reuse the main application's existing Stats cache invalidation and aggregation path.
- Minimize transmitted and retained viewing data.
- Preserve backward compatibility for existing Stats clients and content activity rows.

## 4. Non-Goals

V1 does not include:

- YouTube Shorts, embedded players, mobile YouTube apps, or non-`www.youtube.com` hosts.
- Hidden-tab/background playback.
- Per-video or per-channel history, ranking, resume progress, or recommendations.
- Caption text, timed-text APIs, title/channel scraping, or private YouTube player APIs.
- Durable offline queues or safe retry after an ambiguous network failure.
- Exactly-once session accounting.
- A live client-estimated counter merged into the Stats UI.
- Migration of `user_action_events` into a study-time authority.

## 5. Existing System Context

### 5.1 Main application study-time authority

The main repository currently has three relevant layers:

- `ContentActivityDaily` in `app/models/learning/learning_orm.py` stores best-effort active seconds by user, source, mode, and client-local date.
- `POST /api/content/activity` validates and writes activity through `content_progress_service.record_content_activity`.
- `app/database/performance_aggregations.py` aggregates content activity together with voice, review, and Podcast authorities for `/api/performance` and `/api/performance/study-time`.

The existing activity endpoint already:

- accepts integer deltas up to 300 seconds;
- performs a conflict-safe increment into one daily row;
- bumps the `stats` cache version with throttling.

Current constraints only allow:

- source types `epub|comic|pdf|plain_text` for activity requests;
- modes `reading|sentence_study` in the request and database check constraint.

The current service always resolves content-unit metadata. YouTube must therefore be introduced as an activity-only branch that does not require a content index, progress anchor, or content progress row.

### 5.2 Analytics boundary

`user_action_events` and `POST /api/analytics/events/batch` remain factual behavior timeline infrastructure. Existing repository contracts explicitly state that analytics events are not the authority for study-time totals.

YouTube active seconds must not be aggregated from analytics events.

### 5.3 Browser extension capabilities

The extension already provides:

- top-frame YouTube `/watch` route classification;
- robust primary-player/video discovery and SPA lifecycle handling for Caption Live;
- ad, hidden, Picture-in-Picture, media replacement, and extension-owned pause awareness;
- an authenticated LumoraLingo session in the MV3 service worker;
- access-token refresh and backend-origin permission handling;
- content-script-to-service-worker message transport;
- deterministic synthetic YouTube fixtures for test builds.

Playback-time accumulation must remain behaviorally independent from Caption Live, but the existing YouTube runtime remains the single route/player lifecycle owner. A small testable accumulator owned by that runtime reuses the existing boundary and locator; V1 must not add a second route/player discovery controller or a generic public playback-binding framework. Tracking must not be gated by `siteEnabled` or `youtubeCaptionsEnabled`.

## 6. Target Architecture

```text
Top-frame YouTube content script
  └─ existing YouTubeRuntimeController
       ├─ existing route/player/video/ad lifecycle
       └─ PlaybackTimeAccumulator
            ├─ receives eligible/ineligible transitions from the runtime
            ├─ accumulates eligible monotonic elapsed time
            └─ sends bounded activity deltas through an injected callback

MV3 service worker
  ├─ validates trusted sender context, session scope, and payload bounds
  ├─ checks independent feature switch
  ├─ loads/refreshes the connected LumoraLingo session
  └─ POST /api/content/activity

Main FastAPI application
  ├─ validates youtube activity-only contract
  ├─ increments content_activity_daily
  ├─ bumps stats cache version
  └─ aggregates youtube seconds into Stats

Web/Mobile Stats
  └─ renders youtube series and includes it in CSV export/total
```

`YouTubeRuntimeController` remains active on supported YouTube pages even when Caption Live is disabled. Its activity binding may attach the media/visibility listeners needed by the accumulator, but it obtains the player and video only through the existing `scanGuard` and `ProductionYouTubeLocator` path.

## 7. Backend Data Contract

### 7.1 Activity request

Extend the existing request contract to accept:

```json
{
  "source_type": "youtube",
  "source_id": "youtube",
  "mode": "youtube",
  "local_date": "2026-07-25",
  "active_seconds_delta": 60
}
```

Rules:

- `source_type` must be exactly `youtube`.
- `source_id` must be exactly the fixed value `youtube`.
- `mode` must be exactly `youtube`.
- `anchor` must be absent/null.
- `active_seconds_delta` remains an integer in `1..300`.
- `local_date` continues to use the browser's local calendar date, matching existing content activity semantics.

The fixed source identity is deliberate data minimization. The backend does not need a video ID to produce the requested Stats category.

### 7.2 Model and migration

Update `ContentActivityDaily` and add an Alembic migration that replaces:

```sql
mode IN ('reading', 'sentence_study')
```

with:

```sql
mode IN ('reading', 'sentence_study', 'youtube')
```

No new columns or table are required. Existing rows and uniqueness semantics remain valid. This is a forward-compatible constraint widening: the migration's `downgrade()` intentionally leaves the widened constraint in place instead of deleting YouTube rows or attempting to narrow the constraint. That allows the repository's cross-revision Self-host rollback to run an older application while preserving historical activity.

The resulting YouTube daily identity is:

```text
(user_id, source_type='youtube', source_id='youtube', mode='youtube', local_date)
```

### 7.3 Service validation

`record_content_activity` must enforce a source/mode matrix:

| Source | Allowed modes |
| --- | --- |
| `youtube` | `youtube` only |
| Existing content sources | Existing `reading` / `sentence_study` rules only |

For YouTube activity:

- skip `resolve_content_unit_progress_metadata`;
- do not read or write `ContentProgress`;
- set `word_count_delta=0`;
- reject any anchor;
- preserve the existing conflict-safe daily increment and Stats cache bump.

This keeps YouTube activity separate from canonical content progress and reading word-count logic.

YouTube is an activity-only source in V1, not a content protocol/provider. Add the literal only to the activity request/service contract; do **not** add `youtube` to the global `SourceType` enum used by catalogs, bundles, players, and content progress.

### 7.4 API compatibility

The `ContentActivityRequest` literal changes require regenerating committed OpenAPI types through the repository's normal type-generation command. Existing clients remain compatible because they can ignore the new allowed literal. No unrelated content API should advertise YouTube support.

## 8. Extension Activation Contract

Tracking is eligible only when all conditions hold:

- the content script is in the top frame;
- the production route is exactly HTTPS `www.youtube.com/watch`;
- `youtubePlaybackTrackingEnabled === true`;
- a LumoraLingo account is connected;
- a primary content video is bound.

The following do **not** gate tracking:

- global site highlighting activation;
- site allowlist/blocklist behavior;
- `youtubeCaptionsEnabled`;
- whether captions are currently visible.

Add `youtubePlaybackTrackingEnabled` to extension config schema V3 and default it to `true` in prod, dev, and test modes. The V3 migration must remain incremental:

- when the stored version is below V2, run the existing V2 production safety reset;
- when the stored version is below V3, fill the new field with `true` only when it is absent and advance the schema version;
- preserve any existing stored `true` or `false` tracking choice;
- upgrading an existing V2 configuration must not rerun the V2 reset or change existing site/Caption Live choices.

Expose the new non-secret boolean, existing signed-in status, and the session's existing opaque `sessionVersion` to the isolated content runtime. Do not expose an account ID, email, access token, or refresh token for this feature, and do not invent a second session-epoch mechanism.

The setting remains browser-local. Feature disable, sign-out, and `sessionVersion` change immediately suspend tracking and discard undispatched time; they do not perform a final network flush or create anonymous/local Stats rows.

## 9. Playback Counting Semantics

### 9.1 Countable state

A bound video is countable only when all conditions are true:

- the tracker has observed actual `playing` state, or binds to an already-playing video with sufficient ready data;
- `video.paused === false`;
- `video.ended === false`;
- `video.seeking === false`;
- the player is not in YouTube's ad phase;
- `document.visibilityState === "visible"` **or** `document.pictureInPictureElement === video`;
- the route/config/session remain eligible.

Suspend counting on:

- `pause`;
- `waiting` or `stalled`;
- `seeking`;
- `ended` or media error;
- ad start;
- document hidden without active Picture-in-Picture;
- Picture-in-Picture exit while the document remains hidden;
- route change, video replacement, feature disable, sign-out, `sessionVersion` change, page hide, or disposal.

Resume only after the state becomes countable again. A `play` event alone is not enough because it can precede actual playback; `playing` is the normal resume signal.

In this contract, “visible” means visible according to the Page Visibility API. It does not require `document.hasFocus()` and does not attempt to determine whether another desktop window covers the browser. Browser Picture-in-Picture means the bound video is exactly `document.pictureInPictureElement`; YouTube's in-page mini-player is not browser PiP.

Ad phase detection reuses `ProductionYouTubeLocator.isAdShowing(player)`, which currently checks the existing primary player's `.ad-showing` class. The activity binding observes the player's class changes and rechecks the locator on capture/heartbeat and after player replacement. When ad phase starts, capture only the preceding eligible interval and suspend; after it ends, resume only from a new countable baseline. V1 does not inspect ad text or call private YouTube player APIs.

### 9.2 Time source

Use a monotonic clock (`performance.now()`) for elapsed duration. Do not derive study time from:

- `video.currentTime` deltas, which are distorted by seeking;
- playback rate, because Stats represent real active time rather than media content duration;
- caption frame cadence or `timeupdate` frequency.

Therefore ten real minutes at 2x speed contribute ten minutes, not twenty.

### 9.3 Heartbeat, trusted gaps, and flushes

Use a 60-second heartbeat while countable. Capture elapsed time and attempt a flush on:

- heartbeat;
- a normal transition out of countable state while feature and session scope are unchanged, such as pause, buffering, seeking, ad start, or visibility loss;
- video replacement and YouTube SPA navigation when dispatch can begin while the sender is still on the eligible `/watch` route;
- `pagehide` and runtime disposal while feature and session scope remain eligible.

Feature disable, sign-out, and `sessionVersion` change are privacy/account-scope invalidations, not final-flush events. On those transitions, discard all undispatched integer seconds and sub-second remainder. An already dispatched chunk remains associated with the session version under which it was sent; it is never reattributed to a new account.

Before adding elapsed time, calculate the gap since the previous observation using `performance.now()`. A gap of at most 90 seconds is trusted: the normal 60-second heartbeat plus 30 seconds of scheduling tolerance. If a single gap exceeds 90 seconds, add zero seconds for that interval and reset the baseline to the current time. This prevents computer sleep or a suspended renderer from becoming hours of synthetic study time. It does not cap continuous video duration; normal playback continues to be observed in approximately 60-second intervals.

Maintain sub-second remainder locally so repeated flushes do not systematically round upward. Before dispatch, atomically detach the selected integer seconds from the accumulator, and serialize dispatches so simultaneous callbacks cannot submit the same seconds twice. Legitimately accumulated pending time may be split into sequential chunks of at most 300 seconds, but a suspicious gap must never be converted into 300-second chunks.

A local-date rollover is checked on each capture/heartbeat. V1 accepts at most one normal heartbeat interval of date-boundary attribution drift, consistent with the existing best-effort client-local-date model.

### 9.4 Failure behavior

The existing endpoint is additive and has no idempotency key. V1 must therefore not automatically retry an ambiguous failed request.

Before dispatch, move the selected integer seconds out of the pending accumulator. Whether the request succeeds or fails, do not re-add that same chunk. This trades possible undercounting for protection against duplicate increments when the server commits but the response is lost.

Expected loss behavior:

- abrupt page/browser termination: normally at most one 60-second heartbeat interval;
- explicit pause/buffering/ad/visibility transitions: a flush is attempted immediately;
- route leave or page hide: the final attempt is opportunistic and may be rejected after the sender becomes ineligible;
- feature disable, sign-out, or account/session switch: all undispatched time is deliberately discarded;
- an observation gap above 90 seconds: the entire unobservable interval is deliberately discarded;
- network/backend failure: the affected dispatched chunk may be lost;
- no failure may create a duplicate local resend.

Exactly-once retry requires a later idempotent ledger design and is outside V1.

## 10. MV3 Service Worker Contract

Add a dedicated content message, for example:

```text
OWH_RECORD_YOUTUBE_ACTIVITY
```

The content message should contain only:

- `localDate`;
- `activeSecondsDelta`;
- the existing opaque `sessionVersion` under which the time was accumulated.

The service worker supplies fixed backend fields (`youtube/youtube/youtube`) and must not forward the session version, sender URL/title, or any media identity to the backend.

Validate before network access:

- sender is frame `0`;
- sender URL is an HTTPS `www.youtube.com/watch` route, or an exact synthetic test activation in test builds;
- independent tracking config is enabled;
- delta is a safe integer in `1..300`;
- local date is a valid `YYYY-MM-DD` calendar date;
- the message's `sessionVersion` exactly matches the current stored session.

Then:

1. read the current LumoraLingo session and reject signed-out or stale-session messages;
2. refresh the access token through the existing single-flight path when required;
3. re-read the config/session and revalidate the setting plus `sessionVersion` immediately before dispatch;
4. call a new `LumoraAuthClient.recordContentActivity` method;
5. return `{ ok: true }` or `{ ok: false, reason }` with a small normalized reason such as `disabled`, `signed_out`, `stale_session`, `unsupported_backend`, or `request_failed`.

The accumulator drops the detached chunk regardless of the result and does not retry it. Do not include session versions, access tokens, backend URLs, page URLs, or request bodies in diagnostics.

## 11. Stats Aggregation Contract

### 11.1 Overall performance

Extend `fetch_overall_totals` with `youtube_seconds`, sourced only from rows where both source and mode are `youtube`.

Add it to:

```json
{
  "study_time": {
    "total_seconds": 0,
    "total_minutes": 0,
    "breakdown": {
      "youtube": 0
    }
  }
}
```

`youtube_seconds` contributes to total study seconds. It does not affect reading word/article statistics.

### 11.2 Daily/weekly/monthly study time

Extend each study-time bucket with:

```json
{
  "youtube": 0
}
```

Update:

- the YouTube daily query;
- `all_dates` union;
- row `total` calculation;
- `_STUDY_TIME_FIELDS` used by week/month aggregation.

Older rows and users without YouTube activity return `youtube: 0`.

### 11.3 Cache behavior

No new cache namespace is needed. Successful activity writes already bump the `stats` version, and both performance endpoints already include that version in their cache keys.

## 12. Web and Mobile UI

Add optional `youtube?: number` compatibility fields to manually maintained Stats response interfaces, treating missing values as zero.

Update both platforms:

- stacked Study Time/Learning Trends chart;
- legend and selected-day/tooltip details;
- CSV export column `YouTube (min)`;
- tests and Storybook fixtures that enumerate all series.

The existing contribution heatmap uses `total`, so it requires no YouTube-specific rendering logic once backend totals include the new seconds.

Add semantic token `color.data.studyTime.youtube` under the editable token source. It must alias a primitive color; generated CSS, Tailwind, TypeScript, RN, NativeWind, and documentation outputs must be regenerated rather than hand-edited.

Per-video/channel ranking is not added because V1 intentionally does not retain media identity.

## 13. Privacy and Security

### 13.1 Data sent to LumoraLingo

Only these activity facts are sent to the LumoraLingo backend:

- fixed source/mode identity `youtube`;
- browser-local date;
- bounded active-second delta;
- normal authenticated account context.

The opaque `sessionVersion` is used only inside the extension to reject stale account-scoped messages. It is not forwarded to the backend or written to diagnostics.

The extension must not send or retain for this feature:

- video ID;
- full/partial URL or query string;
- page title;
- channel name or channel ID;
- captions or lookup context;
- playback position, duration, or rate.

### 13.2 User disclosure

The independent option must explain that it defaults to on for new installs, can be disabled at any time, and while enabled sends aggregated active seconds and local date to the connected LumoraLingo backend without sending video identity or captions.

Update `PRIVACY.md` and `README.md` before release. Production defaults tracking on for new installs while preserving existing stored choices.

### 13.3 Permission boundary

No new broad host permission is required. The extension reuses the user-granted permission for the configured LumoraLingo backend origin. The implementation must not add remote scripts, eval-like APIs, or new required broad origins.

## 14. Implementation Sequence

### Phase 1: Main backend authority

1. Extend only the activity request literals; leave the global `SourceType` unchanged.
2. Add source/mode/anchor validation for YouTube activity.
3. Add the database check-constraint widening with a deliberate no-op downgrade.
4. Add overall and bucketed YouTube aggregation.
5. Regenerate API types.
6. Add focused backend/model/migration tests.

### Phase 2: Main Stats clients

1. Add the semantic YouTube study-time token and regenerate outputs.
2. Update Web chart, tooltip, legend, fixtures, and CSV export.
3. Update Mobile chart, detail, fixtures, and CSV export.
4. Run design-system and focused client gates.

### Phase 3: Browser extension

1. Bump extension config schema incrementally and add the independent option, defaulting it on only when no choice is already stored.
2. Add a small, testable `PlaybackTimeAccumulator` under `runtime-src`.
3. Let the existing `YouTubeRuntimeController` own the lightweight activity media binding, reusing `scanGuard` and `ProductionYouTubeLocator` without coupling tracking to Caption Live activation.
4. Add the service-worker activity handler and Lumora API method.
5. Extend deterministic mock backend/request capture for one switch-off/switch-on E2E path.
6. Update privacy/release documentation and run the existing release check.

### Phase 4: Rollout

1. Deploy main backend migration/application first.
2. Deploy updated Web/Mobile Stats clients.
3. Release the extension with tracking default-on for new installs only after the backend is compatible.
4. Perform manual Chrome and Edge verification on real `/watch` playback.
5. Preserve existing stored tracking choices and keep the option available for immediate disable.

## 15. Primary Code Locations

### Main repository

- `app/models/content/content_schemas.py`
- `app/models/learning/learning_orm.py`
- `app/services/content/core/content_progress_service.py`
- `app/database/performance_aggregations.py`
- `app/database/performance.py`
- `alembic/versions/<revision>_allow_youtube_content_activity.py`
- `packages/api/src/endpoints/contentProgress.ts`
- `packages/api/src/endpoints/contentProgress.test.ts`
- `packages/api/src/schema.d.ts` (generated)
- `apps/web/src/types/schema.d.ts` (generated)
- `apps/web/src/components/performance/widgets/StudyTimeChart.tsx`
- `apps/web/src/components/performance/PerformanceReport.tsx`
- `apps/mobile/src/features/performance/components/PerformanceWidgets.tsx`
- `apps/mobile/app/(tabs)/stats.tsx`
- `packages/ui-tokens/tokens/semantic/color.json`
- `packages/ui-tokens/scripts/token-utils.mjs`
- `packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs`
- `packages/ui-tokens/generated/**` (generated)

### Browser extension repository

- `packages/extension-config/src/index.ts`
- `packages/lumoralingo-api/src/index.ts`
- `apps/extension/runtime-src/activity.ts` (new)
- `apps/extension/runtime-src/runtime.ts`
- `apps/extension/src/content/application.js`
- `apps/extension/src/background/activity/youtube-activity.js` (new)
- `apps/extension/src/entries/service-worker.js`
- `apps/extension/src/pages/options/options.html`
- `apps/extension/src/pages/options/options.js`
- `apps/mock-backend/src/server.ts`
- `PRIVACY.md`
- `README.md`

## 16. Testing Strategy

### 16.1 Main backend

Cover:

- request schema accepts the exact YouTube combination;
- invalid source/mode combinations and anchors are rejected;
- YouTube activity skips content metadata/progress resolution;
- conflict-safe increments accumulate into one daily row;
- `word_count_delta` remains zero;
- overall totals include YouTube without changing reading stats;
- day/week/month buckets include YouTube and correct totals;
- Stats cache version is bumped;
- database check constraint includes `youtube` and its deliberate downgrade does not narrow or delete historical rows.

Focused baseline/verification areas:

```powershell
uv run pytest tests/test_content_progress_models_unit.py tests/test_content_progress_router_unit.py tests/test_content_progress_service_unit.py -q
uv run pytest tests/test_database_performance_unit.py tests/test_performance_timezone_boundaries_unit.py -q
```

### 16.2 Web and Mobile

Cover:

- missing `youtube` remains backward-compatible as zero;
- chart renders and toggles the YouTube series;
- tooltip/selected-day details show YouTube minutes;
- CSV includes a correctly aligned YouTube column;
- total/heatmap behavior uses backend total without client double counting;
- generated token outputs remain fresh.

Relevant gates:

```powershell
pnpm tokens:build
pnpm lint:design-system
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
```

### 16.3 Browser extension

Unit tests use fake media, clock, document visibility, Picture-in-Picture, sender, and API dependencies. Prefer one parameterized countability table over duplicating every state permutation. Cover:

- V2→V3 migration preserves existing site/Caption Live choices, defaults a missing tracking setting to true, and preserves an existing stored true/false choice;
- explicitly disabled and signed-out states produce zero requests;
- site/caption switches do not gate the independent option;
- the countability table covers `playing`, pause, waiting/stalled, seeking, ended, `.ad-showing`, visible document, hidden document, and browser PiP;
- extension-owned Caption Live pauses naturally stop and later resume counting;
- the existing runtime reuses its route/player locator and rebinds activity once after SPA player/video replacement;
- feature disable, sign-out, and `sessionVersion` change discard pending time without a final request;
- a single observation gap above 90 seconds is discarded and normal counting restarts from the new baseline;
- simultaneous flush triggers do not duplicate seconds;
- deltas are integer, preserve remainder, and never exceed 300;
- network failure is not automatically retried;
- the service worker rejects non-top-frame, non-YouTube, malformed, disabled, and stale-session messages;
- token refresh is reused and session scope is revalidated before dispatch;
- request payload contains no media identity, and `sessionVersion` is not forwarded to the backend.

E2E uses only the synthetic test activation and one switch-off/switch-on request-capture path. Production builds must dead-code-eliminate the synthetic path and continue passing security/package audits.

Relevant gates:

```powershell
pnpm build:extension
pnpm test:unit
pnpm test:provider
pnpm test:e2e
pnpm bench
pnpm security:audit
pnpm release:check
```

Run extension E2E and benchmark sequentially because both rebuild `apps/extension/dist`.

## 17. Rollback

- The extension switch can be disabled immediately; disabling it discards undispatched time and requires no backend rollback.
- Older Web/Mobile clients ignore the new response field.
- The backend can stop accepting new YouTube activity while retaining historical rows and the widened check constraint.
- The Alembic migration's `downgrade()` is deliberately a no-op for the check constraint. Cross-revision Self-host rollback may run the older application against the widened constraint; it must not delete YouTube rows or narrow the constraint.
- Any future decision to remove historical YouTube data and narrow the constraint requires a separate retention/migration plan.

## 18. Risks and Mitigations

| Risk | Mitigation |
| --- | --- |
| MV3/page termination loses the final interval | 60-second heartbeat plus opportunistic flushes while route/session scope remains eligible |
| Feature disable or sign-out races a final request | Do not final-flush privacy/scope invalidations; discard undispatched time |
| Account switch attributes old time to the new account | Reuse the existing opaque `sessionVersion`, discard on change, and reject stale messages in the worker |
| Computer sleep or renderer suspension creates hours of elapsed time | Discard any single observation gap above 90 seconds and reset the baseline |
| Additive endpoint cannot safely retry | Serialize flushes and never retry an ambiguous V1 chunk |
| YouTube replaces players during SPA navigation | Keep the existing runtime as lifecycle owner and test one activity rebind path |
| Ads or buffering inflate time | Reuse `.ad-showing` through the existing locator and actual `playing`; suspend on waiting/stalled/seeking |
| Hidden playback is counted accidentally | Require a visible document or the bound video as the active browser PiP element |
| YouTube viewing identity becomes sensitive history | Use fixed source ID; never transmit video ID/URL/title/channel |
| Midnight attribution drifts | 60-second rollover checks; accept V1 best-effort boundary drift |
| Old backend rejects the new payload | Make backend-first rollout mandatory before releasing the default-on extension; report a normalized unsupported status |
| New chart color bypasses token contracts | Add the semantic source token, update the RN name map, and regenerate all outputs |
| Multiple visible windows/PiP sessions play concurrently | V1 counts each independently eligible top-frame player; global arbitration is deferred |

## 19. Acceptance Criteria

Implementation is complete only when:

- the independent setting defaults to on for new installs, preserves an existing stored true/false choice, and can be disabled at any time;
- signed-out, disabled, unsupported-route, ad, buffering, paused, seeking, ended, and hidden-non-PiP states submit no newly accumulated seconds;
- visible-document and browser Picture-in-Picture content playback submit bounded active seconds;
- feature disable, sign-out, and `sessionVersion` change discard undispatched time without a final request;
- stale-session worker messages are rejected, and a single observation gap above 90 seconds is not counted;
- no backend playback payload or stored daily row contains video identity, captions, or `sessionVersion`;
- YouTube activity is stored in `content_activity_daily` without content progress/index dependencies or expansion of the global `SourceType` enum;
- `/api/performance` includes YouTube in breakdown and total;
- `/api/performance/study-time` includes `youtube` in day/week/month rows and total;
- Web and Mobile charts, details, legends, and CSV exports expose YouTube;
- existing reading, visual reading, sentence, voice, review, and Podcast totals do not regress;
- incremental config migration, API type generation, Alembic upgrade/no-op downgrade, token generation, privacy docs, focused tests, extension E2E, security audit, and release check pass;
- no benchmark budget is changed.

## 20. Deferred Follow-Ups

Any of the following requires a separate design decision:

- Shorts or embedded-player coverage;
- hidden/background listening;
- per-video/channel statistics;
- account-scoped tracking preferences;
- durable offline delivery;
- idempotent ordered session/delta accounting;
- cross-tab single-active-session arbitration.
