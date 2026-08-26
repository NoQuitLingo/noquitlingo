# Mobile-Web Functional Parity Action Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Close the highest-impact functional gaps between the mobile app and the web app, prioritizing workflow completeness over visual parity.

**Architecture:** Both platforms already share most backend contracts and major route coverage, so the safest path is targeted parity work on top of the current mobile shell rather than structural rewrites. The main strategy is to close account/source/workflow gaps first, then align deeper supporting surfaces such as Weak Points and Voice.

**Tech Stack:** Expo Router, React Native, React Router, Zustand (`@lumoralingo/store`), shared hooks in `@lumoralingo/shared`, shared API clients in `@lumoralingo/api`, FastAPI backend contracts.

---

## Current Assessment

This assessment is based on direct comparison of current route entry points and feature surfaces in:

- Web: `apps/web/src/App.tsx` and related views/components
- Mobile: `apps/mobile/app/_layout.tsx`, `apps/mobile/app/(tabs)/_layout.tsx`, and feature screens under `apps/mobile/app/`

### Broadly Aligned Areas

- Auth baseline: both platforms have login and registration.
- Home/nav baseline: both platforms provide continue-learning and collection-based entry.
- Reading: both platforms support reading detail, lookup, collocations, and study-related word actions.
- Sentence Study: both platforms support article selection and the staged study flow.
- Review Queue: both platforms support queue, rating, random review, and help/context behavior.
- Podcast baseline: both platforms support library, detail, downloads, favorites, playlists, and OPML import/export.
- Audiobook baseline: both platforms support library and player routes.
- Stats baseline: both platforms support performance/stats and debug entry points.
- Weak Points baseline: both platforms expose a weak-points screen.

### Highest-Value Gaps Confirmed In Code

1. Web multi-account and backend-binding workflow is not matched on mobile.
2. Web source-management flow is deeper than mobile, especially for source-specific orchestration.
3. Weak Points is shallower on mobile because context/sample expansion is missing.
4. Voice Mode is product-diverged: web supports content-source-based learning, mobile is scenario-only roleplay.
5. Voice Lab is richer on web, but this is lower priority than core learning workflow parity.
6. Mobile has local notification/reminder capability that web does not expose.

---

## Evidence Baseline

### Route Shells

- Web routes: `apps/web/src/App.tsx:129-399`
- Mobile routes: `apps/mobile/app/_layout.tsx:123-167`
- Web top-level nav tabs: `apps/web/src/components/layout/appTopNavConfig.ts:13-28`
- Mobile tab shell: `apps/mobile/app/(tabs)/_layout.tsx:17-97`

### Account/Auth

- Web login/backend binding: `apps/web/src/views/auth/LoginPage.tsx:112-215`
- Web account switch/remove/add UI: `apps/web/src/components/layout/AppTopNav.tsx:228-332`
- Web add-account entry: `apps/web/src/components/layout/AppTopNav.tsx:440-555`
- Mobile login: `apps/mobile/app/auth/login.tsx:13-35`

### Source Management

- Web source management: `apps/web/src/views/SourceSubscriptionsView.tsx:65-125`, `1150-1223`
- Web source-specific podcast surface: `apps/web/src/views/SourceSubscriptionsView.tsx:1183-1191`
- Mobile source management: `apps/mobile/app/sources.tsx:200-251`, `780-999`

### Weak Points

- Web weak-points expansion and sample contexts: `apps/web/src/views/WeakPointsView.tsx:36-44`, `428-445`, `502`
- Mobile weak-points baseline: `apps/mobile/app/weak-points.tsx:52-57`, `152-219`

### Voice

- Web Voice Mode shell: `apps/web/src/views/VoiceMode.tsx:6-40`
- Web content-source switching in voice workflow: `apps/web/src/components/voice/NegotiationInterface.tsx:958-1077`
- Mobile Voice Conversation V1 flow: `apps/mobile/src/features/voice/screens/VoiceScreen.tsx`
- Web Voice Lab: `apps/web/src/views/VoiceLab.tsx:33-89`, `152-260`
- Mobile Voice Lab: `apps/mobile/src/features/voice/screens/VoiceLabScreen.tsx`

