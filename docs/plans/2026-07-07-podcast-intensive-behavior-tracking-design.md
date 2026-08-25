# Podcast Intensive Behavior Tracking Design

**Date:** 2026-07-07

> [!NOTE]
> References to Learning Context/events below describe the removed pre-migration implementation. Running V1 follows `docs/plans/2026-08-24-current-activity-context-architecture.md`: Podcast Domain Capabilities and authoritative external facts project into the single Current Activity Context Consumer model. Persistent behavior Analytics in this document remains a separate concern.

## Context

Podcast Intensive Listening already has the core ingredients needed to identify
segments that a learner struggled to understand:

| Layer                 | Existing capability                                                                                                           | Current limitation                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Podcast session v2    | Stores intensive listening sessions, ordered snapshots, playback position, and interaction-active windows.                    | Good for study-time accounting and coarse interaction windows, but not a durable action timeline. |
| Analytics events      | `user_action_events` stores structured user actions with `content_id`, `session_id`, `position_seconds`, and JSON attributes. | Web Intensive Listening does not yet emit normalized playback and keyboard control events.        |
| Learning context      | Web emits recent media lookup, bookmark, and unclear events for AI context.                                                   | Short-lived context only; not the right source of truth for later analysis.                       |
| Mobile unified player | Already emits several intensive player analytics events.                                                                      | Event names are not fully aligned with the proposed inference taxonomy.                           |

The product goal is to capture enough behavior to later infer difficult podcast
time ranges. Examples include a learner pausing, replaying, rewinding, jumping
back by sentence, using keyboard navigation, or looking up words around the same
audio timestamp.

## Goals

1. Persist a durable action timeline for Podcast Intensive Listening.
2. Capture keyboard-driven controls, especially arrow-key and Vim-style sentence
   navigation.
3. Keep the existing Podcast session v2 model as the study-time and progress
   authority.
4. Avoid a new backend table for the first implementation. Use
   `user_action_events`.
5. Make later difficulty inference possible at both timestamp-bucket and
   transcript-segment granularity.

## Non-Goals

- Do not implement the difficulty scoring algorithm in the first tracking pass.
- Do not use learning-context recent events as durable analytics storage.
- Do not record every raw keydown event.
- Do not persist full transcript payloads in analytics attributes.
- Do not change the current keyboard behavior unless explicitly requested.

## Existing Web Shortcut Behavior

The current web Podcast Intensive Listening hotkeys are handled in
`apps/web/src/views/player/usePlayerHotkeys.ts`.

