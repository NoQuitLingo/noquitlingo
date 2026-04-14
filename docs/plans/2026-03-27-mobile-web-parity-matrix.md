# Mobile-Web Parity Matrix (Phase 0 Baseline)

Last updated: 2026-03-28 (card-style parity troubleshooting closure + RN StyleSheet shell stabilization)

## 1) Route and Capability Coverage

| Domain                                            | Web Status                                                                     | Mobile Status                                                                                                                                                                                 | Gap Level | Notes                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------- |
| Navigation Home (`/nav`)                          | Dynamic IA (continue, collections, source drilldown, source-level study modes) | Sectioned IA + multi-view dashboard (`home/collection/source`) + no-history discover rail + discover card detail interactions + auth-aware protected cover loading + tab-contained home route | Medium    | Continue micro-animation and edge-case visual parity                       |
| Source Subscriptions (`/sources`)                 | Full discover/subscription/shelf/download orchestration                        | Unified `Sources` tab with internal discover/library states + shared source screen                                                                                                            | Medium    | Card shell stabilized via RN StyleSheet; continue interaction-depth uplift |
| Reading List + Reading Detail                     | Mature list + reading renderer and continuity contracts                        | Present via shared list + mobile reading route                                                                                                                                                | Medium    | Keep continuity and source orchestration aligned                           |
| Sentence Study                                    | Mature web flow + renderer contracts                                           | Present with mobile route and study page                                                                                                                                                      | Medium    | Needs consistency polish and debug coverage                                |
| Podcast Discover/Detail/Playback                  | Deep web ecosystem + intensive mode                                            | Present with mobile playlist/opml/player flows                                                                                                                                                | Medium    | Advanced intensive parity remains                                          |
| Audiobook Library/Player                          | Mature with timeline/casual mode contracts                                     | Present with mobile routes                                                                                                                                                                    | Medium    | Align advanced controls and continuity details                             |
| Unified Player (`/player/:sourceType/:contentId`) | Rich learning interactions                                                     | Mobile route with in-shell transport + persistent workflows                                                                                                                                   | Medium    | Continue control polish and edge-case hardening                            |
| Weak Points                                       | Full dashboard + filtering/sorting                                             | Mobile weak-points route present                                                                                                                                                              | Low       | Mostly parity-positive, keep UI/filters aligned                            |
| Voice Mode                                        | Mature web workflow                                                            | Mobile voice route present                                                                                                                                                                    | Medium    | Verify provider parity and diagnostics depth                               |
| Voice Lab                                         | Multi-provider and richer subtab coverage                                      | Basic mobile lab route present                                                                                                                                                                | Medium    | Phase 4 incremental depth                                                  |
| Settings                                          | Rich control center                                                            | Mobile settings simplified                                                                                                                                                                    | High      | Card shell stabilized via RN StyleSheet; feature-depth still pending       |
| Review Debug + Memory Debug                       | Web debug routes and data views                                                | Mobile debug routes present                                                                                                                                                                   | Medium    | Extend observability beyond review debug                                   |
| Analytics Tracker Debug                           | Dedicated web tracker queue/flush debug                                        | Mobile debug route + persisted tracker queue                                                                                                                                                  | Medium    | Expand module-level event coverage                                         |

## 2) API/Contract Usage Baseline

| Contract Surface                                        | Web Usage                               | Mobile Usage                                           | Gap                         |
| ------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------ | --------------------------- |
| `/api/content/continue`                                 | Dashboard continue cards and routing    | Used by mobile `/nav` continue section                 | Medium (route depth varies) |
| `sourcesApi` (`discover/subscriptions/shelf/downloads`) | Fully used in `SourceSubscriptionsView` | Newly introduced usage in `app/sources.tsx`            | Medium (initially closed)   |
| `sourcesApi.openItem` route payload                     | Web opens native web routes directly    | Normalized to mobile route shapes                      | Medium (mostly closed)      |
| `content/player` unified entry                          | Strong web usage                        | Route available, in-shell transport added              | Medium                      |
| Analytics endpoints (`/api/analytics/*`)                | Web tracker + debug coverage            | Mobile tracker + debug + queue persistence             | Medium                      |
| Shared stores/settings semantics                        | Broad web controls                      | Partial on mobile + light-theme token baseline aligned | Medium                      |

## 3) Ownership and Dependency Map

- Mobile app shell/routes: `apps/mobile/app/`
- Mobile feature UI modules: `apps/mobile/src/components/`
- Shared domain hooks/utils: `packages/shared/src/`
- Shared API contracts: `packages/api/src/endpoints/`
- Shared settings/state semantics: `packages/store/src/`
- Backend content/source orchestration: `app/api/routers/content_interfaces/`, `app/api/routers/content_interfaces/source_subscriptions.py`

## 4) Prioritized Backlog (P0/P1/P2)

### P0

1. Source subscription lifecycle on mobile (discover -> subscribe -> shelf -> open)
2. Unified player advanced learning workflows on mobile (study basket, unclear marks, focus replay, subtitle offset)

### P1

1. Mobile analytics tracker + flush lifecycle safety
2. Mobile debug view for analytics queue and recent flush history
3. Settings center expansion (playback/transcription/intensive-learning toggles)

### P2

1. Voice Lab depth parity (provider/subtab parity)
2. UX consistency and navigation IA convergence
3. Performance and lifecycle hardening (audio/background/network recovery)

## 5) Parity Release Verification Checklist Template

Use this checklist in each parity increment PR:

- Scope
  - [ ] One explicit parity gap targeted and documented
  - [ ] No backend contract drift introduced
- Functional
  - [ ] End-to-end workflow succeeds on mobile for target module
  - [ ] Core error/empty/loading states handled
- Contract
  - [ ] Uses shared `@lumoralingo/api` and `@lumoralingo/shared` surfaces where applicable
  - [ ] Route/query parameter behavior matches contract expectations
- Quality
  - [ ] Manual check on Android
  - [ ] Manual check on iOS
  - [ ] No major regression in reading/sentence-study/review/podcast/audiobook
- Observability
  - [ ] Critical interactions emit expected telemetry (Phase 3 onward)
  - [ ] Debug affordance exists for new telemetry when applicable

## 6) Blockers and Open Questions Register (Initial)

- Open: unify mobile nav IA with web `/nav` without destabilizing existing tab behavior
- Open: confirm mobile-first UX for source shelf with mixed `native/derivable` mode capabilities
- Open: define minimum viable advanced player parity slice for Phase 2 kickoff
