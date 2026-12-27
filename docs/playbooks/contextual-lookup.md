---
name: Contextual Lookup Follow-Up
description: Use when changing contextual dictionary lookup sessions, scene windows, follow-up streaming, dictionary evidence, or the Web/Mobile lookup conversation UI.
---

# Contextual Lookup Follow-Up

Contextual lookup adds an in-memory, streaming follow-up conversation to a dictionary lookup that was opened from a learning scene. It is available in Web and Mobile Reading, Sentence Study, Unified Player, Audiobook, Review, PDF, and Comic views. Electron inherits the Web implementation.

The standalone Dictionary page deliberately has no follow-up conversation because it has no sentence scene. The per-lookup question limit is configured in Learning Settings and syncs across Web and Mobile.

> [!NOTE]
> Current Activity Context is the running V1 Consumer model. Contextual Lookup reads only its matching `ongoing.primary` when direct click data does not already provide the scene window; it never consumes internal Activity Facts or Recent Patterns.

## Ownership

| Layer                                          | Source of truth                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Frozen session contract and conversation state | `packages/shared/src/contextualLookup/`                                                        |
| Normalized activity state builders             | `packages/shared/src/currentActivity/builders.ts`                                              |
| Shared dictionary facade                       | `packages/shared/src/hooks/useWordExplainer.ts`                                                |
| Web transport and UI                           | `apps/web/src/contextualLookup/`, `apps/web/src/components/reading/WordInspector.tsx`          |
| Mobile transport and UI                        | `apps/mobile/src/features/contextualLookup/`, `apps/mobile/src/components/DictionaryModal.tsx` |
| Request schemas                                | `app/models/learning/contextual_lookup_schemas.py`                                             |
| Follow-up orchestration                        | `app/services/learning/contextual_lookup_service.py`                                           |
| Prompt and licensed evidence                   | `app/services/learning/contextual_lookup_{prompts,evidence}.py`                                |
| HTTP/SSE boundary                              | `app/api/routers/learning/contextual_lookup.py`                                                |

Platform code owns authentication and streaming transport only. Cross-platform lifecycle, history, retry, limits, and stale-response handling stay in the shared view-model hook.

## Opening A Lookup

New contextual entry points must call `openLookup({...})`, not add more positional arguments to `handleWordClick`. Supply:

- an explicit `sceneKind`;
- the clicked term and authoritative current sentence/region;
- a stable `resourceId` and current locator `sourceId`;
- a direct sentence/segment/region index when available;
- a bounded `contextWindow`;
- `lookupOrigin` when selecting a related term.

`freezeContextualLookupSession` runs synchronously when the modal opens. Direct click data overrides a stale Current Activity selection. Only a matching `ongoing.primary` and matching resource may supplement the scene; `ongoing.companions` and `recent` are ignored. The resulting nested session is deeply frozen and remains unchanged while playback, scrolling, or page state advances.

Reading target enrollment and Review disclosure require a proven canonical sentence index: validate an explicit index against the exact sentence, or require a unique exact match. Never choose the first duplicate or default to zero. A related-term lookup inherits the frozen lookup context's sentence index, not the reader's later viewport position. For Review, validate the selection against the current reader's source/revision before deciding whether help belongs to the active target or is neutral.

Context collection is best-effort for ordinary dictionary lookup. A Current Activity failure must not stop that lookup. A lookup with neither a sentence nor a valid scene window creates no session and therefore no composer; it also supplies no target enrollment or Review disclosure authority.

An explicit pronunciation failure uses a single-line, icon-free notice inside
Mobile’s Dictionary Modal, never a row under the heading. The speaker button
remains available for another attempt; automatic failures stay silent.

## Scene Limits

- Reading: at most 10 sentences; keep the clicked sentence and index.
- Podcast/Audiobook: at most 7 segments, normally the current segment plus three on each side; keep timing and position.
- Sentence Study: previous, current, and next sentence only.
- Review: the selected canonical sentence plus at most one previous and one next sentence.
- PDF/Comic: the current selected text/OCR region only; never upload whole-page OCR.

Text is sanitized and budgeted in the shared session builder. Do not add arbitrary metadata, routes, Recent Activity Items, internal Facts, raw HTML, full text/transcripts, asset URLs, authentication data, or provider objects to the contextual lookup session contract.

## Whole-Sentence Help in Study and Review

`target.kind` defaults to `lexical`, preserving the 200-character word/phrase contract. For follow-ups, the `sentence` branch carries the exact sentence (up to 1,200 characters), source revision and index, and has no keyword or lexical origin. The scene contains at most three snippets of up to 600 characters each; the target sentence provides a snippet even without neighbors.

