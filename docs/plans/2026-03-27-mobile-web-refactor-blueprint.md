# Mobile-Web Refactor Blueprint (Context Pass)

Last updated: 2026-03-27

## 1. Refactor North Star

Rebuild mobile toward web parity with three non-negotiable outcomes:

1. Mobile information architecture follows web mental model (`Continue Learning -> Collections -> Source Grid -> Study Modes`).
2. Mobile route orchestration and workflow depth are web-compatible for core learning loops (reading, sentence study, podcast/audiobook intensive).
3. Mobile visual language converges to the same design direction as web (token-driven neutral editorial look), while preserving native ergonomics.

## 2. Context Findings (Current Gap Reality)

### 2.1 Shell and Route Topology

- Web uses a single top-level dashboard orchestration at `/nav` with deep source drilldown and continue routing.
- Mobile currently mixes `/nav` and `(tabs)` wrappers, plus route aliases, creating split navigation behavior.
- Several mobile top-level routes are wrappers around tabs (`reading/index`, `podcast/index`, `audiobook/index`, `review-queue`, `performance`, `voice`), not first-class orchestrated surfaces.

### 2.2 Feature Depth

- Web unified player includes stronger learning workflows (basket, unclear loop, replay patterning, control depth).
- Mobile unified player now has baseline support but still lags on loop transport behavior and integrated controls.
- Source lifecycle parity exists on mobile but visual and orchestration quality remains below web.

### 2.3 Visual System

- Web theme is editorial neutral (Monochrome Library).
- Mobile theme is still cyber-neon and dark-biased across many screens.
- Theming drift amplifies perceived product drift, even where APIs and logic are shared.

## 3. Target Architecture Decisions

### 3.1 Navigation Contract

- Keep `/nav` as the mobile command center and match web section hierarchy.
- Keep `(tabs)` routes as compatibility containers during transition, but reduce new feature investment in tab wrappers.
- Continue cards must resolve to mobile-native route shapes even when backend returns web-style paths.

### 3.2 Route and Workflow Contract

- Continue route mapping on mobile must normalize backend paths:
  - `/reading?source_id=...` -> `/reading/:source_id`
  - `/sentence-study?source_id=...` -> `/study/:source_id`
  - `/podcast/feed/:feedId?resume_episode=:ep` -> `/podcast/player?episodeId=:ep`
  - `/player/podcast/:episodeId` and audiobook player routes remain canonical
- Source lifecycle remains under `/sources` and continues using shared `sourcesApi` contracts.

### 3.3 Design System Contract

- Move mobile toward web token semantics in phased slices:
  1. Structure and hierarchy first (spacing, sectioning, card semantics).
  2. Replace hardcoded neon accents with token-driven neutral accents.
  3. Converge typography and surface depth conventions.

## 4. Execution Waves

### Wave A - Shell + IA Foundation

Scope:

- Rebuild mobile `/nav` into sectioned dashboard aligned to web structure.
- Add continue-learning feed based on `/api/content/continue` and mobile path normalization.
- Keep legacy routes functioning (no route removals in this wave).

Exit:

- Mobile home no longer behaves as a flat launcher grid.

### Wave B - Theme Convergence Foundation

Scope:

- Align mobile token usage with web semantic palette strategy.
- Remove first batch of hardcoded neon color literals in high-traffic routes (`nav`, `sources`, `reading`, `podcast`, `audiobook`).

Exit:

- Mobile shell and high-traffic pages no longer appear as a separate product family.

### Wave C - High-Frequency Flow Depth

Scope:

- Continue parity upgrades for source shelf/open flow and player interaction depth.
- Lift intensive listening parity for replay loop behavior and in-shell controls.

Exit:

- Daily learning flows can be completed without dropping to web for advanced actions.

### Wave D - Observability + Settings Parity

Scope:

- Mobile analytics tracker debug and flush visibility.
- Settings depth alignment for playback, transcription, and intensive-learning controls.

Exit:

- Mobile behavior is measurable, diagnosable, and configurable at web-equivalent baseline.

## 5. Verification Gates per Wave

1. Route correctness: continue cards and source entries always open valid mobile routes.
2. Contract integrity: shared API/store interfaces reused; no ad-hoc backend drift.
3. Cross-platform smoke: Android + iOS manual checks on target workflows.
4. Regression safety: reading/sentence-study/podcast/audiobook/review remain functional.

## 6. Immediate Next Build Steps

1. Complete Wave A polish for `/nav` (loading/empty/error details and card behavior checks).
2. Start Wave B token pass on `/sources` to reduce visual drift from web.
3. Continue unified player Wave C tasks (loop transport and integrated control depth).

## 7. Progress Snapshot

- Wave A foundation in progress: `/nav` now uses sectioned IA + continue feed + route normalization.
- Wave B first pass in progress: mobile accent system shifted toward neutral editorial baseline; high-traffic shell colors started migration.
- Wave C in progress: unified player gained persisted unclear/basket workflow plus integrated collocation-level control; in-shell multi-loop transport remains open.
- Wave D baseline started: mobile analytics tracker + debug route + initial event instrumentation are now available.
