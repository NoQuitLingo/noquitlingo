# LearningContext Runtime Layer & Automation Verification Plan

> [!IMPORTANT]
> **Status: Superseded historical design; its runtime has been removed.** The clean-cut Current Activity Context V1 in `docs/plans/2026-08-24-current-activity-context-architecture.md` is now implemented. Paths, commands, Event/Signal contracts, probes, and verification steps below describe the pre-migration baseline only; they must not be treated as current APIs or restored as compatibility paths.

> Version: v1.0
> Date: 2026-06-28
> Scope: LumoraLingo Web Phase 1 + Mobile-ready shared core
> Purpose: Engineering reference for implementation, review, PR scoping, testing, and acceptance
> Related prior input: `2026-06-28-context-plan.md`

---

## 1. Background & Goals

LumoraLingo's next phase is to build a **Context-First Runtime Learning Context Layer**. The goal is not to immediately implement an AI assistant, but to first establish a stable, reusable, and verifiable runtime context layer so that any future AI feature can synchronously read "what the learner is doing right now".

Typical target scenarios:

- User on Dashboard: AI knows the current view, active collection/source, continue items, visible source previews.
- User in Reading: AI knows the article identity, visible sentence window, currently clicked word/phrase, its sentence, recent lookups.
- User in Podcast Intensive Listening / Audiobook Player: AI knows the current content, active transcript segment, surrounding caption window, playback state, selected lookup, unclear mark, bookmark, study basket.
- User in normal Podcast global playback: AI knows the persistent player state, live caption partial/recent text.
- Future expansion to PDF, comic/OCR, voice practice, scenario roleplay, review, mobile-native reading, etc., without each AI feature reinventing its own context collector.

This plan builds on the original Runtime Context Layer design, adding more concrete implementation decisions, automated verification system, test-only probe, contract validators, E2E smoke test matrix, and CI layering strategy.

---

## 2. One-Sentence Summary

Build a lightweight, in-memory, non-blocking `LearningContext` external store in `@lumoralingo/shared`. Each Web/Mobile business page registers a bounded surface via adapter/builder; AI features call `serializeLearningContextForAI()` on demand to generate a prompt-safe payload; automated tests read real-page snapshots and AI payloads through a test-only probe, verifying that context is accessible, correct, bounded, and free of sensitive/excess fields.

---

## 3. Core Principles

### 3.1 Context Is an Observer, Not the Source of Truth

`LearningContext` only summarizes the state that the current page/player already owns. It does not own business state and does not replace existing flows for lookup, progress, bookmark, review, analytics, etc.

### 3.2 Context Must Be Best-Effort, Bounded, and JSON-Safe

Every surface must use a bounded window, not a full content copy:

- No full article.
- No full transcript.
- No raw OCR dump.
- No raw HTML.
- No image/base64/binary.
- No auth token, cookie, authorization header, or account secret.

### 3.3 Context Collection Must Not Block the Main Learning Flow

Context write failures, listener errors, or serializer failures must never affect:

- route navigation.
- article loading / scrolling.
- word/phrase lookup.
- dictionary logging.
- audio playback.
- subtitle highlighting.
- live caption display.
- bookmark / unclear mark.
- progress saving.
- review flows.

### 3.4 Snapshot Is the Fact Window; AI Payload Is a Derivative

**It is not recommended to put `aiPayload` into the live `LearningContextSnapshot`.**

Recommended approach:

```ts
const snapshot = getLearningContextSnapshot();
const aiPayload = serializeLearningContextForAI(snapshot);
```

Rationale:

- Avoids serialization on every context update.
- Prevents stale derived data inside the snapshot.
- Prevents future AI payloads from being misinterpreted as fact sources by other features.
- The serializer can use different budget strategies per AI feature.

### 3.5 Automated Verification Is Part of the Contract

The context layer must not be accepted by "manually opening DevTools to check for data". Testing must prove:

1. The correct surface is available after page load.
2. Context updates after user interaction.
3. The AI serializer produces a bounded payload.
4. Snapshots/payloads contain no forbidden fields.
5. High-frequency updates do not spam listeners or slow down the page.
6. Production bundles do not expose the test probe.

---

## 4. In Scope & Out of Scope

### 4.1 Phase 1 In Scope

Shared core:

- `LearningContext` types.
- external store.
- event API.
- React hook.
- serializer.
- limits/redaction helpers.
- test-only probe.
- contract validators.

Web adapters:

- route bridge.
- `/nav` dashboard surface.
- Reading surface + lookup event.
- Unified Podcast/Audiobook media surface + lookup/unclear/bookmark events.
- Global persistent podcast playback surface.

Automated verification:

- shared core unit tests.
- adapter builder unit tests.
- React component integration tests.
- Playwright E2E context smoke tests.
- production no-probe test.
- CI commands and acceptance gates.

Mobile:

- shared core is mobile-ready from day one.
- Phase 1 does not require full mobile adapter coverage.
- Subsequent: mobile route, global media, native reading.

### 4.2 Phase 1 Out of Scope

- No AI assistant implementation.
- No new backend API.
- No new database tables.
- No Alembic migration.
- No changes to OpenAPI generated client.
- No changes to existing lookup/progress/bookmark/review/analytics behavior.
- No snapshot upload to backend.
- No durable analytics.
- No treating context as the source of truth for learning state.

---

## 5. Recommended File Structure

### 5.1 Shared Package

```text
packages/shared/src/learningContext/
  types.ts
  limits.ts
  sanitize.ts
  store.ts
  serialize.ts
  react.ts
  testProbe.ts
  index.ts
  __tests__/
    store.test.ts
    serialize.test.ts
    react.test.ts
    contracts.test.ts
    sanitize.test.ts
```

### 5.2 Web Package

```text
apps/web/src/learningContext/
  buildRouteLearningContextSurface.ts
  buildNavLearningContextSurface.ts
  buildReadingLearningContextSurface.ts
  buildMediaLearningContextSurface.ts
  buildGlobalMediaLearningContextSurface.ts
  throttleLearningContextUpdate.ts
  __tests__/
    buildRouteLearningContextSurface.test.ts
    buildNavLearningContextSurface.test.ts
    buildReadingLearningContextSurface.test.ts
    buildMediaLearningContextSurface.test.ts
    buildGlobalMediaLearningContextSurface.test.ts
    highFrequencyLearningContext.test.ts
```

### 5.3 Web Compatibility Layer

```text
apps/web/src/utils/learningContext.ts
```

This file preserves backward compatibility:

```ts
export {
  emitLearningContextEvent,
  getCurrentLearningContext,
  subscribeLearningContextEvents,
  mapLearningContextToText,
} from "./compat-or-shared-adapter";
```

### 5.4 Web Test Helpers

```text
apps/web/src/test/
  installLearningContextProbe.ts
  learningContextContracts.ts
  fixtures/
    dashboard.fixture.ts
    article.fixture.ts
    transcript.fixture.ts
    podcast.fixture.ts
```

### 5.5 E2E

```text
apps/web/e2e/
  learning-context.spec.ts
```

---

## 6. Data Contract

### 6.1 Snapshot

```ts
export interface LearningContextSnapshot {
  version: 1;
  updatedAt: string;
  route?: LearningContextRoute;
  activeSurface?: LearningContextSurface;
  surfaces: LearningContextSurface[];
  recentEvents: LearningContextEvent[];
}
```