### Settings / Platform-Specific Capability

- Web desktop/runtime-oriented settings: `apps/web/src/views/SettingsPage.tsx:28-32`, `415-483`, `1220-1276`
- Mobile notifications/reminders: `apps/mobile/app/settings.tsx:196-212`, `512-516`

---

## Functional Parity Matrix (2026-04-14)

| Area                              | Web      | Mobile   | Status              | Recommended Action                                |
| --------------------------------- | -------- | -------- | ------------------- | ------------------------------------------------- |
| Auth baseline                     | Complete | Complete | Aligned enough      | No immediate action                               |
| Multi-account + backend binding   | Complete | Missing  | Gap                 | P0                                                |
| Home/nav baseline                 | Complete | Complete | Aligned enough      | Regression checks only                            |
| Source discovery/library baseline | Complete | Complete | Aligned enough      | Incremental follow-up                             |
| Source-management depth           | Complete | Partial  | Gap                 | P0                                                |
| Reading                           | Complete | Complete | Mostly aligned      | Keep stable                                       |
| Sentence Study                    | Complete | Complete | Mostly aligned      | Keep stable                                       |
| Review Queue                      | Complete | Complete | Mostly aligned      | Keep stable                                       |
| Stats/performance baseline        | Complete | Complete | Mostly aligned      | Keep stable                                       |
| Weak Points depth                 | Complete | Partial  | Gap                 | P1                                                |
| Podcast baseline                  | Complete | Complete | Mostly aligned      | Keep stable                                       |
| Audiobook baseline                | Complete | Complete | Mostly aligned      | Keep stable                                       |
| Voice Mode product behavior       | Complete | Diverged | Gap                 | P1                                                |
| Voice Lab depth                   | Complete | Reduced  | Gap                 | P2                                                |
| Notifications/reminders           | Missing  | Complete | Mobile-only feature | Document and decide whether web needs counterpart |

---

## Priority Order

### P0

1. Multi-account and backend-binding parity on mobile.
2. Source-management depth parity on mobile.

### P1

1. Weak Points depth parity on mobile.
2. Voice Mode product alignment decision and first implementation slice.

### P2

1. Voice Lab depth parity.
2. Policy decision on whether web needs reminder/notification counterpart.

---

## Task 1: Add Multi-Account And Backend-Binding Workflow To Mobile

**Files:**

- Modify: `apps/mobile/app/auth/login.tsx`
- Modify: `apps/mobile/app/_layout.tsx`
- Modify: `apps/mobile/app/settings.tsx`
- Modify: `apps/mobile/src/lib/platform-init.ts`
- Reference: `apps/web/src/views/auth/LoginPage.tsx:112-215`
- Reference: `apps/web/src/components/layout/AppTopNav.tsx:228-332`
- Reference: `apps/web/src/components/layout/AppTopNav.tsx:440-555`

**Why this is P0:** This is the biggest structural workflow gap. Web already supports per-account backend binding, account switching, account deletion, and add-account flow; mobile is still effectively single-account.

**Step 1: Confirm reusable web-side account persistence logic**

- Inspect whether existing account persistence helpers can move into shared code without dragging web-only dependencies.
- If not, create a small mobile-local adapter with the same semantics.

**Step 2: Add mobile account registry and active-account state**

- Persist multiple accounts and the active account id.
- Keep each account bound to its backend origin.
- Do not change the existing single-account happy path until the registry is proven stable.

**Step 3: Bind login flow to a selected backend/account target**

- Extend the mobile login screen with the same backend-target decision the web login flow already supports.
- Ensure login writes the selected backend origin into the account record before tokens refresh.

**Step 4: Add switch/remove/add-account UI to mobile settings**

- Expose account management in a mobile-native way, likely under the account/settings section instead of duplicating web nav chrome.
- Include switch, remove, and add-account entry.

**Step 5: Reinitialize API/auth runtime when switching accounts**

