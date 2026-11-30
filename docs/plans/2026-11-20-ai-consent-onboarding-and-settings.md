# AI and audio consent: onboarding and Settings

**Status: Implemented in development for the three reviewed choices below.** Release qualification and the other proposed scopes remain separate.

**Goal:** Let learners discover optional AI and audio features and choose what to enable in one place, without consent popups during ordinary study. This replaces the first-use proposal in the earlier mentor discussion.

## Step 3: More ways to learn

Use an optional final welcome step, separate from Terms acceptance and the Privacy Policy link. Stack feature rows vertically. The left side opens a preview; the right side shows a separate On/Off switch. All switches start **Off** for users with no saved choice.

1. **Preview.** Open a feature detail page, inspired by the Discover Moshi showcase. Put a short animation or before-and-after example at the top and a brief explanation below. Use built-in sample content: no provider requests, learner data, or microphone access. Do not duplicate the sharing disclosure on the detail page.
2. **Return.** Restore the list position. Give the row a muted grey **Viewed** treatment without making it look disabled or relying on color alone. Reveal a readable, slightly indented **What's shared** line directly below that row. Say what leaves the app, who receives it, and why. Name the actual recipient and any enabled backup that can receive this request, in normal-weight text. The switch is still **Off**.
3. **Choose.** With the disclosure visible, the learner can switch that feature **On** from the list or open another preview. If they tap an unviewed or undisclosed feature's switch, open the preview without enabling it. Returning, watching, or marking a row Viewed is never consent. If an earlier disclosure has been hidden or replaced, show it again before granting a new opt-in; a past Viewed state is not enough. Switching **Off** does not require a preview or confirmation.

Keep **Skip for now** visible. Show: “Manage these features anytime in Settings.” Once a learner has made a choice, offer **Continue** to finish without changing it. Skip leaves unchosen features off; finishing the tour neither opts users in nor silently reverses a saved choice. Learners can skip without opening any examples. Dictionary lookup, ordinary study, and podcast playback still work without these optional cloud features.

Example of the returned list row (illustrative, not release copy):

```text
▶ Explain a phrase · Viewed                         [Off]
    What's shared: We send your selected text and context to
    [Provider] to explain the phrase.
```

Do not rely on small or low-contrast text for the disclosure. Keep the switch and its disclosure visibly associated, including with large text and screen readers.

## Settings → AI permissions

Reuse the feature list, detail pages, demos, sharing lines, and switch behavior. Show the choices already saved in Step 3. Remove the step number, tour progression, and Skip action. Each successful switch change saves immediately; show the real saved state and use existing feedback for failures.

Users can replay a demo without changing their choice. If they opt in from Settings, show the current disclosure before the **On** action there, too. They can turn a feature **Off** directly. For hosted features, carry the saved choices across clients for the same account; previews and Viewed styling are presentation state, not a permission record.

## Beta feature inventory

The current choices are **Explain a phrase**, **Organize your library**, and **Podcast Clips**. Podcast Clips covers an explicit short playback excerpt, not full-episode transcripts or automatic transcript alignment. Cloud pronunciation and voice search are separate proposals. Show only applicable rows on each platform. Confirm the actual request payload, product/API, effective primary and fallback, and retention and training terms before writing release copy. Do not present provider placeholders to learners.

| Feature                         | Example                                                 | What must be verified and disclosed                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Explain a phrase**            | “Spill the beans” → “Reveal a secret.”                  | Selected text, questions, and relevant context or history go to the text LLM. Where supported, follow-up questions can include a Clip transcript and episode context.                                                                                 |
| **Organize your library**       | “Group by genre” → Mystery and Science Fiction shelves. | Instructions and book metadata (such as titles and authors), not book files, go to the text LLM. Separate choice from explanations even when the same provider is used.                                                                               |
| **Cloud pronunciation**         | Tap a speaker to hear “thought.”                        | The word or sentence goes to the speech provider to produce audio. Show this only when server pronunciation is offered; on-device pronunciation is independent.                                                                                       |
| **Podcast transcripts & Clips** | Tap Clip → a short piece of playback appears as text.   | For full-episode transcription, the provider receives the audio link and can fetch the episode audio. For Clips, the provider receives a short excerpt of playback audio. Identify each actual recipient; neither path uses the learner's microphone. |
| **Dictionary voice search**     | A prerecorded “curious” appears in the search field.    | On Android, live microphone audio goes to the configured speech provider. Ask for system microphone access when the user actually uses the mic, with the required disclosure before the request.                                                      |

**iOS dictation:** The current [native lookup path](../../apps/mobile/src/features/contextualLookup/useNativeDictation.ts) does not require on-device recognition. The beta target is local-only with no network fallback. Verify this on supported devices and languages before excluding it from cloud disclosure; disable the mic path where the local-only guarantee cannot be met. See [Apple's on-device recognition documentation](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/requiresondevicerecognition.md).

**Not for this beta:** Live conversational chat, image generation, and OCR. Keep them out of the tour and unavailable to beta accounts, not just hidden in navigation. Confirm separately whether Live Captions, audiobook transcription, or any other cloud path ships; do not silently include them under these choices.

## Implementation order

1. **Confirm scope.** Trace every included request with the beta configuration, including retries, fallback routes, and platform differences. Exclude unverified paths. Use the verified recipients and data flows to finish `docs/drafts/privacy-policy.md` before publication. Use the [voice integration](../playbooks/voice-integrations.md) and [podcast runtime](../playbooks/podcast-system-runtime.md) playbooks as technical references.
2. **Build the shared list and details.** Prototype the Clip row first to check readability, return position, and the difference between Viewed and On. Then use the same row and disclosure behavior in onboarding and Settings. Keep demos local and provide a static example when motion is reduced.
3. **Enforce the saved choice in the app and backend.** Hide optional actions until an account has an affirmative choice for the current disclosure. An unavailable or loading snapshot grants nothing. Off hides Clip and stops shake capture without affecting playback; re-read the permission before sending Clip audio. The backend checks each covered operation on entry and rechecks the initiating grant at the provider boundary, including after queues and on fallback. There is no deployment bypass. Off stops future submissions and cancels in-flight work where possible; it cannot recall already shared data. If data types, purposes, or recipients materially change, require a new opt-in before sending under that expanded scope. A cosmetic copy edit does not require a new opt-in. A preview or legacy client must not bypass the server check.
4. **Verify before enabling in beta.** [Apple App Review §5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/) requires clear disclosure and explicit permission before personal data is sent to third-party AI. Where [Google Play's prominent disclosure rule](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) applies, show the disclosure directly before the consent or runtime permission request. The Step 3 list is our design, not a store-mandated layout or a guarantee of approval. Recheck the rules at submission time.

## Acceptance checks

- Skip Step 3 or view several demos without enabling anything: no covered provider request; core study remains usable.
- Return from a demo: restore the scroll position, mark only that feature Viewed, and reveal its readable sharing line. Tapping an unviewed switch cannot enable it. Verify the order and accessibility of the notice and switch on a small mobile screen.
- Enable one disclosed feature: only that scope becomes active. Settings shows the saved state; another hosted client sees the same state for the account. A failed save must not appear enabled.
- Turn a feature off: subsequent requests and queued retries or fallback attempts are blocked. A new recipient or expanded purpose is blocked under the old disclosure. Verify this at the server boundary, not just in UI tests.
- Confirm Android mic timing and iOS no-network dictation in the selected builds. Verify out-of-scope routes are unavailable to beta accounts, and that the shipped disclosures match the published policy and store submissions.