Notes:

- `version` is the snapshot schema version.
- `updatedAt` is the time of the merged snapshot.
- `route` is a specially elevated field from the route source.
- `activeSurface` is the most important primary surface.
- `surfaces` includes all registered surfaces, including background/companion surfaces.
- `recentEvents` holds up to 30 in-memory semantic events.
- `aiPayload` is not included in the snapshot.

### 6.2 Registered Source

```ts
export interface RegisteredLearningContextSource {
  ownerId: string;
  surface: LearningContextSurface;
  role: LearningContextRole;
  attention: LearningContextAttention;
  signature?: string;
  updatedAt: string;
}

export type LearningContextRole = "primary" | "companion" | "ambient";

export type LearningContextAttention =
  | "focused"
  | "visible"
  | "background"
  | "stale";
```

Recommendations:

- `role` expresses the source's role in the current UX.
- `attention` expresses whether the source is currently focused by the user.
- `priority` remains on the surface, but active surface selection depends on more than just priority/timestamp.

### 6.3 Surface

```ts
export interface LearningContextSurface {
  id: string;
  platform: LearningContextPlatform;
  kind: LearningContextSurfaceKind;
  title?: string;
  priority: number;
  updatedAt: string;
  resource?: LearningContextResourceRef;
  focus?: LearningContextFocus;
  metadata?: Record<string, unknown>;
}

export type LearningContextPlatform = "web" | "mobile" | "desktop";

export type LearningContextSurfaceKind =
  | "route"
  | "nav"
  | "reading"
  | "media"
  | "global_media"
  | "sentence_study"
  | "pdf"
  | "comic"
  | "voice"
  | "review"
  | "scenario"
  | string;
```

### 6.4 Resource Ref

```ts
export interface LearningContextResourceRef {
  type:
    | "article"
    | "source"
    | "collection"
    | "podcast_episode"
    | "audiobook_chapter"
    | "pdf"
    | "comic"
    | "review_set"
    | string;
  id?: string;
  title?: string;
  sourceId?: string;
  sourceTitle?: string;
  collectionId?: string;
  collectionTitle?: string;
  url?: string;
}
```

Rules:

- Prefer stable id + short title.
- Do not include the full object.
- Do not include the raw API response.

### 6.5 Focus Discriminated Union

Use a typed union instead of stuffing all fields into `metadata`.

```ts
export type LearningContextFocus =
  | RouteLearningContextFocus
  | NavLearningContextFocus
  | ReadingLearningContextFocus
  | MediaLearningContextFocus
  | GlobalMediaLearningContextFocus
  | GenericLearningContextFocus;
```

#### Route Focus

```ts
export interface RouteLearningContextFocus {
  type: "route";
  pathname: string;
  search?: Record<string, string>;
  routeKind?: string;
  routeName?: string;
}
```

#### Nav Focus

```ts
export interface NavLearningContextFocus {
  type: "nav";
  view: "home" | "collection" | "source" | "search" | string;
  activeCollection?: {
    id: string;
    title?: string;
  };
  activeSource?: {
    id: string;
    title?: string;
    type?: string;
  };
  collectionCounts?: {
    total?: number;
    active?: number;
    completed?: number;
    inProgress?: number;
  };
  continueItems: ContinueItemContext[];
  sourcePreviews: SourcePreviewContext[];
  loading?: boolean;
  error?: string;
}

export interface ContinueItemContext {
  id: string;
  title?: string;
  resourceType?: string;
  progress?: number;
  lastPositionLabel?: string;
}

export interface SourcePreviewContext {
  id: string;
  title?: string;
  type?: string;
  shortDescription?: string;
  itemCount?: number;
  progressLabel?: string;
}
```

Bounds:

- `continueItems <= 5`
- `sourcePreviews <= 8`

Forbidden:

- cover blob.
- large source summary.
- raw API response.

#### Reading Focus

```ts
export interface ReadingLearningContextFocus {
  type: "reading";
  mode?: "article" | "source" | "review" | string;
  sentenceCount?: number;
  visibleRange?: {
    start: number;
    end: number;
  };
  sentences: SentenceSnippetContext[];
  selectedLookup?: LookupSelectionContext;
  currentSentence?: SentenceSnippetContext;
  recentLookups?: LookupSelectionContext[];
}

export interface SentenceSnippetContext {
  index: number;
  text: string;
  startOffset?: number;
  endOffset?: number;
}

export interface LookupSelectionContext {
  term: string;
  keyWord?: string;
  sentenceIndex?: number;
  sentenceText?: string;
  sourceId?: string;
  createdAt?: string;
}
```

Bounds:

- `sentences <= 10`
- Individual text field <= 600 chars

Forbidden:

- `full_text`
- full article content
- raw dictionary HTML

#### Media Focus

```ts
export interface MediaLearningContextFocus {
  type: "media";
  sourceType?: "podcast" | "audiobook" | "video" | string;
  playback: PlaybackContext;
  activeSegment?: TranscriptSegmentSnippetContext;
  surroundingSegments: TranscriptSegmentSnippetContext[];
  transcriptVisibleRange?: {
    start: number;
    end: number;
  };
  subtitleOffsetMs?: number;
  intensiveListening?: {
    enabled?: boolean;
    focusedSegmentIndex?: number;
    loopMode?: boolean;
  };
  selectedLookup?: LookupSelectionContext;
  studyBasket?: {
    count: number;
    recentItems: StudyBasketItemContext[];
  };
}

export interface PlaybackContext {
  isPlaying: boolean;
  positionSec?: number;
  durationSec?: number;
  playbackRate?: number;
}

export interface TranscriptSegmentSnippetContext {
  index: number;
  startSec?: number;
  endSec?: number;
  text: string;
}

export interface StudyBasketItemContext {
  id: string;
  term?: string;
  sentenceIndex?: number;
  createdAt?: string;
}
```

Bounds:

- `surroundingSegments <= 7`
- Recommend 3 segments before and 3 after the active segment.
- Individual text field <= 600 chars.

Forbidden:

- full transcript.
- raw caption stream.

#### Global Media Focus

```ts
export interface GlobalMediaLearningContextFocus {
  type: "global_media";
  playback: PlaybackContext;
  currentEpisode?: {
    id: string;
    title?: string;
    feedTitle?: string;
  };
  liveCaption?: {
    partialText?: string;
    recentText?: string[];
  };
}
```

Rules:

- Global media is companion/background; it does not claim active surface by default.
- Keep as companion while playing.
- When paused for a long time with no changes, mark as stale or down-weight/omit in the serializer.

#### Generic Focus

```ts
export interface GenericLearningContextFocus {
  type: string;
  data?: Record<string, unknown>;
}
```

For future surface initial integration; upgrade to typed focus once stable.

### 6.6 Event

```ts
export interface LearningContextEvent {
  id: string;
  type: LearningContextEventType;
  createdAt: string;
  surfaceId?: string;
  ownerId?: string;
  resource?: LearningContextResourceRef;
  payload?: Record<string, unknown>;
}

export type LearningContextEventType =
  | "reading.lookup.v1"
  | "media.lookup.v1"
  | "media.unclear_mark.v1"
  | "media.bookmark_sentence.v1"
  | string;
```

