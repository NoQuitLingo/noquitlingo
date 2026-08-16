# Recent Storybook Coverage Backfill Implementation Plan

**Date:** 2026-08-15

**Status:** Implemented and verified; Android Mobile visual review complete, Web
and iOS visual review pending

**Delivery mode:** One combined implementation with internal execution slices

**Visual verification:** Android Mobile backfill reviewed on a physical RMX3478
with Argent after the automated gate; Web and iOS remain user-owned. CI automation
still excludes browser- and ADB-driven visual checks.

**Audit range:** `d7d7d4ad..d420590d` on `dev`

**Goal:** Close the high-value Storybook gaps introduced after the latest dedicated
Storybook addition without mounting full authenticated routes, calling live APIs,
or pulling native media services into Storybook.

**Architecture:** Stories must render real production components or extracted
production presentation surfaces. Stateful route or request orchestration stays in
its runtime container. Web stories use deterministic fixture clients or explicit
surface props; Mobile stories expose each important state as a separate story
because on-device Controls and Actions are intentionally disabled.

## 1. Audit Result

The audited range contains 92 commits. Eight commits touched Storybook, changing
11 existing story files with 118 additions and 125 deletions, but no new story file
was added after `d7d7d4ad` (`feat: add reading recovery Storybook states`,
2026-08-01). Those edits primarily kept fixtures aligned with renamed API types,
FSRS contracts, lexical mastery, and the removal of source downloads and article
recommendations.

The last broad Storybook expansion was `36f362f1` (`test: expand storybook
coverage`, 2026-06-28).

At audit time, the existing guardrail is healthy:

```powershell
pnpm test:storybook
```

The Web static Storybook build completed successfully and Mobile
`storybook.requires.ts` was fresh. This plan addresses missing review surfaces,
not a broken Storybook runtime.

The readiness check was repeated at `ff28cb16` before implementation. Both
`pnpm test:storybook` and `pnpm test:ci` completed successfully, so the current
Storybook and frontend/mobile test baselines are green.

### 1.1 Verified Backlog

| Priority | Area                                  | Recent change                      | Existing coverage                            | Required backfill                                                                           |
| -------- | ------------------------------------- | ---------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| P0       | Web and Mobile AI bookshelf organizer | `54e67290`, `b81ab1dc`             | Source shelf/filter/detail only              | Real organizer trigger, prompt, request, preview, apply, and error states on both platforms |
| P0       | Mobile Reading Review sheet           | `330965ab`                         | Lookup and TOC sheets only                   | Active signals, empty, session startup, submitting, and unavailable states                  |
| P1       | Web Podcast Player recovery           | `b1ae819f`, `ea81f1a0`, `fde46a66` | Playing state and mobile hub                 | Recovering and failed/retry states, including narrow layout                                 |
| P1       | Web Reading opening state             | `b1008fda`                         | Load failures only                           | Fullscreen opening, overlay opening, and narrow viewport                                    |
| P1       | Mobile CJK Reading sentence           | `781dbd1f`, `0ad300c4`             | English sentence/highlight states            | Long CJK and mixed CJK/Latin wrapping and lookup-boundary fixtures                          |
| P2       | Web Voice Lab production surfaces     | `fb30fb3a`                         | `ScaffoldPanel` plus story-only status cards | Real TTS and conversation presentation states without media or network calls                |
| P2       | Mobile Login production surface       | `4520156d`                         | A duplicated `LoginStorySurface`             | Shared production presentation surface, including expanded scrolling states                 |

### 1.2 Coverage That Does Not Need A New Story File

The following recent changes continue to render through existing real-component
stories. They may receive small fixture additions while nearby files are edited,
but they do not justify a separate backfill task:

- Sentence Review FSRS actions and selected-action states;
- Web Reading Review sidebar FSRS contract changes;
- Weak Points lexical mastery projections;
- Source Library removal of download state;
- Study Basket sticky section headers and player hotkey help;
- Podcast Discovery trending, search, subscribed, and compact list surfaces;
- Mobile Unified Article List progress, empty, and loading states;
- Mobile Podcast Continue Listening child surfaces.

Post-audit commit `ff28cb16` (`feat: proxy podcast trending artwork`) is outside
the fixed audit range. It established the stable optional
`artwork.thumbnail_url` contract for Trending responses while Search continues
to exercise the legacy `artwork_url` fallback. Task 3 must update at least one
Trending fixture to use structured artwork, retain a Search fallback fixture,
and keep both deterministic without a live backend or remote image dependency.

