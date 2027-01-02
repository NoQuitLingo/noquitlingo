# Hosted in-app feedback

## Scope and authority

The limited-beta feedback form supports accounts on the operator's hosted service. On Mobile, Web, and Desktop it opens from **Settings → About → Send feedback**. About remains available when feedback is unavailable, including in Desktop Local-Only mode. Feedback is not a user inbox, reply channel, public ticket history, or email-app handoff.

The backend authenticates the active account, normalizes screenshots and sends the submission to the configured feedback relay. The relay owns report storage, deduplication, review and expiry.

Enablement is server-owned: `FEEDBACK_ENABLED` defaults off. Admission additionally requires non-embedded mode, an exact HTTPS `/v1/feedback` relay URL and an independently generated server-only relay credential. Feedback is independent of `USAGE_ENFORCEMENT`: an official deployment can enable feedback without enabling hosted AI usage enforcement.

The private relay credential, not a usage-mode flag or client hostname, authorizes writes to the official Worker. Each backend authenticates its own accounts; another deployment's login does not supply the official backend's relay credential. Never distribute that credential in source, client bundles or self-host images/templates. Self-hosted and Desktop Local-Only defaults remain disabled.

Use `require_account`, not `get_current_user_id`: the latter can admit Local-Only profiles. Account authentication completes before multipart parsing and supplies the trusted account reference. No SQL session is held while awaiting the external relay. Feedback does not require a paid entitlement; pending email verification does not itself invalidate a real account.

## Runtime contract

- One required message, up to 5,000 UTF-16 code units; at most three PNG, JPEG, WebP, or HEIC/HEIF screenshots, each up to 5 MiB and 20 million pixels. The backend bounds the actual request stream, not just Content-Length, and sends only single-frame WebP (up to 5 MiB each), without cropping or carrying embedded metadata.
- HEIC/HEIF intake is for a single HEVC-coded still, including a tiled still. Detect the container from bytes, not the name or upload header: a camera image labeled `image/png` can still be HEIC. Reject sequences, multiple top-level images, and other HEIF codecs. PNG/JPEG/WebP still have to match a specific declared MIME type; an unspecified type can be checked from the bytes.
- The `hosted-feedback` uv group pins the libheif binding used by the official Linux/amd64 backend image and Windows x64 development. The HEIC path uses a fresh process with time and RSS limits; it does not use the system FFmpeg or register a global Pillow plugin. Other backend builds retain ordinary screenshot handling. Desktop Local-Only does not use the hosted decoder.
- Context is allowlisted platform/version/build/OS/locale data. Do not add raw logs, tokens, page URLs, learning content, device identifiers or automatic screenshots.
- Success requires a validated receipt after remote image storage and ready-state persistence. Keep the submission UUID and its automatic metadata together for retries of unchanged contents; generate a new UUID after edits. A locale change must not turn an unchanged retry into a receiver conflict. Receiver deduplication, not a header alone, makes retries safe.
- The complete backend relay has a finite deadline, including slow incoming bodies, and bounded concurrency. Only connection establishment is automatically retried. Upstream relay-credential failures become service errors, never a client logout. Operational logs contain a status or exception class, not payloads, headers or provider text.
- Live feedback expires after 30 days. Private list/detail/image/review reads deny expired reports before physical cleanup. Hourly deletion and R2 lifecycle are asynchronous. Account deletion currently does not cascade into immediate cross-service feedback erasure; do not promise otherwise.

## Client seams

`packages/api/src/endpoints/feedback.ts` uses shared account/runtime-guarded auth transport, a submission deadline, explicit idempotency and strict receipt checks. Multipart Content-Type belongs to the transport. Native uploads use `nativeMultipartFetch` with selected file URIs, not base64 or whole-file JS hydration. File extensions and MIME types are picker hints only. Web/Desktop show the filename if the browser cannot preview the original; an unavailable preview does not remove the attachment.

`useFeedbackCapability` reads `features.feedback` from the [shared capability response](api-client.md#backend-capabilities) and fails closed if unavailable. Discovery failures never produce a retry prompt. Expiry hides new entry points but keeps an open draft; check current eligibility again before dispatch. Both forms key drafts by cache-admission epoch, retain drafts after failed sends and fence late results after account/backend changes. Blob previews and request controllers are released on unmount. Feedback text belongs only to transient form state, not analytics or general caches.

## Verification

Follow [Post-change verification](post-change-verification.md) for backend, API, shared-hook, mobile and web checks. Test the relay with synthetic messages and images. Verify that retries do not duplicate reports, expired reports cannot be read, and cleanup removes stored images as well as report data.

The optional `scripts/diagnostics/feedback_service_e2e.py` helper requires `NOQUITLINGO_MONITOR_DIR` to point to a compatible feedback test project. It can create billable resources. Use it only with explicit authorization in an isolated test environment, never against a shared backend. Keep the run receipt until cleanup succeeds; it contains credentials and identifies the resources owned by the run.
