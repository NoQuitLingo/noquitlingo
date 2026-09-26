# Reading Quick Highlight and Mark Known Gestures

Date: 2026-09-26

Status: Implemented; automated and real-backend cross-client verification complete (native device acceptance pending)

## Goal

Keep reading uninterrupted while making it easy to quick-highlight a word or recognized collocation and to mark an already-highlighted lexical target known. Align the **action and outcome** across Web/Desktop Reading, Mobile Reading, and the browser extension, while respecting touch input and ordinary third-party website interactions.

Here, “cancel highlight” means **Mark Known globally**, not delete a lookup or hide one occurrence. The target should no longer appear as an unfamiliar highlight across learning materials and the extension after their state refreshes. Lookup history remains intact; the existing Keep Learning action can reverse mastery.

## Agreed Interaction Matrix

“Marker mode” is the existing Quick Highlight toggle in Web/Desktop and Mobile Reading. The browser extension does **not** gain a Marker mode. Ctrl on Windows/Linux corresponds to Command on macOS.

| Target before gesture   | Gesture                           | Web / Desktop Reading                          | Mobile Reading                                 | Browser extension                            |
| ----------------------- | --------------------------------- | ---------------------------------------------- | ---------------------------------------------- | -------------------------------------------- |
| Not highlighted         | Single click/tap, Marker mode off | Existing lookup                                | Existing lookup                                | Existing website/extension behavior          |
| Not highlighted         | Single click/tap, Marker mode on  | Existing quick-highlight, without lookup popup | Existing quick-highlight, without lookup popup | Not applicable; no Marker mode               |
| Already highlighted     | Single click/tap                  | Keep existing lookup or Marker-mode behavior   | Keep existing lookup or Marker-mode behavior   | Keep existing lookup trigger                 |
| **Already highlighted** | **Double-click / double-tap**     | **New: Mark Known globally**                   | **New: Mark Known globally**                   | No change to unmodified website double-click |
| Not highlighted         | Ctrl/Command-click                | Existing temporary quick-highlight             | Not applicable                                 | No change to website Ctrl/Command-click      |
| Not highlighted         | Ctrl/Command-double-click         | Quick-highlight **once**                       | Not applicable                                 | Existing quick-add, **once**                 |
| **Already highlighted** | **Ctrl/Command-double-click**     | **New: Mark Known globally**                   | Not applicable                                 | **New: Mark Known globally**                 |
| Selected phrase         | Ctrl/Command-drag                 | Keep existing selection behavior               | Not applicable                                 | Keep existing phrase quick-add               |

A double-click/double-tap on an initially unhighlighted target must not turn its first activation into a highlight and its second into mastery. At most one quick-highlight should result when that gesture is eligible to add a target. An already-highlighted double gesture performs only Mark Known: no intervening lookup popup or new lookup log.

## Scope and Boundaries

- Applies to identifiable lexical words and phrases/collocations in ordinary text Reading. A gesture on a recognized phrase acts on the **whole phrase**, not one word within it.
- Extension Ctrl/Command-double-click is state-sensitive: add when not highlighted, Mark Known when already highlighted. Unmodified extension double-click stays available to the website. The extension does not gain Ctrl/Command-single-click quick-add or a persistent quick-highlight toggle.
- The extension cannot infer every unhighlighted collocation on arbitrary websites. Its existing phrase-selection shortcut remains the way to quick-add an unrecognized phrase; the mastery gesture applies when a phrase is already highlighted as one target.
- Do not treat sentence-level markings, WordWise hints, or PDF/comic visual annotations as lexical highlights for this gesture. Article Review and other learning/player modes are outside this plan.
- Mark Known is an account-level learning decision, including when a lexical highlight also comes from another book or a wordbook; it must not silently delete historical evidence. If the extension is not signed in and cannot perform global mastery, provide actionable sign-in feedback rather than only hiding the local highlight.
- Preserve ordinary scrolling, native text selection outside the eligible gestures, website links and controls, accessibility lookup/Mark Known actions, and the existing WordWise keyboard shortcut.

## Acceptance Criteria

1. In Web/Desktop and Mobile Reading, Marker mode still quick-highlights a word or recognized collocation on a single activation without a lookup popup; ordinary lookup with Marker mode off still works.
2. Double-click/double-tap on an already-highlighted word or recognized collocation marks that entire lexical target known globally, without a lookup popup or an extra quick-highlight write.
3. Ctrl/Command-double-click on an already-highlighted target does the same on desktop Reading and in the extension. On an unhighlighted extension target, that gesture continues to quick-add exactly once.
4. After refresh in Web, Mobile, and the signed-in extension, a mastered target is absent from unfamiliar highlights; its lookup history is retained, and Keep Learning remains available.
5. A failed or unavailable mastery action does not claim success or permanently hide the highlight. Normal website interaction remains unchanged for gestures not listed as extension actions.

## Implementation And Verification

- Shared gesture arbitration freezes first-activation eligibility. Highlighted
  singles wait 400 ms; unhighlighted singles remain immediate. Web uses native
  click sequence counts; Mobile distinguishes physical taps from duplicate
  responder callbacks and preserves scroll cancellation and phrase anchors.
- Reading alone opts in. Mastery persists through the existing account-level API
  before changing highlights, with direct retry on failure. The extension resolves
  whole highlighted phrases before native word selection and offers Settings /
  sign-in when global mastery is unavailable.
- Tests were added after implementation: shared arbitration, Web DOM behavior,
  native responder behavior, Reading browser E2E, and extension browser E2E.
- Verified `pnpm test:ci` and isolated-port Web `critical-reading.spec.ts` (8 tests).
  Initial unrelated i18n/Settings timeouts passed in isolation and on complete
  reruns; no tests or assertions were skipped or weakened.
- Extension verification: typecheck, unit suite (388 tests), full E2E with one
  worker and one retry (129 first-pass successes; one caption phrase test passed
  on retry), benchmarks, and security audit. Earlier broad runs had intermittent
  existing Options/caption/session timeouts; the new gesture cases passed.
- A temporary unique target on the real development backend verified the actual
  shared Web/Mobile mastery client -> signed-in extension refresh boundary,
  retained lookup history, Keep Learning restoration, and extension gesture ->
  persisted global mastery. Only the probe's lookup and mastery override were
  removed afterward. Authenticated backend health was healthy.
- Physical Android/iOS double-tap and screen-reader acceptance remain manual;
  native coverage here is Jest/RNTL, not a device-runtime claim.
