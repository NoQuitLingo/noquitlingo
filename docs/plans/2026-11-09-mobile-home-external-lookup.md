# Mobile Home and external-text lookup

- **Status:** implementation in progress; Home/in-app lookup requirements below incorporate the user's subsequent UI feedback. Native entry and measured-motion acceptance remain separate gates.
- **Date:** 2026-11-09.
- **Final acceptance:** the user will perform final acceptance testing. The broader native-build, visual, and performance gates below are not satisfied by this UI revision.
- **Current feedback iteration:** per the user's latest instruction, stop unit-test authoring and UI/test automation; focus on feature code and leave runtime validation and feedback to the user.
- **Change discipline:** maintain native modules/plugins/configuration, not generated `android/` or `ios/` projects. Preserve unrelated repository changes and original dictionary files. Do not use git worktrees or delegate feature coding.

## 1. Approved behavior

### Home

A deliberate downward pull starting at Home's top opens a dedicated lookup screen. Mirror Reading's end-of-chapter upward pull: the same full-circle progression, release-to-commit behavior, readiness haptic, and reset timing. Show the downward affordance only during a pull; Home has no persistent search icon. Cancelled/subthreshold pulls must reset without navigation. Preserve ordinary vertical scrolling, horizontal rails, diagonal gesture rejection, Home state, and scroll position on return. Expose a screen-reader lookup action without adding visible Home chrome.

Home lookup focuses its input and opens the keyboard. External lookup pre-fills and immediately submits the supplied text, keeps the keyboard hidden until editing, and returns to the source app on Back/Done without replacing selected text.

### Routing and dictionary results

- One word uses dictionaries only. Two through six words run AI and the full-query local/configured remote dictionary lookups independently, with AI displayed first. More than six words use AI only. No request merely while typing.
- Normalize surrounding/repeated whitespace for routing. Contractions and hyphenated compounds count as single words. Keep the full query available for display/editing.
- Routing is automatic: no Dictionary/Explain buttons or mode overrides. Never silently substitute a keyword from an expression.
- A single-word dictionary miss stays a dictionary miss, with no AI stage or AI action. Hide completed no-match dictionaries from source tabs. If none match alongside AI, omit the empty dictionary pane; for dictionary-only results, show one concise no-match message rather than one empty result per source. Pending, unavailable, and failed reads are not confirmed misses. Pending sources without a match use the neutral lookup-loading state, not provisional source titles/tabs that flash and disappear. Show a source tab once it has a result or an actionable failure; keep any supplied usable results visible while other sources finish.
- Use source tabs and horizontal swiping together, preserving configured ordering, progressive source results, and only one mounted native publisher viewer. Keep the most recently opened local viewer attached in its offscreen pager slot while inspecting structured results, preserving its ready DOM, selected entry, and scroll position without a new preparation cycle on return. Another local source replaces that one retained native viewer; never accumulate a WebView per source. Keep a small bounded set of structured pages for return navigation. Source switching does not submit another lookup. Standalone structured definitions use the existing card presentation, and linked local HTML has a matching inset, bordered, rounded card frame around its native viewer. Use compact lookup spacing: 12-point side insets, 8-point top insets, and tighter structured entry-header/body vertical padding; other Reading surfaces remain unchanged. Handle both structured dictionaries and linked original MDX/MDD content/resources.
- Reuse the app's enabled dictionary configuration in the iOS extension, including device sources when OS file access is valid.

### Account, connectivity, and lifetime

| State                         | Policy                                                                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signed in and online          | Up to six words: enabled local and configured remote dictionaries. Multiword input also gets authenticated AI, displayed first.                                                        |
| Signed out or expired session | Guest local-only lookup. No remote dictionary or AI requests and no forced login wall.                                                                                                 |
| Offline or AI unavailable     | Up to six words: retain available dictionary results for the full expression; no keyword fallback. Longer input shows an honest AI-unavailable state, not invented dictionary results. |