Event rules:

- Events are in-memory recent semantic actions.
- Not durable analytics.
- Do not replace existing lookup/logging/bookmark/progress behavior.
- Maximum 30 entries retained.
- Use versioned event names; add `.v2` for future schema changes.

---

## 7. Store Design

### 7.1 Recommended Implementation

Use a hand-written external store with React `useSyncExternalStore`.

Not recommended:

- Do not use React Context as the main store, to avoid provider value churn from high-frequency playback/caption updates.
- Do not use React Query, since this is not server state.
- Do not add Redux/RxJS.
- Zustand vanilla could be an alternative for future selector/equality support, but v1 should not introduce that complexity.

### 7.2 Store Internal State

```ts
interface LearningContextStoreState {
  sources: Map<string, RegisteredLearningContextSource>;
  recentEvents: LearningContextEvent[];
  cachedSnapshot: LearningContextSnapshot;
  revision: number;
  listeners: Set<() => void>;
}
```

### 7.3 Public API

```ts
export function upsertLearningContextSource(
  ownerId: string,
  input:
    | LearningContextSurface
    | {
        surface: LearningContextSurface;
        role?: LearningContextRole;
        attention?: LearningContextAttention;
        signature?: string;
      },
): void;

export function removeLearningContextSource(ownerId: string): void;

export function getLearningContextSnapshot(): LearningContextSnapshot;

export function subscribeLearningContext(listener: () => void): () => void;

export function emitLearningContextEvent(
  event: Omit<LearningContextEvent, "id" | "createdAt"> & {
    id?: string;
    createdAt?: string;
  },
): void;

export function clearLearningContextForTest(): void;
```

Simplified call:

```ts
upsertLearningContextSource("web:reading-mode", surface);
```

Full call:

```ts
upsertLearningContextSource("web:reading-mode", {
  surface,
  role: "primary",
  attention: "focused",
  signature,
});
```

### 7.4 `getSnapshot` Caching Requirement

`getLearningContextSnapshot()` must return a cached immutable snapshot.

When the store has no meaningful change:

```ts
getLearningContextSnapshot() === previousSnapshot;
```

Rationale:

- `useSyncExternalStore` relies on snapshot identity to determine whether a re-render is needed.
- Creating a new object on every call would cause unnecessary re-renders.

### 7.5 Signature-Based Deduplication

Each high-frequency source should provide a `signature`. If the signature for the same `ownerId` has not changed, skip snapshot rebuild and listener notification.

Recommended signatures:

```ts
// reading
`${articleId}:${visibleStart}:${visibleEnd}:${selectedTerm ?? ""}`
// media
`${contentId}:${activeSegmentIndex}:${Math.floor(positionSec)}:${isPlaying}:${selectedTerm ?? ""}`
// global_media
`${episodeId}:${Math.floor(positionSec)}:${isPlaying}:${captionRevision}`
// nav
`${view}:${activeCollectionId}:${activeSourceId}:${continueItemsSignature}:${sourcePreviewsSignature}`;
```

### 7.6 Listener Isolation

A single listener error must not affect other listeners.

```ts
for (const listener of listeners) {
  try {
    listener();
  } catch (error) {
    if (__DEV__) {
      console.warn("[LearningContext] listener failed", error);
    }
  }
}
```

### 7.7 Remove Idempotency

```ts
removeLearningContextSource("web:reading-mode");
removeLearningContextSource("web:reading-mode");
```

The second call must not throw and must not trigger an unnecessary notify.

### 7.8 StrictMode Support

React StrictMode may cause mount/cleanup/mount behavior in effects. The store must guarantee:

- Stable `ownerId` overwrites registration without duplicate accumulation.
- Idempotent cleanup.
- Double mount does not leave orphan sources.

---

## 8. Active Surface Selection Algorithm

### 8.1 Not Recommended: Priority + Timestamp Only

Simple sorting has problems:

- User in Reading, but the background Podcast is still playing; the global player's high-frequency updates may steal active.
- Dashboard route update may overwrite the truly focused media/reading surface.
- Mobile screen mounted but unfocused may be misidentified if relying solely on updatedAt.

### 8.2 Recommended Algorithm

```ts
function selectActiveSurface(sources: RegisteredLearningContextSource[]) {
  const surfaces = sources
    .filter((source) => source.surface.kind !== "route")
    .filter((source) => source.attention !== "stale");

  return (
    findBest(surfaces, { role: "primary", attention: "focused" }) ??
    findBest(surfaces, { role: "primary", attention: "visible" }) ??
    findRecentPrimaryWithInteraction(surfaces) ??
    findDedicatedMediaIfCurrentRouteIsMedia(surfaces) ??
    findBest(surfaces, { kind: "nav" }) ??
    undefined
  );
}
```

Tie-breaker:

1. Higher priority.
2. Newer `updatedAt`.
3. Deterministic `ownerId`.

### 8.3 Default Role / Attention

```ts
const DEFAULT_ROLE_BY_KIND = {
  route: "ambient",
  nav: "primary",
  reading: "primary",
  media: "primary",
  global_media: "companion",
};

const DEFAULT_ATTENTION_BY_KIND = {
  route: "visible",
  nav: "visible",
  reading: "focused",
  media: "focused",
  global_media: "background",
};
```

### 8.4 Global Media Rules

```ts
if (globalMedia.isPlaying) {
  include as companion surface
} else if (pausedForTooLong) {
  mark as stale or omit during AI serialization
} else {
  include as low-priority background surface
}
```

The AI serializer may include playing global media as a `companion`, but should not make it the default `active` surface.

---

## 9. Limits & Data Hygiene

### 9.1 Fixed Limits

```ts
export const DEFAULT_LEARNING_CONTEXT_LIMITS = {
  recentEvents: 30,
  dashboardContinueItems: 5,
  dashboardSourcePreviews: 8,
  readingSentences: 10,
  mediaSegments: 7,
  textFieldChars: 600,
  aiPayloadTextChars: 4000,
} as const;
```

These limits are part of the API contract, not just performance optimizations.

### 9.2 AI Payload Budget

```ts
export const DEFAULT_AI_PAYLOAD_BUDGET = {
  totalTextChars: 4000,
  activeSurfaceChars: 2200,
  companionSurfaceChars: 800,
  routeAndNavChars: 500,
  recentEventsChars: 500,
} as const;
```

### 9.3 Forbidden Fields

No snapshot/payload should contain:

```text
authorization
auth
access_token
refresh_token
token
cookie
password
secret
full_text
fullText
full_transcript
fullTranscript
rawHtml
raw_html
rawApiResponse
base64
binary
blob
imageData
ocrRaw
```

### 9.4 Redaction Helper

```ts
const UNSAFE_KEY_PATTERN =
  /authorization|access[_-]?token|refresh[_-]?token|token|cookie|password|secret|raw[_-]?html|raw[_-]?api|full[_-]?text|full[_-]?transcript|base64|binary|blob|image[_-]?data|ocr[_-]?raw/i;

export function sanitizeLearningContextValue(value: unknown): unknown {
  // Rules:
  // 1. Strip undefined/function/symbol.
  // 2. Replace unsafe keys with '[redacted]'.
  // 3. Truncate strings.
  // 4. Bound arrays by schema-specific limit.
  // 5. Avoid circular references.
  // 6. Return JSON-safe object only.
}
```