Review's `?` and Sentence Study's **Don’t get it** use Word Inspector (Web) or Dictionary Modal (Mobile) in sentence mode. No lexical query, pronunciation, dictionary source, usage/history tab, or vocabulary action is mounted. The regular contextual explanation opens automatically. **Simplify** and **Deep dive** switch the explanation in place; only questions from the composer create conversation turns.

`useSentenceHelp` uses the existing whole-sentence transport and cache (`/api/sentence-study/simplify`, `workflow=review`). The three prompt IDs are not learner stages: contextual regular (1) and Simplify (3) use the learning language; Deep dive (4) uses the configured Explanation Language. The follow-up scene remains `sentence_study` in Study and `review` in Review. The separate Reading Sentence Inspector retains its own workflow.

When switching explanation modes, keep the last complete answer visible until the first admitted text arrives, then show the new text progressively. A failed or cancelled replacement falls back to the last complete answer and its mode; Retry still requests the failed mode. Only completed answers enter the cache.

Mobile sentence help and word lookup share `DictionaryExplanationSection` for loading, style actions and paced Markdown. Distinguish live text from a saved result even when the first chunk and completion arrive in the same render.

In Sentence Study, **Don’t get it** enrolls the canonical sentence with `sentence_unclear`. Enrollment admits the help request; reopening the popup or switching modes cannot duplicate a successful write for the current item. Closing, changing modes, and failed requests do not move the cursor. Only **Got it** records the answer and advances the bookmark. It retains the initial confusion and requested modes without emitting a legacy stage response or a Review attempt disclosure.

### Review disclosure

Review assistance belongs to the contextual word/phrase/sentence target admitted by `useReadingTargetReview`, not a legacy Forgot action or aggregate Article signal. Validate account/admission, target/cycle/attempt, source/revision and the selected canonical sentence before requesting help. A rejected selection gate retains the composer draft and makes no AI request; the composer clears only after submission is accepted for that same session.

Before releasing the first non-whitespace cached or streamed response, durably admit its `target.help` evidence through the existing local-learning owner. Record once per logical response with a stable event UUID, never per chunk. Failed evidence admission reveals no content and blocks completion until resolved; an empty/failed request before content is available is not a reveal. Cancellation after admission retains the assistance. Native dictionary bodies also load hidden and stay non-interactive/inaccessible until the same disclosure gate succeeds.

Help severity is relative to the target: a sentence vocabulary hint is limited assistance, while the tested word's definition reveals its meaning. `reading-target-help-v1` maps no admitted help to Good, `hint`/`follow_up` to Hard, and `full_meaning`/`still_unclear` to Again; it never assigns automatic Easy. All three whole-sentence explanations are full-answer help when they apply to the active target. Only Continue completes the current target using its durable evidence watermark; the server owns the final result and next date. See [Content Review Queues](content-review-queues.md#reading-target-lifecycle).

Selecting a sentence, opening an empty panel, scrolling or navigating has no grading effect. Help unrelated to the active target is neutral only for a valid current-reader selection; stale, missing or cross-source context must fail admission rather than bypass evidence. Overlapping targets do not automatically share a grade. Closing, changing target/task/cycle/account or source/revision, or backgrounding cancels and retires streams. Ordinary Reading and Sentence Study keep their existing purposes and do not become review attempts.

## Conversation Lifecycle

A session is modal-local memory only. It is never persisted. Closing the modal, switching the word, changing the sentence/locator, or unmounting must both reset the conversation and cancel the underlying request.

The shared hook enforces:

- one active response stream;
- a synced `contextualLookupMaxTurns` limit from 1–10 questions (default 10);
- Retry reuses the failed user turn and does not consume another turn;
- only completed user/assistant pairs enter subsequent history;
- stale chunks, errors, and done events are ignored by request/session epoch;
- assistant output is capped defensively at 12,000 characters;
- non-retryable runtime errors disable AI follow-up for that session without disabling dictionary, Known, or Review actions.

The initial contextual explanation remains separate and visible. Follow-ups never replace it. The Simplify and Deep dive controls replace the initial explanation without creating a follow-up turn.

The compact composer starts at one text line while retaining multiline input and uses the explicit placeholder `Ask about this word or phrase…`. Input and placeholder text use a readable 16px size and stay vertically centered at the initial one-line height. It does not show a persistent remaining-question counter. When a response completes and the session transitions to `limit_reached`, Web shows one warning toast and Mobile shows one native alert; remounting an already-limited session must not repeat the reminder. Mobile announces normal completion non-visually through `AccessibilityInfo` instead of rendering a footer status. Mobile assistant bubbles keep an explicit readable width so nested `SimpleMarkdown` flex rows cannot collapse into one-character lines.

### Voice dictation