- Ensure account switch updates runtime backend origin and token scope immediately.
- Verify that podcast/download/offline/account-scoped data keeps following the active account.

**Step 6: Verification**

- Log into account A on backend A.
- Add account B on backend B.
- Switch between them.
- Restart the app.
- Confirm each account rehydrates with the correct backend and authenticated state.

**Exit criteria:**

- Mobile supports add/switch/remove account flow.
- Mobile login is backend-bound per account, not global-only.
- Active account changes propagate to API/runtime scope.

---

## Task 2: Deepen Mobile Source-Management Workflow

**Files:**

- Modify: `apps/mobile/app/sources.tsx`
- Modify: `apps/mobile/app/nav.tsx`
- Modify: `apps/mobile/src/utils/mobileRouteMapper.ts`
- Reference: `apps/web/src/views/SourceSubscriptionsView.tsx:65-125`
- Reference: `apps/web/src/views/SourceSubscriptionsView.tsx:1150-1223`

**Why this is P0:** Mobile already has source discovery and shelf basics, so this is a near-term lift with high user value.

**Step 1: Audit concrete interaction gaps between web and mobile source flow**

- Preserve the current mobile discover/library split.
- List missing web behaviors that matter functionally, not cosmetically.

**Step 2: Add source-specific orchestration where it matters**

- Bring mobile closer to web behavior for active-source management.
- Specifically handle podcast sources with source-specific affordances rather than treating every source identically.

**Step 3: Improve shelf item operations**

- Add the missing operational controls that web exposes for download verification/deletion and source-specific handling.
- Keep the mobile UI compact; avoid copying the exact web dropdown/menu structure if a simpler sheet/action row works.

**Step 4: Preserve deep-link and continue-learning behavior**

- Make sure every new source action still resolves through `mobileRouteMapper` and continues to respect mobile route shapes.

**Step 5: Verification**

- Discover a source.
- Subscribe and unsubscribe.
- Open shelf items for reading, sentence study, podcast, and audiobook.
- Start, verify, and delete downloads where relevant.

**Exit criteria:**

- Mobile source flow supports the same key source lifecycle decisions as web.
- Source operations are source-aware rather than generic-only.

---

## Task 3: Add Weak Points Context Depth To Mobile

**Files:**

- Modify: `apps/mobile/app/weak-points.tsx`
- Reference: `apps/web/src/views/WeakPointsView.tsx:221-227`
- Reference: `apps/web/src/views/WeakPointsView.tsx:382-445`

**Why this is P1:** The route exists and the API already returns richer data on web. This is a contained UI/data-depth gap.

**Step 1: Confirm response shape parity**

- Verify whether mobile is already receiving `sample_contexts` and related fields.
- If not, reuse the same typed client shape that web consumes.

**Step 2: Add item expansion on mobile**

- Let users expand a weak-point item to see context instead of only summary metrics.
- Keep the default collapsed for scanability.

**Step 3: Add sample-context expansion**

- Support per-context expand/collapse for longer context samples.
- Do not overload the initial card view.

**Step 4: Add pagination or incremental loading if needed**

- Web already supports `load more`; mobile should at least avoid hardcoding a shallow one-shot list if data volume grows.

**Step 5: Verification**

- Filter by type and sort.
- Search for an item with sample contexts.
- Expand item and context.
- Confirm queue/difficulty/count signals still render correctly.

**Exit criteria:**

- Mobile Weak Points shows enough supporting context for action, not just counts.
- User can inspect why an item is weak without switching to web.

---

## Task 4: Align Voice Mode Product Behavior

**Files:**

- Modify: `apps/mobile/app/voice.tsx`
- Modify: `apps/mobile/src/features/voice/screens/VoiceScreen.tsx`
- Reference: `apps/web/src/views/VoiceMode.tsx:6-40`
- Reference: `apps/web/src/components/voice/NegotiationInterface.tsx:958-1077`

**Why this is P1:** This is not a styling issue. The current products are different. Mobile is scenario-only roleplay; web supports dictionary/EPUB/RSS-informed voice learning.