The adapter layer should avoid passing dangerous fields; the serializer/sanitizer is the last line of defense.

---

## 10. AI Serialization

### 10.1 API

```ts
export function serializeLearningContextForAI(
  snapshot: LearningContextSnapshot,
  limits: Partial<LearningContextLimits> = {},
): LearningContextAIPayload;
```

### 10.2 Payload Structure

```ts
export interface LearningContextAIPayload {
  version: 1;
  generatedAt: string;
  route?: LearningContextRoute;
  active?: SerializedSurfaceForAI;
  companions: SerializedSurfaceForAI[];
  recentEvents: SerializedLearningContextEventForAI[];
}
```

Example:

```json
{
  "version": 1,
  "generatedAt": "2026-06-28T12:00:00.000Z",
  "route": {
    "pathname": "/reading/articles/article-1",
    "routeKind": "reading"
  },
  "active": {
    "kind": "reading",
    "title": "Article title",
    "resource": {
      "type": "article",
      "id": "article-1",
      "title": "Article title"
    },
    "focus": {
      "type": "reading",
      "visibleRange": { "start": 12, "end": 18 },
      "selectedLookup": {
        "term": "stumbled",
        "sentenceIndex": 14
      },
      "sentences": [{ "index": 14, "text": "..." }]
    }
  },
  "companions": [],
  "recentEvents": [
    {
      "type": "reading.lookup.v1",
      "payload": {
        "term": "stumbled",
        "sentenceIndex": 14
      }
    }
  ]
}
```

### 10.3 Serializer Rules

- Prioritize `activeSurface`.
- Include `global_media` as a companion only when playing or recently active.
- Keep route/nav as short context.
- Recent events should prioritize events related to the active resource/surface, then fill in reverse chronological order.
- Re-apply text/array bounds.
- Re-apply redaction.
- Remove `undefined`, function, symbol, non-serializable values.
- Guarantee `JSON.stringify(payload)` does not throw.

---

## 11. Adapter Pattern

### 11.1 Builder Principles

Each feature provides a pure function builder:

```ts
const surface = buildReadingLearningContextSurface({
  article,
  visibleRange,
  selectedLookup,
  recentLookups,
});
```

Builder rules:

- Input only accepts state that the current feature already owns.
- No fetching.
- No DOM reads.
- No localStorage/sessionStorage access.
- No re-parsing.
- No business exceptions thrown.
- Output is a bounded JSON-safe object.
- Output does not retain references to large original objects.

### 11.2 Component Registration Principles

```ts
const surface = useMemo(
  () => buildReadingLearningContextSurface(input),
  [
    /* meaningful deps */
  ],
);

useLearningContextSource("web:reading-mode", {
  surface,
  role: "primary",
  attention: isFocused ? "focused" : "background",
  signature,
});
```

Rules:

- Do not write to the store directly in render.
- Register/clean up in effects.
- High-frequency sources must be throttled/deduplicated.
- Remove on unmount.
- On mobile screen blur, remove or downgrade priority.

---

## 12. Web Adapter Detailed Plan

### 12.1 Route Bridge

Owner id:

```text
web:route
```

Location:

- Inside `BrowserRouter`.
- Uses React Router route/location state.

Surface:

```ts
{
  id: 'web:route',
  platform: 'web',
  kind: 'route',
  priority: 0,
  updatedAt,
  focus: {
    type: 'route',
    pathname,
    search,
    routeKind,
    routeName,
  },
}
```

Forbidden:

- auth token.
- sensitive query params.

### 12.2 Dashboard `/nav`

Owner id:

```text
web:nav-dashboard
```

Input:

- current dashboard view.
- active collection/source.
- collection counts.
- loaded continue items.
- visible source previews.
- loading/error state.

Surface:

```ts
{
  id: 'web:nav-dashboard',
  platform: 'web',
  kind: 'nav',
  title: 'Home',
  priority: 20,
  resource: activeCollectionOrSourceRef,
  focus: {
    type: 'nav',
    view,
    activeCollection,
    activeSource,
    collectionCounts,
    continueItems: continueItems.slice(0, 5),
    sourcePreviews: sourcePreviews.slice(0, 8),
    loading,
    error,
  },
}
```

Exclude:

- cover image blobs.
- raw API response.
- large summaries.

### 12.3 Reading

Owner id:

```text
web:reading-mode
```

Implementation points:

1. `ReaderView` adds optional callback:

```ts
onVisibleSentenceRangeChange?: (range: { start: number; end: number }) => void
```

2. `ReadingMode` keeps visible range:

```ts
const [visibleRange, setVisibleRange] = useState<
  VisibleSentenceRange | undefined
>();
```

3. Update context only when range changes.

4. Emit event on word/phrase click:

```ts
emitLearningContextEvent({
  type: "reading.lookup.v1",
  surfaceId: "web:reading-mode",
  resource: articleRef,
  payload: {
    term,
    keyWord,
    sentenceIndex,
    contextSentence,
  },
});
```

5. Do not change existing `useWordExplainer`, dictionary logging, or lookup persistence.

Surface should include:

- article id/title/source identity.
- sentence count.
- visible sentence range.
- max 10 visible sentence snippets.
- selected lookup.
- current sentence.
- recent lookup panel items.

### 12.4 Unified Podcast / Audiobook Player

Owner id:

```text
web:unified-player
```

Surface should include:

- content id/title/source type.
- feed/title metadata.
- playback state.
- subtitle offset.
- active segment index.
- active segment text/timing.
- max 7 surrounding segments.
- transcript visible range.
- intensive/focus listening state.
- selected lookup.
- study basket counts/recent items.

Events:

```text
media.lookup.v1
media.unclear_mark.v1
media.bookmark_sentence.v1
```

Performance rules:

- Rebuild the transcript window when the active segment changes.
- Position should publish at most once per second, or only on integer second changes.
- Do not rebuild the full transcript on every playback tick.

### 12.5 Global Persistent Podcast Playback

Owner id:

```text
web:podcast-provider
```

Surface:

```ts
{
  id: 'web:podcast-provider',
  platform: 'web',
  kind: 'global_media',
  priority: 5,
  resource: currentEpisodeRef,
  focus: {
    type: 'global_media',
    playback,
    currentEpisode,
    liveCaption: {
      partialText,
      recentText,
    },
  },
}
```

Rules:

- Default role = `companion`.
- Default attention = `background`.
- Position throttled to 1s.
- Live caption partial throttled to 250-500ms.
- Do not store the full caption stream.

---

## 13. Mobile Strategy

Mobile does not need full integration in Phase 1, but the shared core must support mobile from day one.

### 13.1 Mobile Lifecycle

Mobile screens may be mounted but unfocused, so cleanup should not rely solely on unmount.

Recommended:

```ts
useFocusEffect(
  useCallback(() => {
    upsertLearningContextSource(ownerId, {
      surface,
      role: "primary",
      attention: "focused",
      signature,
    });

    return () => {
      removeLearningContextSource(ownerId);
      // or downgrade to background/stale depending on scenario
    };
  }, [ownerId, signature]),
);
```

### 13.2 Mobile Rollout Order

