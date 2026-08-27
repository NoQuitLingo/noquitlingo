# Current Activity Context Clean-Cut Replacement Architecture

**Status:** Accepted and implemented; current runtime V1

**Date:** 2026-08-24

**Scope:** Shared, Web, Mobile, Desktop Context Inspector, and the minimal extension seam for future Agent Tools

**Migration strategy:** The clean-cut replacement is complete. The current implementation retains no legacy Consumer contract, does not dual-write old and new paths, and provides no compatibility adapter.

**Reading convention:** Sections labeled “current runtime V1” describe the repository as it exists today. “Target” or “direction” describes accepted long-term constraints or the conceptual model used to explain migration decisions; it does not imply that a second API is running. The exact exported contract is defined by `packages/shared/src/currentActivity/types.ts` and `@lumoralingo/shared/current-activity`.

## 1. Decision

LumoraLingo exposes exactly one real-time model to Context Consumers:

> **Current Activity Context:** A bounded, structured answer to “What is the user doing now, and what was just authoritatively confirmed?”

Legacy Current Context, Context Event, Derived Behavior Signal, and generalized Activity Behavior are no longer separate product concepts that Consumers must understand. The target flow is:

```text
Authoritative domain state + recent confirmed Activity Facts
                         ↓
              Per-domain Activity Projectors
                         ↓
                Current Activity Context
                         ↓
               Structured data + narration
                         ↓
                Inspector / future Agent
```

This is not Event Sourcing. Current state comes directly from domain owners and enters `ongoing`. Recent facts retain only confirmed operations that cannot be reliably reconstructed from the latest state but remain useful for a short period. Deterministic short-window Patterns are computed internally from Facts. A single Action and a multi-Fact Pattern retain different production rules and TTLs, but both enter the same bounded `recent` list instead of creating separate Consumer layers.

Current Activity Context is the only Consumer read contract, but it is not the source of truth for product state. The Podcast Store or Native ledger, backend Review transitions, vocabulary mastery state, and progress records remain authoritative. Context may be cleared and reprojected at any time.

## 2. Product Goal

The awareness layer has one core responsibility:

> Reliably detect and describe what the user is doing now and what was just authoritatively confirmed.

It must express situations such as:

- the user is browsing Podcast Downloads while an Episode continues playing in the background;
- playback is at 02:31 / 30:00, at 1.5× speed, with Live CC synchronized;
- the user is reading a sentence while a lookup companion is open;
- the user is answering a Review item and has requested second-stage help;
- the user replayed the same media segment repeatedly within the current short time window.

Inspector users must not need to understand internal Event JSON to determine whether an operation was captured. A future Agent reads the same bounded structure. It may eventually invoke registered client or backend Tools, but Agent orchestration and the Tool system are outside this implementation.

## 3. External and Internal Language

### 3.1 Consumers understand one model

Consumers only need to understand:

- `CurrentActivityContextV1`;
- `ongoing`: activities that are still in progress, where primary and companion are concurrency-selection roles;
- `recent`: a just-confirmed Action or deterministic Pattern;
- freshness and provenance;
- ephemeral narration generated deterministically from the structure.

### 3.2 The runtime may retain different lifecycles internally

The runtime may use:

- **Domain state:** the latest state owned by a domain Store, service, or Native ledger;
- **Activity Fact:** a bounded semantic fact, confirmed at an authoritative boundary, that cannot be reliably recovered from the latest state;
- **Pattern Reducer:** a deterministic reducer that derives an expiring short-window Pattern from Facts, such as three replays within 40 seconds;
- **Activity Contribution:** the current activity contribution projected by one domain or source.

These are runtime and diagnostic concepts, not parallel Consumer data layers.

### 3.3 Persistent data remains independent

Current Activity Context stays local and ephemeral:

- content-safe Analytics may continue writing non-authoritative behavioral facts through existing persistent pipelines;
- Domain Evidence continues storing authoritative results of normal business mutations;
- Context Runtime adds no backend history, recommendation database, or duplicate Evidence store.

## 4. Current Runtime V1 Data Model and Accepted Type Direction

The model must support concurrent activities. A foreground page, background playback, and current lookup may all matter simultaneously. The following top-level structure is the current runtime contract. Names omitted from the example carry a `V1` suffix in the actual exports.

