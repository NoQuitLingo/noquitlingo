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
3. Reuse existing `@lumoralingo/api`, `@lumoralingo/shared`, and store contracts whenever possible.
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
  - Source drilldown
  - Study mode entry inside source detail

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
   - Mitigation: favor shared-domain logic in `@lumoralingo/shared` and isolate platform UI only.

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

1. Execute Wave A shell parity polish on mobile `/nav` using continue-driven routing.
2. Start Wave B theme/token convergence pass for high-traffic mobile routes.
3. Continue Wave C unified player depth improvements (loop transport + control integration).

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

### 2026-03-27 - Context audit + shell parity foundation

- Completed full web/mobile context pass for IA, route topology, theming, and feature-depth gaps.
- Added refactor blueprint at `docs/plans/2026-03-27-mobile-web-refactor-blueprint.md` to drive from-scratch parity direction.
- Rebuilt mobile `apps/mobile/app/nav.tsx` from flat module launcher into web-aligned section architecture:
  - Continue Learning (live `/api/content/continue` feed)
  - Collections
  - Source Grid
  - Study Modes
- Added continue-path normalization to map backend web-oriented paths to valid mobile routes (`reading`, `study`, podcast player/intensive, audiobook player).

### 2026-03-27 - Route orchestration follow-up (mobile)

- Added shared mobile route mapper at `apps/mobile/src/utils/mobileRouteMapper.ts` to normalize backend web-oriented routes into valid mobile routes.
- Wired source shelf open-flow to use route normalization in `apps/mobile/app/sources.tsx` (fixes `/podcast/feed/*` and query-mode route mismatches).
- Added discover source-type filter chips on mobile source library to align web discover affordance.
- Added URL-param-driven tab/source filter sync for mobile source library (`/sources?tab=...&source_type=...`) to align web discover deep-link behavior.
- Added `book_id` preselection plumbing for reading/sentence-study entry lists (`apps/mobile/src/components/UnifiedArticleListMobile.tsx`, `apps/mobile/app/sources.tsx`, `apps/mobile/app/sentence-study.tsx`) so source-open payloads land on intended book context.

### 2026-03-27 - Unified player workflow hardening slice

- Extended mobile unified player state model from text-only basket items to structured segment items (id/time/text) in `apps/mobile/app/player/[sourceType]/[contentId].tsx`.
- Added content-scoped persistence for unclear marks and study basket via AsyncStorage (`mobile:unified-player:*`) so session context survives route switches/re-entry.
- Added actionable unclear queue controls: replay-next, per-item jump/remove, and clear-all.
- Added actionable study basket controls: per-item focus jump, add-to-review, remove, and clear-basket.

### 2026-03-27 - Mobile analytics/debug baseline

- Added mobile analytics tracker utility at `apps/mobile/src/utils/analyticsTracker.ts` (batched queue + periodic flush + background flush + debug snapshot subscription).
- Initialized tracker at app bootstrap in `apps/mobile/app/_layout.tsx`.
- Added mobile analytics debug route `apps/mobile/app/performance/analytics-debug.tsx` with queue state, flush history, sample event trigger, manual flush, and server-event inspection.
- Linked analytics debug entry from `apps/mobile/app/(tabs)/stats.tsx`.
- Added first-pass instrumentation in high-frequency mobile flows (`apps/mobile/app/nav.tsx`, `apps/mobile/app/sources.tsx`, `apps/mobile/app/player/[sourceType]/[contentId].tsx`).

### 2026-03-27 - Theme convergence first pass

- Started Wave B visual convergence by shifting mobile accent system from neon-green bias to neutral editorial accents (`apps/mobile/global.css`, `apps/mobile/tailwind.config.js`).
- Updated high-traffic reading renderer CSS accent values to align with the new neutral accent baseline (`apps/mobile/src/utils/htmlGenerator.ts`).
- Updated key shell/sources/unified-player/debug icon spinner color literals to match the new accent baseline.

### 2026-03-28 - Transport + lifecycle hardening slice

- Upgraded unified player transport in `apps/mobile/app/player/[sourceType]/[contentId].tsx` with in-shell audio controls (play/pause, seek, progress) and segment replay loops for unclear/focus workflows.
- Added replay-loop state handling and automatic loop countdown completion for unclear queue replay to avoid mandatory native-player jump.
- Hardened mobile analytics tracker lifecycle in `apps/mobile/src/utils/analyticsTracker.ts` by persisting pending queue events to AsyncStorage and restoring queue state on app bootstrap.
- Added mobile screen-view tracking helper (`trackScreenView`) and wired it into high-traffic routes (`nav`, `sources`, `stats`, `reading`, `study`, `podcast/intensive`, `audiobook`, `unified player`).
- Continued theme convergence on high-frequency analytics/reading/player surfaces by replacing remaining neon-biased literals with neutral token-aligned accents.

### 2026-03-28 - Nav home layout/style uplift