1. shared core + tests.
2. mobile route adapter.
3. mobile global podcast playback adapter.
4. mobile native reading adapter.
5. mobile intensive listening/media adapter.
6. PDF/comic/OCR/voice/scenario/review.

### 13.3 Mobile Constraints

- Uses Expo Router route state.
- Uses `expo-audio`; do not reintroduce `expo-av`.
- Native reading does not fall back to the old WebView reading path.
- Do not write context from `FlatList` / `LegendList` row render.
- Mobile Live CC belongs only to normal Podcast playback; Intensive Listening uses transcript-backed context.

---

## 14. Non-Blocking & Performance Strategy

### 14.1 What Not to Do

Context adapter must not:

- fetch backend.
- write to database.
- write to local file.
- heavy parse full transcript/article.
- read large DOM.
- upsert store during render.
- make business flows await a context event.

### 14.2 High-Frequency Source Mitigation

| High-Frequency Source | Risk                                       | Strategy                                                    |
| --------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| playback position     | multiple ticks per second                  | round position to integer seconds; max 1s update interval   |
| live caption partial  | token-by-token updates                     | 250-500ms throttle; only keep partial + recent bounded text |
| reading visible range | scroll/IntersectionObserver high-frequency | no update if `{start,end}` unchanged; window max 10         |
| transcript window     | large array map/slice                      | slice active ± 3 only when active segment changes           |
| serializer            | repeated work on update                    | run only on AI invocation or test probe call                |

### 14.3 Signature + Throttle Helper

```ts
export function shouldPublishLearningContextUpdate(
  previousSignature: string | undefined,
  nextSignature: string,
  nowMs: number,
  lastPublishedAtMs: number,
  minIntervalMs: number,
) {
  if (previousSignature !== nextSignature) return true;
  return nowMs - lastPublishedAtMs >= minIntervalMs;
}
```

---

## 15. Automated Verification Overview

### 15.1 Verification Goals

Automated verification must answer three types of questions:

#### A. Can we get it?

For example:

```ts
expect(snapshot.activeSurface?.kind).toBe("reading");
```

#### B. Is it correct?

For example:

```ts
expect(snapshot.activeSurface?.focus?.selectedLookup?.term).toBe("stumbled");
expect(snapshot.activeSurface?.focus?.currentSentence?.text).toContain(
  "stumbled",
);
```

#### C. Are we getting too much / the wrong thing?

For example:

```ts
expectNoForbiddenLearningContextFields(snapshot);
expectLearningContextWithinLimits(snapshot);
```

### 15.2 Four-Layer Test Structure

1. Shared core contract tests.
2. Adapter builder unit tests.
3. React component integration tests.
4. Playwright E2E context probe tests.

---

## 16. Test-Only Probe

### 16.1 Goal

E2E tests need to read `getLearningContextSnapshot()` and `serializeLearningContextForAI()` on real pages. Do not rely on manual DevTools or indirect inference from page text.

### 16.2 Shared Probe

```ts
// packages/shared/src/learningContext/testProbe.ts
export function createLearningContextTestProbe() {
  return {
    snapshot: () => getLearningContextSnapshot(),
    aiPayload: () =>
      serializeLearningContextForAI(getLearningContextSnapshot()),
    clear: () => clearLearningContextForTest(),
  };
}
```

### 16.3 Web Probe Installation

```ts
// apps/web/src/test/installLearningContextProbe.ts
import { createLearningContextTestProbe } from "@lumoralingo/shared/learningContext/testProbe";

declare global {
  interface Window {
    __LL_LEARNING_CONTEXT__?: ReturnType<typeof createLearningContextTestProbe>;
  }
}

export function installLearningContextProbeForE2E() {
  if (!import.meta.env.VITE_ENABLE_LEARNING_CONTEXT_PROBE) return;

  Object.defineProperty(window, "__LL_LEARNING_CONTEXT__", {
    value: createLearningContextTestProbe(),
    configurable: true,
  });
}
```

App root:

```ts
if (import.meta.env.VITE_ENABLE_LEARNING_CONTEXT_PROBE) {
  installLearningContextProbeForE2E();
}
```

### 16.4 Security Requirements

- Only exposed in E2E/test builds.
- `window.__LL_LEARNING_CONTEXT__` must not appear in production bundles.
- Add a production build verification test.

```ts
test("does not expose learning context probe in production", async ({
  page,
}) => {
  await page.goto("/nav");

  const hasProbe = await page.evaluate(() => {
    return "__LL_LEARNING_CONTEXT__" in window;
  });

  expect(hasProbe).toBe(false);
});
```

---

## 17. Contract Validators

Centralize common assertions in one file for reuse across unit/integration/E2E.

```ts
// apps/web/src/test/learningContextContracts.ts
export function expectNoForbiddenLearningContextFields(value: unknown) {
  const json = JSON.stringify(value).toLowerCase();

  expect(json).not.toContain("authorization");
  expect(json).not.toContain("access_token");
  expect(json).not.toContain("refresh_token");
  expect(json).not.toContain("cookie");
  expect(json).not.toContain("password");
  expect(json).not.toContain("secret");
  expect(json).not.toContain("full_text");
  expect(json).not.toContain("fulltext");
  expect(json).not.toContain("full_transcript");
  expect(json).not.toContain("fulltranscript");
  expect(json).not.toContain("rawhtml");
  expect(json).not.toContain("raw_html");
  expect(json).not.toContain("rawapiresponse");
  expect(json).not.toContain("base64");
  expect(json).not.toContain("binary");
  expect(json).not.toContain("blob");
}

export function expectLearningContextWithinLimits(
  snapshot: LearningContextSnapshot,
) {
  expect(snapshot.recentEvents.length).toBeLessThanOrEqual(30);

  for (const surface of snapshot.surfaces) {
    if (surface.kind === "reading") {
      const focus = surface.focus as ReadingLearningContextFocus | undefined;
      expect(focus?.sentences?.length ?? 0).toBeLessThanOrEqual(10);
    }

    if (surface.kind === "media") {
      const focus = surface.focus as MediaLearningContextFocus | undefined;
      expect(focus?.surroundingSegments?.length ?? 0).toBeLessThanOrEqual(7);
    }

    if (surface.kind === "nav") {
      const focus = surface.focus as NavLearningContextFocus | undefined;
      expect(focus?.continueItems?.length ?? 0).toBeLessThanOrEqual(5);
      expect(focus?.sourcePreviews?.length ?? 0).toBeLessThanOrEqual(8);
    }
  }
}

export function expectSerializableForAI(payload: unknown) {
  expect(() => JSON.stringify(payload)).not.toThrow();
  expectNoForbiddenLearningContextFields(payload);

  const json = JSON.stringify(payload);
  expect(json.length).toBeLessThanOrEqual(6000);
}
```

Notes:

- `aiPayloadTextChars` is the text budget of 4000; the total JSON length may be slightly higher, so tests can set an envelope around 6000.
- The actual text budget should be controlled per field/section in the serializer.

---

## 18. Shared Core Tests

### 18.1 `store.test.ts`

Must cover:

```text
- upsert source
- remove source
- repeated remove idempotency
- cached snapshot identity when no meaningful change
- signature dedupe skips notify
- priority/updatedAt tie-breaker
- role/attention activeSurface selection
- route source is lifted to snapshot.route
- global_media does not steal active surface from focused reading/nav
- listener error isolation
- clearLearningContextForTest
```

