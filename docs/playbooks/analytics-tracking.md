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
Web/Electron auth-admission composition is wired through the nonblocking
`AnalyticsRuntimeHost`, with an installation-scoped Web Settings control.
Mobile uses `startMobileUsageAnalytics` after the ready shell mounts and a
local Settings control. The timer-free activity bridge connects rendered learning
surfaces, actual audio, stopping-point invitations and optional learning milestones.
This must not replace or export the functional pipeline above. Native runtime,
transport and release-overhead qualification are separate gates; source wiring or
an earlier successful build is not proof of their completion. No live capture
destination is enabled.

- Import through `@noquitlingo/shared/telemetry`, not the general shared barrel.
  Vendor code is dynamically imported only after a durably saved, current grant.
- `AnalyticsConsent` owns local installation/account/backend/reporting-destination/
  environment/policy consent. Auth/runtime admission must precede `enter`; a cached
  user is not authority. Web consumes an auth-owned remote admission published
  only by a current verified response, not freshly captured generation counters
  paired with an old React user. Cached/retained publications cannot mint that
  proof. Retire it synchronously at logout entry, before storage/IPC waits; its
  retirement subscription closes the optional owner and fences pending imports.
  The send gate checks the proof even before React publishes the next context. Browser storage
  events also retire/reconcile a changed consent grant without polling. Local-Only,
  unset runtime and synthetic contexts cannot activate collection. Mobile's shared
  auth store exposes a separate, non-persisted `remoteAdmission` proof after a
  verified response; its cached/retained display state alone cannot authorize an
  optional consumer. Store/API bindings must both remain current during native
  account-switch teardown. The proof enforces absolute lease expiry even when
  native timers are suspended, closes before local restoration, and cannot revive
  after an observed expiry. Routine unexpired current-owner refresh preserves it.
- Web public build inputs are listed in `apps/web/.env.example` under
  `VITE_USAGE_ANALYTICS_*`. Missing/invalid configuration disables the optional
  control. `resolveAnalyticsConfiguration` requires the configured full backend
  base and deployment mode to match current admission; a cloud build's token
  cannot implicitly authorize a different user-selected self-hosted server.
  Browser-only deployments declare their mode in this bound build configuration;
  Electron always retains its actual runtime-picker mode. Mobile's equivalent
  `EXPO_PUBLIC_USAGE_ANALYTICS_*` inputs are in `apps/mobile/.env.example`; the
  explicitly bound configuration declares cloud/self-hosted mode. Other selected
  backends remain unavailable. Mobile uses local MMKV, not synced preferences,
  and Expo fetch directly, not the authenticated API client. Both vendor and
  native transport modules load only after durable consent; admission is checked
  again after either import. Native transport source supports omitted cookies,
  denied redirects and cancellation; device
  verification remains required before activating a destination.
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
- `AnalyticsInvitation` persists only a local active-use total and sticky offered
  marker, so a stale tab's total checkpoint cannot erase another tab's decision.
  It stops counting at three hours, offers once at a visible natural stopping
  point without playback, and persists before presentation. Browser presentation
  must additionally hold an installation-named Web Lock: storage read/write is
  not an atomic claim across tabs. The lock is held for the popup's whole lifetime.
  An offer and its choices remain bound to the captured admission; backgrounding,
  renewed learning, busy/buffering audio or pending native stop retires presentation.
  Both platforms disclose the recipient, capture origin and notice URL; Web has a
  clickable popup link and native Settings supplies the clickable link. iOS uses
  the shared native-dialog queue with a system alert and an optional native data
  sheet, not a styled React Native modal. The short alert omits recipient details;
  “See data” opens the sheet with recipient/notice text and an expandable synthetic
  event. It does not resolve consent or release the queue slot; “Done” returns to
  the alert. Background/account/admission withdrawal also retires open details.
  Other native platforms retain their existing prompt. `dataExample.ts` contains
  only dummy values and no SDK, runtime identity or storage access; the real-adapter
  test compares its fields and fixed flags against the serialized event. Show the
  event only, never the `api_key`/`batch`/`sent_at` delivery envelope. Platform owners must
  provide matching measured foreground/audio windows, excluding idle/pause/buffer;
  `max` of their durations conservatively avoids overlap double-counting. A media
  seek/position delta is not elapsed listening. No new timer or JS keepalive is
  authorized by this primitive.