```ts
export interface CurrentActivityContextV1 {
  version: 1;
  revision: number;
  generatedAt: string;
  ongoing: {
    primary?: ActivitySnapshotV1;
    companions: ActivitySnapshotV1[];
  };
  recent: RecentActivityItemV1[];
  freshness: ActivityContextFreshnessV1;
}

export interface ActivitySnapshotBase {
  domain: string;
  activity: string;
  source: ActivitySourceRef;
  resource?: BoundedActivityResourceRef;
  updatedAt: string;
}

export interface ActivitySourceRef {
  producerId: string;
  sourceId: string;
  platform: "web" | "mobile" | "desktop" | "browser_extension";
  role: "primary" | "companion" | "ambient";
  attention: "focused" | "visible" | "background" | "stale";
}

export interface BoundedActivityResourceRef {
  type: string;
  id?: string;
  title?: string;
  sourceId?: string;
  sourceTitle?: string;
}

export interface ActivityContextFreshness {
  updatedAt: string;
  stale: boolean;
  staleSourceIds: string[];
}
```

Current runtime V1 uses an `ActivitySnapshotV1` envelope and a discriminated `ActivityState` union rather than degrading all state to one `Record<string, unknown>`:

```ts
export interface ActivitySnapshotV1 extends ActivitySnapshotBase {
  state?: ActivityState;
}

export type ActivityState =
  | RouteActivityState
  | NavigationActivityState
  | ReadingActivityState
  | MediaActivityState
  | PodcastPlaybackActivityState
  | FocusedSentenceActivityState
  | VisualTextRegionActivityState
  | GenericActivityState;
```

Stable learning domains use typed state with discriminators. Routes and low-information journeys use constrained generic state. `PodcastPlaybackActivityState` explicitly carries playback, source and queue data, and bounded Live CC state. A future split into domain-named `ActivitySnapshot` variants must preserve this Consumer shape and the same boundaries; it must not introduce a second model.

Recent content is plural and bounded. A single confirmed Action and a multi-Fact Pattern use a discriminated union. Their shared envelope defines only the Consumer list shape and does not erase their different production rules or lifecycles:

```ts
export type RecentActivityItemV1 =
  | RecentActivityActionV1
  | RecentActivityPatternV1;

export interface RecentActivityActionV1 extends RecentActivityItemBaseV1 {
  kind: "action";
}

export interface RecentActivityPatternV1 extends RecentActivityItemBaseV1 {
  kind: "pattern";
}
```

Repeated listening never replaces a stable Ongoing Activity identity:

```text
ongoing.primary = podcast/listening
recent += { kind: "pattern", type: "media.segment_repeated.v1" }
```

Changing the primary activity to `repeated_listening` is prohibited.

## 5. Target Architecture

```mermaid
flowchart TB
  subgraph Entry[Business entry points]
    UI[UI / Screen]
    KEY[Keyboard / Shortcut]
    EXT[OS / Native external fact]
    FUTURE[Future Tool wrapper]
  end

  subgraph Domain[Domain-owned awareness seam]
    CAP[Observable Domain Capability]
    AUTH[Authoritative state / outcome]
    FACT[Confirmed Activity Facts]
    PROJ[Per-domain Activity Projector]
  end

  subgraph Core[Generic Activity Context Core]
    AGG[Activity Context Aggregator]
    PATTERN[Bounded Pattern Reducers]
    CURRENT[Current Activity Context]
    DIAG[Runtime Diagnostics]
  end

  subgraph Consumer[Consumers]
    NAR[Deterministic Narrator]
    INS[Context Inspector]
    AGENT[Future Agent]
  end

  UI --> CAP
  KEY --> CAP
  FUTURE -. later .-> CAP
  EXT --> CAP
  CAP --> AUTH
  AUTH --> FACT
  AUTH --> PROJ
  FACT --> PROJ
  FACT --> PATTERN
  PROJ --> AGG
  PATTERN --> AGG
  AGG --> CURRENT
  AGG --> DIAG
  CURRENT --> NAR
  CURRENT --> INS
  NAR --> INS
  CURRENT -. later .-> AGENT
```

### 5.1 Domain ownership

Each domain understands and owns its:

- public commands;
- authoritative success, no-op, and failure boundaries;
- Web Audio, Native, OS, or backend external facts;
- current-state selector;
- Activity Snapshot projector;
- bounded recent Action Facts;
- Analytics disposition and privacy projection.

