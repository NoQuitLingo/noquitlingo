# User-Facing Feedback

Use this playbook when adding or changing errors, warnings, confirmations, notices, empty states, permission guidance, or long-running task status on Web, Mobile, or Desktop.

## Product Contract

Every failure message answers three questions, in this order:

1. **What happened?** Use the user's task, not an implementation component.
2. **What happened to their work?** Say what was saved, retained, or lost when it is not already clear from the outcome.
3. **What can they do now?** Provide a direct action whenever recovery is possible.

Keep the primary message short. Put request IDs, paths, provider names, status codes, and logs in an optional support detail, never in the main message.

## Safe Error Boundary

- Never render an unknown `Error.message`, backend `detail`, native exception, stack trace, URL, or file path as product copy.
- Map known status/error codes to stable product language. For unknown failures, use a domain-specific fallback supplied by the caller.
- Raw details belong in structured logs. A sanitized request/support ID may be shown separately as `Support code: ...`.
- Authentication failures must not reveal whether an email address exists.
- Do not promise that diagnostics were uploaded unless an explicit, consented upload succeeded.

## User Copy Versus Developer Diagnostics

The same failure has two outputs with different audiences:

| Audience      | Include                                                                                                                 | Exclude                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| User          | task, consequence, recovery action, optional support code                                                               | raw exception, stack, status code, provider/runtime names, URL/path                             |
| Developer log | stable event and operation, severity, category, HTTP status, structured error code, exception class, support/request ID | credentials, embedded URL auth, learning content, request/response body, audio, full local path |

Severity policy:

- **No warning/error log** for ordinary validation mistakes, expected empty states, or user cancellation.
- **Warning** when the product recovered, retained the user's work, or can retry automatically.
- **Error** when a requested operation failed, user work may not be saved, or a screen cannot load.
- **Fatal** remains a platform crash record; the user still sees calm recovery copy.

Client code uses `getActionFailureDiagnostics` through its platform reporter. Backend request failures remain authoritative in structured backend logs and are correlated by request ID. Do not send production frontend logs through the development-only log bridge, and do not turn diagnostic failures into analytics events.

## Choosing the Surface

| Situation                           | Surface                              | Required behavior                                                |
| ----------------------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| Successful, non-critical completion | Notice/toast                         | Brief, non-blocking, dismissible                                 |
| Recoverable action failure          | Inline feedback or actionable notice | Keep context and offer one safe recovery action                  |
| Whole-screen load failure           | Persistent error state               | Explain the failed task and provide recovery and a way back      |
| Destructive or irreversible choice  | Confirmation dialog                  | Name the exact action and consequence                            |
| Permission needed                   | Dialog or inline guidance            | Explain the benefit; offer **Open Settings** when applicable     |
| Long-running task                   | Persistent progress/status           | Do not use a sequence of short-lived toasts as the only status   |
| Fatal application failure           | Recovery screen                      | Calm language; **Reload/Relaunch** plus optional support details |

Ordinary notices begin with the message or title, without a leading status icon.
They use an opaque surface with a soft shadow. Short messages size to their
content and longer messages wrap without truncation. Tap-to-dismiss Mobile
notices with only a message use a centered inverse capsule. Dismiss-only Mobile
notices with a title and Web toasts use a neutral border and primary text. Tap or
select the capsule to dismiss it. Recovery notices can use the capsule body as
an action without a second text button. An indefinite notice keeps a separate
close control. A timed recovery notice can omit it when a durable recovery entry
remains available after it disappears. Preserve queueing and screen-reader
behavior.
Native Mobile and narrow Web place notices below the top safe area/header;
desktop Web and Electron default to the bottom end, clear of the audio player,
reader controls, and upload status stack. Leave the header and toolbar usable.
Explicit top/bottom placement remains available for specialized callers. Prefer
one line on desktop when space permits; allow readable wrapping without clipping
or leaving a short last line when the notice can reasonably be wider.
Native dialogs are overlays: keep their presentation anchors out of the root
navigator’s layout. A SwiftUI alert trigger can have a measured height even
when it only contains empty text.

Do not use a blocking alert merely to acknowledge an ordinary failure. Do not tell users to retry without presenting a retry control when the app can safely perform it.

Mobile signup keeps field validation inline. A failed submission shows one
single-line, icon-free notice: the retry wait when one applies, otherwise the
mapped failure message. Both signup routes keep the draft and enforce the same
wait; the challenge must not show another countdown for that signup wait.

Healthy cache restoration and background revalidation are silent, including stale
content that remains usable while a refresh is pending. A failed automatic refresh
also stays silent when the affected content remains usable: do not insert a banner,
shift the layout, or emit a toast from an error-observing effect. Cache provenance
alone must not produce a banner or retry action.

Explicit refresh failures use one brief, dismissible informational snackbar/notice;
the normal refresh control remains available after dismissal. Inspect the completed
read outcome, including retained-cache failures (which may resolve rather than
reject), instead of reading stale React error state. Coalesce concurrent manual
refreshes and discard feedback after the initiating account/resource is retired.
Refresh notices follow the shared placement: top on Native Mobile and narrow
Web, bottom end above the mini-player on desktop Web, without moving page content. Do not replay notices on navigation or every failed
background request. A cached list is not a downloaded document/audio guarantee,
and a failed request alone is not proof that the device is offline.

Keep persistent recovery for missing required content, failed pagination at the
list footer, and local persistence failures or document-revision restrictions. Optional status
or transcript refreshes must not claim that healthy playback failed. Review still checks the current queue
when starting; that internal check needs no landing-page announcement. PDF/Comic
readers save genuine navigation to durable device bookmarks without waiting for
remote confirmation. Normal offline saves, pending sync, and transient sync
failures need no banner. Show retry for local save failure or document change;
show a non-blocking position choice only on entry when two independently changed
positions need reconciliation. Never interrupt active reading with a late jump
or conflict prompt. Web and Mobile share save/document notices through
`getVisualReaderNotice`.

