# LumoraLingo Context Awareness

This context defines the language LumoraLingo uses to describe what a learner is doing, what the product has actually observed, and how another feature may safely use those observations.

## Language

**Learning Context**:
A bounded, time-sensitive description composed of Current Context and recent Context Events; Derived Behavior Signals may be calculated from those inputs. It is evidence available to a feature, not a claim about the learner's intent or ability.
_Avoid_: User state, complete user history

**Current Context**:
The latest observed state of the learner's current situation, such as the active learning surface or the playing media segment.
_Avoid_: Event, history

**Context Event**:
A versioned factual occurrence with domain meaning that cannot be recovered reliably from Current Context alone.
_Avoid_: UI event, button click, analytics row

**Derived Behavior Signal**:
A short-lived behavior pattern derived from Current Context or one or more Context Events, such as repeatedly replaying the same media segment.
_Avoid_: Diagnosis, learner intent

**Context Domain**:
The business area that defines the meaning of Current Context or a Context Event, such as Reading, Media, or Review.
_Avoid_: Page, component

**Context Producer**:
A runtime boundary that delivers observations, such as the Desktop renderer or a browser extension.
_Avoid_: Domain, consumer

**Context Source**:
A registered contributor inside a Context Producer, such as the unified player or Reading mode.
_Avoid_: Producer, page component instance

**Context Consumer**:
A feature that reads Learning Context without owning its truth, such as the Context Inspector, a voice assistant, or an LLM context assembler.
_Avoid_: Source of truth

**Context Inspector**:
The internal pixel companion that exposes Current Context, Context Events, Derived Behavior Signals, freshness, and capture gaps for development and testing.
_Avoid_: Pet store, analytics dashboard

**Context Target**:
A short-lived reference to something within the observed situation that a permitted feature may later locate or focus.
_Avoid_: Raw selector, permanent locator

**Context Capability**:
An explicitly granted class of operations over Context Targets, such as observe, focus, or act.
_Avoid_: Implicit permission