The generic Core does not interpret Podcast, Review, Lookup, or Reading payloads. It only owns:

- selection of `ongoing` primary and companions;
- source identity and provenance;
- bounded memory;
- ordering and deduplication;
- TTL and freshness;
- generic Pattern Reducer lifecycle;
- diagnostics;
- final Context revision.

A global business switch is prohibited. Each domain projector must remain a deep module that understands its own business semantics.

## 6. Observable Domain Capability

Systematic omissions must be solved at the business boundary, not with DOM click listeners.

### 6.1 Mandatory rule

> A semantically meaningful domain mutation must pass through a Domain Capability or enter the same domain boundary as an authoritative external fact.

The UI does not own Context emission and does not directly mutate underlying domain state.

Before migration:

```ts
function onSpeedClick() {
  setPlaybackRate(1.5);
  emitLearningContextEvent(/* ... */);
  trackEvent(/* ... */);
}
```

After migration:

```ts
function onSpeedClick() {
  void podcastPlayback.setPlaybackRate({ rate: 1.5 });
}
```

The Domain Capability owns the outcome:

```ts
export interface SetPlaybackRateInput {
  rate: number;
}

export interface SetPlaybackRateResult {
  changed: boolean;
  appliedRate: number;
}

export interface PodcastPlaybackCapability {
  setPlaybackRate(input: SetPlaybackRateInput): Promise<SetPlaybackRateResult>;
}
```

The Capability updates the authoritative Store and publishes a bounded internal Fact only after the rate was actually applied. Failure of a Context or Analytics sink must never fail the playback command.

### 6.2 Public commands and external facts require exhaustive classification

Each domain maintains one exhaustive definition covering:

- public semantic commands;
- authoritative external facts;
- whether each entry updates Ongoing Activity, projects a Recent Action, contributes Pattern input, contributes to both, or is explicitly unrelated to activity.

The public API and coverage metadata must come from the same definition or be checked by an exhaustive typed map adjacent to the API. Replacing the legacy hand-maintained interaction catalog with another unrelated manual registry is prohibited.

A new command or fact cannot remain silently unclassified. An explicit `none` classification must explain why.

### 6.3 Keep abstractions minimal

This architecture does not require a universal command framework or event platform. A normal typed controller, hook, or service qualifies as a Domain Capability if it satisfies ownership and exhaustive-classification rules.

Only extract repeated infrastructure after the Podcast slice proves duplication, for example:

- sink failure isolation;
- ID and sequence generation;
- bounded Fact publication;
- correlation with state-confirmed outcomes;
- test contract generation.

Do not prebuild a universal workflow engine, Event Sourcing system, or Agent SDK.

## 7. State, Fact, and Pattern

An internal Fact retains at least stable identity, source, monotonic sequence, and timestamp for ordering and deduplication. Its payload remains domain-owned and budget-bound:

```ts
export interface ActivityFactV1 {
  id: string;
  type: ActivitySemanticTypeV1;
  domain: string;
  occurredAt: string;
  sourceId: string;
  sessionId?: string;
  sequence?: number;
  resource?: ActivityResourceRef;
  projection:
    | "recent_action"
    | "pattern_input"
    | "recent_action_and_pattern"
    | "diagnostic"
    | "none";
  payload?: Record<string, unknown>;
}
```

One session uses a stable `sessionId` and monotonic `sequence`. Terminal Facts such as completion and exit must be deduplicated at the domain boundary. This envelope is an internal protocol and is not exposed to Consumers.

### 7.1 State answers “What is true now?”

Examples include:

- current Episode and feed;
- playing or paused;
- position and duration;
- playback rate;
- Live CC status and source;
- current Review item and help stage;
- current Reading sentence and active lookup.

High-frequency state replaces its previous value. Playback-position updates must not create an Activity Fact every second.

### 7.2 Facts retain meaningful recent transitions

Examples include:

- playback actually started;
- seek or rewind was applied;
- playback rate was applied;
- Live CC first entered listening or synchronized state for the current enabled session;
- lookup completed;
- Review response was accepted;
- assistance was requested;
- item advanced.

A UI request does not automatically equal a successful fact:

```text
Click Play                   != playback started
playing confirmed            == playback started

Click Live CC                != captions active
listening/synced confirmed   == captions active

Click Review response        != response accepted
backend transition accepted  == response recorded
```

If the request itself changes activity, it may be a valid Fact, but it must be explicitly named `requested`; it cannot impersonate a terminal result.

