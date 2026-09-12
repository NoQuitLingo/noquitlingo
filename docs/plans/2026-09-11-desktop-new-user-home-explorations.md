# Desktop first-use home: design explorations

Status: the latest request returns to option 1, removes “Try a 2-minute read,” and explores optional first-visit setup plus a home that adapts to available books, podcast subscriptions, and activity. [The original selected URL](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--one-small-start) is updated. Other desktop rounds and the earlier mobile companion remain unchanged. Everything remains a Storybook design preview; no production behavior changed.

## Latest: setup once, home follows the learner

The selected layout retains the original typography, semantic palette, navigation, and split welcome composition. The sample lesson is replaced by an optional guide: add a book **or** follow a podcast. Either is enough. Skip is available immediately, and the guide can be reopened from home. This is a design proposal, not a validated onboarding policy.

The prototype skill keeps these interactions in memory and out of production. The requested existing Storybook URL takes precedence over its standalone-route convention. The “Preview user situation” control exposes the fixture and resets the state when switched.

| Situation                            | Home behavior                                                   | Story                                                                                                         |
| ------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| First visit, nothing available       | Optional setup, two alternative entry paths, skip               | [First visit](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--first-visit)               |
| First visit, books already available | Acknowledge existing content; go straight home or open it       | [Existing books](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--first-visit-with-books) |
| Setup skipped, still empty           | Calm book/podcast entry points; no forced wizard                | [Setup skipped](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--setup-skipped)           |
| Books only                           | Full-width book section; small optional podcast invitation      | [Books only](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--books-only)                 |
| Podcasts only                        | Followed show and episode entry; small optional book invitation | [Podcasts only](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--podcasts-only)           |
| Both, nothing started                | Both content sections, no fabricated Continue activity          | [Books and podcasts](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--books-and-podcasts) |
| Learning started                     | Continue first, library sections below                          | [Learning started](http://localhost:6006/?path=/story/prototypes-desktop-adaptive-home--learning-started)     |

Keep these inputs separate in production: setup seen/dismissed, successfully resolved usable inventory, podcast membership, and resumable activity. Do not infer onboarding status from an empty library or infer learning history from a subscription. A new account may see shared-server books. Loading/unavailable inventory must retain its own state, never fall through to first-use setup. Persist setup dismissal per account only when implementing the chosen behavior; removal of the last item must not resurrect an automatic first-visit guide.

The preview's book-add button explicitly simulates success; file selection stores only a filename. Podcast search/follow uses one fictional fixture. Reader/player destinations are bounded handoff previews and do not read content or play audio. Opening an item demonstrates a local “Continue” state but records nothing. Production must use authoritative resumable progress instead. Existing non-home prototype destinations and the mobile companion are outside this revision.

Validation: Web typecheck, full package lint (113 pre-existing warnings, zero errors), semantic color guard, and Storybook build passed. Browser checks passed for all 14 desktop Light/Dark states, seven narrow-width overflow checks, skip/reopen, add/follow transitions, search recovery, existing-content recognition, activity-dependent Continue, situation switching, and the original story URL. No console/page errors. Both theme overviews and the returning-home layout were visually reviewed. Artifacts: `C:/Users/operator/AppData/Local/Temp/lumora-adaptive-home-CLMF29/`. The backend at port 8000 remains unavailable; this is fixture-based design verification, not live-account or native-mobile verification.

## Current experience

Source inspection of `apps/web/src/views/NavDashboard.tsx`, `NavNoHistoryTaskHero.tsx`, `navEmptyState.ts`, and the English navigation catalog shows:

- The home heading is “Pick up where you left off.” even with no history.
- The fully empty branch says “Add a source to start learning” and offers Find Podcasts, Sources, and Visual Reading actions.
- The collection sections remain visible, including zero source counts and their individual setup actions.
- This distinguishes empty from loading/error, but repeats setup choices and assumes familiarity with the product’s source taxonomy before demonstrating learning value.

This is a code-based assessment; the local backend was unavailable during this review. A new account is not necessarily an empty library: scanner-managed reading files may already be available on a shared server. The proposed presentation applies only after successful data resolution confirms no continue items and no available collection content. Preserve loading, unavailable/offline, and existing-content states independently.

## Research and application

[Nielsen Norman Group: Designing Empty States in Complex Applications](https://www.nngroup.com/articles/empty-state-interface-design/) recommends communicating the actual state, teaching in context, and linking directly into useful tasks. Applied here: replace the resume-oriented heading, let learners try a meaningful action, and make the next step concrete. Do not show a first-use welcome while data is still loading.

[IBM Carbon: Empty states](https://carbondesignsystem.com/patterns/empty-states-pattern/) recommends concise contextual copy, a clear action hierarchy, and avoiding unfamiliar product terms. It describes optional onboarding and starter content as alternatives for primary experiences, and warns against repeating empty structures. Applied here: consolidate the empty home, offer a focused start, keep guidance optional, and label sample content separately from the learner’s library.

These are design principles, not evidence that a specific variation will improve LumoraLingo retention. The seven proposals below are our application of the guidance and need user feedback.

## Variations

| #   | Story                                                                                                           | Interaction and hypothesis                                                                                                      | Main cost or tradeoff                                               |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1   | [One small start](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--one-small-start)         | Split welcome and reading preview. Try a short read, reveal a phrase, save it locally. Immediate value with one primary action. | Requires a bundled sample and a real learning handoff.              |
| 2   | [Choose your way](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--choose-your-way)         | Three learner intentions; choosing one changes the recommended next action.                                                     | One extra choice; must not become a mandatory questionnaire.        |
| 3   | [Your first session](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--first-session)        | A vertical three-step guide beside an interactive read → explore → save exercise.                                               | More guidance and steps; exploration remains available.             |
| 4   | [The starter shelf](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--starter-shelf)         | An editorial sample shelf using the real cover-card component; each card opens its own original text.                           | Starter content requires ownership, localization, and maintenance.  |
| 5   | [Follow your curiosity](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--follow-curiosity)  | Embedded podcast discovery, topic filters, follow toggles, and no-result recovery.                                              | Depends on discovery availability; favors listeners.                |
| 6   | [Bring something you love](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--bring-your-own) | Two-column content workbench. Paste text to preview it or select an EPUB/PDF filename.                                          | Requires something to import; sample escape route is essential.     |
| 7   | [A quiet welcome](http://localhost:6006/?path=/story/prototypes-desktop-new-user-home--quiet-welcome)           | Compact library welcome with discovery/import actions and a small explanation of what comes next.                               | Closest to current capabilities, but less immediate proof of value. |

Initial recommendation: compare **1** for the strongest demonstration of learning value with **7** for the simplest integration. Use **2** if learner intent should guide the first session. This is a design judgment, not a measured winner.

## Review contract

- Seven shareable Storybook stories under `Prototypes / Desktop / New User Home`. Bottom arrows update Storybook args; switching resets local state. The theme toolbar changes Light/Dark using the production theme scope.
- Reuses `AppTopNavTabList`, `AppTitlebarBrand`, `Button`, `Input`, `CoverCard`, directional icons, and generated semantic tokens. No new palette, fonts, dependencies, or production route imports.
- Starting fixture: signed in, zero subscriptions, zero added items, zero sessions. Podcast results and reading samples are explicitly preview content, not available backend catalog entries.
- All actions stay in memory. No subscription requests, file reads/uploads, auth changes, or learning mutations. Secondary destinations show bounded preview surfaces. Text/file selection resets on switching designs.
- The prototype skill shaped these as independent layouts with local interactions. The requested seven Storybook variations override its default count and route-based switcher convention.
- English copy is provisional design copy. Before shipping the chosen direction, use the production locale catalogs, retain English learning content as LTR, and verify the applicable shared-server/local-only/offline behavior.

## Verification

- Web typecheck and package lint passed. Existing lint warnings elsewhere are unchanged; the two new TSX files have no lint findings. The semantic color guard passed.
- Storybook production build passed; the final build includes the narrow-screen decorative-layer correction.
- Browser review captured all 14 desktop states (seven designs × Light/Dark) at 1440 × 1024, using full-page images where needed. Every target passed its heading, story-state, theme, image-load, and horizontal-overflow checks. Both contact sheets were visually inspected.
- All seven layouts also passed horizontal-overflow checks at 390 × 844. This is a narrow-layout check, not native mobile acceptance.
- Browser interaction probes passed for sample lookup/save, goal selection, the complete guided loop, selecting the second shelf sample, podcast filtering/follow/no-results recovery, pasted-text preview, file selection, returning home, design notes, and switcher wrap/reset. No console or page errors were recorded.
- Artifacts: `C:/Users/operator/AppData/Local/Temp/lumora-home-review-lXHD1r/` contains 14 original PNGs, Light/Dark overview images, and `summary.json`. Earlier failed attempts were retained separately; this is the final successful batch.
- Live backend health was unavailable on local port 8000. These are fixture-based Storybook proofs, not live-account or packaged Electron verification. No production route or account data was changed.

## Mobile companion to selected option 1

The phone composition uses a shorter welcome, a full-width 48px primary action, a compact sample card, two flat alternative-start rows, and persistent bottom navigation. Only the content area scrolls, leaving navigation reachable. It preserves the selected desktop concept's typography, semantic palette, sample story, and immediate first-read interaction.

Stories: [Light / theme toolbar](http://localhost:6006/?path=/story/prototypes-mobile-new-user-home--one-small-start), [Dark](http://localhost:6006/?path=/story/prototypes-mobile-new-user-home--dark), and [Compact phone](http://localhost:6006/?path=/story/prototypes-mobile-new-user-home--compact-phone). This is a browser-rendered phone design in Web Storybook, not an implementation in React Native Storybook or the native app.

Validation passed: Web typecheck, package lint (existing unrelated warnings), Storybook build, 390×844 Light/Dark captures, 320×740 compact capture, CTA above the fold, scroll access to the secondary actions, no horizontal overflow, and local sample lookup/save, podcast follow/search recovery, and text preview interactions. A 390×480 viewport also retained scroll access. This does not substitute for native keyboard/safe-area testing. The three-image overview was visually inspected; no browser console/page errors occurred. Artifacts are in `C:/Users/operator/AppData/Local/Temp/lumora-mobile-home-g8WLr6/`.

## Functionality variations of selected option 1

The next review holds the selected split-hero composition, top navigation, typography, semantic colors, preview card, and secondary-action row constant. It varies the first learning activity. These are six additional stories, not replacements for the original seven layout explorations or the mobile companion.

| Story                                                                                                              | First activity                                                       | Empty-account dependency                                                                         |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [Sentence Study](http://localhost:6006/?path=/story/prototypes-desktop-home-functionality--sentence-study)         | Reveal phrase meaning and sentence structure, then keep a sentence.  | Bundled sentence/explanations and handoff to existing Sentence Study.                            |
| [Podcast listening](http://localhost:6006/?path=/story/prototypes-desktop-home-functionality--podcast-listening)   | Try transcript-backed listening before following a show.             | Original/licensed sample audio and transcript; existing intensive-listening player.              |
| [Voice conversation](http://localhost:6006/?path=/story/prototypes-desktop-home-functionality--voice-conversation) | Try an everyday café conversation with a suggested reply.            | Configured realtime service and microphone permission at the point of use.                       |
| [Audiobooks](http://localhost:6006/?path=/story/prototypes-desktop-home-functionality--audiobooks)                 | Enter a story, optionally follow its text, and preview pause/resume. | Original/licensed sample audio and text; existing audiobook playback/progress owner.             |
| [Words in context](http://localhost:6006/?path=/story/prototypes-desktop-home-functionality--words-in-context)     | Explore an expression in a sentence, ask why, then keep it.          | A sample scene; the existing scene-scoped contextual lookup flow, not the standalone dictionary. |
| [Your own text](http://localhost:6006/?path=/story/prototypes-desktop-home-functionality--your-own-text)           | Paste personal text or use an example, then preview reading.         | Existing private plain-text import and validation when implemented.                              |

The prototype skill keeps these interactions local. Podcast/audiobook playback is explicitly silent and simulated; conversation and lookup follow-ups use original scripted fixtures. No microphone, voice provider, dictionary license content, import, subscription, or learning mutation is involved. Each Design notes panel describes what would be needed to ship that variation.

Validation: Web typecheck, package lint (existing unrelated warnings), and Storybook build passed. All 12 desktop states (six × Light/Dark, 1440×1024) passed semantic/theme/overflow checks and were captured. Both composite images were reviewed. All six narrow layouts passed horizontal-overflow checks at 390×844. Primary activities, restart, design notes, switcher wrap/reset, and original desktop/mobile rendering probes passed with no browser console/page errors. Review artifacts: `C:/Users/operator/AppData/Local/Temp/lumora-feature-home-mY6Oyp/`.

## New directions after rejecting the fixed layout

The latest feedback removes the option-1 composition constraint. These six independently composed pages share only production navigation, controls, typography, and semantic colors. They do not mount or import the option-1 prototype. The prototype skill keeps the work disposable and locally interactive; the user's Storybook review workflow takes precedence over its route convention.

| Story                                                                                                                 | Page structure and first action                                                                           | Tradeoff                                                                   |
| --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [The first edition](http://localhost:6006/?path=/story/prototypes-desktop-home-new-directions--first-edition)         | Newspaper-like masthead, open editorial columns, word of the day; enter a story.                          | Needs maintained starter stories.                                          |
| [The listening lounge](http://localhost:6006/?path=/story/prototypes-desktop-home-new-directions--listening-lounge)   | Full-width inverse-color player stage, waveform, track list and optional transcript.                      | Listener-first; the prototype has no audio.                                |
| [The conversation room](http://localhost:6006/?path=/story/prototypes-desktop-home-new-directions--conversation-room) | Scenario rail and chat workspace; take a first conversational turn on the home page.                      | Scripted rehearsal here; live voice needs service and permission handling. |
| [The reading desk](http://localhost:6006/?path=/story/prototypes-desktop-home-new-directions--reading-desk)           | Three-column shelf, open document, and phrase companion; explore an expression or paste text.             | More interface to learn, but demonstrates the actual reading workflow.     |
| [Follow a thread](http://localhost:6006/?path=/story/prototypes-desktop-home-new-directions--follow-a-thread)         | Search, format filters, and asymmetric topic grid; interest leads to reading, listening, or conversation. | Requires a small curated sample catalog.                                   |
| [A few good minutes](http://localhost:6006/?path=/story/prototypes-desktop-home-new-directions--few-good-minutes)     | Time choice and horizontal activity path; read, notice, and recall without setup.                         | Guidance may feel more lesson-like; durations are illustrative.            |

All samples are explicitly local fixtures. Conversation and playback are simulations. No microphone, backend, subscription, import, account, or learning mutations occur. Text entry replaces only the in-memory sample. Review controls sit after the content so they cannot obscure actions. Each story supports the production Light/Dark theme toolbar; narrow browser reflow is not native mobile implementation.

Verification for the new round: Web typecheck, package lint (113 existing unrelated warnings; no errors), semantic color guard, and Storybook production build passed. The new story/component pair has no lint findings. All 12 desktop Light/Dark states at 1440×1024 and six narrow overflow checks at 390×844 passed. Browser probes covered story/phrase save, track/transcript switching, scenario replies/hints, reading selection and pasted text, search/filter recovery, short-session recall/completion, and review-control wrap/reset. No console or page errors occurred. Light/Dark compositions were visually reviewed, including the final balanced discovery grid.

The visual review caught stale development CSS for the newly added file; restarting Storybook regenerated it. The final capture harness includes a computed desktop headline-size guard. Final artifacts: `C:/Users/operator/AppData/Local/Temp/lumora-new-directions-ZLlrPe/` (12 PNGs, two overviews, and `summary.json`). Earlier attempts are not final acceptance evidence. These checks use local Storybook fixtures, not a live backend or packaged Electron account.

## Feedback to collect

Can a first-time learner identify the first action without help? Can they reach meaningful reading/listening without understanding “sources”? Do they know what is sample content and what is saved? Which layout feels most like LumoraLingo?

After selection, validate with new learners and measure time to first meaningful session, first useful saved item, and return to that item. Avoid choosing solely by welcome-button click rate.