## 2. Implementation Rules

1. Follow `docs/playbooks/storybook.md`: import real application components and
   generated tokens; do not copy production markup or palettes into a story-only
   replica.
2. Prefer a small state-driven presentation component over Storybook-only props on
   a production orchestration component.
3. Stories must not call live APIs, auth storage, router loaders, media capture,
   native playback, or filesystem services.
4. Use deterministic local assets and fixture clients. Do not depend on remote
   image availability or request timing.
5. Mobile must expose important states as separate named stories. Do not add the
   on-device Controls or Actions add-ons.
6. Keep full route screens and native gesture arbitration out of this work unless a
   route already has a fixture-friendly exported child surface.
7. Add behavior tests only for a new extraction contract or story fixture helper;
   Storybook does not replace the existing component behavior tests.
8. Keep extraction local and minimal. Do not introduce a cross-platform state
   machine, shared Storybook fixture framework, new shared package, or generic
   presentation framework for this backfill.
9. Use one production presentation surface per domain and platform where an
   extraction is required. Keep state-specific render helpers private instead of
   exporting a separate component for every loading, preview, or error state.
10. Automated verification covers types, lint, behavior tests, generated files,
    and static Storybook builds. Browser screenshots, browser-driven interaction
    checks, ADB, and Maestro are outside the automated gate; the user owns visual
    review.

### 2.1 Approved Extraction Boundaries

- Organizer presentation state uses a small discriminated union keyed by phase so
  each preview phase requires its matching preview data. This is a type-level
  guard, not a new reducer, transition engine, or shared state machine.
- Web and Mobile Organizer keep separate presentation surfaces and platform-native
  composition. They may use the same state names and fixture vocabulary without
  sharing implementation code.
- Keep the existing Mobile injectable Organizer client. Do not add a Web client
  seam in this work: existing Web behavior tests already mock the request module,
  and Storybook renders the presentation surface directly.
- Voice extraction produces one TTS surface and one conversation surface. Do not
  create a component or module for every pipeline status.
- Login extraction produces one production `LoginSurface`; it is not a generic
  authentication form framework.
- Keep fixture constants local and typed. Do not add fixture builders or a fixture
  registry unless an existing production abstraction already requires one.

## 3. Task 1: Add AI Bookshelf Organizer Surfaces

**Production files:**

- Modify: `apps/web/src/views/sourceLibrary/LibraryCollectionOrganizer.tsx`
- Modify: `apps/mobile/src/features/sources/screens/LibraryCollectionOrganizer.tsx`
- Modify if needed: `apps/mobile/src/features/sources/screens/LibraryCollectionOrganizer.styles.ts`

**Story files:**

- Create: `apps/web/src/stories/patterns/LibraryCollectionOrganizer.stories.tsx`
- Create: `apps/mobile/src/storybook/patterns/LibraryCollectionOrganizer.stories.tsx`

**Approach:**

1. Keep request cancellation, API calls, success refresh, and navigation in the
   existing organizer containers.
2. Extract one real state-driven presentation surface per platform for the trigger
   and open dialog/sheet. Its interface should accept a discriminated `state`
   keyed by phase plus a small actions object. Do not expose mode, step, nullable
   previews, errors, and disabled flags as unrelated props that can form impossible
   combinations.
3. Make both runtime containers render those surfaces. Do not add a
   `storybookMode` branch or duplicate the organizer UI under `src/storybook`.
4. Keep the existing Mobile injectable `client` for behavior tests. Keep the Web
   request module usage in its runtime container and do not add a Web client seam.
   Static visual stories render the extracted surface directly.
5. Reuse one fixture vocabulary across platforms where practical: long titles,
   empty collections, independently verified assignments, fallback assignments,
   and pending books. Keep the typed fixture constants local to each Storybook
   surface rather than introducing shared fixture infrastructure.

**Required states:**

- initial trigger and prompt;
- reorganize trigger for an existing intent scheme;
- pending-books trigger and pending preview;
- loading and applying;
- verified initial preview with multiple expandable collections;
- degraded preview with warnings and fallback books;
- ordinary error and provider-unavailable error with Open Settings;
- disabled trigger when the shelf exceeds `MAX_AI_PREVIEW_BOOKS`.

**Acceptance criteria:**

- No organizer story performs a real request or navigation.
- Web and Mobile show equivalent domain states while retaining platform-native
  dialog/sheet composition.
- Long collection names, metadata, warning text, and footer actions do not
  overflow at supported narrow widths.