### 7.3 Patterns are computed internally

Examples include:

- the same media range played three times within 40 seconds;
- multiple assistance stages used on the current item;
- pronunciation explicitly played repeatedly within the current activity window.

A Pattern must be deterministic, bounded, expiring, and Fact-based. Its result enters Current Activity Context `recent` with `kind: "pattern"`; it does not form a separate Consumer model and must not diagnose user intent or ability. A single Fact classified as `recent_action` projects independently with `kind: "action"`. The two never pretend to be the same runtime evidence.

## 8. Podcast Vertical-Slice Example

Playing from Downloads:

```mermaid
sequenceDiagram
  actor User
  participant Downloads
  participant Capability as Podcast Capability
  participant Audio as Web Audio / Media3
  participant State as Podcast State
  participant Runtime as Activity Runtime
  participant Inspector

  User->>Downloads: Play downloaded Episode A
  Downloads->>Capability: playEpisode(source=downloads)
  Capability->>Audio: request playback
  Audio-->>Capability: playing confirmed
  Capability->>State: episode/playing/position/source
  Capability->>Runtime: playback_started fact
  Runtime->>Inspector: Current Activity Context
```

Target structured result:

```json
{
  "version": 1,
  "revision": 42,
  "generatedAt": "2026-08-24T10:02:31.000Z",
  "ongoing": {
    "primary": {
      "domain": "podcast",
      "activity": "browsing",
      "source": {
        "producerId": "desktop-renderer",
        "sourceId": "web:podcast-downloads",
        "platform": "web",
        "role": "primary",
        "attention": "focused"
      },
      "updatedAt": "2026-08-24T10:02:30.000Z",
      "state": {
        "type": "generic",
        "kind": "browsing",
        "data": { "view": "Downloads" }
      }
    },
    "companions": [
      {
        "domain": "podcast",
        "activity": "listening",
        "source": {
          "producerId": "desktop-renderer",
          "sourceId": "web:podcast-playback",
          "platform": "web",
          "role": "companion",
          "attention": "background"
        },
        "resource": {
          "type": "podcast_episode",
          "id": "episode-a",
          "title": "Episode A"
        },
        "updatedAt": "2026-08-24T10:02:31.000Z",
        "state": {
          "type": "podcast_playback",
          "playback": {
            "isPlaying": true,
            "positionSec": 151,
            "durationSec": 1800,
            "playbackRate": 1.5
          },
          "currentEpisode": { "id": "episode-a", "title": "Episode A" },
          "liveCaptions": {
            "enabled": true,
            "status": "synced",
            "source": "prepared"
          }
        }
      }
    ]
  },
  "recent": [
    {
      "id": "action-rate-1",
      "kind": "action",
      "type": "podcast.playback_rate_changed.v1",
      "domain": "podcast",
      "startedAt": "2026-08-24T10:01:40.000Z",
      "updatedAt": "2026-08-24T10:01:40.000Z"
    },
    {
      "id": "action-caption-1",
      "kind": "action",
      "type": "podcast.live_captions_activated.v1",
      "domain": "podcast",
      "startedAt": "2026-08-24T10:02:10.000Z",
      "updatedAt": "2026-08-24T10:02:11.000Z"
    }
  ],
  "freshness": {
    "updatedAt": "2026-08-24T10:02:31.000Z",
    "stale": false,
    "staleSourceIds": []
  }
}
```

Target narration:

> Browsing Podcast Downloads while playing “Episode A”; currently 02:31 / 30:00 at 1.5× speed, with Live CC synchronized.

Narration is only a projection. It is not stored as domain truth and does not replace structured Context.

## 9. Context Inspector Goals

The default Inspector presents only two time dimensions and does not expose structural roles or versioned types:

```text
ONGOING
  Current: Browsing Podcast Downloads
  Background: Playing “Episode A”

JUST HAPPENED
  Enabled Live CC
  Changed playback speed to 1.5×
  Replayed the same segment three times within 40 seconds
```

Primary and companion still drive machine selection inside `ongoing`, but the default UI combines them under Ongoing and expresses their current or background relationship. Actions and Patterns share Just Happened. When an aggregate Pattern already explains a group of replay Actions, the default UI collapses those underlying repeated entries.