Example:

```ts
it("keeps snapshot identity when signature does not change", () => {
  clearLearningContextForTest();

  const listener = vi.fn();
  const unsubscribe = subscribeLearningContext(listener);

  const surface = makeReadingSurface();

  upsertLearningContextSource("web:reading-mode", {
    surface,
    role: "primary",
    attention: "focused",
    signature: "article-1:1:5:none",
  });

  const first = getLearningContextSnapshot();

  upsertLearningContextSource("web:reading-mode", {
    surface: { ...surface, updatedAt: new Date().toISOString() },
    role: "primary",
    attention: "focused",
    signature: "article-1:1:5:none",
  });

  const second = getLearningContextSnapshot();

  expect(second).toBe(first);
  expect(listener).toHaveBeenCalledTimes(1);

  unsubscribe();
});
```

### 18.2 `serialize.test.ts`

Must cover:

```text
- includes route + active + companions + recent events
- applies text bounds
- applies array bounds
- strips undefined/function/symbol
- redacts unsafe keys
- omits stale global_media
- includes playing global_media as companion
- filters recent events by active resource first
- output JSON.stringify safe
```

### 18.3 `react.test.ts`

Must cover:

```text
- useLearningContextSnapshot subscribes and updates
- useLearningContextSource registers on mount
- useLearningContextSource cleans up on unmount
- StrictMode-like double effect cleanup leaves no duplicate source
```

---

## 19. Adapter Builder Unit Tests

Builder unit tests do not render full pages; they use fixture input to test output surfaces.

### 19.1 Dashboard Builder Test

```ts
it("builds bounded nav context", () => {
  const surface = buildNavLearningContextSurface(dashboardFixtureWithManyItems);

  expect(surface.kind).toBe("nav");
  expect(surface.focus?.type).toBe("nav");
  expect(surface.focus?.continueItems).toHaveLength(5);
  expect(surface.focus?.sourcePreviews.length).toBeLessThanOrEqual(8);
  expect(JSON.stringify(surface)).not.toContain("rawApiResponse");
  expect(JSON.stringify(surface)).not.toContain("coverBlob");
});
```

### 19.2 Reading Builder Test

```ts
it("builds reading context around visible range and selected lookup", () => {
  const surface = buildReadingLearningContextSurface({
    article: articleFixture,
    visibleRange: { start: 12, end: 18 },
    selectedLookup: {
      term: "stumbled",
      sentenceIndex: 14,
    },
    recentLookups: [],
  });

  expect(surface.kind).toBe("reading");
  expect(surface.resource?.id).toBe(articleFixture.id);
  expect(surface.focus?.type).toBe("reading");
  expect(surface.focus?.visibleRange).toEqual({ start: 12, end: 18 });
  expect(surface.focus?.sentences.length).toBeLessThanOrEqual(10);
  expect(surface.focus?.selectedLookup?.term).toBe("stumbled");
  expect(JSON.stringify(surface)).not.toContain("full_text");
});
```

### 19.3 Media Builder Test

```ts
it("builds media context around active segment", () => {
  const surface = buildMediaLearningContextSurface({
    content: podcastFixture,
    playback: {
      isPlaying: true,
      positionSec: 34.2,
      durationSec: 900,
      playbackRate: 1,
    },
    activeSegmentIndex: 20,
    segments: transcriptFixture,
    selectedLookup: undefined,
    studyBasket: { count: 2, recentItems: [] },
  });

  expect(surface.kind).toBe("media");
  expect(surface.focus?.type).toBe("media");
  expect(surface.focus?.activeSegment?.index).toBe(20);
  expect(surface.focus?.surroundingSegments.length).toBeLessThanOrEqual(7);
  expect(surface.focus?.playback.isPlaying).toBe(true);
  expect(JSON.stringify(surface)).not.toContain("fullTranscript");
});
```

### 19.4 Global Media Builder Test

```ts
it("builds throttled global media context without full caption stream", () => {
  const surface = buildGlobalMediaLearningContextSurface(globalPodcastFixture);

  expect(surface.kind).toBe("global_media");
  expect(surface.focus?.type).toBe("global_media");
  expect(surface.focus?.playback.isPlaying).toBe(true);
  expect(JSON.stringify(surface)).not.toContain("captionStream");
  expect(JSON.stringify(surface)).not.toContain("fullTranscript");
});
```

---

## 20. React Component Integration Tests

### 20.1 Reading Integration

Goal: After mounting real components, visible range + word click writes to the store.

```ts
it('registers reading context after visible range changes and lookup click', async () => {
  clearLearningContextForTest()

  render(<ReadingMode fixtureArticle={articleFixture} />)

  act(() => {
    mockReaderVisibleRange({ start: 3, end: 9 })
  })

  await user.click(screen.getByText('stumbled'))

  const snapshot = getLearningContextSnapshot()

  expect(snapshot.activeSurface?.kind).toBe('reading')
  expect(snapshot.activeSurface?.resource?.id).toBe(articleFixture.id)
  expect(snapshot.activeSurface?.focus?.selectedLookup?.term).toBe('stumbled')
  expect(snapshot.recentEvents.at(-1)?.type).toBe('reading.lookup.v1')
  expectNoForbiddenLearningContextFields(snapshot)
  expectLearningContextWithinLimits(snapshot)
})
```

### 20.2 Media Integration

Goal: After the player plays to a segment, the media context is correct.

```ts
it('registers media context for active transcript segment', async () => {
  clearLearningContextForTest()

  render(<UnifiedPlayerView fixture={podcastFixture} />)

  act(() => {
    mockPlaybackPosition(34.2)
    mockActiveSegmentIndex(20)
  })

  const snapshot = getLearningContextSnapshot()

  expect(snapshot.activeSurface?.kind).toBe('media')
  expect(snapshot.activeSurface?.focus?.activeSegment?.index).toBe(20)
  expect(snapshot.activeSurface?.focus?.surroundingSegments.length).toBeLessThanOrEqual(7)
  expectNoForbiddenLearningContextFields(snapshot)
})
```

### 20.3 High-Frequency Update Test

```ts
it("does not notify subscribers more than once per second for playback position", () => {
  vi.useFakeTimers();
  clearLearningContextForTest();

  const listener = vi.fn();
  const unsubscribe = subscribeLearningContext(listener);

  publishPlaybackPosition(10.1);
  publishPlaybackPosition(10.2);
  publishPlaybackPosition(10.3);

  expect(listener).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(1000);
  publishPlaybackPosition(11.1);

  expect(listener).toHaveBeenCalledTimes(2);

  unsubscribe();
  vi.useRealTimers();
});
```

---

## 21. E2E Context Probe Tests

### 21.1 E2E Helper

```ts
async function getLearningContextSnapshot(page: Page) {
  return await page.evaluate(() => {
    return window.__LL_LEARNING_CONTEXT__?.snapshot();
  });
}

async function getLearningContextAIPayload(page: Page) {
  return await page.evaluate(() => {
    return window.__LL_LEARNING_CONTEXT__?.aiPayload();
  });
}
```

### 21.2 Poll Helper