Device dictionary grants/catalogs are independent of an account token. Local publication must not wait for a remote source or session resolution. Distinguish pending, failed, unavailable, and completed-no-match sources. Do not expose a previous account's results or credentials.

Close, replacement query, background/source retirement, and account/backend changes must cancel or retire owned work. Late completions cannot overwrite the current query. Do not automatically replay old selected text after reconnect/reopen.

### AI, privacy, and input bounds

For multiword input, exactly two progressive AI stages, not a conversation. Single-word input has neither stage:

1. A short English meaning, generated after submission when AI is applicable. Present the completed brief only after its matching layout measurement is ready, avoiding a visible extra resize after the sentence appears.
2. A second, swipeable page holds the fuller explanation in the existing Settings explanation language. Two compact dots in one shared footer below the text indicate position and also permit accessible page selection. Keep their visible centers 16 points apart while preserving separate 44-point tap targets. The footer stays outside both the translated page track and the scrolling text, so incoming text never moves or replaces it. Between the content-sized brief and fixed-height detail, resize the panel and footer with the existing page motion rather than jumping on page commit. After the brief completes, a committed left swipe (or second-dot selection) starts the detail request immediately, overlapping the settling animation. If that language is English, the second page's accessible label is **More detail**. Both pages retain their content and the same in-flight detail request. Swiping back and forth must not re-submit pending or completed work; only an explicit Retry or a new query starts another detail request.

Explain the actual selected expression/passage without inventing surrounding Reading context or uploading private dictionary HTML. No generated images, third stage, saved conversation, or follow-up-question UI. Existing Reading behavior is unchanged.

New Home/external lookups are session-only: no saved search history, raw selected-text application logging, or newly persisted AI explanations. Avoid persistent client response caching for this session path. This is application-controlled retention, not a guarantee about the upstream AI provider.

Enforce a **2,000-character maximum** on client and server for the new standalone contract. Reject oversized input with an editable error; never silently truncate. This bound does not choose dictionary versus AI and does not alter Reading's existing input contract.

## 2. Product style and layout acceptance

This is a LumoraLingo surface, not a separate generic dictionary tool.