- `ActiveUseClock` owns ephemeral matching windows, not event history. It brackets
  fresh native reads with foreground samples, excludes read latency, handles
  integer-native/fractional-JS resolution conservatively, and resets on context,
  epoch or invalid-window boundaries. Foreground readiness/interaction grants a
  30-second lease; a delivery gap over 60 seconds drops unobserved foreground
  time. A missing audio read may credit valid foreground only, then rebaseline
  audio. Native reads stop when neither invitation counting nor a consented,
  unqualified time-based attempt needs them. Invitation suppression must not stop
  post-consent engagement measurement. The lightweight `invitationActivity` bridge
  has only type dependencies on the optional runtime. It binds after current
  admission and reuses the root AppState listener, native status transitions, and
  at most one status-cadence checkpoint per 30 seconds. Real foreground inputs are
  coalesced to one checkpoint per second, with no scheduled timer or UI tick.
  Initial setup requires verified configured admission,
  but the minimal local clock then uses a separate local identity fence: ordinary
  online-proof expiry/refresh must not erase hours of actual background playback.
  Store/API scope, identity, backend and configuration changes still retire it.
  This fence cannot authorize SDK events, transport, PCM or functional requests;
  remote retirement closes those optional gates as before.
  Snapshot-before-retirement keeps old-player time
  separate from its successor. Podcast, Audiobook, Intensive Listening and the
  Android Live CC fallback player each use the actual current native owner;
  position, captions, PCM and functional activity records are never inputs.
- `LearningAnalytics` owns explicit deduplicated attempts and observed visits.
  Definition v1 qualifies at 60 seconds active reading, 30 seconds actual listening,
  or one completed study/review activity, once per observed visit. Consent changes
  retire handles; pre-consent activity is never backfilled. Entry/request owners
  start attempts independently of rendered readiness. PDF canvas/native image load,
  EPUB initial-position readiness and comic image load—not fetched metadata or
  adjacent preloads—establish reading readiness. Existing actual-playing signals
  establish listening readiness. Foreground subtitle study can count toward local
  eligibility and block an invitation, but cannot satisfy listening engagement.
  Accepted sentence-study/review observations supply completion; a completed screen
  or restored journal does not. Hook completions are fenced to their captured entry
  and domain session, not a mutable successor callback. Retained study/review
  sessions keep their completion owner across blur: refocusing must not upgrade
  a pre-consent submission into a new consented attempt.
- An observed visit starts on an existing inactive-to-active focus/foreground
  transition; there is no new inactivity timer, persistent visit history or SDK
  automatic session collection. Settle the old interval before opening the visit.
  Live attempts can span visits with the same attempt ID and a fresh visit ID/time
  threshold. A previously accepted study/review completion cannot qualify again
  merely on focus change. This definition intentionally differs from a vendor's
  timeout-based session. Reports must state their timezone/window and use the first
  observed post-consent meaningful-learning day, not signup/install day.

Verification: focused real-SDK payload/lifecycle tests are in
`posthogAdapter.test.ts`; invitation/definition tests are in `learning.test.ts`.
Web admission and Settings behavior use colocated behavior tests; the existing
`critical-insights-settings.spec.ts` owns the actual-route unconfigured/off and
wide/narrow reachability check. Optional capture artifacts go outside the repo
through `NOQUITLINGO_ANALYTICS_CAPTURE_DIR`.
An isolated Chromium fixture verified no pre-consent SDK download/traffic and
allowlisted post-consent transport. A standalone Hermes compile succeeded; it is
not proof of Metro/native fetch behavior, background playback, an installed app,
release overhead, store acceptance or live PostHog configuration. Preserve these
remaining integration gates rather than presenting the foundation as complete.
Elapsed-counter JVM/Swift helper tests and native compilation do not replace
suspended-JS playback acceptance. Qualify the exact candidate in a rebuilt Release
binary, including both foreground and actual background elapsed time, consent
withdrawal/context changes and native transport behavior. Do not carry an earlier
snapshot's build evidence forward to later source changes. The native capability
requires a rebuilt binary, not an OTA update.

## Current Functional Scope

- Existing first-party implementation is factual behavior tracking only.
- No recommendation or ranking algorithm is part of this layer yet.