- Existing organizer behavior tests continue to exercise the orchestration
  container rather than a story-only implementation.

## 4. Task 2: Cover Mobile Reading Review Sheet

**Files:**

- Create: `apps/mobile/src/storybook/patterns/ReadingReviewSheet.stories.tsx`
- Use: `apps/mobile/src/features/reading/native/ReadingReviewSheet.tsx`

**Steps:**

1. Render the real `ReadingReviewSheet` with deterministic word and phrase
   signals, including a long sentence context.
2. Add a populated active-session state with enabled Complete and Next.
3. Add an empty active-session state.
4. Add session-starting and session-unavailable states with disabled actions.
5. Add a submitting state that shows the activity indicator and locked action.
6. Keep callbacks local no-ops and keep the sheet initially visible.

**Acceptance criteria:**

- The stories expose the full-height sheet, safe-area footer, list scrolling,
  long text truncation, and disabled/submitting action treatments for user-owned
  visual review.
- No Reading route, review API, or store provider is mounted.

## 5. Task 3: Add Podcast Player Recovery States

**Files:**

- Modify: `apps/web/src/stories/components/Podcast.stories.tsx`
- Use: `apps/web/src/components/podcast/PlayerBar.tsx`

**Steps:**

1. Add a desktop `playbackPhase="recovering"` story and verify the reconnecting
   status and busy play control.
2. Add a desktop `playbackPhase="failed"` story and verify the retry status and
   retry action treatment.
3. Add one narrow/mobile-hub recovery story so the same status does not crowd the
   title, progress, speed, captions, or current-list controls.
4. Keep `isLoading` and `playbackPhase` combinations representative of runtime
   behavior; do not invent impossible state combinations for a visual matrix.
5. Update the Trending discovery fixture to prefer a deterministic structured
   `artwork.thumbnail_url`, and retain a Search fixture that proves the
   `artwork_url` fallback. Neither fixture may call a live backend or remote CDN.

**Acceptance criteria:**

- Stories use `PlayerBarSurface`, not `PodcastContext`.
- Playing, recovering, and failed states are independently selectable in the
  Storybook sidebar.

## 6. Task 4: Add Reading Opening And CJK Fixtures

### 6.1 Web Reading Opening

**Files:**

- Create: `apps/web/src/stories/patterns/ReadingOpeningStates.stories.tsx`
- Use: `apps/web/src/components/reading/ReadingOpeningState.tsx`

**States:**

- normal fullscreen opening;
- overlay opening with a non-zero desktop titlebar CSS variable;
- narrow mobile viewport.

Keep these states in the separate story file so the existing
`ReadingRecoveryStates` meta can remain typed to `ReadingLoadState` without unsafe
Storybook typing.

### 6.2 Mobile CJK Reading Sentence

**Files:**

- Modify: `apps/mobile/src/storybook/patterns/ReadingNativeSentence.stories.tsx`
- Use: `apps/mobile/src/features/reading/native/NativeSentence.tsx`

**States:**

- a long unspaced Chinese sentence in a constrained-width surface;
- mixed Chinese and Latin text with punctuation and a hyphen boundary;
- rich/highlight rendering where only eligible Latin text receives the visual
  lookup treatment.

**Acceptance criteria:**

- CJK units wrap without horizontal overflow, clipped glyphs, or detached
  punctuation.
- The fixtures exercise the production CJK layout path rather than a plain
  `Text` substitute.

## 7. Task 5: Replace Story-Only Voice Status Cards

**Production files:**

- Modify: `apps/web/src/components/VoiceLab/TTSPanel.tsx`
- Modify: `apps/web/src/components/VoiceLab/ConversationLoop.tsx`
- Modify if useful: `apps/web/src/views/VoiceLab.tsx`

**Story file:**

- Modify: `apps/web/src/stories/patterns/VoiceSurfaces.stories.tsx`

**Approach:**

1. Extract state-driven production surfaces for the TTS configuration/output and
   the conversation pipeline status/log view.
2. Keep microphone acquisition, STT/LLM requests, TTS requests, audio URL
   lifecycle, and playback in the existing containers.
3. Replace `VoiceStateCard` examples with the real extracted surfaces.
4. Cover TTS idle, generating, and generated-output states.
5. Cover conversation idle, recording, transcribing, thinking, synthesizing,
   playing, and error states without invoking browser media APIs.
6. Keep status-specific UI as private rendering inside the two surfaces; do not
   export separate modules for each TTS or conversation phase.

**Acceptance criteria:**