- Reuse canonical `packages/ui-tokens`, the Mobile theme scope, existing typography, spacing, radii, controls, loading/error treatments, and Reading source-tab conventions. Do not introduce an unrelated palette or parallel design system.
- Inspect current Home and Reading lookup on the test builds before changing their shared components. Compare the candidate against those actual product surfaces.
- Start directly with the search/edit row and inline Back control: no visible Lookup title or Dictionary/Explain buttons. For two through six words, show AI first and dictionary sources/results below it without waiting for AI to finish. Keep expanded AI readable without displacing the native dictionary viewer. Replace the temporary icon candidates with a two-page AI pager and a closely spaced pair of position dots in a footer below its text viewport. The footer follows deliberate page-size transitions but remains fixed during streaming; do not place or duplicate the dots inside the retained scrolling page bodies. Page one is brief English; page two is target-language detail. Keep page labels accessible rather than adding visible titles or text buttons. Preserve vertical reading within each page and horizontal swipe arbitration. A gesture starting in explanation text stays in that inner scroller through its top/bottom boundaries and momentum; it must not move the outer page into the dictionary. Resolve this on the native gesture thread, not by toggling outer scrolling from React touch callbacks. Fit the brief page to its intrinsic text height, but give the detail page a fixed half-height viewport based on the available results area. Streaming detail must scroll rather than resize that viewport. Follow new output only while the user remains at the end; manual upward scrolling pauses following until they return to the end. Keep those scroll positions when changing pages. Do not append a loading spinner while text is streaming. Follow the tail only after text/native layout has committed; coalesce scrolling and stream publication by frame without imposing a word/character reveal cap. Drain buffered network data in bounded JS work slices rather than delaying after every read, and reuse unchanged Markdown lines while the current line grows. Back dispatches navigation before stream cleanup and cancels the reader without awaiting the response body. Use the app's neutral search surface and restrained controls; no persistent stage labels or explanations that duplicate obvious visuals.
- When AI and dictionary results coexist, upward dictionary scrolling folds the explanation away so dictionary results can fill the available area. Scrolling downward reads the dictionary back to its top before continued downward movement unfolds the explanation. Keep source tabs pinned and horizontal swipes independent of this vertical handoff. Register the native publisher viewport alongside the horizontal pager so its touch lock cannot cancel source swipes; the outer vertical scroll gesture waits for horizontal intent to fail. Retain the current AI page, stream, and dictionary viewer rather than remounting or restarting them. Use one persistent outer scroll flow: structured entries have natural height, while native entries stay bounded to the measured results viewport minus the source strip and use their existing inner/outer scroll delegation. Preserve source-specific reading depth; deferred restoration must yield to a new touch. Keep an already-folded explanation out of view when its height changes.
- Report lookup failures, access/connection fallbacks, invalid submitted input, and unavailable external selections through the existing native notice surface, not small inline error paragraphs. Deduplicate notices for each query/attempt and do not replay them while switching retained pages. Keep safe Retry controls available without displacing usable results; ordinary loading and no-match/no-configuration empty states remain in the results area.
- Preserve safe areas, native Back/Done placement, touch/accessibility targets, focus order, screen-reader labels, keyboard resizing, and long-query wrapping. No clipped source names, trapped nested scrolling, or result content under the keyboard/navigation bar.
- Check light/dark mode, a narrow viewport, larger text, and both keyboard states. Use the existing i18n catalogs and Settings language; do not hard-code product copy.
- The native iOS extension must receive an equivalent token/theme/locale projection and reuse existing bundled fonts where supported. Keep native controls and platform affordances, but match the app's visual hierarchy and result layout.

## 3. Ownership and implementation design

### Shared and backend contract

Add small, explicit standalone input/routing/session helpers instead of pretending external text belongs to a Reading resource. Reuse existing dictionary source/read models with an exact-query/no-keyword-fallback path. Do not reuse the full Reading hook blindly: it currently includes history, retained-cache, conversation, and observation behavior inappropriate here.

Reuse existing application dictionary-read endpoints and their current access restrictions. Add an authenticated standalone explanation contract in Pydantic and the existing application API, with two allowed stages, the 2,000-character bound, and nonpersisting responses. The existing endpoint accepts `Accept: text/event-stream` for real provider deltas (`chunk`, safe `error`, terminal `done`) while retaining JSON responses for existing clients. Keep the 12,000-character output cap, cancellation, and whole-request deadline. Native Mobile uses streaming-capable Expo fetch through shared authenticated transport; mark a stage complete only after terminal completion, not merely because partial text exists. Its service must call the shared `llm_service`, retain existing authentication/usage limits, redact prompt/answer logging, and bypass Reading's persistent explanation cache. No database migration should be needed. Generate client API types with `pnpm turbo gen:types` before clients consume the new schema.

Likely owners:

- `app/models/learning/` — bounded standalone request/response schemas.
- `app/api/routers/learning/dictionary.py` — thin authenticated standalone explanation route alongside existing reads.
- `app/services/learning/` — small standalone explanation owner reusing generation infrastructure and existing brief/deeper language behavior.
- `packages/api/src/endpoints/dictionary.ts` — typed application transport.
- `packages/shared/src/utils/` — pure standalone validation/routing/session policy where shared ownership is useful.

### Mobile screen and Home gesture

Evolve `apps/mobile/app/dictionary.tsx` into route orchestration over a feature-owned lookup session/screen. Reuse `DeviceDictionaryBody`, existing structured result projection, source-tab behavior, and existing Markdown/native controls rather than copying the entire Reading modal.

