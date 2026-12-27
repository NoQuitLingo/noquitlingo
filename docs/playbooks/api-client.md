---
name: API Client
description: Maintained authentication, account routing, request, error, and generated-type contracts for Web and Mobile API calls.
---

# API Client

Use the shared fetch-based client for authenticated JSON, streaming, uploads,
timeouts, and account-aware routing. Do not create component-local token or base
URL handling.

## Ownership

- `packages/api/src/auth.ts`: shared `AuthService`, token lifecycle, convenience
  methods, deadlines, and `ApiError`.
- `packages/api/src/storage.ts`: platform-neutral token/account storage contract.
- `packages/api/src/apiMutations.ts`: successful mutation notifications used by
  client read-cache owners.
- `apps/web/src/api/auth.ts`: Web/Desktop wrappers, including the Desktop
  Local-Only profile header.
- `packages/api/src/schema.d.ts` and `apps/web/src/types/schema.d.ts`: committed,
  generated OpenAPI types.

Token methods are asynchronous. Always await `getAccessToken()` and related calls
before building authorization headers.

## Choose The Right Request API

Use `apiGet`, `apiPost`, `apiPut`, `apiPatch`, and `apiDelete` for ordinary JSON.
They attach authentication, perform one bounded reactive refresh, parse JSON, and
throw `ApiError` on failure.

Use low-level `authFetch` when the caller must own the response body, including:

- SSE or another streaming response;
- Blob/file downloads;
- `FormData` uploads;
- conditional requests and explicit `304` handling;
- non-JSON success bodies.

Do not add a second HTTP client or a global “cache every GET” interceptor. Durable
read caching is explicit through
[Client Read Cache](client-read-cache.md).

```typescript
import { apiGet, apiPost, authFetch, ApiError } from "@noquitlingo/api";

const profile = await apiGet<UserProfile>("/api/auth/me");
const created = await apiPost<Item>("/api/items", input);

try {
  await apiGet("/api/items/missing");
} catch (error) {
  if (error instanceof ApiError && error.is(404)) {
    // Map to domain behavior and safe product copy.
  }
}

const response = await authFetch("/api/events", { signal });
const reader = response.body?.getReader();
```

For `FormData`, do not set `Content-Type`; the runtime must add its multipart
boundary.

Authenticated explicit-media downloads must also use `authFetch` (or the
platform adapter that delegates to the admitted main/native runtime). The
caller owns streaming, cancellation, positive bounded completed size, response
`Content-Length` verification when supplied, local SHA-256, and atomic
publication. A first-party URL is not a reason to bypass the shared authenticated
transport; the Local-Only network contract still applies.

RSS audiobook downloads first request authorized media access through this API,
then Desktop/Mobile transfer directly from the publisher without app credentials
or cookies. Desktop main resolves the signed same-backend `download-source`
capability itself; never pass it an arbitrary renderer-selected publisher URL.
The optional backend relay is disabled by default and is only a bounded network
fallback. Publisher length may be unknown; a client file hash is not a server
checksum or proof of equality with independently fetched transcription input.

## Backend capabilities

Web, connected Desktop, Mobile and the Desktop Local-Only sidecar use
authenticated `GET /api/client-capabilities`. A fresh `GET /api/auth/me` can
also carry the same builder's result as optional `client_capabilities`.
Release the profile's database connection first. Wait at most 200 ms for the
local probe (two concurrent builders on this path); omit the field on
failure, saturation or timeout. Never make sign-in depend on it. Extension
profiles omit it; verification-only profiles can offer only feedback.
`schema_version: 1` identifies the response; `backend_version` is the running
`RELEASE_VERSION` or null for an unversioned build. Never infer access from a
release number, plan name or a saved preference.

```mermaid
flowchart LR
    Server["Server configuration"] --> Rules["Feature access rules"]
    Account["Authenticated subject"] --> Rules
    Rules --> Snapshot["Client capabilities"]
    Snapshot -->|Optional profile field| Owner["Current admission in memory"]
    Snapshot -->|Dedicated read| Owner
    Owner --> UI["Web / Desktop / Mobile"]
    UI -->|User action| Check["Check access, consent and limits"]
    Rules --> Check
    Check -->|Allowed| Run["Run action"]
```

Read `useClientCapabilities()` from `@noquitlingo/shared/client-policy`, or
`ensureClientCapabilities()` outside React. Only `features.<name>.state ===
"available"` offers an action. Missing, null and unknown features do not.
`locked` is reserved for explicit restrictions, not failed reads. The UI
still checks device support, user choices and applicable consent. Keep detailed
catalogs, episode eligibility, jobs and current spending limits separate.

Both responses are private and not cacheable. Strip the optional field
before persisting the user. Only a validated, fresh profile for the current
subject, server and admission may seed the shared owner. Never seed Local-Only
from a remote profile. Order both paths by request start, not response arrival;
retire timers, requests and hints on account or runtime replacement, even A → B → A.