- `VoiceSurfaces.stories.tsx` no longer represents production states using a
  story-only visual component.
- Runtime cancellation and audio lifecycle tests remain attached to the
  orchestration containers.

## 8. Task 6: Remove Mobile Login Story Duplication

**Production files:**

- Modify: `apps/mobile/app/auth/login.tsx`
- Create: `apps/mobile/src/features/auth/LoginSurface.tsx`
- Delete: `apps/mobile/src/features/auth/LoginStorySurface.tsx`

**Story file:**

- Modify: `apps/mobile/src/storybook/patterns/Login.stories.tsx`

**Approach:**

1. Extract a production `LoginSurface` that receives values, flags, account data,
   and callbacks while retaining auth/store/router effects in `LoginScreen`.
2. Make `LoginScreen` and Storybook render the same `LoginSurface`.
3. Preserve normal, add-account, connection-error, and saved-account stories.
4. Add expanded connection and saved-account states that exercise the same
   top-aligned scroll layout introduced by `4520156d`.
5. Delete duplicated styles and markup instead of synchronizing two copies.

**Acceptance criteria:**

- There is one production source for login layout and styles.
- Expanded panels remain reviewable without a keyboard and do not hide the top of
  the form on a narrow device.

## 9. Task 7: Documentation And Generated Files

**Files:**

- Modify: `docs/playbooks/storybook.md`
- Regenerate: `apps/mobile/.rnstorybook/storybook.requires.ts`

**Steps:**

1. Update Current Coverage only after each new production-backed story exists.
2. Remove any intentional-gap wording made obsolete by the new extracted
   surfaces.
3. Keep full auth routes, full Podcast route screens, and native gesture-heavy
   readers listed as intentional gaps where they remain coupled.
4. Run Mobile story generation after adding or renaming Mobile story files and
   commit the generated requires file if it changes.

## 10. Verification

Run the existing focused behavior tests after each extraction while implementing.
After all five internal slices are complete, run this final automated gate over the
combined change:

```powershell
pnpm --filter @lumoralingo/mobile storybook-generate
pnpm test:ci
pnpm test:storybook
git diff --check
```

`pnpm test:ci` is required because the Organizer, Voice, and Login extractions are
protected by Web `test:ui` and Mobile Vitest/Jest behavior tests that are not run by
`pnpm test:storybook`. The Storybook gate remains responsible for the Web static
build and Mobile generated-requires freshness.

Automated verification must not use browser-driven screenshots or interactions,
ADB, or Maestro. Device review remains an explicit, local acceptance activity and
is not part of CI.

A follow-up Android review was completed on a physical RMX3478 after the initial
implementation handoff. Argent was used to inspect 30 Mobile backfill states via
screenshots, contact sheets, accessibility trees, scrolling, and direct taps. The
review confirmed Reading Review footer/list behavior, CJK wrapping, Organizer
preview/apply/close behavior, and Login long-page scrolling. It also found and
fixed two narrow-device issues: saved-account actions squeezing Login account
metadata, and the Organizer story trigger overlapping Storybook's Tools button.
Both fixes have focused regression coverage and were rechecked on the device.

The remaining user-owned visual review is:

- Web desktop and mobile viewports;
- Web Podcast Player status/title/control alignment;
- CJK line wrapping on an available iOS device.

The implementation handoff must distinguish automated checks, the completed
Android device review, and the visual checks that remain pending.

## 11. Internal Execution Slices And Single Delivery

All five slices are required for one combined implementation and final handoff.
They are ordering and verification checkpoints, not separate deliveries:

1. Direct backfill: Mobile Reading Review, Podcast recovery plus structured
   Trending artwork, Reading opening, and CJK fixtures.
2. AI organizer extraction and Web/Mobile organizer stories.
3. Voice production-surface extraction and stories.
4. Login production-surface extraction and removal of the story-only replica.
5. Final playbook refresh, Mobile story generation, and full automated verification
   over the combined change.

Run focused tests as each slice changes production code, but do not stop after a
partial slice set. Final delivery requires all five slices and the complete gate in
Section 10.

## 12. Non-Goals

- Mounting complete authenticated route trees in Storybook;
- adding live API, auth, router-loader, media capture, or native playback mocks;
- restoring Mobile on-device Controls or Actions add-ons;
- using Storybook as the verification surface for comic zoom/pan arbitration;
- browser-driven or ADB/Maestro-driven visual automation for this backfill;
- introducing a screenshot-diff service or changing CI policy;
- changing product behavior solely to make a story easier to write.