Keep failure domains separate: transcript/content-detail refresh failures do not
mean audio failed, and a retained reading/study session did not fail to open.
Use contextual update feedback with a retry that does not restart healthy audio
or learning sessions. Automatic optional OCR status checks remain quiet; an
explicit scan may report its own failure. Pull-to-refresh indicators track the
user's refresh gesture, not all background cache reads.

## Desktop Notice Retry Controls

Keep transient action errors out of otherwise usable content and dialog layouts.
For a dialog-owned failure, show the floating notice above the backdrop and
within the dialog's focus boundary. Name the failed task without first-person
phrasing. Add retention or recovery details only when they help users decide
what to do; omit generic **Try again** and redundant reassurances from the body.
Reuse the original control when it can repeat the action safely. An automatic
transition failure can be informational when users can continue manually.
When a notice needs a separate retry, use a localized, accessible retry icon,
not a text button or disclosure chevron. Replace a contextual operation's
previous notice and retire it with the operation. Do not remove primary
recovery on a blocking screen or replace task-specific actions such as
**Choose another file**.

## Mobile Retry Controls

Reuse the form's submit button to repeat the same submission when safe. When
recovery needs a separate control, place one retry icon button next to the
affected item or load state. Visible **Try again**, **Retry**, and localized
equivalents are prohibited on retry buttons, including buttons with an icon.
State the failure once and omit instructions that repeat the adjacent action.

Give the button a localized accessibility label that names the task and a
reachable touch target. Indicate progress in place and prevent duplicate
requests while retrying. Keep task-specific labels for distinct actions such
as **Choose another file** or **Open Settings**.

## Session Recovery

Credential recovery comes from the auth-owned reauthentication episode, not from
cover failures, offline guesses, timeouts, or individual failed requests. A normal
access-token refresh that succeeds stays silent.

Mobile keeps the current screen and retained local access. Home shows a compact,
opaque themed capsule: **Session expired. Tap to sign in.** Its body opens
**Sign in again**; it has no status icon or close control and fades out after eight
seconds. Automatic dismissal hides only that episode and does not restore the
session. Screen-reader users retain the notice until they act, and Android's
recommended reading timeout can extend its duration. Recovery feedback yields to
ordinary queued notices. Settings → Account keeps the sign-in action available
after the capsule disappears. Reauthentication renews the current owner
without account switching or local teardown; failure keeps local access, and success
or cancellation returns to Home or the originating Account screen.

Ordinary Web may redirect to login, with the saved email and a same-origin return
path. This does not extend browser session admission. Explicit logout/removal
and confirmed revocation keep their existing stronger boundaries. Desktop retained-local admission is unchanged.

## Destructive Copy

- The title and primary button must use the same accurate verb: **Remove**, **Unsubscribe**, **Delete**, **Clear**, or **Abandon**.
- Distinguish device-only removal from account/cloud deletion.
- State what is deleted and what remains.
- Use destructive styling only when user data or access is actually removed.

Example:

- Title: `Remove account from this device?`
- Message: `The saved session for name@example.com will be removed. Your account and synced learning data will not be deleted.`
- Actions: `Cancel` / `Remove`

## Copy Style

- Use sentence case and plain language.
- Use task-specific, neutral wording for failure notices: `Reading position not saved`, not `We couldn't save your place` or `Request failed`.
- Prefer platform-neutral verbs such as `Select` over `click` or `tap` in shared copy.
- Avoid internal terms such as `signal`, `stage 0`, `source_id`, `runtime`, `provider`, and `sync scope` outside explicitly advanced tools.
- Use real pluralization; never show `item(s)` or `1 episodes`.
- Product copy follows the resolved UI locale, including Follow system; English is the source catalog and fallback, not a forced initial UI language. Keep explanation language and user content independent. Follow [Internationalization](internationalization.md).

## Accessibility

- Web dialogs use the shared `Dialog` unless a documented platform constraint requires otherwise.
- Every dialog has an accessible name, focus containment, Escape/back handling and focus restoration. Include a labeled close control except in the ordinary Web/Desktop word and phrase lookup: dismiss it with Escape or by tapping or clicking outside, without a close button in the tab order. Guided examples and sentence help keep their close controls.
- Errors that appear after an action use an appropriate live region; do not rely on color alone.
- Auto-dismissed feedback must be concise. Indefinite notices do not expire on a timer. Timed recovery actions require a durable entry after dismissal; keep screen-reader feedback available until acted on.
- Mobile bottom sheets set `accessibilityViewIsModal`; icon-only controls require accessibility labels.

## Shared Error Mapping

Use the shared action-failure mapper for transport and authorization categories, then provide domain-specific fallback copy at the callsite. A fallback describes the user's task and must not interpolate the raw failure.

```ts
getActionFailureFeedback(error, {
  title: "Playlist not updated",
  message: "Episode not added to the playlist.",
});
```

Domain-specific code may map known structured error codes to more precise copy before using the generic mapper. It must not fall through to raw provider/backend text.

## Release Review

For each affected flow, verify:

- success, validation, offline, authorization, server, and unknown-error states;
- retry/back/settings actions actually work;
- destructive copy matches persisted behavior;
- keyboard and screen-reader behavior on Web;
- TalkBack/VoiceOver labels and Android back handling on Mobile;
- packaged Desktop startup, update, crash, and diagnostics recovery.