```ts
async function expectLearningContext(
  page: Page,
  predicate: (snapshot: any) => boolean,
) {
  await expect
    .poll(async () => {
      const snapshot = await page.evaluate(() =>
        window.__LL_LEARNING_CONTEXT__?.snapshot(),
      );
      return predicate(snapshot);
    })
    .toBe(true);
}
```

### 21.3 Mock API Fixture

E2E does not depend on real backend data. Use Playwright route mock to return fixed responses:

```ts
await page.route("**/api/articles/article-1", async (route) => {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(articleFixture),
  });
});
```

### 21.4 E2E Scenario Matrix

| Scenario                | User Action                                                    | Assertion                                                                                                         |
| ----------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| route                   | Open `/nav`                                                    | snapshot.route.pathname exists; routeKind is correct                                                              |
| dashboard               | Mock dashboard API, then navigate to `/nav`                    | active/nav surface exists; view, collection/source, continue items, source previews are correct and bounded       |
| reading lookup          | Navigate to article page, simulate visible range, click a word | activeSurface.kind = reading; article id/title; selected term; visible sentence window; `reading.lookup.v1` event |
| media intensive         | Enter player, play to a segment, click transcript word         | activeSurface.kind = media; active segment; surrounding segments; playback state; `media.lookup.v1` event         |
| global media background | Start podcast playback, then go back to dashboard              | activeSurface.kind = nav; surfaces includes global_media companion; global_media does not steal active            |
| serializer              | Call aiPayload in any scenario                                 | JSON-safe; bounded; no forbidden fields                                                                           |
| production safety       | Open `/nav` with production build                              | `__LL_LEARNING_CONTEXT__` is not on window                                                                        |

### 21.5 Reading E2E Example

```ts
test("reading lookup publishes AI-readable context", async ({ page }) => {
  await mockArticleApi(page, articleFixture);

  await page.goto("/reading/articles/article-1");

  await page.getByTestId("sentence-3").scrollIntoViewIfNeeded();
  await page.getByText("stumbled").click();

  await expect
    .poll(async () => {
      const snapshot = await page.evaluate(() =>
        window.__LL_LEARNING_CONTEXT__?.snapshot(),
      );

      return {
        activeKind: snapshot?.activeSurface?.kind,
        articleId: snapshot?.activeSurface?.resource?.id,
        selectedTerm: snapshot?.activeSurface?.focus?.selectedLookup?.term,
        eventType: snapshot?.recentEvents?.at(-1)?.type,
      };
    })
    .toMatchObject({
      activeKind: "reading",
      articleId: "article-1",
      selectedTerm: "stumbled",
      eventType: "reading.lookup.v1",
    });

  const snapshot = await getLearningContextSnapshot(page);
  expectNoForbiddenLearningContextFields(snapshot);
  expectLearningContextWithinLimits(snapshot);

  const aiPayload = await getLearningContextAIPayload(page);
  expectSerializableForAI(aiPayload);
});
```

### 21.6 Global Media Background E2E Example

```ts
test("global media remains companion while dashboard is active", async ({
  page,
}) => {
  await mockPodcastApi(page, podcastFixture);
  await mockDashboardApi(page, dashboardFixture);

  await page.goto("/podcasts/episode-1");
  await page.getByRole("button", { name: /play/i }).click();

  await page.goto("/nav");

  await expect
    .poll(async () => {
      const snapshot = await page.evaluate(() =>
        window.__LL_LEARNING_CONTEXT__?.snapshot(),
      );

      return {
        activeKind: snapshot?.activeSurface?.kind,
        hasGlobalMedia: snapshot?.surfaces?.some(
          (surface: any) => surface.kind === "global_media",
        ),
      };
    })
    .toMatchObject({
      activeKind: "nav",
      hasGlobalMedia: true,
    });
});
```

---

## 22. CI Layered Commands

### 22.1 Focused Checks

```bash
# Shared core
pnpm --filter @lumoralingo/shared test -- learningContext

# Web adapter/component tests
pnpm --filter @lumoralingo/web test -- learningContext NavDashboard ReadingMode UnifiedPlayerView PodcastContext

# Web typecheck
pnpm --filter @lumoralingo/web typecheck
```

### 22.2 E2E Context Smoke

```bash
VITE_ENABLE_LEARNING_CONTEXT_PROBE=1 pnpm --filter @lumoralingo/web test:e2e -- learning-context
```

### 22.3 Broad Checks

```bash
pnpm test:ci
```

### 22.4 CI Gate Recommendations

PR must pass:

```text
- shared learningContext unit tests
- web learningContext adapter/component tests
- typecheck
```

Before merging to main branch or nightly must pass:

```text
- learning-context E2E smoke
- production no-probe test
- broader test:ci
```

If E2E cost is manageable, include 3 minimal smoke tests in every PR:

```text
- /nav context smoke
- reading lookup context smoke
- media active segment context smoke
```

---

## 23. Observability

Phase 1 only includes dev-only observability, not analytics.

### 23.1 Dev Counters

```ts
interface LearningContextDebugStats {
  revision: number;
  sourceCount: number;
  recentEventCount: number;
  lastUpdateReason?: string;
  lastUpdatedOwnerId?: string;
  lastDroppedFieldCount?: number;
  approximateSnapshotJsonSize?: number;
}
```

### 23.2 Dev Helper

```ts
export function getLearningContextDebugStatsForTestOrDev(): LearningContextDebugStats;
```

### 23.3 Debug Logging Rules

- Dev/test only.
- No console spam by default.
- Only warn on anomalies, redaction, oversized payload, or listener errors.
- Do not send to analytics.

---

## 24. PR Split Plan

### PR 1: Shared Core + Contracts

Scope:

```text
packages/shared/src/learningContext/types.ts
packages/shared/src/learningContext/limits.ts
packages/shared/src/learningContext/sanitize.ts
packages/shared/src/learningContext/store.ts
packages/shared/src/learningContext/serialize.ts
packages/shared/src/learningContext/react.ts
packages/shared/src/learningContext/testProbe.ts
packages/shared/src/learningContext/index.ts
apps/web/src/utils/learningContext.ts compatibility adapter
```

Tests:

```text
store.test.ts
serialize.test.ts
react.test.ts
contracts.test.ts
sanitize.test.ts
```

Acceptance:

- upsert/remove work.
- StrictMode double mount does not leave duplicate sources.
- Active surface algorithm works.
- global_media does not steal active.
- Event cap works.
- Serializer is bounded + redacted + JSON-safe.
- Compatibility API is available.

### PR 2: Web Route + Dashboard Adapter + Tests

Scope:

```text
RouteLearningContextBridge
buildRouteLearningContextSurface
buildNavLearningContextSurface
NavDashboard integration
```

Tests:

```text
route builder unit test
nav builder unit test
/nav component integration test
/nav E2E smoke
```

Acceptance:

- `/nav` provides readable nav context.
- continue items <= 5.
- source previews <= 8.
- No raw API response / cover blob.

### PR 3: Reading Adapter + Tests

Scope:

```text
ReaderView onVisibleSentenceRangeChange
ReadingMode context registration
reading.lookup.v1 event
buildReadingLearningContextSurface
```

Tests:

```text
reading builder unit test
ReadingMode integration test
reading lookup E2E smoke
```

Acceptance:

- After clicking a word, the snapshot active surface is reading.
- Has article id/title.
- Has visible sentence window.
- Has selected lookup.
- recentEvents includes `reading.lookup.v1`.
- Does not contain full text / raw HTML.

### PR 4: Media + Global Media Adapter + Tests

Scope:

```text
buildMediaLearningContextSurface
UnifiedPlayerView context registration
media.lookup.v1
media.unclear_mark.v1
media.bookmark_sentence.v1
buildGlobalMediaLearningContextSurface
PodcastProvider/global player context registration
throttle/dedupe helpers
```

Tests:

```text
media builder unit test
global media builder unit test
UnifiedPlayerView integration test
PodcastProvider integration test
high-frequency throttle tests
media E2E smoke
global media background E2E smoke
```

Acceptance:

- Active segment is readable.
- Surrounding segments <= 7.
- Playback state is readable.
- Media events are correct.
- global_media exists as companion when playing.
- global_media does not steal reading/nav active.
- Position/caption updates do not spam listeners.

### PR 5: E2E Hardening + Production Safety

Scope:

```text
installLearningContextProbeForE2E
learning-context.spec.ts
production no-probe test
CI commands
fixtures hardening
```

Acceptance:

- E2E reads snapshot via probe.
- E2E reads AI payload via probe.
- Production does not expose probe.
- Forbidden field checks are effective in E2E.

### PR 6: Mobile Pilot

Scope:

```text
mobile route adapter
mobile global podcast adapter
mobile native reading adapter
mobile focus/blur lifecycle tests
```

Acceptance:

- Mobile uses shared core.
- Focus registers, blur cleans up or downgrades.
- No DOM dependency.
- No context writes from list row renders.

---

## 25. Minimum Acceptable Automation Version

If time is tight, implement at least the following automation:

```text
1. shared store / serializer unit tests
2. nav builder unit test
3. reading builder unit test
4. media builder unit test
5. Playwright test-only probe
6. Three E2E smoke tests:
   - /nav provides readable nav context
   - reading click on word provides selected lookup
   - media playback to segment provides active segment
7. Forbidden field checks
8. High-frequency update dedupe/throttle checks
9. Production does not expose probe check
```

This minimum version already answers the core acceptance questions: whether context is accessible, correct, safely bounded, and not degrading the experience due to high-frequency updates.

---

## 26. Acceptance Criteria

### 26.1 Functional Acceptance

- AI-facing snapshot can determine whether the user is on dashboard, reading, media, or background playback.
- Reading lookup context includes article identity, selected term, current sentence, visible nearby sentences.
- Media context includes active segment, nearby transcript window, playback state, lookup/unclear/bookmark events.
- Dashboard context includes current view, collection/source state, continue/source summaries.
- Global media exists as a companion surface when playing.
- Global media does not default to stealing reading/nav active surface.

### 26.2 Performance Acceptance

- Context updates do not affect playback, scroll, or lookup.
- Playback position: no more than one meaningful context publish per second.
- Live caption partial throttled to 250-500ms.
- No publish when visible range is unchanged.
- Serializer does not run on every store update.

### 26.3 Security/Privacy Acceptance

- Snapshot/payload does not contain token, authorization, cookie, password, secret.
- Snapshot/payload does not contain full text, full transcript, raw HTML, raw API response.
- Snapshot/payload does not contain binary, blob, base64, image data, raw OCR.
- Phase 1 is in-memory only; no backend upload.
- Production does not expose test probe.

### 26.4 Automation Acceptance

- shared learningContext tests pass.
- web adapter/component tests pass.
- E2E context smoke passes.
- production no-probe test passes.
- typecheck passes.
- broader CI passes.

---

## 27. Risks & Mitigations

| Risk                                                    | Impact                             | Mitigation                                                                    |
| ------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| High-frequency playback/caption update causes re-render | Playback stutter, UI jitter        | signature dedupe; 1s position throttle; caption 250-500ms throttle            |
| activeSurface stolen by global_media                    | AI misreads the context            | role/attention priority; global_media defaults to companion/background        |
| Adapter accidentally passes full text/transcript        | Privacy/copyright/performance risk | builder limits + sanitizer + contract tests + E2E forbidden fields            |
| E2E flake                                               | Unstable CI                        | mock API fixtures; poll snapshot; smoke only; avoid real network dependencies |
| Production exposes test probe                           | Security risk                      | env gate + production no-probe test                                           |
| Store listener error affects business flow              | Page exception                     | listener isolation; dev-only warning                                          |
| Mobile mounted but unfocused                            | Stale context                      | focus/blur registration/cleanup; attention downgrade                          |
| Serializer payload too large                            | AI cost/latency                    | section budgets; text bounds; array bounds                                    |
| Context mistaken as source of truth                     | Inconsistent business state        | docs/types naming: runtime/best-effort/non-authoritative                      |

---

## 28. Implementation Checklist

### Shared Core

```text
[ ] Define LearningContextSnapshot
[ ] Define LearningContextSurface
[ ] Define LearningContextFocus union
[ ] Define LearningContextEvent
[ ] Define limits
[ ] Implement sanitize/redaction
[ ] Implement source registry store
[ ] Implement cached snapshot/revision
[ ] Implement activeSurface selection
[ ] Implement listener isolation
[ ] Implement event cap
[ ] Implement serializeLearningContextForAI
[ ] Implement useLearningContextSnapshot
[ ] Implement useLearningContextSource
[ ] Implement createLearningContextTestProbe
[ ] Implement Web compatibility adapter
```

### Web Adapters

```text
[ ] Route bridge
[ ] Nav dashboard builder
[ ] Nav dashboard registration
[ ] ReaderView visible range callback
[ ] Reading builder
[ ] Reading registration
[ ] reading.lookup.v1 event
[ ] Media builder
[ ] UnifiedPlayerView registration
[ ] media.lookup.v1 event
[ ] media.unclear_mark.v1 event
[ ] media.bookmark_sentence.v1 event
[ ] Global media builder
[ ] Podcast provider registration
[ ] playback/caption throttle
[ ] signature dedupe
```

### Tests

```text
[ ] Store unit tests
[ ] Serializer unit tests
[ ] React hook tests
[ ] Sanitizer tests
[ ] Contract validator tests
[ ] Nav builder tests
[ ] Reading builder tests
[ ] Media builder tests
[ ] Global media builder tests
[ ] High-frequency tests
[ ] Component integration tests
[ ] E2E probe install
[ ] /nav E2E smoke
[ ] reading E2E smoke
[ ] media E2E smoke
[ ] global media E2E smoke
[ ] production no-probe test
[ ] CI command wiring
```

---

## 29. Final Recommendations

Proceed in the following order:

1. First, merge shared core and contracts to stabilize the context foundation.
2. Then add dashboard and reading, since they are the easiest to demonstrate that "current page context is accessible".
3. Then add media/global media, as they require more careful handling of high-frequency updates and active ownership.
4. Do not defer automated verification; land it in the same PR as each adapter.
5. AI features in subsequent phases should only consume `getLearningContextSnapshot()` + `serializeLearningContextForAI()`, not write their own page-level collectors.

Once this plan is implemented, LumoraLingo will have a unified, extensible, and automatically verifiable runtime learning context contract, providing stable input for future features such as AI assistant, AI explanation, AI coaching, and AI review recommendation.