Add explicit guest admission for this route in the existing auth-guard boundary. Guest mode must not trigger remote source discovery, remote lookups, initial explanation, history, or prefetch as an incidental effect of mounting providers/hooks.

Home owner: `apps/mobile/src/features/nav/screens/NavScreen.tsx`. Gesture reference: `reading/native/ReadingContinuation.tsx`; share its progress policy through `components/pullProgressMotion.ts`. Reuse `PullProgressAffordance.tsx` in the downward direction without changing existing horizontal behavior.

Use Gesture Handler/Reanimated shared values for top-edge admission, pull offset, ring progress/readiness, and reset. Do not drive gesture frames through React state or perform network, dictionary, logging, or heavy rendering in gesture callbacks. Cross to the RN thread only for a guarded readiness haptic and committed navigation; do not add a second entry haptic. Prefer existing native-stack navigation and keyboard behavior; adjust only from measured evidence.

### Android external text

Add a focused maintained Android native module/Activity and configuration plugin. The exported Activity accepts `ACTION_PROCESS_TEXT`, `CATEGORY_DEFAULT`, and `text/plain`; read both `EXTRA_PROCESS_TEXT` as `CharSequence` and `EXTRA_PROCESS_TEXT_READONLY`. Do not return modified text.

Use consume-once, transient native payload/session delivery. Do not put raw selected text in replayable deep-link URLs or persistent storage. Derive package/scheme identities from the effective app configuration.

Existing MainActivity is `singleTask`, so an ordinary deep link is not sufficient to prove Back returns to the source. Implement explicit external-session/task completion without globally changing normal launcher navigation. Verify cold entry, warm app/history, repeated selections, cancellation, and Android Back on the real OS menu path.

### Supported iOS extension

Use a text-capable Swift Share/Action extension with its own UI and Done/cancel lifecycle. Do not enable Expo's containing-app-launch workaround. Keep outbound sharing unchanged. URL-only input must not trigger clipboard access or fetching a page.

The extension must be small and extension-safe, not boot the main React Native app. Extract reusable Foundation/WebKit dictionary reading/presentation from the existing native module behind an extension-safe core; keep a thin Expo bridge in the containing app. Keep linking, scanning, catalog mutation, recovery, and index building in the app.

Critical existing owners:

- `modules/local-dictionaries/ios/DictionaryStore.swift` — bookmarks, read-only descriptor access, catalog/index ownership, native reader.
- `modules/local-dictionaries/ios/LocalDictionaryView.swift` and presentation policy — publisher isolation and viewer lifecycle.
- `modules/local-dictionaries/LocalDictionaries.podspec` — separate extension-safe core from Expo dependencies.
- `src/lib/platform-init.ts` and existing auth lifecycle — guarded native state publication/retirement.
- `app.config.js` / `plugins/` — idempotent extension target generation, embedding, entitlements, resources, and identity variants.

Store nonsecret settings/theme/locale/source ordering in an atomic App Group snapshot. Share only an appropriately guarded access-token projection through a shared Keychain group, never the existing MMKV database or a refresh token. Missing/expired/rejected credentials mean local-only, with no extension refresh or `/me` request. Fence requests and delivery by account/backend/runtime generation; revoke on account retirement. Publisher WebKit never receives credentials.

Use an extension read-only catalog generation; do not point it at a mutating app singleton. Process-local locks are insufficient for shared index cleanup. Preserve original files in place/read-only and keep leases/generation checks until reads actually finish.

The extension's local viewer requires iOS 18.4+, matching the existing native capability; do not raise the containing app minimum unnecessarily. Start with one reader job and one publisher viewer. Measure actual extension memory rather than inventing an Apple memory ceiling.

## 4. Ordered delivery and gates

