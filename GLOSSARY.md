# LumoraLingo Domain Language

This file defines LumoraLingo's Current Activity vocabulary and the shared language for libraries, imported content, reading review, and audio learning.

**Current Activity architecture status:** The Current Activity sections describe the running V1 vocabulary and Consumer contract. The clean-cut migration in `docs/plans/2026-08-24-current-activity-context-architecture.md` has landed; legacy Current Context, Context Event, Derived Behavior Signal, and generalized Activity Behavior APIs have been removed.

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

## Library Language

**Library**:
The single user-facing entry point for learning content the learner owns, imports, follows, or can resume. It is navigation and presentation, not one cross-domain storage model.
_Avoid_: Sources page, generic all-media repository, backend source directory

**Library Category**:
One domain-owned section of Library: Books, Audiobooks, Podcasts, or Comics. A Category routes to that domain's complete hub and authority.
_Avoid_: Source type, user collection, partial Home subview

**Library Item**:
A domain-owned book, audiobook edition, podcast, or comic shown in its Library Category. Its identity and behavior remain defined by the owning domain.
_Avoid_: Universal cross-media entity, source origin

**Source**:
The origin or acquisition channel for a Library Item, such as an uploaded file, server folder, operator catalog, or RSS feed. Source belongs in add/manage flows and provenance metadata; it is not a top-level product destination or a synonym for content.
_Avoid_: Library, Library Category, Library Item

**Collection**:
A user- or system-defined grouping within one Library Category, such as a book collection. The four top-level Library sections are Categories, not Collections.
_Avoid_: Library Category, backend source directory

## Imported Content Language

**Library Entry**:
One account's inclusion of an imported Library Item in its private library. Separate accounts can have separate Entries for the same content without sharing personal learning records.
_Avoid_: Stored file, upload attempt, shared access grant

**Source File**:
An accepted original file underlying imported content, such as an EPUB, comic archive, audiobook recording, or supplied subtitle. It is distinct from the acquisition Source and from a processed reading representation.
_Avoid_: Library Entry, book artifact, temporary upload chunk

**Book Artifact**:
A versioned, preprocessed representation of a particular book used to present its structure and readable content. It excludes a learner's progress, notes, and review history.
_Avoid_: Original book file, library listing, disposable copy

**Prepared Image Asset**:
A reader-visible image or comic page extracted from a particular book revision. Its identity belongs to that content revision, not to the device or person viewing it.
_Avoid_: Screenshot, arbitrary archive entry, library membership

**Bulk Import**:
An explicit operation that adds a selected set of source files to a specified account's library. Merely placing files in a folder is not a Bulk Import.
_Avoid_: Folder watching, library refresh, parser upgrade

## Reading Review Language

**Reading Review**:
Contextual review of due words, phrases and whole sentences in the full original reader, with one result per completed target. It is distinct from ordinary Reading and Sentence Study, which may enroll targets without being review attempts.
_Avoid_: Separate Sentence/Article grading modes, flashcard rounds, whole-chapter grade

**Review Target**:
One account's word, phrase or whole sentence in an exact canonical Unit and sentence position, with its own review schedule. Kind and normalized lexical identity distinguish a word from its containing phrase or sentence; repeated occurrences of the same lexical target in that sentence do not create extra targets.
_Avoid_: Global vocabulary item, visual highlight occurrence, aggregate Reading Item

**Review Attempt**:
One admitted review of a target for a particular due cycle and material revision, with retained assistance evidence and at most one accepted completion. Skipping, navigating or leaving is not completion.
_Avoid_: Reading visit, fixed-size round, ordinary Study observation

**Review Help Evidence**:
A retained fact that assistance was admitted for a particular target attempt, classified by what it reveals about that target. It is not the conversation text, a request that failed before disclosure, or proof the learner perceived the content.
_Avoid_: Lookup count, streamed text chunk, analytics event, self-rating

**Target Completion**:
The single accepted, immutable result of an explicitly completed attempt, estimated from its strongest admitted assistance and used with that target's scheduling history. It is an assistance-based estimate, not proof of knowledge or automatic global mastery.
_Avoid_: Continue navigation alone, bulk success, Mark Known

**Target Origin**:
Preserved lineage connecting a target to its original Sentence or Reading records and their historical state. Multiple origins can explain one target without becoming additional grading owners.
_Avoid_: Duplicate target, replacement history, second schedule

**Historical Sentence Review Item**:
An earlier sentence-level review record that could group several lexical highlights under one schedule. Its original evidence and results remain history, not an active alternative to target review.
_Avoid_: Current Review Target, deleted record, ordinary Sentence Study observation

**Historical Reading Review Item**:
An earlier Unit-level aggregate of lookup evidence with a shared review schedule and sessions. Its original rows, progress and results remain historical provenance, not current target attempts or help disclosures.
_Avoid_: Current chapter review owner, independently graded lexical target, deleted history

## Dictionary Language

**Linked Dictionary**:
A dictionary registered from the learner's local files, together with its accompanying resources. It remains distinct from an online dictionary service and from the learner's vocabulary records.
_Avoid_: Uploaded dictionary, cloud source, compiled server artifact

**Dictionary Presentation**:
One dictionary's entry as offered to the learner, including its local media and publisher-provided interactions. It is not a new source of learning records or a promise that every publisher dependency is available.
_Avoid_: Definition text alone, normalized senses, arbitrary application extension

## Audio Learning Language

**Audiobook Edition**:
A particular recording and reading order of a book. Two recordings of the same literary work are different Editions, even when their titles match.
_Avoid_: Literary work, podcast show, downloaded copy

**Audiobook Chapter**:
An ordered listening unit within an Audiobook Edition, which may be a complete audio file or a bounded part of one. Its identity is independent of its current position in the chapter list.
_Avoid_: Podcast episode, array index, audio file

**Audiobook Subscription**:
A learner's membership in an RSS audiobook's library entry, including interest in published chapter updates. It does not imply an audio download or automatic transcription.
_Avoid_: Download, shared library ownership

**Device Download**:
An explicit copy of audio and its retained offline context on one device. A copy on a server or another device is not this device's Download.
_Avoid_: Subscription, disposable read cache, server mirror

**Audio Revision**:
A particular version of the audio bytes underlying a Chapter or episode. A matching URL, title, or duration alone does not prove a matching Revision.
_Avoid_: Feed refresh time, transcript revision, chapter order

**Prepared Transcript**:
Retained, time-aligned text associated with an Audio Revision. Realtime captions are not automatically a Prepared Transcript.
_Avoid_: Live CC, transcription job, book text without audio alignment

**Listen**:
Continuous playback of an audiobook or podcast, optionally accompanied by prepared text. It is distinct from deliberate sentence-level practice.
_Avoid_: Source type, download mode

**Intensive Listening**:
Transcript-backed practice using replay, masked or visible text, lookup, and learning selections. It describes how a learner studies audio, not whether that audio came from a podcast or an audiobook.
_Avoid_: Podcast-only mode, separate Focus mode, Live CC