- Reworked mobile `apps/mobile/app/nav.tsx` toward web-style dashboard structure with atmospheric background layers, elevated hero banner, quick-start chips, richer continue cards, and collection-first orchestration.
- Upgraded continue section from plain list cards to visual cover-style cards with mode/chapter badges, glyph identity, and progress rails to reduce visual gap versus web `/nav`.
- Introduced modular two-column tiles for `Source Grid` and `Study Modes`, and card-based `Explore Collections` rows with stacked-cover affordance for clearer IA hierarchy.

### 2026-03-28 - Nav behavior parity pass

- Extended mobile `apps/mobile/app/nav.tsx` from single-page launcher into multi-view dashboard flow (`home -> collection -> source`) to mirror web nav interaction depth.
- Wired mobile nav with source-subscription data (`subscriptions`, `shelf`, `downloads`) so collection counts and source cards are data-driven instead of static shortcuts.
- Added collection and source drill-down states with source-specific learning mode entry cards (reading/sentence, podcast/channel, audiobook/casual+timeline) for closer web parity.
- Added no-history discover suggestions block using `sourcesApi.discoverSources` for empty continue state, aligning web's discover-first guidance behavior.

### 2026-03-28 - Nav visual parity pass (mobile)

- Refined mobile `apps/mobile/app/nav.tsx` visual hierarchy to mirror web mobile semantics more closely: large section hero titles, tighter typography rhythm, and clearer badge/title/content ordering.
- Reworked no-history discover experience from static grouped lists to mixed multi-row marquee-style horizontal rails (reading/podcast/audiobook interleaved cards).
- Upgraded discover cards with source/channel labeling, visual cover-first layout, support tags, and one-tap subscribe/follow controls with refresh-on-success behavior.
- Improved source-detail study mode layout to responsive two-column cards on wider phones, aligning web's `Study Modes` grid feel.

### 2026-03-28 - Nav interaction/theme parity follow-up

- Added mobile discover-card interaction depth in `apps/mobile/app/nav.tsx`: per-card details toggle (`Details/Hide details`) with contextual summary and support tags, improving parity with web hover/preview behavior.
- Tuned nav tone palette and icon color constants toward web token mood (less neon, more neutral editorial accent balance).
- Fixed EPUB/mobile cover URL resolution in nav by normalizing relative asset paths with mobile API base URL (`resolveAssetUrl`) and catalog key mapping for both `filename` and `id`, improving source/continue cover rendering reliability.

### 2026-03-28 - Theme base + protected-cover follow-up

- Updated mobile base theme tokens in `apps/mobile/tailwind.config.js` and `apps/mobile/global.css` from dark/neon baseline to web-aligned light neutral palette (bg/text/border/accent/shadow/grid tone).
- Updated mobile tab bar shell colors in `apps/mobile/app/(tabs)/_layout.tsx` to match the new web-aligned light token direction.
- Added auth-aware image source handling in `apps/mobile/app/nav.tsx` for protected EPUB asset URLs (`/api/content/asset`) by attaching `Authorization` header when token is available, resolving a key cover-image loading blocker on mobile.
- Updated mobile reading WebView HTML style baseline in `apps/mobile/src/utils/htmlGenerator.ts` to web-aligned light neutral tokens, reducing visual mismatch between nav shell and reading detail surfaces.

### 2026-03-28 - Mobile bottom-nav parity alignment

- Reworked mobile tab structure to align with web AppTopNav mobile bottom rail semantics (6 entries): `Home`, `Library`, `Discover`, `Review`, `Stats`, `Settings`.
- Added tab wrappers for the then-current mobile IA experiment, including `apps/mobile/app/(tabs)/discover.tsx`; this approach was later superseded by the unified `Sources` tab.
- Updated mobile route mapping so backend paths (`/nav`, `/sources`, `/settings`, `/review-queue`, `/performance`) resolve to tab-contained routes, keeping bottom navigation persistent and consistent.

### 2026-04-14 - Sources IA follow-up

- The 2026-03-28 six-tab mobile navigation experiment was superseded.
- Mobile top-level navigation now mirrors web with one `Sources` workspace instead of separate `Library` and `Discover` tabs.
- `Library` and `Discover` remain only as internal states inside `apps/mobile/app/sources.tsx`, and route normalization targets the unified sources workspace.

### 2026-03-28 - Card-style parity troubleshooting closure

- Root-cause confirmed for "changes not visible" reports: NativeWind class-based alpha/conditional card-shell styling was partially ignored at runtime, and Metro cache masked updates.
- Final mitigation: moved critical card-shell visuals (surface rgba, radius, border, optional shadow/elevation) to React Native `StyleSheet` in tab-priority screens (`sources`, `review`, `stats`, `settings`).
- Validation rule added for parity work: after token/class refactors run mobile with cleared cache (`expo start --clear`) before declaring visual no-op or regression.