1. **Plan and baseline:** write this document before code; capture current product styling and Reading's end-of-chapter pull animation. Freeze measurement scenarios and build/source identity.
2. **Native feasibility gates:** prove supported Android task return and real iOS extension-process access to app-created external-folder bookmarks, MDX, MDD, and sidecars with the app terminated. Add the smallest maintained harness necessary. An App Group or a native unit test alone is not proof of transferable file permission.
3. **Standalone contract:** implement bounded schemas, nonpersisting authenticated AI, exact-query routing, focused service/helper tests, and generated API types. Verify Reading defaults are unchanged.
4. **Mobile lookup and Home:** implement source/result UI, two-stage AI, guest/offline/error states, entry controls, UI-thread gesture, and account/query cancellation.
5. **Native integration:** complete Android transient-session delivery and iOS extension UI/core/state sharing using the feasibility results. Verify clean and repeated native generation.
6. **Build and scoped verification:** focused JS/UI/backend/native checks, Android build on the authorized Ubuntu host, and iOS build on the Mac mini from the matching owned source snapshot.
7. **Real UI and motion verification:** execute the matrix below; fix measured failures and repeat the unchanged scenarios. Hand off developer evidence and remaining limitations for the user's final acceptance.

If a feasibility gate fails, do not quietly drop iOS local dictionaries, copy the full corpus, launch the app through unsupported APIs, or call an online-only extension complete. Record the concrete blocker and continue independent approved work. The user requested no further requirements questions; do not reopen settled product choices.

## 5. Animation smoothness: explicit acceptance gate

Smoothness is not established by a screenshot, a mocked gesture test, Router state, a build, or a loading spinner.

### Scenario and instrumentation

- Baseline: Reading end-of-chapter pull progress/release/reset and normal Home scrolling. Candidate: Home pull progression, threshold reversal, subthreshold cancellation, committed navigation, keyboard appearance, and return.
- Cover drags beginning away from the top, horizontal rails, diagonal motion, rapid repeat pulls, and slow/failing dictionary/AI work. Result delivery must not freeze the gesture or transition.
- Keep device, refresh mode, build kind, data/configuration, cache profile, and gesture script fixed. Record cold and warm entry separately. Check thermal state before/after Android captures.
- Record the interaction as a replayable path before repeated runs. Use three comparable warm motion captures and two cold-entry captures per platform; retain valid slow runs and disclose invalid/excluded captures with reasons.
- Capture screen recordings and Android frame timing (`gfxinfo`/Perfetto as appropriate). Use React/Hermes plus native profiling for attribution, then a separate minimally instrumented run for acceptance. Do not poll accessibility, dump UI, take screenshots, or evaluate debugger code during the timing window.
- Align input, first progress paint, release, first lookup paint, usable input, keyboard settlement, and close. Exclude remote definition/LLM completion time from the local transition-ready metric; report those waits separately.

### Predeclared engineering targets

- Continuous, directionally correct pull/ring motion; no visible jump, frozen progress, overshoot/retrigger, double navigation, or duplicate entry haptic. Cancellation/reset must match the Reading continuation baseline.
- No application-attributable UI-thread stall of 100 ms or more during pull/reset/navigation in the controlled warm scenario.
- Target first lookup chrome paint within 250 ms of release in warm runs, with query controls becoming usable without waiting for a dictionary or AI response. Report keyboard settlement separately because OS keyboard animation is not app frame time.
- Inspect late-frame counts and intervals against the actual display refresh budget, and compare with baseline. Do not claim stable population percentiles/FPS from sparse short captures. Any repeatable candidate-only jank requires attribution/fix and remeasurement.
- Respect reduced-motion and haptic preferences. Keep route/input state and functionality correct when motion is reduced.

Development profiling is diagnostic; release-facing smoothness claims require a matching preview/release build. Simulator measurements do not establish real-iPhone haptic feel or device thermal/performance behavior.

## 6. Functional and visual verification matrix