| Input                    | Current behavior                                  | Difficulty signal                                 |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------- |
| `ArrowLeft`              | Seek backward 2 seconds.                          | Strong when repeated or followed by lookup/pause. |
| `ArrowRight`             | Seek forward 2 seconds.                           | Usually weak or skip signal.                      |
| `ArrowUp` / `k`          | Jump to previous transcript sentence.             | Strong, especially repeated.                      |
| `ArrowDown` / `j`        | Jump to next transcript sentence.                 | Medium; may be review navigation or skip.         |
| `Space`                  | Toggle play/pause.                                | Weak alone, stronger with nearby rewind/lookup.   |
| `m`                      | Mark current sentence unclear in Focus Listening. | Very strong.                                      |
| `s`                      | Save current sentence in Focus Listening.         | Medium.                                           |
| `Ctrl+Enter`             | Enter Quick Jump.                                 | Weak until a lookup is committed.                 |
| Quick Jump letters       | Select a highlighted word/phrase target.          | Weak as navigation.                               |
| Quick Jump `Enter` / `K` | Lookup selected target.                           | Strong.                                           |
| Quick Jump `;` / `,`     | Move next/previous target.                        | Weak/medium if repeated.                          |
| `[` / `]` / `\`          | Adjust or reset subtitle offset.                  | Operational; should not imply difficulty.         |

Settings expose `podcastKeymapMode` (`standard` or `vim`), but the current
hotkey implementation accepts both arrow keys and `j`/`k`. Tracking should
record the configured keymap mode without changing behavior in phase 1.

## Event Storage Decision

Use the existing analytics event pipeline:

- Web SDK: `apps/web/src/utils/analyticsTracker.ts`
- API: `POST /api/analytics/events/batch`
- ORM: `app/models/learning/learning_orm.py::UserActionEvent`
- Service: `app/services/learning/user_activity_service.py`

Podcast session v2 remains responsible for:

- session start/end;
- progress snapshots;
- committed study-time deltas;
- active transcript interaction windows.

Analytics events become responsible for:

- durable user action facts;
- keyboard, seek, replay, lookup, pause, and mark evidence;
- future difficulty inference.

## Canonical Event

Emit one normalized event name for inference-friendly actions:

```ts
event_name: "podcast_intensive_control";
event_version: 1;
module: "podcast";
source_type: "podcast";
```

Use `action` to distinguish behavior:

| Action              | Meaning                                           |
| ------------------- | ------------------------------------------------- |
| `pause`             | User paused playback.                             |
| `resume`            | User resumed playback.                            |
| `seek_backward`     | User moved playback earlier by time.              |
| `seek_forward`      | User moved playback later by time.                |
| `sentence_prev`     | User jumped to the previous transcript sentence.  |
| `sentence_next`     | User jumped to the next transcript sentence.      |
| `replay_start`      | User started replaying a segment or unclear mark. |
| `quick_jump_lookup` | User committed a lookup through Quick Jump.       |
| `lookup`            | User committed a normal word/phrase lookup.       |
| `mark_unclear`      | User marked the current sentence as unclear.      |
| `save_sentence`     | User saved or bookmarked the current sentence.    |
| `subtitle_offset`   | User adjusted subtitle offset.                    |

Existing events such as `study_lookup_add`, `study_unclear_mark`, and mobile
`unified_player_*` events can remain during rollout. The normalized event is the
source used by future difficulty inference.

## Required Fields

Every normalized event should include:

```ts
{
  event_name: "podcast_intensive_control",
  event_version: 1,
  module: "podcast",
  action: "...",
  source_type: "podcast",
  content_id: String(episodeId),
  session_id: podcastSessionId ? String(podcastSessionId) : undefined,
  position_seconds: anchorPositionSeconds,
  attributes: {
    input_method: "keyboard" | "pointer" | "touch" | "system",
    key: "ArrowLeft",
    keymap_mode: "standard" | "vim",
    from_position_seconds: 123.4,
    to_position_seconds: 121.4,
    delta_seconds: -2,
    from_segment_index: 12,
    to_segment_index: 11,
    repeat_count: 1,
    term: "example",
    sentence_text: "Truncated sentence text",
    trigger: "hotkey"
  }
}
```

`position_seconds` should be the user's next inspection anchor:

- backward seek: `to_position_seconds`;
- forward seek: `to_position_seconds`;
- previous/next sentence: target segment start time;
- pause/resume: current playback time;
- lookup: active or target segment start time;
- unclear mark: replay window start time or marked-at time, with both stored in
  attributes.

## Attribute Rules

1. Keep attributes under the existing 4 KB limit.
2. Store terms and sentence text only when useful, and truncate text to a small
   bound such as 300 characters.
3. Prefer stable metadata over full text when available:
   `segment_index`, `source_id`, `start_time`, `end_time`.
4. Ignore hotkeys when the event target is editable. The current hotkey hook
   already does this.
5. Do not log raw quick-jump typing for every key. Log committed lookup and
   optionally aggregate target cycling.

## Keyboard Repeat Handling

Holding `ArrowLeft` or `ArrowRight` can generate many repeated keydown events.
The tracking implementation should aggregate repeat bursts:

1. Start a seek burst when an arrow seek is accepted.
2. Continue the burst while direction and source episode remain the same.
3. Flush after 500-800 ms of no matching keydown, or when a different control
   action occurs.
4. Emit one event with:
   - `repeat_count`;
   - `from_position_seconds`;
   - `to_position_seconds`;
   - `total_delta_seconds`;
   - `key`;
   - `input_method: "keyboard"`.

Sentence navigation (`ArrowUp`, `ArrowDown`, `j`, `k`) already ignores repeat
events. Each accepted jump can emit one event.

## Web Implementation Plan

### 1. Add A Tracking Helper

Create a focused helper, for example:

`apps/web/src/views/player/podcastIntensiveBehaviorTracking.ts`

Responsibilities:

- build normalized event payloads;
- truncate text attributes;
- compute action names for seek direction;
- aggregate arrow seek bursts;
- call `trackEvent`.

This keeps `usePlayerHotkeys.ts` and `UnifiedPlayerView.tsx` from collecting
scattered analytics details.

### 2. Expose The Intensive Session ID

`usePodcastSessionLifecycle` currently returns only `markPodcastInteraction`.
Return `podcastSessionId` as well:

```ts
return {
  markPodcastInteraction,
  podcastSessionId,
};
```

The tracking helper should accept missing session IDs, because a learner can
interact before the session has fully started.

### 3. Track Time-Based Keyboard Seeks

In `usePlayerHotkeys.ts`, the current left/right handling computes:

```ts
audioActions.seekTo(Math.max(0, safeCurrentTime + arrowSeekDelta));
```

Add a callback parameter such as `onKeyboardSeek` and pass:

- key;
- from time;
- target time;
- delta seconds;
- repeat flag;
- keymap mode.

The callback can aggregate repeated left/right events before emitting analytics.

### 4. Track Sentence Navigation At The Target Resolver

Track previous/next sentence inside `UnifiedPlayerView.tsx`, not only inside the
hotkey hook, because that function knows the resolved target segment.

For `seekPrevSentence` and `seekNextSentence`, emit:

- `sentence_prev` or `sentence_next`;
- from segment index;
- to segment index;
- from time;
- target start time;
- input method, initially `keyboard`.

If the same functions are later used by pointer controls, pass an
`input_method` argument rather than assuming keyboard.

### 5. Track Pause And Resume

The `Space` hotkey should emit `pause` or `resume` only after the action is
accepted. The existing audio state may lag behind the DOM audio event, so either:

- derive intent from current `audioState.isPlaying`; or
- emit from audio play/pause state changes and include
  `input_method: "keyboard"` when the cause was the Space key.

Phase 1 can use the hotkey intent, because this is behavior evidence rather
than a playback authority.

### 6. Track Quick Jump Lookup

`useQuickJump.ts` runs committed lookup through `runQuickJumpLookup`. Add an
optional callback for committed quick-jump lookup with:

- selected target label;
- term;
- sentence;
- target segment if available;
- current active segment index;
- whether the target is a collocation.

Emit `quick_jump_lookup`.

Do not persist every typed quick-jump letter.

### 7. Align Existing Lookup And Unclear Events

`useStudyBasket.ts` already emits:

- `study_lookup_add`;
- `study_unclear_mark`;
- `study_bookmark_toggle`.

Keep these for compatibility, but also emit the normalized
`podcast_intensive_control` event for:

- `lookup`;
- `mark_unclear`;
- `save_sentence`.

Add `position_seconds` to the existing events where it is missing, if doing so
does not affect tests.

## Mobile Plan

Mobile Intensive Listening does not have desktop keyboard shortcuts, but it
should eventually use the same normalized event family for touch controls.

Existing mobile events include:

- `unified_player_mark_unclear`;
- `unified_player_replay_start`;
- `unified_player_replay_unclear`;
- `unified_player_bookmark_toggle`;
- `unified_player_basket_add`.

Phase 2 should add normalized `podcast_intensive_control` events alongside
these mobile events, using `source: "mobile"` and `input_method: "touch"`.

## Difficulty Inference Model

The first tracking implementation should only persist facts. A later inference
job or API can score evidence windows.

### Windowing

Use transcript segments when available:

- join events to the segment whose `[startTime, endTime]` contains
  `position_seconds`;
- for events near a boundary, allow a tolerance such as 1 second.

Fallback when transcript segments are unavailable:

- bucket by 10-second windows;
- merge adjacent windows when evidence is dense.

### Initial Scoring Heuristic

| Evidence                                               |           Suggested score |
| ------------------------------------------------------ | ------------------------: |
| `mark_unclear`                                         |                        10 |
| `replay_start`                                         |                         6 |
| `quick_jump_lookup`                                    |                         5 |
| `lookup`                                               |                         4 |
| `sentence_prev`                                        |                         4 |
| `seek_backward`                                        | 3, capped by repeat count |
| `pause` followed by rewind or lookup within 10 seconds |                        +2 |
| `sentence_next`                                        |                         1 |
| `seek_forward`                                         | 0 or negative skip signal |
| `subtitle_offset`                                      |                         0 |

The scoring output should preserve evidence counts, not just a final score:

```ts
{
  content_id: "123",
  start_time: 118.2,
  end_time: 126.4,
  score: 17,
  evidence: {
    lookup_count: 2,
    rewind_count: 3,
    unclear_mark_count: 1,
    replay_count: 1
  }
}
```

## Query Strategy

The first analysis path can query existing analytics events:

```http
GET /api/analytics/events?module=podcast&event_name=podcast_intensive_control
```

The service currently supports filtering by module, event name, and time range.
If product features need episode-specific analysis at scale, add a dedicated
backend query later that filters by `content_id` and returns pre-grouped
difficulty windows.

## Protocol-First Verification Boundary

Use a divide-and-conquer verification strategy. The frontend and backend should
be tested independently against the event protocol before running any heavier
runtime test.

The protocol boundary is the normalized analytics event:

```ts
{
  event_name: "podcast_intensive_control",
  event_version: 1,
  module: "podcast",
  action: "seek_backward" | "sentence_prev" | "...",
  source_type: "podcast",
  content_id: string,
  session_id?: string,
  position_seconds: number,
  attributes: Record<string, unknown>
}
```

### Frontend Producer Contract

Frontend tests should prove that user behavior is observed and converted into
protocol-compliant requests. They should not require a real backend.

Required proof:

- keyboard and UI actions are listened to at the right surface;
- ignored contexts, such as editable inputs, do not emit events;
- each accepted action maps to the expected `action`;
- payloads include `content_id`, `position_seconds`, and relevant attributes;
- analytics flush sends a request to `/api/analytics/events/batch`;
- repeated seek keydowns are aggregated before sending when applicable.

The frontend verification backend should be a strict mock server or route mock
that records request bodies and fails unexpected API calls.

### Backend Consumer Contract

Backend tests should prove that protocol-compliant requests are accepted,
persisted, queried, and later aggregated correctly. They should not require the
real frontend or Electron.

Required proof:

- `POST /api/analytics/events/batch` accepts valid
  `podcast_intensive_control` events;
- invalid payloads are rejected or safely ignored according to existing
  analytics rules;
- stored rows preserve `event_name`, `action`, `content_id`, `session_id`,
  `position_seconds`, and attributes;
- query/readback returns the same inference-critical fields;
- synthetic event sequences produce expected difficulty-window candidates once
  the aggregation service exists.

### Runtime Integration Contract

Runtime tests should stay thin. Their purpose is not to re-prove every frontend
and backend rule, but to prove that the same protocol path works in the target
runtime.

For browser Playwright:

- run the full golden interaction script against mocked APIs;
- assert captured analytics requests match the protocol.

For Electron Desktop:

- launch the real Electron main process with Playwright `_electron`;
- point `LUMORALINGO_DESKTOP_WEB_URL` at a controlled fixture or dev server;
- use a strict mock API server for analytics and minimal player APIs;
- perform a small subset of the golden script, such as `ArrowLeft`,
  `ArrowUp`, `Space`, and `m`;
- assert the mock API server received protocol-compliant analytics events.

This keeps Electron coverage focused on Desktop-specific runtime risk:

- the renderer runs under Electron;
- local storage/token/backend-origin behavior still lets analytics flush;
- preload/runtime shell does not block the web app path;
- keyboard events are delivered correctly in the Electron window.

## Self-Verification And Feedback Loop

The tracking design needs a closed loop that proves more than "the code calls
`trackEvent`." The implementation should verify the full path:

```text
user control -> normalized event -> analytics queue -> backend ingest
-> query/readback -> difficulty-window candidate -> human/debug inspection
```

### Verification Levels

| Level                   | What it proves                                                                                               | Suggested location                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Pure unit tests         | Event builders, text truncation, seek-direction classification, and burst aggregation are deterministic.     | `apps/web/src/views/player/*.test.ts`                                   |
| Hook/component tests    | Hotkeys invoke the right tracking callbacks and ignore editable targets.                                     | `usePlayerHotkeys.test.ts` plus focused player tests                    |
| Web route behavior test | A synthetic Podcast Intensive page interaction produces the expected analytics batch payloads.               | `apps/web/e2e/learning-context.spec.ts` or a new podcast-intensive spec |
| Backend ingestion test  | `podcast_intensive_control` survives validation and stores `position_seconds`, `session_id`, and attributes. | `tests/test_analytics_router_unit.py` or a new analytics service test   |
| Readback test           | Stored events can be queried by module/event name/time range and still contain inference fields.             | Backend analytics query test                                            |
| Aggregation test        | A fixed event sequence becomes the expected difficulty-window candidates.                                    | Future difficulty-window service tests                                  |

### Golden Interaction Script

Use a deterministic synthetic podcast transcript in tests. The script should
exercise the minimum behavior needed to prove the signal chain:

1. Load `/player/podcast/{episodeId}` with three transcript segments:
   - segment 0: `0.0-4.0`;
   - segment 1: `4.0-9.0`;
   - segment 2: `9.0-14.0`.
2. Start playback or mock the audio state at `6.0`.
3. Press `ArrowLeft` twice.
4. Press `ArrowUp` or `k`.
5. Press `Space` to pause.
6. Use Quick Jump and commit one lookup.
7. Press `m` to mark unclear.
8. Flush analytics.
9. Assert the captured batch contains normalized events for:
   - `seek_backward`;
   - `sentence_prev`;
   - `pause`;
   - `quick_jump_lookup`;
   - `mark_unclear`.

The expected payloads should assert the semantic fields, not brittle incidental
details. Required assertions:

- `event_name === "podcast_intensive_control"`;
- `module === "podcast"`;
- `source_type === "podcast"`;
- `content_id` is the episode id;
- `position_seconds` is finite and near the expected target;
- `attributes.input_method === "keyboard"`;
- `attributes.from_position_seconds` and `attributes.to_position_seconds`
  exist for seek/jump actions;
- `attributes.key` is present for keyboard-originated actions.

### Local Manual Smoke Loop

After automated tests pass, the implementer should be able to verify the loop
manually without production data:

1. Run the web app against a local or mocked backend.
2. Open a podcast episode with completed transcript in Intensive Listening.
3. Open the analytics debug page.
4. Perform a short scripted interaction:
   - rewind;
   - previous sentence;
   - pause;
   - lookup;
   - mark unclear.
5. Confirm the analytics debug queue shows normalized events.
6. Force a flush.
7. Query `/api/analytics/events?module=podcast&event_name=podcast_intensive_control`.
8. Confirm the latest rows preserve `content_id`, `session_id`,
   `position_seconds`, and attributes.

This manual smoke loop is intentionally short. It verifies the feedback path
from user action to durable backend fact before any inference feature exists.

### Synthetic Difficulty Feedback

To close the loop for future product behavior, add a fixture-driven aggregation
test before exposing difficulty windows in the UI:

```ts
[
  { action: "seek_backward", position_seconds: 118, repeat_count: 3 },
  { action: "pause", position_seconds: 119 },
  { action: "lookup", position_seconds: 121, term: "inflation" },
  { action: "mark_unclear", position_seconds: 120 },
];
```

Expected output:

```ts
{
  start_time: 118,
  end_time: 126,
  score: 19,
  evidence: {
    rewind_count: 3,
    pause_count: 1,
    lookup_count: 1,
    unclear_mark_count: 1
  }
}
```

The exact score can change as the heuristic evolves, but the fixture should
prove that clustered evidence becomes one candidate window and isolated weak
signals do not immediately become high-confidence difficulty marks.

### Feedback Metrics

Once the feature is in use, monitor a small set of health metrics:

- event ingest acceptance rate;
- rejected analytics events by validation reason;
- average normalized events per intensive session;
- sessions with playback snapshots but zero behavior events;
- sessions with behavior events but missing `session_id`;
- top actions by count;
- percentage of difficulty candidates with multiple evidence types.

These metrics are not user-facing recommendations. They are implementation
health checks that show whether the tracking loop is producing usable data.

## Privacy And Data Volume

> Historical note: the original proposal to persist truncated `sentence_text` and committed lookup `term` has been superseded. Running Analytics is content-free at the persistence boundary.

- Do not record events from editable inputs.
- Do not record every raw quick-jump letter.
- Aggregate repeated arrow seeks.
- Do not persist full terms, words, sentences, questions, answers, prompts, transcripts, or provider/backend error text.
- Keep event attributes compact and structured around identifiers, counters, timing, enums, and controlled error codes.
- Do not use these events for study-time totals; Podcast session v2 remains the
  authority for that.

## Verification Plan

1. Unit-test normalized event payload builders.
2. Unit-test arrow seek burst aggregation.
3. Extend `usePlayerHotkeys` tests for accepted keyboard actions and ignored
   editable targets.
4. Add route-level web behavior coverage for the golden interaction script.
5. Add backend ingestion/readback tests for `podcast_intensive_control`.
6. Use the analytics debug page to manually verify queued and flushed events.
7. Before shipping difficulty-window UI, add fixture-driven aggregation tests.

## Rollout Phases

### Phase 1: Web Intensive Listening

- Add normalized tracking helper.
- Expose `podcastSessionId` from `usePodcastSessionLifecycle`.
- Track keyboard seek, sentence navigation, Space pause/resume, Quick Jump
  lookup, lookup, unclear mark, and saved sentence.
- Historical rollout constraint: keep the then-current Analytics and Learning Context events stable until the clean-cut migration. That migration has since landed; the old events were removed rather than extended or retained for compatibility.

### Phase 2: Mobile Normalization

- Add the same normalized event family to mobile intensive controls.
- Keep existing `unified_player_*` events until downstream consumers switch.

### Phase 3: Difficulty Windows

- Build a query/service that groups normalized events by transcript segment or
  timestamp bucket.
- Return evidence windows for review queue generation, weak-point analysis, or
  adaptive replay.

## Open Questions

1. Should `podcastKeymapMode` become strict, or should phase 1 only record the
   configured mode while preserving current permissive behavior?
2. Should sentence text be stored in analytics, or should analytics store only
   `segment_index` and `source_id`?
3. Should desktop local-only mode send these analytics events when authenticated
   against a backend, or keep them local-only?
4. What retention policy should apply to high-volume control events?
