# LumoraLingo Current Activity Context

This file defines the language LumoraLingo uses to describe what a learner is doing now, what has just been confirmed, and how another feature may safely consume that description.

**Architecture status:** This is the running V1 vocabulary and Consumer contract. The clean-cut migration in `docs/plans/2026-08-24-current-activity-context-architecture.md` has landed; legacy Current Context, Context Event, Derived Behavior Signal, and generalized Activity Behavior APIs have been removed.

## Consumer Language

**Current Activity Context**:
The single bounded, time-sensitive Consumer read model. Its two temporal sections are `ongoing` (“what is happening now?”) and `recent` (“what was just confirmed?”). It does not own product truth or complete history.
_Avoid_: Learning history, business source of truth, collection of independent Context/Event/Signal products

**Ongoing Activity**:
The current set of continuing activities. The contract retains one primary attention owner plus bounded concurrent companions so Consumers can distinguish foreground work from relevant background work; the default UI presents them together under “正在进行”.
_Avoid_: Recent action, event log, list of every running process

**Primary Activity**:
The structural role of the Ongoing Activity that currently owns foreground attention, such as reading an article. This is a machine-selection role, not a default UI section.
_Avoid_: Only active process, user-facing architecture label

**Companion Activity**:
The structural role of an Ongoing Activity that remains relevant without owning foreground attention, such as Podcast playback while the learner reads. The default UI renders it as a background row under “正在进行”.
_Avoid_: Hidden state, second primary activity, separate default UI section

**Recent Activity Item**:
One bounded, expiring entry under `recent`. It is either a Recent Action or a Recent Pattern. The default UI presents both together under “刚刚发生”; technical type names and payloads belong only in advanced diagnostics.
_Avoid_: Persistent history, analytics event, generalized Behavior

**Recent Action**:
A single authoritative operation that has succeeded and remains briefly relevant, such as changing playback rate or opening contextual lookup.
_Avoid_: Button click before success, inferred intent, multi-Fact pattern

**Recent Pattern**:
A deterministic, short-lived result derived from multiple confirmed Activity Facts, such as replaying the same segment three times within forty seconds.
_Avoid_: Diagnosis, inferred ability, fake single action

**Activity Narration**:
An ephemeral readable projection used by the Inspector bubble or accessibility surfaces. It is generated from Ongoing Activity or a Recent Activity Item and is not retained as a second activity history.
_Avoid_: Source of truth, stored activity record, separate “Recent Activity” list

**Context Consumer**:
A feature that reads Current Activity Context without owning its truth, such as the Context Inspector or a future Agent context assembler.
_Avoid_: Domain authority, Fact publisher

**Context Inspector**:
The internal pixel companion. Its default view contains only “正在进行” and “刚刚发生”. Producer, source, Fact, projection, pattern, payload, freshness, drop, and sanitizer details belong in Advanced diagnostics.
_Avoid_: Raw architecture fields in the default view, analytics dashboard, persistent history

## Internal Runtime Language

**Activity Fact**:
A bounded, confirmed semantic occurrence retained internally because it cannot be recovered reliably from latest domain state alone. A Fact declares whether it projects to a Recent Action, feeds a Pattern, does both, or remains diagnostic. Running V1 expires the internal Fact ring after at most five minutes.
_Avoid_: DOM event, unconfirmed button click, analytics row, Consumer-facing product layer

**Pattern Reducer**:
A deterministic reducer that evaluates bounded Activity Facts and emits expiring Recent Patterns. Pattern lifecycles remain distinct from single-action lifecycles even though both appear in the Consumer `recent` list.
_Avoid_: Central business reducer, diagnosis, learner intent

**Context Domain**:
The business area that owns the meaning and success boundary of an activity, such as Podcast, Reading, Lookup, or Review.
_Avoid_: Page, component, route

**Observable Domain Capability**:
A UI-independent typed domain operation that owns its authoritative success boundary and naturally updates domain state or confirmed Activity Facts. UI, shortcuts, native adapters, and future thin tool wrappers call the same capability.
_Avoid_: UI-owned mutation, Context emitter, universal Agent framework

**Activity Projector**:
A domain-owned projection from authoritative state and recent confirmed Facts into Ongoing Activity, Recent Actions, and Recent Patterns.
_Avoid_: Central God reducer, source of truth

**Context Producer**:
A runtime boundary that delivers activity contributions and Facts, such as the Desktop renderer or a future external client.
_Avoid_: Domain, Consumer

**Context Source**:
A stable registered contributor inside a Context Producer, such as Podcast playback or Reading mode. Source identity supports provenance, freshness, replacement, and cleanup.
_Avoid_: DOM node, transient component instance

## Persistence Boundary

**Domain Evidence** remains the authoritative persisted result of ordinary business operations, such as Review transitions, mastery state, or playback progress.

**Analytics** is an independent, privacy-filtered persistent behavior stream. Its Web/Mobile persistence boundary keeps identifiers, counters, timing, enums, and controlled error codes while dropping full learning content, provider/backend messages, and secrets. It is not Current Activity Context and must not be used to reconstruct real-time activity.

**Legacy Learning Context** refers only to the removed pre-migration package/API and historical documents. Do not restore it or introduce Current Context, Context Event, Derived Behavior Signal, `recentBehaviors`, or generalized Activity Behavior as separate Consumer products.