Versioned `.v1` names, `kind`, raw payloads, and source provenance appear only in Advanced diagnostics. Task-relevant targets, modes, and accepted outcomes must also be projected into default natural language. For example, use “Viewed lookup history for ‘subtle’” or “Changed the explanation for ‘subtle’ to the simpler style,” not the lossy “Viewed lookup content.”

Narration drives only the short-lived bubble. It does not maintain a second narration history or a separate Recent Activity section.

Advanced diagnostics may display internal evidence:

- producer and source freshness;
- confirmed Fact type and bounded payload summary;
- Pattern Reducer state;
- duplicate, drop, and sanitizer counters;
- an active product journey that lacks a domain contribution.

Internal Facts and reducer state are not default product sections and are not part of the future Agent Consumer contract.

## 10. Privacy and Persistence Boundaries

Current Activity Context remains:

- local and in memory;
- bounded by per-domain and global budgets;
- JSON-safe;
- reset on runtime or account-scope changes;
- independent of Analytics network availability.

Persistent Analytics must not contain:

- a full lookup term when prohibited by the Analytics privacy contract;
- complete sentences or transcripts;
- questions, answers, prompts, or dictionary evidence;
- provider error text;
- tokens, cookies, secrets, raw HTML, base64, binary data, or arbitrary API responses.

Domain state may retain identifiers and content required by the product feature. Analytics is not a copy of local Context.

Sentences, questions, answers, transcripts, dictionary evidence, and user-visible provider-generated results are not automatically sensitive merely because they are learning content. When directly relevant to the current task, they are eligible for short-lived, local, bounded Current Activity Context.

A domain decides between two delivery forms according to content size, freshness requirements, and authoritative ownership:

1. include the complete task-relevant logical unit directly in Context; or
2. include resource, session, and index parameters that let a future read-only Tool retrieve it.

This choice may remain capability-specific. It does not require one universal policy for all content.

Hidden prompts, authentication data, secrets, raw provider or backend errors, internal request metadata, and undisplayed raw responses remain excluded from Consumer Context. Real-account learning content also remains excluded from persistent Analytics and unattended Journey artifacts. Deterministic fixture content may appear in local test artifacts because it contains no user data.

## 11. Minimal Future Agent Seam

This work does not design or implement an Agent Tool system.

It preserves one extension property:

> A Domain Capability is independent of React and UI, accepts typed input, returns a domain-specific structured result, and owns its authoritative success boundary.

A future Tool can be a thin wrapper:

```ts
registerTool({
  name: "podcast.set_playback_rate",
  execute: (input) => podcastPlayback.setPlaybackRate(input),
});
```

The Agent’s normal read model is structured `CurrentActivityContextV1`, not Inspector prose, Advanced diagnostics, or internal Fact history. Each domain must expose the bounded parameters required to understand the current target, mode, and outcome through `ongoing.state/resource` or `recent.payload/resource`.

When a future Tool needs concrete parameters, the domain explicitly chooses one of two approaches:

1. put small, current, user-visible content that is already in product state directly into short-lived Context—for example a lookup `term`, active section, explanation style, sentence index, or currently visible answer;
2. expose stable domain identifiers and indexes for large content, content that requires the latest authoritative version, or content that should not be retransmitted, then let the Agent call a domain read Tool.

A Tool wrapper must validate and explicitly map these fields into its typed Domain Capability input. It must not parse narration or pass an unvalidated `payload` through as Tool arguments. This rule does not require a universal `TargetRef` and does not prematurely decide whether each content type must be inline or fetched on demand.

The current architecture does not add:

- Agent runtime or orchestration;
- Tool Registry, Router, or transport;
- client/backend tool-host protocol;
- generic Agent invocation metadata;
- `TargetRef` or a universal action-targeting contract;
- `origin`, `actionId`, `causationId`, or action-bound `contextRevision`;
- a universal Capability outcome envelope;
- Agent permission UI;
- action budget, cooldown, or feedback-loop logic;
- assumptions about Agent deployment location.

Tool execution feedback belongs to a future Agent and Tool protocol. Current Activity work guarantees only that a future Tool can reuse the same Domain Capability and that authoritative outcomes naturally update Current Activity Context through normal state and Fact paths.

## 12. Completed Clean-Cut Migration

This section retains the executed migration sequence to document why no compatibility layer or dual-write period exists. All implementation landed on one feature branch. Required domains and Consumers were completed before integration; there was no production compatibility period.