**Step 1: Make a product decision before implementation**

- Decide whether mobile Voice Mode should:
- match web's content-source model,
- remain roleplay-first with a separate content-linked voice mode, or
- support a staged rollout beginning with one additional source mode.

**Step 2: Implement the smallest converging slice**

- Do not attempt full web parity in one pass.
- Recommended first slice: add one content-linked mode, preferably dictionary-backed or reading-backed, while preserving current scenario mode.

**Step 3: Align analytics/events and source metadata**

- Ensure mobile voice interactions emit source-aware context if content-linked mode is added.

**Step 4: Verification**

- Start scenario mode.
- Start content-linked mode.
- Confirm session bootstraps with the expected source context.

**Exit criteria:**

- Mobile Voice Mode is no longer a different product category from web.
- There is a clear supported path for content-linked speaking practice.

---

## Task 5: Expand Voice Lab Only After Core Workflow Gaps Close

**Files:**

- Modify: `apps/mobile/app/voice-lab.tsx`
- Reference: `apps/web/src/views/VoiceLab.tsx:33-403`

**Why this is P2:** Useful for diagnostics and vendor testing, but less important than account flow, source flow, and learning workflow depth.

**Step 1: Inventory concrete missing lab capabilities**

- Compare provider tabs, sub-tabs, and actions between web and mobile.
- Separate high-value diagnostics from web-only experimental tooling.

**Step 2: Port only the high-value checks first**

- Prioritize provider coverage and live diagnostics over layout parity.

**Step 3: Verification**

- Confirm each supported provider path can test config load, TTS, STT, and live connection where expected.

**Exit criteria:**

- Mobile Voice Lab is adequate for practical diagnostics, even if not yet visually identical to web.

---

## Task 6: Decide Whether Web Needs Notification/Reminder Counterpart

**Files:**

- Modify: `apps/web/src/views/SettingsPage.tsx` only if approved
- Reference: `apps/mobile/app/settings.tsx:196-212`, `512-516`

**Why this is P2:** This is the one meaningful function mobile already has and web does not.

**Decision (2026-04-14):** Keep reminders mobile-native for now. Web/desktop do not get an automatic parity port in this pass because browser notifications are not behaviorally equivalent to native scheduled reminders; if desktop/web reminder support is wanted later, scope it as a separate platform-specific feature rather than "parity" work.

**Step 1: Treat this as a product decision, not an automatic parity task**

- Decide whether reminders are meant to be mobile-native only or should exist on web/desktop too.

**Step 2: If approved, define platform-specific delivery**

- Browser notification capability is not equivalent to native mobile reminders.
- If web support is desired, scope it as a separate platform-specific feature.

**Exit criteria:**

- The team has an explicit policy: mobile-only or cross-platform.

---

## Recommended Execution Sequence

1. Task 1: Multi-account and backend binding
2. Task 2: Source-management depth
3. Task 3: Weak Points context depth
4. Task 4: Voice Mode alignment decision and first slice
5. Task 5: Voice Lab depth
6. Task 6: Reminder/notification policy decision

---

## Definition Of Done For This Plan

1. Mobile and web no longer diverge in any P0 workflow.
2. P1 gaps have a shipped implementation or an explicit product decision.
3. Every completed parity slice is verified against both route coverage and actual end-to-end behavior.
4. No parity work introduces platform-specific contract drift in shared settings or API usage.

---

## Notes For Future Execution

- Do not rewrite stable reading, sentence-study, podcast, or audiobook flows unless a parity task directly requires it.
- Prefer reusing shared state/contracts over copying web-only UI structures into mobile.
- Treat Voice Mode separately from Voice Lab; one is a user feature, the other is a diagnostics surface.

Plan complete and saved to `docs/plans/2026-04-14-mobile-web-functional-parity-action-plan.md`. Two execution options:

**1. Subagent-Driven (this session)** - I dispatch fresh subagent per task, review between tasks, fast iteration

**2. Parallel Session (separate)** - Open new session with executing-plans, batch execution with checkpoints

Which approach?