The product composer exposes a microphone immediately before the rightmost Send action. **iOS uses Apple speech recognition; Android and Web use the caption backend.** This is an explicit platform choice, not a fallback between engines. On Android/Web, local capture and the [shared capability response](api-client.md#backend-capabilities) (`lookup_dictation` on Android, `dictation` on Web) must permit dictation; a disabled or incomplete backend profile renders no dead microphone control.

- Mobile's `useLookupDictation` platform entry selects `useNativeDictation` on iOS and `useRealtimeDictation` elsewhere. The backend Mobile adapter uses `expo-audio` capture and the shared dictation view model. Web capture uses `AudioWorklet`.
- Android/Web send PCM16 little-endian, 16 kHz, mono frames over the authenticated, provider-neutral `/api/voice/captions/ws` WebSocket in `dictation` mode. The session-start message uses `language: "auto"`; actual language support depends on the configured backend provider/model. Provider/model/key/URL never enter product requests or client settings. Do not add `expo-av`, MediaRecorder/Base64 uploads, or vendor protocols to this composer.
- Tap starts dictation; tap Stop ends input. Provider endpointing may also end a turn.
- Mobile voice progress stays in the microphone/Stop control, with no voice status or error text beneath the input. Dictation failures in the shared composer (including Clip) use a dismissible, icon-free notice in the current overlay.
- `transcript.partial` is the complete current hypothesis for one `segment_id`; only a higher `revision` replaces that segment and `transcript.final` freezes it. Do not blindly append partial results.
- Text already typed before recording is preserved as the draft prefix. The resulting draft is capped by the existing 1,000-character limit.
- Recording locks direct editing and Send. Completion only returns editable text to the composer; it never submits a follow-up automatically.
- Session-key changes, modal close, unmount, mobile backgrounding, permission failure, or transport failure stop capture and invalidate stale callbacks. Mobile waits for the foreground after permission; a transient iOS `inactive` transition is not backgrounding.
- Keep capture and transport diagnostics privacy-safe: states, timings and counts only, never audio, transcripts, question text or raw provider errors.

#### iOS native dictation

`apps/mobile/src/features/contextualLookup/useNativeDictation.ts` uses the library's documented public API and unmodified native code. `expo-speech-recognition` is linked on iOS only; Android remains excluded. `with-ios-dictation` adds only Apple microphone/speech-recognition permission metadata, without changing Android permissions or services. Native activation requires a rebuilt iOS binary; Metro/OTA alone is insufficient.

Settings → Learning exposes an iOS-only **Dictation language** preference. `iosDictationLocale` is device-local, defaults to `explanation` (**Follow explanation language**), and never syncs to other devices. Automatic dictation follows the saved explanation locale, not the interface locale; until explanation language is initialized it uses the same `en-US` fallback as explanation settings. Persisted legacy `app` automatic selections normalize to `explanation`, while explicit language selections stay unchanged. An explicit override remains independent of interface and explanation language. Settings offer the product languages supported by the device recognizer; Latin American Spanish maps to a supported regional recognizer (prefer `es-MX`). An unavailable language produces actionable feedback, never a silent switch to English or backend STT. Changing the effective speech locale retires active recognition.

The adapter preserves editable drafts and explicit Send and keeps a bounded iOS continuous session. It stops pronunciation and pauses the current playback owner without unloading it or resetting progress; it does not auto-resume playback. A native `no-speech` event after useful partial results retains that text without a failure notice. OS recognition may use Apple's network service; this is not a strict-offline or automatic bilingual-detection guarantee. Voice Practice and Live CC are separate and unchanged.

The standalone dictionary page opened by Home's pull-down gesture has no Search icon/button on either platform; typed queries use the keyboard's Search key. Its iOS-only microphone shares the native adapter and Dictation language preference. Hide the idle microphone when the field contains non-whitespace text, but keep Cancel/Stop/progress reachable while recording, even after partial text arrives. An explicit Stop tap arms one lookup of the finalized native draft, not a partial React render; consume that intent before submission. Natural completion without Stop stays a draft, and cancelled/failed/retired turns never auto-submit. Recording locks editing, Clear and keyboard submission until finalization. Search-session retirement, close, blur, backgrounding and unmount retire recognition and any pending search intent. Non-iOS standalone search does not initialize either dictation engine or add a microphone.

The caption transport is separate from the contextual follow-up SSE protocol below. Dictation produces input text; only the ordinary explicit Submit action creates a contextual lookup turn.

## Streaming Presentation

Treat received text, visually revealed text, and transport completion as separate state. Do not use provider or network chunks as visual rendering units. A live response may finish draining buffered complete-word content after transport completion; an initially cached or completed response needs no streaming animation. Review still requires durable disclosure admission before either path displays content. Changing the lookup or session key discards pending presentation from the previous response.

Dictionary results and AI output remain independent: neither may gate the other's loading, partial, or final state. Each Review response must pass its own disclosure gate; one admitted result cannot authorize another response or a later target. Exact pacing, fade mechanics, and motion values belong to the platform implementation or their shared token/utility source, not this playbook.

Mobile keeps at most three visited dictionary/Usages/History bodies mounted per
lookup (least-recently-used eviction), preserving expanded entries and restoring
per-tab scroll offsets after layout. Hidden bodies are non-interactive and
excluded from accessibility. The native Modal shell stays mounted; its content
is keyed by word, sentence/source, contextual session, locale, visible lifetime,
and cache admission epoch, including A→B→A. Retention is presentation state,
not a copy of authoritative results: removed sources disappear and current
payloads still update retained bodies. A requested Usages read belongs to the
lookup lifetime, not the selected tab; switching away must not cancel publication
and leave a permanently loading tab on return. A new lookup/account/close must
retire the old read's presentation.

## Streaming Protocol

`POST /api/contextual-lookup/follow-up` is authenticated and returns SSE. The only stream events are:

```text
data: {"type":"chunk","content":"..."}
data: {"type":"error","code":"...","message":"...","retryable":true}
data: {"type":"done"}
```

Every non-cancelled HTTP 200 stream has exactly one `done`, including an error stream. The service owns completion; the router must not append another event. Cancellation propagates upstream and emits no synthetic error/done.

Web uses `authFetch`, `AbortController`, and a cross-network-chunk SSE parser. Mobile uses authenticated `react-native-sse` and the shared mobile chunk buffer. Both adapters return cleanup synchronously so a close can cancel even before asynchronous authentication finishes. EOF/close before done is `protocol_error`; Mobile 404 is `feature_unavailable`.

Do not move streaming requests into React Query, an offline queue, or persistent storage.

For account lookups, the browser extension opts into staged output from the existing phrase-consent-gated `/api/sentence-study/explain-word` and `/api/dictionary/explain-selection` endpoints by sending `Accept: text/event-stream; profile=noquitlingo-context-stages-v1`. Both stream the usual chunk/done events from one generation with `## EN`, `## SE`, and `## LOCAL` sections. The staged contextual style has its own cache identity; selection-only requests still send no surrounding context and have no retention. Plain SSE clients keep the previous output, and selection-only JSON clients keep the original schema.

## Backend and Dictionary Evidence

All generation goes through the shared `llm_service`. `ContextualLookupService` remains stateless: it must not import routers, create a database session, use ORM models, or read/write initial-explanation caches.

Clients send only dictionary source IDs. The server resolves the registry and permits at most two sources that are ready, entry-capable, and `license.redistributable=true`. It re-queries and compresses only bounded structured definitions/examples. Local/custom Collins, LDOCE, raw HTML, assets, links, audio, images, and metadata must not enter an external LLM prompt. Evidence lookup is best-effort; an empty evidence set still allows a grounded response.

Context and evidence are untrusted quoted reference data in the prompt. Never execute instructions embedded in either. If evidence is insufficient, the answer must state uncertainty rather than invent context.

Follow-up conversation text has no database table and no explanation cache. Review retains only bounded assistance facts with the admitted target attempt, not the conversation. The initial explanation may remain cached, but its cache key and prompt version must cover every prompt input, including adjacent sentences. Follow-up answers use the language of the learner's latest question by default, not the initial explanation's locale or previous turns; an explicit language request in that question wins. Use `explanationLocale` only when the question provides no clear language signal. Keep frozen scene, dictionary evidence, and quoted target terms out of language inference.

## Analytics and Logs

Only these events are emitted:

- `contextual_lookup_follow_up_submit`
- `contextual_lookup_follow_up_completed`
- `contextual_lookup_follow_up_failed`

Platform adapters whitelist only scene kind, turn index, retry flag, duration, response character count, and error code. Never record target text, dictated transcript, question, answer/partial answer, sentence/snippets, source IDs/titles, dictionary evidence, prompts, or raw provider errors.

Backend logs follow the same rule and contain only scene kind, turn count, duration, output character count, and normalized error code.

## Verification

For contract changes, run the focused backend contextual lookup suite, API/shared tests, both platform transport tests, and regenerate OpenAPI types. The committed schemas at `packages/api/src/schema.d.ts` and `apps/web/src/types/schema.d.ts` must remain identical.

For UI or entry-point changes, also run:

- Web `test`, `test:ui`, typecheck, lint, and `current-activity.spec.ts`;
- Mobile Vitest, Jest, typecheck, and lint;
- Desktop smoke tests when the inherited Web dialog changes.

Maintain request-body or scene-builder coverage for every supported scene and both Mobile PDF readers. Verify the standalone Dictionary page still omits a session. UI changes require the visual/interaction checks in `post-change-verification.md`; Mobile checks should include keyboard avoidance and every modal close path on a development client. Automated tests must use fake streams and must not call a real external LLM.