```mermaid
flowchart LR
  A[Freeze target contract]
  B[Build Activity Context Core]
  C[Migrate Podcast vertical slice]
  D[Migrate remaining domains]
  E[Replace Desktop Transport / Inspector]
  F[Delete legacy public paths]
  G[Enable enforcement Gates]

  A --> B --> C --> D --> E --> F --> G
```

### Phase 1 — New Shared Core

- Define `CurrentActivityContextV1`, typed Ongoing Activity snapshots, and the `RecentActivityItemV1` Action and Pattern union.
- Define the per-domain Activity Projector contract.
- Implement the generic aggregator, TTL and freshness, bounded internal Fact ring, and diagnostics.
- Generate deterministic narration from final Current Activity Context.
- Reuse proven sanitizer, provenance, and sequence logic where it satisfies the new internal contract.

### Phase 2 — Podcast vertical slice

Before the architecture was considered valid, the complete normal Podcast playback path had to migrate:

- Downloads, feed, favorites, playlist, and current-list entry points;
- play and pause, plus natural completion;
- position and duration;
- seek and rewind;
- playback rate;
- Live CC connecting, listening, synchronized, paused, and error states;
- authoritative Web Audio and Android Media3 facts;
- background companion state.

No old and new dual emission remained.

### Phase 3 — Existing typed-observation domains

The remaining domains migrated in this order:

1. Sentence Review;
2. Contextual Lookup;
3. Sentence Study;
4. Reading and Reading Review;
5. Unified Media and Audiobook;
6. PDF and Comic;
7. Podcast Review;
8. Voice, Navigation, and Library;
9. Account, Settings, Insights, and Desktop Runtime.

Each domain provides:

- public commands and external facts;
- current-state selector;
- Activity Projector;
- Recent Action projection and Pattern input classification;
- Analytics disposition and privacy projector;
- success, failure, no-op semantic fixtures, and tests.

### Phase 4 — Desktop Consumer cutover

- Send new bounded activity contributions, Facts, and diagnostics to Electron main.
- Generate only `CurrentActivityContextV1` as Inspector Consumer state.
- Converge the default UI on Ongoing and Just Happened; retain primary and companion roles plus Action and Pattern types only in the structured contract or Advanced diagnostics.
- Keep internal Facts and Pattern reducer state only in the Advanced diagnostic view.
- Preserve secure preload, sender validation, sandboxing, transparency, pointer-through behavior, freshness, and bounded transport.

### Phase 5 — Hard deletion

After all call sites migrated, delete:

- page-level `emitLearningContextEvent` calls;
- code that treats Analytics as Context or manually assembles content-bearing learning-semantic payloads in UI;
- page-level business switches that duplicate semantic Context registration owned by a domain;
- legacy manual Web and Mobile Event or Signal projector callbacks;
- Consumer exposure of `ContextEventV1`;
- Consumer exposure of `DerivedBehaviorSignalV1`, `ActivityBehaviorV1`, or `recentBehaviors`;
- the legacy narration input contract and duplicate narration history;
- the manual semantic interaction catalog;
- legacy public-model compatibility adapters;
- default Inspector Event and Signal product sections.

The internal bounded Fact and Pattern Reducer may reuse proven implementation logic, but the legacy public Consumer contract does not remain.

## 13. Enforcement and Coverage

### 13.1 Dependency boundaries

A UI or screen must not directly import or access:

- the raw Context Store or Fact publisher;
- an Event or Signal projector in which UI interprets success semantics;
- a raw domain Store setter;
- a raw audio or Native mutation handle that bypasses the authoritative boundary.

UI may call a typed Domain Capability and may pass a content-safe Analytics event produced by a shared privacy projector to platform transport. It must not treat Analytics as Context or independently duplicate terms, sentences, questions, answers, prompts, provider errors, or similar content into learning-semantic Analytics. Explicitly classified operational and debug Analytics may stay outside the learning-semantic Capability path.

### 13.2 Exhaustive domain contract

Every public command and authoritative external fact must be classified as one of:

- Ongoing Activity update only;
- Recent Action projection;
- Pattern input only;
- both Recent Action projection and Pattern input;
- diagnostic or explicitly not activity-relevant, with a reason.

Every internal Fact explicitly declares:

- Fact projection: `recent_action`, `pattern_input`, `recent_action_and_pattern`, `diagnostic`, or `none`;
- Analytics disposition: `emit`, `none`, `evidence-owned`, or an existing specialized pipeline;
- privacy classification;
- semantic validation fixture.

