# Mobile-Web Parity Plan (2026-03-27)

## 1. Purpose

Bring mobile capability and product depth closer to web in incremental, shippable phases.

Primary target:

- Achieve >= 85% feature parity for core learning workflows.
- Reach experience consistency in high-frequency flows (reading, sentence study, podcast/audiobook intensive learning, source subscription).

## 2. Current State (Gap Snapshot)

Based on repository comparison:

- Web has stronger system-level orchestration across routes, source discovery/subscription, unified player depth, analytics observability, and debug tooling.
- Mobile has core learning paths available, but several modules are simplified and lack web-level orchestration.

High-impact gaps:

1. **Content Source Subscription System** (discover/subscription/shelf/download orchestration)
2. **Unified Player Advanced Workflow** (study basket, unclear marks, focus replay, subtitle offset, richer controls)
3. **Analytics + Debug Observability** (tracker queue/flush visibility, operational diagnostics)
4. **Settings Depth** (advanced playback/transcription/learning controls)
5. **Voice Lab Depth** (multi-provider, multi-subtab testing capabilities)

## 3. Scope

### In Scope

- Mobile parity for source subscription lifecycle
- Mobile parity for intensive listening/player workflow
- Mobile analytics tracker and debug visibility
- Mobile settings alignment for key learning and transcription behavior
- High-value UX consistency improvements

### Out of Scope (for this plan)

- Full pixel-perfect parity with web
- Backend contract redesign (unless parity work proves unavoidable)
- Non-core experiments unrelated to learning retention or completion

## 4. Delivery Principles

1. Ship in small, independent increments; avoid big-bang rewrites.
2. Prioritize system capabilities before polish.
3. Reuse existing `@nce/api`, `@nce/shared`, and store contracts whenever possible.
4. Preserve existing mobile stability in reading/podcast/audiobook flows while layering parity.
5. Treat each phase as releasable.

## 5. Phased Roadmap

## Phase 0 - Baseline and Alignment (Week 1)

Objective: establish a measurable parity baseline and implementation structure.

Deliverables:

- Mobile-vs-web parity matrix (routes, API coverage, interaction depth, settings, debug tools)
- Module ownership and dependency map
- Prioritized backlog with P0/P1/P2 labels
- Verification checklist template for each parity release

Exit Criteria:

- Team can answer: what is missing, what is next, what is blocked.

## Phase 1 - Content Source Subscription Parity (Weeks 2-4)

Objective: mobile supports the same core source lifecycle as web.

Deliverables:

- Mobile source discovery/listing experience
- Subscription/unsubscription flow parity
- Shelf integration by subscribed source
- Download status and entry flow consistency
- Nav information architecture uplift toward:
  - Continue Learning
  - Collections
  - Source Grid
  - Study Modes

Exit Criteria:

- User can complete end-to-end path on mobile:
  discover source -> subscribe -> access content -> continue learning.

## Phase 2 - Unified Player Advanced Parity (Weeks 5-8)

Objective: mobile intensive learning/player closes highest learning-impact gaps.

Deliverables:

- Unified player capability envelope on mobile for podcast/audiobook
- Study basket support (lookup/bookmark/unclear workflows)
- Focus replay behavior
- Subtitle offset controls
- Collocation level consistency
- Navigation and session continuity improvements

Exit Criteria:

- Intensive mode on mobile supports the major web learning interactions needed for repeated comprehension practice.

## Phase 3 - Analytics, Debug, and Settings Parity (Weeks 9-10)

Objective: make mobile behavior measurable, debuggable, and configurable.

Deliverables:

- Mobile analytics tracker (batched events + retry + lifecycle-safe flush)
- Core event coverage for reading/sentence-study/podcast/player/review
- Lightweight mobile debug view for tracker state and recent flush history
- Settings expansion for key web-aligned controls:
  - playback behavior
  - transcription provider controls
  - focus/intensive learning toggles

Exit Criteria:

- Mobile release can be evaluated with actual usage data and basic diagnostics.

## Phase 4 - Experience Unification and Hardening (Ongoing)

Objective: remove visible quality gaps and improve resilience.

Deliverables:

- Reading list/search/recommendation consistency improvements
- Weak-points interaction and filtering parity uplift
- Voice Lab depth increase (incremental)
- Performance and reliability hardening:
  - long-list rendering
  - weak network recovery
  - app background/foreground audio-state correctness

Exit Criteria:

- Most high-frequency flows feel consistent across web and mobile for daily use.

## 6. Priority Backlog (Opportunity-Driven)

### P0 (Do First)

1. Source subscription lifecycle on mobile
2. Unified player advanced learning capabilities

### P1 (Do Next)

1. Analytics tracker + mobile debug visibility
2. Settings center advanced controls

### P2 (Do Continuously)

1. Voice Lab depth parity
2. UX polish and interaction consistency
3. Quality/performance hardening

## 7. Milestones

- **M1**: parity matrix + execution backlog complete (end of Phase 0)
- **M2**: source subscription lifecycle shipped on mobile (end of Phase 1)
- **M3**: unified intensive player parity milestone shipped (end of Phase 2)
- **M4**: analytics + debug + settings baseline complete (end of Phase 3)
- **M5**: rolling hardening and UX convergence (Phase 4 ongoing)

## 8. Definition of Done (Per Phase)

Every phase must satisfy all of the following:

1. **Functional**: target workflows are complete and usable end-to-end.
2. **Contract**: mobile uses stable shared API/store contracts; no silent divergence.
3. **Quality**: verified on iOS and Android for core scenarios.
4. **Observability**: critical actions produce expected telemetry (from Phase 3 onward).
5. **Regression**: no major regressions in reading, sentence study, review queue, podcast, audiobook.

## 9. Risks and Mitigation

1. **Scope creep**
   - Mitigation: enforce P0/P1/P2 gate; polish only after capability closure.

2. **Feature drift between platforms**
   - Mitigation: maintain living parity matrix and route/API mapping review.

3. **Mobile runtime complexity (audio/lifecycle/network)**
   - Mitigation: add phase-end hardening checklist and targeted scenario tests.

4. **Hidden dependency on web-only assumptions**
   - Mitigation: favor shared-domain logic in `@nce/shared` and isolate platform UI only.

## 10. Operating Rhythm

- Weekly parity review: track gap-closure rate, blockers, release risk.
- Bi-weekly shippable increment: each cycle must close at least one top-priority gap.
- Phase-end retrospective: update matrix, reprioritize backlog, define next execution window.

## 11. Success Metrics

1. Route/module parity coverage against web baseline
2. Mobile completion rates in target workflows (reading, intensive listening, review)
3. Reduced mobile-only support/debug incidents
4. Increased feature usage in newly added parity modules

## 12. Next Immediate Actions

1. Freeze Phase 0 parity matrix as a tracked artifact.
2. Start Phase 1 implementation slice for source discovery + subscribe + shelf entry.
3. Define Phase 2 technical design for mobile unified player capability envelope.

## 13. Execution Log

### 2026-03-27 - Phase 0/1 kickoff completed

- Added tracked parity matrix baseline at `docs/plans/2026-03-27-mobile-web-parity-matrix.md`.
- Delivered initial mobile source lifecycle route at `apps/mobile/app/sources.tsx`.
- Connected route into mobile shell/nav via `apps/mobile/app/_layout.tsx` and `apps/mobile/app/nav.tsx`.
- Included discover/search/subscribe/unsubscribe/shelf/open/download baseline plus verify/remove controls and download-status polling.
- Added Phase 2 MVP design spec at `docs/plans/2026-03-27-mobile-unified-player-phase2-design.md`.

### 2026-03-27 - Phase 2 MVP baseline delivered

- Replaced unified player redirect shell with an interactive container at `apps/mobile/app/player/[sourceType]/[contentId].tsx`.
- Added source-scoped subtitle offset and unclear replay settings in shared settings store (`packages/store/src/modules/settings/types.ts`, `packages/store/src/modules/settings/store.ts`).
- Added initial study basket / unclear marks / focus replay jump workflow in unified player shell.
- Kept legacy players compatible and added initial seek handoff (`startAt`) in `apps/mobile/app/podcast/intensive.tsx` and `apps/mobile/app/audiobook/[bookId].tsx`.
