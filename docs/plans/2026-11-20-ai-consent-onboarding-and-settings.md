# AI and audio consent: onboarding and Settings

**Status: Historical, superseded by Revision 2.** The original plan below is not the current consent flow. See [setup and first use](../playbooks/web-nav-home-theme-v2.md) and [subtitle permissions](../playbooks/podcast-system-runtime.md#played-audio-transcript-alignment).

**Goal:** Let learners discover optional AI and audio features and choose what to enable in one place, without consent popups during ordinary study. This replaces the first-use proposal in the earlier mentor discussion.

## Step 3: More ways to learn

Use an optional final welcome step, separate from Terms acceptance and the Privacy Policy link. Stack feature rows vertically. Tapping a feature’s title opens its preview; the separate On/Off switch sets its permission. All switches start **Off** for users with no saved choice.

1. **Disclose.** Show a readable, slightly indented **What's shared** disclosure below each row by default. Say what leaves the app, who receives it, and why. Name the actual recipient and any enabled backup that can receive this request, in normal-weight text.
2. **Choose.** With the disclosure visible, the learner can turn that feature **On** directly. If they collapsed the disclosure, tapping the off switch reveals it first without opting in; the next tap enables the feature. Switching **Off** is direct even if the disclosure is collapsed. Switches never open a preview.
3. **Preview (optional).** Tapping a feature opens a detail page with a short animation or before-and-after example and a brief explanation. Use built-in sample content: no provider requests, learner data, or microphone access. Do not duplicate the sharing disclosure on the detail page. Returning restores the list position and shows the disclosure without changing the permission or adding a status label.

Keep **Skip for now** visible. Show: “Manage these features anytime in Settings.” Once a learner has made a choice, offer **Continue** to finish without changing it. Skip leaves unchosen features off; finishing the tour neither opts users in nor silently reverses a saved choice. Learners can skip without opening any examples. Dictionary lookup, ordinary study, and podcast playback still work without these optional cloud features.

Example of a list row (illustrative, not release copy):

```text
▶ Explain a phrase                                  [Off]
    What's shared: We send your selected text and context to
    [Provider] to explain the phrase.
```

Do not rely on small or low-contrast text for the disclosure. Keep the switch and its disclosure visibly associated, including with large text and screen readers.

## Settings → AI permissions

Reuse the feature list, detail pages, demos, sharing lines, and switch behavior. Show the choices already saved in Step 3. Remove the step number, tour progression, and Skip action. Each successful switch change saves immediately; show the real saved state and use existing feedback for failures.

Users can replay a demo without changing their choice. If they opt in from Settings, show the current disclosure before the **On** action there, too. They can turn a feature **Off** directly. For hosted features, carry the saved choices across clients for the same account.

## Beta feature inventory

The iPhone choices are **Explain a phrase**, **Organize your library**, and **Podcast Clips**. Confirm the actual request payload, product/API, effective primary and fallback, and retention and training terms before release. Do not present provider placeholders to learners.

- **Explain a phrase.** Selected text, questions, and relevant context or history go to the text provider. Clip questions may include the transcript and episode details, not the audio.
- **Organize your library.** Instructions and book details go to the text provider. Book files are not sent for this purpose. This is a separate choice, even if the provider is the same.
- **Podcast Clips.** The speech provider receives a short playback excerpt, not mic audio. The switch covers regular and shake-to-Clip capture. It does not cover full-episode transcription or background alignment.

**iPhone dictation:** Keep [Apple Speech](../../apps/mobile/src/features/contextualLookup/useNativeDictation.ts) and the [system permission flow](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition.md) when the learner uses the mic. Suggested Speech permission copy: “Apple may process your voice online to turn it into text.” Do not add an iPhone Step 3 dictation switch. A dictated follow-up stays in the input until the learner taps Send. The standalone dictionary search can start a lookup when dictation ends. See the [TestFlight release plan](2026-11-21-testflight-legal-release.md) for full public episode transcription and the separate public-word pronunciation path.

### Dictation on Android (later release)

Add an optional **Dictation** row inside Step 3, with the same setup available from AI permissions later. Use the real dictionary lookup pop-up. Start with the whole pop-up, then slowly zoom toward the mic beside Send while keeping the input visible. Show a tap, a short listening animation, and sample words appearing in the input. The demo never records, asks for permission, or sends anything. Offer a static example when motion is reduced.

Show the short sharing line naming the actual provider before **Enable dictation**. Only after the learner enables it, request Android mic access if needed. Live audio goes through our backend to the configured speech service. Show the live mic only with a valid choice and device permission. Tapping that mic starts dictation, with no first-tap prompt or text around the input. Skipping or declining leaves typing available. The Android standalone dictionary search has no in-app mic. This is not a TestFlight dependency.

**Not for this beta:** Live conversational chat, image generation, and OCR. Keep them out of the tour and unavailable to beta accounts, not just hidden in navigation. Confirm separately whether Live Captions, audiobook transcription, or any other cloud path ships; do not silently include them under these choices.

## Implementation order

1. **Confirm scope.** Trace beta requests, retries, fallback routes, and platform differences. Bring material gaps in the agreed scope back to the owner. Use the verified flows to finish the [Privacy Policy](../../../lumoralingo-website/docs/legal/privacy-policy.md). Use the [voice integration](../playbooks/voice-integrations.md) and [podcast runtime](../playbooks/podcast-system-runtime.md) playbooks as technical references.
2. **Build the shared list and details.** Prototype the Clip row first to check readability and that returning from the example preserves the list position. Then use the same row and disclosure behavior in onboarding and Settings. Keep demos local and provide a static example when motion is reduced.
3. **Enforce the saved choice in the app and backend.** Hide optional actions until an account has an affirmative choice for the current disclosure. An unavailable or loading snapshot grants nothing. Off hides Clip and stops shake capture without affecting playback; re-read the permission before sending Clip audio. The backend checks each covered operation on entry and rechecks the initiating grant at the provider boundary, including after queues and on fallback. There is no deployment bypass. Off stops future submissions and cancels in-flight work where possible; it cannot recall already shared data. If data types, purposes, or recipients materially change, require a new opt-in before sending under that expanded scope. A cosmetic copy edit does not require a new opt-in. A preview or legacy client must not bypass the server check.
4. **Verify before enabling in beta.** [Apple App Review §5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/) requires clear disclosure and explicit permission before personal data is sent to third-party AI. Where [Google Play's prominent disclosure rule](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) applies, show the disclosure directly before the consent or runtime permission request. The Step 3 list is our design, not a store-mandated layout or a guarantee of approval. Recheck the rules at submission time.

## Acceptance checks

- Skip Step 3 or view several demos without enabling anything: no covered provider request; core study remains usable.
- Tap a feature row to open its demo. Returning restores the scroll position and shows that feature’s disclosure without changing the permission.
- Enable a disclosed feature directly from its switch without opening a demo. If its disclosure was collapsed, the first tap only reveals it. Verify the order and accessibility of the disclosure and switch on a small mobile screen.
- Enable one feature: only that scope becomes active. Settings shows the saved state; another hosted client sees the same state for the account. A failed save must not appear enabled.
- Turn a feature off: subsequent requests and queued retries or fallback attempts are blocked. A new recipient or expanded purpose is blocked under the old disclosure. Verify this at the server boundary, not just in UI tests.
- Verify the iPhone Speech prompt, and test Android opt-in and mic timing separately for its release. Verify out-of-scope routes are unavailable to beta accounts and shipped disclosures match the published policy and store submissions.