### 13.3 Persisted capability manifest and evidence

Coverage comes from the Domain Capability and Fact definitions used by the runtime. It must not depend on a separate interaction list that requires someone to remember to update it.

Each module under `packages/shared/src/currentActivity/domains/` owns an `ActivityDomainDefinition`. Its `capabilities` map declares the capability's authority, projection, supported platforms, associated typed Facts, coverage mode, and verification contract. `getActivityCapabilityDefinitions()` is the single registry view consumed by tests and tooling. A capability uses exactly one evidence mode:

- `journey`: deterministic Electron evidence must name the capability and explicitly assert every associated Fact type;
- `contract`: a focused executable contract must assert every associated Fact type and any cross-route task lifetime;
- `none`: no Context projection is intended, and the definition must provide the reason.

Every Fact belongs to a capability. `pnpm context:coverage:check` rejects unknown capability IDs, orphan Facts, capabilities with missing evidence, Journey or contract evidence that omits an associated Fact, and Web/Mobile parity gaps. Route and state coverage cannot hide a semantic recall gap.

The V1 closeout baseline is 9 domains, 60 classified capabilities, 79 classified Facts, 9/9 Web/Mobile runtime parity, and 27 registered routes, with zero blockers or warnings. Its deterministic Electron baseline is 20/20 scenarios, 71/71 states, 59/59 planned semantic controls, and zero findings.

The Gate also checks:

- every capability and Fact is classified;
- activity and Analytics projectors exhaustively handle their unions;
- applicable scenarios cover success, failure, no-op, duplicate callbacks, and stale or late results;
- Context bounds and forbidden fields;
- direct-emission dependency restrictions;
- representative end-to-end outcomes.

### 13.4 Route-independent background work

Downloads, transcription, OCR, and Library indexing are not page state. Their authoritative producers publish bounded task snapshots through the Podcast or semantic task registry. Web and Mobile root bridges project those registries as companion sources, so navigation cannot erase legitimate Ongoing Activity. Terminal success, cancellation, and failure remove the task and publish one bounded Recent Action; runtime or account reset clears every task registry. Raw provider and backend error text is never part of the task snapshot or terminal Fact.

### 13.5 Runtime diagnostics

Diagnostics retain only bounded counters, not content history:

- Domain Capability registration and unregistration;
- activity contribution freshness;
- unhandled or invalid Facts;
- duplicate or stale Facts;
- projector or sink failures;
- sanitizer drops;
- an active product journey without a Current Activity contribution.

Observation or runtime diagnostics must never fail the user’s primary operation.

## 14. Acceptance Criteria

### Product model

- Inspector and future Consumers use only `CurrentActivityContextV1`.
- `ongoing.primary + ongoing.companions` expresses the foreground and real concurrent activities.
- Recent confirmed operations and verifiable Patterns are provided through one bounded `recent` Action and Pattern union.
- Consumers do not need separate Event, Derived Signal, or generalized Behavior product layers.
- Structured Context is the primary contract; narration is a deterministic projection with no retained history.
- Task-relevant targets, modes, and outcomes are present as structured parameters and appear in useful default narration.

### Capture correctness

- A new mutation entry point that reuses an existing Domain Capability receives correct recent activity without publishing a Fact or modifying the Context Store directly. The page’s current state still comes from the corresponding typed contribution and projector.
- A domain command reports success only at its authoritative boundary.
- Failure, no-op, duplicate, and stale outcomes do not create false Recent Actions or Patterns.
- High-frequency position and caption state does not flood the Fact buffer.
- Shared Web and Mobile domains produce semantically equivalent activity output.

### Podcast scenarios

- Playing a downloaded Episode shows Downloads as foreground activity and listening as a companion.
- Position, duration, playing state, rate, playback source, and Live CC state are readable.
- Rate and Live CC activation/deactivation Facts appear exactly once and only after authoritative success.
- `connecting` is visible state but is never described as successful activation.
- Playback-coupled Live CC `paused` and resumed `listening`/`synced` transitions update Ongoing Activity without creating repeated default Recent Actions; the paused transition remains diagnostic-only.
- Background playback remains visible after route changes.
- Repeated listening enters `recent` with `kind: "pattern"` and expires according to TTL.
- The default Inspector shows only Ongoing and Just Happened and retains no duplicate narration history.