| Area            | Required developer evidence                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home            | Top-only commit, cancellation/reversal, normal vertical scroll, horizontal/diagonal arbitration, one readiness haptic, no resting search icon, screen-reader action, keyboard, return state.                     |
| Word/expression | One-word dictionary only; two-to-six-word AI plus dictionaries; over six words AI only; contractions/hyphens/whitespace; no mode buttons, word AI, keyword substitution, or typing requests.                     |
| Dictionaries    | Multiple enabled sources/order; progressive local/online results; structured and original HTML/MDD resources; source switch and viewer disposal.                                                                 |
| AI              | Stable completed brief English; second-page commit starts Settings-language detail during the transition; two dots; retained pages/no duplicate request; explicit retry after stream failure; no chat/images.    |
| Scroll handoff  | Forward folding and reverse top-boundary reveal for structured/native entries; sticky source tabs; horizontal source switching at depth; retained AI page/stream and local viewer; late layout/keyboard changes. |
| Access          | Signed in, signed out, expired/revoked during a request, offline, failed source, AI error, no-match, no local files/permission. Local results remain usable.                                                     |
| Size/privacy    | 2,000 accepted / 2,001 rejected consistently; no clipping, history, raw-text logs or new persisted AI cache entries; inspect owned data/log paths.                                                               |
| Android OS      | Real selection menu, cold/warm/history cases, read-only input, repeated selections, editable oversized input, Back to host, no replacement text.                                                                 |
| iOS OS          | Real host Share/Actions, selected text versus URL-only attachment, app terminated, Done/cancel, shared file permissions/resources, token/account withdrawal, bounded memory.                                     |
| Style/layout    | Compare against Home/Reading; light/dark, narrow viewport, larger text, safe areas, long query/source labels, keyboard shown/hidden, focus and accessibility.                                                    |
| Lifetime        | Close/new query/background/account/backend replacement; no stale result or replay, old audio/viewer/work disposed.                                                                                               |

Use existing coverage first and add only distinct smallest-layer cases. Native recognition/paint/task behavior still needs device evidence. Execute owned regression paths twice consecutively where applicable; do not substitute synthetic intents for the real selection-menu acceptance path.

## 7. Commands, environments, and handoff

Existing lanes to scope to the changed files:

```bash
pnpm turbo gen:types
pnpm --filter @lumoralingo/mobile test -- <focused-test-files>
pnpm --filter @lumoralingo/mobile test:jest -- <focused-test-files>
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
uv run pytest <focused-backend-tests>
git diff --check
```

Follow the native dictionary build runbook, ARM64 preview APK skill, and Mac native build instructions before generating/installing shells. Verify host checkout/source/build hashes; the remote checkouts initially differ from the Windows checkout. Do not assume a reachable device, successful preflight, stale installed bundle, or successful build proves the feature.

The user permits replacing the installed development/test app and stopping/restarting backend/Metro processes on the supplied setup. Use representative dictionary files, not the full 36+ GiB collection. Do not delete original dictionary files, unrelated device data, or repository changes, and do not deploy to production.

Keep raw videos, traces, identities, metrics and diagnostic reports under ignored `.local/` locations; redact serials, credentials and private text. This tracked plan is not a benchmark archive. Handoff must state changed paths, exact commands/results, measured motion evidence, unverified boundaries, and a concise final manual acceptance checklist for the user.

## References

- [Mobile architecture](../playbooks/mobile-architecture.md)
- [Dictionary runtime](../playbooks/dictionary-runtime.md)
- [API client](../playbooks/api-client.md)
- [Contextual lookup](../playbooks/contextual-lookup.md)
- [Internationalization](../playbooks/internationalization.md)
- [Design tokens](../playbooks/design-tokens-best-practices.md)
- [Frontend/mobile testing](../playbooks/frontend-mobile-testing.md)
- [Backend testing](../playbooks/backend-testing.md)
- [Application performance benchmarking](../playbooks/application-performance-benchmarking.md)
- [Mobile React profiler](../playbooks/mobile-react-profiler.md)
- [Visual automation verification](../playbooks/visual-automation-verification.md)