- Share one dedicated read with a four-second overall deadline, including token
  renewal. Hints are fresh for 60 seconds. Mount, focus and reconnect can
  revalidate stale hints. A healthy mounted client gets one refresh opportunity
  four seconds before hard expiry at five minutes.
- Retry transient errors silently after 2, 5 and 15 seconds (±10% jitter),
  then wait for a natural trigger. Respect `Retry-After` on 429/503. Pause
  retries offline except for an admitted local sidecar. Do not loop on
  401/403/404 or malformed responses. A blocked path is not an account denial.
- Never show discovery loading, errors or retry controls. Keep usable hints
  through failures. After expiry, hide new actions but keep an already admitted
  workflow on its original owner and key. Do not carry hints to another
  workflow. An explicit restriction, actual account denial, opt-out or consent
  withdrawal still takes effect immediately.
- Recheck new work at dispatch, including after asynchronous credentials.
  Use `refreshClientCapabilities()` after a rejected selection, never to
  replay an operation. Local files, completed results and in-flight authorized
  work do not depend on successful discovery.

Feature modules describe locally configured options without contacting
providers. Account restrictions can only narrow those options. Reuse those
checks at HTTP and WebSocket admission; discovery is not authorization.
Billing and quotas stay with the usage service.

## Runtime And Account Scope

The active API runtime includes the selected account and normalized backend
deployment identity. Current backend settings accept origins; the cache identity
can preserve a base path, but that does not make path-prefixed routing supported
by every HTTP, WebSocket, and media transport.

Before Web multi-account login, including registration's automatic login, use
`beginLoginAccountAttempt` and `activateAccountById` so the base URL, token storage,
profile and protected read-cache admission share the target account. Roll back
an unsuccessful attempt and reinitialize the previous runtime. After
switching or removing the active account, reinitialize routing with
`activateAccountById` or `initializeAuthBaseUrlFromStorage`.

Capture `authService.captureRuntimeGuard()` before asynchronous credential,
verified-profile or HTTP/provider work. Expiring credentials retires that work.
For an already-admitted local read/edit/activity owner, capture
`captureLocalAdmissionGuard()` together with its store/cache epoch and domain
identity instead: credential expiry must not strand a retained local port.
That guard grants no authority, and both guards retire on account/storage/origin
changes, logout/removal and revocation. A late result from account A must be rejected
after A to B to A, even if the final scope string is equal. A retired read must not
clear a newer account.

Cross-tab registry events can arrive before their asynchronous token writes.
Retire the old scope immediately, coalesce related storage events, and retry
bounded admission when an anonymous tab receives the new token. Token presence
alone is not authentication proof.

## Desktop Local-Only

Web binds `bindDesktopLocalAuthProfile` before `AuthProvider` admits Local-Only.
The shared identity is based on `http://desktop.local` plus
`local:<profileId>`, never the restart-dependent sidecar port.

The owned runtime supplies transport routing and the local-profile header. Saved
remote account origins and tokens must not override it. The tokenless adapter
disables token refresh/cookies without deleting the remote account registry.
HTTP, WebSocket, media, and explicit offline-audio resolution use the same runtime
scope. After binding the host's profile to the managed loopback backend, the
runtime also projects the matching `local:<profileId>` subject to local feature
owners such as PDF highlights. This projection reads no credential or session
lease, grants no HTTP authority, and retires with the captured local admission.
Unresolved or retired local runtimes fail closed. Leaving Local-Only restores
normal account-aware routing and storage.

## Session Admission

`getCurrentUser()` has two distinct outcomes:

- `null`: the session is confirmed invalid;
- rejection: verification failed temporarily.

Do not convert a network/server failure into anonymous state followed by a
misleading `401`. Refresh performs at most one reactive retry and is never
recursive.

The backend `UserResponse.id` is an integer; client session identities are
canonical strings. Normalize positive safe integers only at the verified `/me`
boundary. Durable profiles must match the JWT subject and reject malformed or
noncanonical disk values.

A verified startup profile has a separate 24-hour display lease scoped to its
account/backend. Restoration requires the matching intact token subject. Only a
successful `/auth/me` renews the lease; read-cache hits do not. Confirmed expiry
clears protected display, while temporary failure preserves it only until the
absolute deadline.

Logout clears local tokens before waiting for the remote request. Account removal
uses `removeAccountById` so the target session and rebuildable read cache are
cleared without deleting explicit downloads or event outboxes.

Native clients also use an auth-owned retained-local binding for previously
verified accounts; see [Local data](local-data.md). This binding survives token
expiry independently of the cached session lease, restores only unprivileged local
identity, and is revoked by explicit logout/removal or confirmed account revocation.
Browser authentication keeps its existing lease behavior. Expired credentials
must not clear retained business data or be treated as explicit logout.

