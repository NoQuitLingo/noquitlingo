# Hosted in-app feedback

## Scope and authority

The limited-beta feedback form supports accounts on the operator's hosted service. On Mobile, Web, and Desktop it opens from **Settings → About → Send feedback**. About remains available when feedback is unavailable, including in Desktop Local-Only mode. Feedback is not a user inbox, reply channel, public ticket history, or email-app handoff.

The hosted backend authenticates the active account, normalizes the selected images and relays to the dedicated feedback Worker in the sibling `../NoQuitLingo-UptimeFlare` checkout (set `NOQUITLINGO_MONITOR_DIR` for a different feedback E2E checkout). That Worker owns separate D1/private R2 storage. Cloudflare provisioning, private administrator review, production binding preservation and lifecycle activation are maintained in that repo's `docs/feedback.md`; monitor history is not feedback storage.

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

## Verification and isolated real services

Use focused backend/security, API, shared-hook, formal mobile Jest and web UI lanes per [Post-change verification](post-change-verification.md). Check generated API schemas, types and all production locales after contract/copy changes. The sibling repo's built Pages artifact tests, not Next middleware alone, establish local all-path Access/alias protection.

The following **opt-in commands create billable-capable Cloudflare resources** and require explicit authorization, the sibling checkout's private core receipt, installed pinned tooling and the authorized local `CF_WORKS_API_TOKEN`. They never activate production. Use a fresh run directory:

```sh
uv run python scripts/diagnostics/feedback_service_e2e.py prepare --run .local/feedback-e2e/my-run
uv run python scripts/diagnostics/feedback_service_e2e.py verify --run .local/feedback-e2e/my-run
uv run python scripts/diagnostics/feedback_service_e2e.py cleanup --run .local/feedback-e2e/my-run
```

The helper creates uniquely named test Worker/D1/R2 resources and a real loopback backend with isolated SQLite/home/content, no ambient provider configuration and real signup/login. Private credentials stay in ignored receipts and child-process environments; the owned Vite server denies those files. Test-only administrator/cleanup routes exist only in an ignored disposable wrapper. Cleanup drains synthetic data, verifies resource absence and stops only owned processes. Preserve a failed run's private receipt for cleanup; a cleaned run cannot be reused.

Backdating a synthetic report tests expiry predicates and the actual cleanup handler, not 30 days of elapsed wall time or real Cron delivery. A configured lifecycle rule is not observed lifecycle execution. Browser-width acceptance is not native-device acceptance, and controlled local Access JWT tests are not the owner's live OTP acceptance. Keep these boundaries explicit when reporting or activating production.