### Privacy and reliability

- Current Activity Context remains local, bounded, sanitized, and non-blocking. The internal Fact ring and direct Recent Actions live for at most five minutes; short-window Patterns use their own shorter TTL.
- Task-relevant user-visible learning content may exist in short-lived Context or be retrieved through a future domain read Tool; it does not automatically become persistent Analytics.
- Analytics applies privacy filtering independently. Before persistence, Web and Mobile queues pass through `packages/shared/src/utils/analyticsPrivacy.ts` and do not store complete terms, words, sentences, questions, answers, prompts, transcripts, provider or backend error text, or secrets.
- Domain Evidence remains the only authoritative persisted business result.
- Context failure never fails navigation, playback, lookup, Review, or another primary product flow.

### Architecture

- UI learning flows do not directly publish Context Facts or manually assemble content-bearing learning-semantic Analytics. They call typed Capabilities and transport only output from shared privacy projectors.
- No compatibility or dual-write path remains.
- The generic Core contains no central Podcast, Review, or Lookup business switch.
- A future Agent Tool can wrap a typed Domain Capability without changing business implementation.
- Agent Tools obtain concrete arguments from explicitly validated Context fields or domain read Tools, never by parsing narration or Advanced diagnostics.
- No Agent Tool framework or speculative orchestration is introduced.

## 15. Explicit Non-Goals

- Global DOM or click interception;
- inference from labels, component names, or arbitrary Store diffs;
- Event Sourcing for the entire application;
- an untyped universal event bus;
- rebuilding real-time activity from Analytics;
- persisting Current Activity Context in a new backend store;
- exposing complete internal Fact history to Consumers;
- retaining Derived Signal as a separate Consumer layer;
- making narration the source of truth;
- building an Agent, Tool Registry, Tool Router, transport, permission system, or autonomy policy;
- continuing to support the legacy Consumer API after cutover.

## 16. Consequences and Trade-offs

### Benefits

- Consumers receive one coherent answer instead of joining three product concepts.
- New UI that reuses an existing Domain Capability inherits activity capture automatically.
- Domain success semantics remain at the boundary best able to prove them.
- Primary and companions express real concurrency instead of collapsing everything into a route.
- A future thin Agent Tool can reuse the same typed Capability while Context remains independent of any Agent design.
- Coverage can fail when a public command or Fact is unclassified instead of only detecting the disappearance of already-registered tokens.

### Costs and trade-offs

- The clean cut was a large branch-level migration and could not be integrated in a partially migrated state.
- Every domain must maintain a typed state selector and projector plus explicit command and Fact projections.
- Web Audio, Native, backend, and Store authority boundaries differ; one universal Promise rule cannot confirm success for all of them.
- Current Activity Context intentionally cannot answer long-term history or recommendation questions. Those queries remain the responsibility of Analytics and Domain Evidence.
- Formal documentation must distinguish accepted long-term direction, completed migration history, and the exact current runtime V1 contract.

## 17. Rejected Alternatives

- **Continue exposing Current Context, Event, and Signal as three Consumer models:** This leaks internal lifecycle differences and forces every Consumer to reconstruct the same answer.
- **Build a central God Reducer for generic events:** This moves business semantics away from domain owners and creates a brittle global switch.
- **Continue page-level emission with stronger review discipline:** This cannot discover a semantic operation that was never registered.
- **Infer semantics from DOM clicks or arbitrary Store diffs:** These mechanisms lack domain meaning and cannot prove success.
- **Use persistent Analytics as the real-time bus:** This violates latency, privacy, offline, and source-of-truth boundaries.
- **Dual-write old and new paths:** This introduces duplicate and reconciliation semantics without a published compatibility requirement.
- **Build a universal command, Event, or Agent framework first:** This freezes speculative abstractions before the Podcast slice proves stable repetition.

## 18. Superseded Documentation

This decision supersedes the Consumer model and migration strategy in:

- `docs/plans/2026-06-28-learning-context-automation-implementation-plan-2.md`;
- the target-architecture section of `docs/local/desktop-context-hub-v1/design.md`;
- the future-integration strategy in `docs/local/desktop-context-hub-v1/behavior-capture-audit.md`.

Those documents now serve only as pre-migration history and audit baselines. The current runtime V1 is defined by this document, root `CONTEXT.md`, and the code contract.