`getReauthenticationEpisode()` and `subscribeReauthentication()` expose UI-only
recovery state, consumed through the shared `useReauthenticationEpisode` hook.
Confirmed credential expiry starts an episode; repeated failures do not renew it.
A missing-token startup restores it only for a verified retained owner. Token renewal,
runtime retirement, logout/removal, and revocation clear it. This signal grants no
local or remote admission; see [User-facing feedback](user-facing-feedback.md#session-recovery)
for platform-specific navigation and dismissal.

Local feature owners needing the server user ID use
`getVerifiedLocalSubject(scope, signal)`, not the saved account-profile UUID or
credential/profile inspection. This auth-owned projection returns only a verified
subject, performs no HTTP, fences storage waits across A→B→A/cancellation, and
never falls back from missing native retained authority to a browser snapshot.
Browser callers still require their existing verified, unexpired session.

A durable explicit-download owner binding is not a cached login and never makes
`isAuthenticated` true. It may admit only the matching retained media,
metadata, progress, and learning outboxes after a display lease expires or the
network is unavailable. Explicit logout/account switching synchronously revokes
runtime/media admission before asynchronous teardown; returning to a matching
verified owner can re-admit its retained records. See
[Audiobook System](audiobook-system.md).

Native retained-enabled account transport with a bound scope, and embedded PDF
host-owned transport with an installed native renewal handler, both defer HTTP
without a bearer with a fixed transient 503 before sending any request; it
must not send credentialless traffic and interpret the resulting 401 as local
withdrawal. Retained local reads/edits remain admitted independently. Explicit
renewal is bounded/correlated to the native owner. This guard is deliberately
narrow: tokenless Desktop Local-Only is host-owned without a native handler and
remains valid. An expired/missing bearer cannot be exchanged for cookie authority
or a credentialless 401 interpreted as retained-content withdrawal.

## Cancellation And Deadlines

Pass `AbortSignal` from route, component, query, or owner lifetime boundaries.
Cancellation is not an error message for the user and must not allow late state
publication.

Use explicit whole-operation deadlines for critical reads and writes. Shared
helpers expose `getWithTimeout` and `postWithTimeout`; domain adapters may use
`createRequestDeadline` when body streaming/decoding must be included. A timeout
maps to a retryable `ApiError` and must release any shared refresh/request owner.

```typescript
const data = await authService.getWithTimeout<Result>(
  "/api/slow-resource",
  10_000,
  { signal },
);
```

Do not implement unbounded automatic retries in components. Retry policy belongs
to the domain owner and must distinguish temporary failure from denial,
conflict, invalid response, and cancellation.

Embedded native PDF may install `setHostTokenRefreshHandler` on its admitted
host-owned runtime. This delegates a rejected bearer to the bounded native bridge
before one HTTP retry; it does not enable cookie or refresh-token renewal inside
the WebView. Runtime retirement clears the handler. Without a handler, host-owned
requests still return 401 directly (including Desktop Local-Only).

## Errors And Product Copy

`ApiError` exposes `status`, stable `code`, bounded `params`, `retryable`, and an
optional request ID. Use these fields for domain decisions.

Never render unknown `Error.message`, backend `detail`, response bodies, URLs,
paths, or stack traces as product copy. Map known codes/statuses and use a
domain-specific fallback. Logs must redact credentials and sensitive query
parameters. See [User-Facing Feedback](user-facing-feedback.md).

## Mutations And Cache Invalidation

The initiating account/runtime owns a mutation result. Notify the shared mutation
map only after the authoritative non-streaming mutation commits. Streaming or
accepted job responses are not job completion. Domain workers separately publish
terminal invalidation.

Capture the initiating scope before network work so a completion cannot invalidate
the newly active account. Use the shared mapping instead of ad-hoc cache version
bumps. A batch endpoint whose payload does not always change a cached read model
must classify the payload before sending: use `mutationNotification: "none"` for
the no-impact case. Analytics batches affect performance statistics only when they
contain `review_active_delta`; ordinary screen/action events must not refresh Stats.
See [Client Read Cache](client-read-cache.md).

## Generated OpenAPI Types

The running FastAPI application is the only schema source.
`scripts/generate-api-types.mjs` exports it through `scripts/export_openapi.py`,
runs `openapi-typescript` once, and writes identical bytes to:

- `packages/api/src/schema.d.ts`;
- `apps/web/src/types/schema.d.ts`.

After route or Pydantic schema changes:

```bash
pnpm gen:types
pnpm check:api-types
```

`pnpm turbo gen:types` remains a compatibility entry. Never hand-edit either
declaration or generate only one destination. `apps/web/openapi.json` is an
ignored intermediate, not a source of truth.

## Review Checklist

- Is the request using the active account/backend runtime?
- Are access-token reads awaited?
- Can a scope change or cancellation publish a late result?
- Does the operation have a bounded deadline where required?
- Are streaming, Blob, multipart, and authenticated download bodies handled through `authFetch` or the admitted native/main-process adapter?
- Does explicit-download admission remain separate from authentication and revoke synchronously on account/runtime change?
- Are user-visible failures mapped from stable status/code fields?
- Does a successful mutation notify the correct cache domains once?
- Do generated API types match the current backend schema?

Run the API package tests and each affected Web/Mobile gate from
[Frontend And Mobile Testing](frontend-mobile-testing.md).
