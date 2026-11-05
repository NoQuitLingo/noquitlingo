---
name: Analytics Tracking
description: Use when modifying user action event ingestion, analytics query APIs, web event tracking, or factual timeline data used by agent features.
---

# Analytics Tracking

This system persists key learning behavior as structured events for factual timeline queries and future recommendation systems.

## Storage

- Table: `user_action_events`
- ORM: `app/models/learning/learning_orm.py::UserActionEvent`
- Migration: `alembic/versions/f2a7b3c1d9e8_add_user_action_events_table.py`

## API

- `POST /api/analytics/events/batch`
- `GET /api/analytics/events`
- `GET /api/analytics/stats/basic`

Router:

- `app/api/routers/learning/analytics.py`

## Service Boundary

- Ingestion and query logic live in `app/services/learning/user_activity_service.py`.
- Voice-agent factual timeline queries live in `app/services/learning/user_activity_query_service.py`.
- Agent exposure is through `get_user_activity_timeline` in `app/services/ai_tools/agent_functions.py`.

## Client SDKs

- Web: `apps/web/src/utils/analyticsTracker.ts`
- Mobile: `apps/mobile/src/utils/analyticsTracker.ts`
- Shared persistence-boundary sanitizer: `packages/shared/src/utils/analyticsPrivacy.ts`
- Web uses batched flush and page-hide flush behavior; Mobile also sanitizes restored offline queue entries before sending them.
- Key reading, sentence-study, podcast, lookup, and review flows emit structured events.

## Privacy Boundary

- Persistent Analytics stores identifiers, counters, timings, bounded enums, and controlled error codes—not full terms, words, sentences, questions, answers, prompts, transcripts, provider/backend messages, or secrets.
- Both client trackers run `sanitizeAnalyticsAttributes` and `sanitizeAnalyticsErrorCode` immediately before an event enters the queue. Feature-specific builders must still use explicit allowlists; the tracker sanitizer is defense in depth, not permission to spread source objects.
- Content-bearing facts may remain in bounded local Current Activity state when the product needs them, but must not be copied into `user_action_events`.
- Keep analytics separate from the debug log bridge at `/api/logs`.
- Do not mix user behavior analytics with console or debug logs.

## Optional PostHog Boundary (Integration In Progress)

`packages/shared/src/telemetry/` is a **separate optional** analytics foundation.
It is not yet wired to client runtime composition, Settings, invitation UI or
native active-use signals. It must not replace or export the functional pipeline
above. No live capture destination is enabled by the shared package.

- Import through `@lumoralingo/shared/telemetry`, not the general shared barrel.
  Vendor code is dynamically imported only after a durably saved, current grant.
- `AnalyticsConsent` owns local installation/account/backend/reporting-destination/
  environment/policy consent. Auth/runtime admission must precede `enter`; a cached
  user is not authority. Call `leave` synchronously at logout or runtime change.
  Local-Only, unset runtime and synthetic contexts cannot activate collection.
- Consent is `unset`, `denied` or `granted`; missing/unreadable/incompatible state
  is OFF. It is not part of synced settings. Failed persistence leaves this runtime
  OFF with an error; if all writes/deletes fail, durable withdrawal across process
  death cannot be promised. Surface that failure, do not claim it was saved.
- The exact `@posthog/core@1.64.0` pin uses the SDK's exported
  `PostHogCoreStateless` extension boundary (abstract persistence/fetch and protected
  whole-message hook). Stateful browser/native `optOut`, `reset` and `shutdown`
  do not establish queue purging; do not substitute them for `discard`.
- The adapter permits only the configured HTTPS `/batch/` channel. Gate every
  attempt/retry, omit credentials/referrer, forbid redirects, and rebuild the whole
  event allowlist including SDK-added fields. No page/autocapture, identity/person
  updates, flags, replay, logs, metrics or exception feed is enabled.
- Optional queues are independent: at most 100 events / 64 KiB / 24 hours, batches
  of 20, two retries with five-second request bounds. Close and abort before purge;
  never flush on withdrawal/context change. Same-grant process restart can restore
  its queue; a new grant cannot restore old events. UUIDs/timestamps are retained,
  but provider acceptance/SDK retry do not guarantee exactly-once delivery. Network
  failures may remain queued; exhausted HTTP errors, expiry and overflow can drop.
- Current shared pseudonyms are purpose/installation/account/destination scoped,
  not cross-device person profiles. Do not label them all-user or cross-device
  retention. `$geoip_disable` prevents enrichment, not transport-IP visibility.
- `AnalyticsInvitation` persists only a local active-use total and offered bit.
  It stops counting at three hours, offers once at a visible natural stopping
  point without playback, and persists before presentation. Platform owners must
  provide matching measured foreground/audio windows, excluding idle/pause/buffer;
  `max` of their durations conservatively avoids overlap double-counting. A media
  seek/position delta is not elapsed listening. No new timer or JS keepalive is
  authorized by this primitive.
- `LearningAnalytics` owns explicit deduplicated attempts and observed visits.
  Definition v1 qualifies at 60 seconds active reading, 30 seconds actual listening,
  or one completed study/review activity, once per observed visit. Consent changes
  retire handles; pre-consent activity is never backfilled. Platform callers still
  need to bind real readiness, elapsed activity and existing visit boundaries.

Verification: focused real-SDK payload/lifecycle tests are in
`posthogAdapter.test.ts`; invitation/definition tests are in `learning.test.ts`.
An isolated Chromium fixture verified no pre-consent SDK download/traffic and
allowlisted post-consent transport. A standalone Hermes compile succeeded; it is
not proof of Metro/native fetch behavior, background playback, an installed app,
release overhead, store acceptance or live PostHog configuration. Preserve these
remaining integration gates rather than presenting the foundation as complete.

## Current Functional Scope

- Existing first-party implementation is factual behavior tracking only.
- No recommendation or ranking algorithm is part of this layer yet.
