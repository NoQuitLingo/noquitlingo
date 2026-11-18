# Desktop audio through the system network

Status: implemented and verified in an isolated Desktop runtime. Base:
`08a45a808`. Development checkout:
`C:/workspace/lumoralingo-desktop-audio-network`, branch
`fix/desktop-system-audio-network`.

## Problem and outcome

Desktop Podcast playback currently uses Node HTTP with approved-address DNS
pinning. A system TUN returning `198.18.0.0/15` fake IPs is rejected before HTTP
unless a user edits Desktop network settings. Explicit Podcast file downloads
use a separate Node global `fetch`, so fixing playback alone does not qualify
downloads or the download preceding local transcription.

Use Electron Chromium networking for publisher audio, with the user's existing
system proxy/PAC/TUN configuration. Keep the main process, opaque media protocol,
renderer HTMLAudio/audio capture, file ownership, and local-file transcription.
No user DNS/proxy configuration is required when their system route works.

This work does not install ASR engines/models or alter Python/production network
policy. Desktop local transcription already passes a file, including when a
configured HTTP worker subsequently receives a multipart upload. Independent
backend proxy, server ASR and RSS audiobook URL operations retain their policies.

## Module interface

Keep the existing publisher interface in
`apps/desktop/src/main/audiobookPublisherTransport.ts`:

```ts
fetchAudiobookPublisher(value, signal, network?): Promise<Response>
fetchPodcastPublisher(value, signal, network, range):
  Promise<{ response: Response; resolvedUrl: string }>
```

`AudiobookPublisherError` and `canRelayAudiobookPublisherError` retain their
network-versus-unsafe classification and status-based relay eligibility.
Existing optional `network` arguments remain compatible for callers, but do not
restrict automatic Desktop fake-IP admission. The persisted setting and its
owned-Python environment mapping remain intact; an empty list still means no
additional Python trust, rather than disabling Chromium system networking.

The module hides session creation, routing decisions, DNS screening, redirect
handling, response conversion and cancellation. Callers must consume or cancel
returned bodies. Responses stay streaming; a result does not mean the complete
file has downloaded. Do not invent a general HTTP framework.

Add a small download authorization module at
`apps/desktop/src/main/podcastDownloadTransport.ts`:

```ts
fetchPodcastDownload(
  request: { url: string; headers?: Record<string, string> },
  signal: AbortSignal,
  backendBaseUrl: string,
): Promise<Response>
```

It selects publisher versus authenticated backend requests. Main supplies the
current effective backend base URL; renderer-supplied URLs never define the
trusted backend. No public IPC shape or Web/Python change is needed.

## Publisher transport

- Lazily obtain the nonpersistent `lumoralingo-public-audio` Electron partition
  with disk cache disabled. Use its default system proxy configuration, not a
  fixed proxy or changes to the default application session. Export the partition
  name as `PUBLIC_AUDIO_SESSION_PARTITION` for isolated runtime qualification.
- Use `net.request` with that session, GET, `credentials: "omit"`,
  `useSessionCookies: false`, `redirect: "manual"`, `cache: "no-store"`,
  and no referrer. Set only generated audio headers: identity encoding, existing
  product User-Agent and an optional validated single Range. Neither caller
  headers, bearer tokens, cookies nor cached origin authentication reach publishers.
- Validate HTTP(S), URL credentials, local names, nonpublic IP literals and unsafe
  IPv6 forms before networking. Clear fragments. Reject HTTPS downgrade.
- For each hostname hop ask the same session for its proxy route. A direct/TUN
  route uses `session.resolveHost` to screen all answers: public addresses or IPv4
  `198.18.0.0/15` fake IPs are admitted; mixed unsafe answers are refused.
  An explicit proxy route delegates DNS to the trusted proxy and must work even
  if the hostname cannot be resolved locally. Do not infer that a TUN requires
  `resolveProxy` to return a proxy; TUN commonly reports DIRECT.
- This screening is not connection pinning. Chromium may resolve again, and a
  proxy hides its final destination. The system resolver/proxy/TUN is trusted;
  do not document or test this as equivalent to the old approved-IP pinning.
  URL/literal screening still applies to proxy routes.
- Bound route/DNS/header waits and honor abort while awaiting them. Network errors
  expose the existing sanitized error, not publisher URLs or response bodies.
- Handle up to five redirects. The redirect event must not await and then call
  `followRedirect`: Electron requires that method synchronously. Instead, record
  the next URL and abort the old request, then asynchronously validate/screen and
  create the next GET. Track the actual final URL explicitly; do not rely on
  `net.fetch`'s inaccurate `Response.url`.
- Preserve status contracts: full downloads require 200; Podcast requests admit
  200/206/416 as before. Returned header/body lengths must describe the bytes
  delivered; reject unexpected content encoding rather than misrepresent ranges.
- Retain backpressure with a bounded byte queue. Electron 44.7.0's actual
  IncomingMessage extends Node Readable even though its generated declaration
  only lists events. A narrow documented cast is permitted at this adapter.
  Verify it in a real Electron test. Use byte-based high-water marks or an async
  iterator; never buffer an entire episode. A demand-based body timeout must not
  mistake an intentionally paused consumer for a stalled publisher.
- AbortSignal, body cancellation, request errors and premature response closure
  must terminate Chromium work, reject pending reads and remove listeners/timers.
  Returning headers must not detach lifetime cancellation. Normal completion must
  clean up without turning a successful response into an abort error.

Primary API/source evidence: installed `electron/electron.d.ts` ClientRequest,
Session and IncomingMessage; pinned implementation
<https://github.com/electron/electron/blob/v44.7.0/lib/common/api/net-client-request.ts>.

## Playback and shared audiobook behavior

`PodcastMediaTransport` retains owner-scoped opaque URLs, Range forwarding,
concurrency bounds, sanitized local headers and the selected asset's final URL,
ETag and total-length checks. The final URL prevents independent redirect/ad
selection for later ranges; it is different from the removed DNS IP pinning.
HTMLAudio, renderer capture and recent-playback subtitle alignment remain intact.

Retained audiobook publisher downloads use the same new module. Keep signed
same-backend source approval, owner fencing, byte/hash verification, atomic
publication and the existing one-attempt capability-authorized relay decision.
An unsafe URL must never become an eligible relay error.

## Podcast download authorization and file handling

`fileSystemIpc.ts` receives `getBackendBaseUrl` from `index.ts` and calls
`fetchPodcastDownload` instead of Node global fetch.

1. A direct publisher request must have no supplied headers; use the shared
   publisher transport. Header-bearing external requests fail before networking.
2. A backend request must match the main-owned backend origin and base path plus
   the exact `/api/podcast/episode/<positive integer>/download` endpoint, with no
   credentials, fragment or unexpected query. Only Authorization and
   X-Lumora-Local-Profile-Id are admitted from the existing caller, with valid
   header syntax. Reject other caller headers rather than forwarding them.
3. Fetch that admitted endpoint through Electron `net.fetch`, with omitted session
   credentials, no-store and `redirect: "error"`. This path may legitimately be
   loopback/private. Redirects must never forward application credentials to a
   publisher. Accurate final-URL reporting is unnecessary because redirects fail.
4. Preserve progress, AbortSignal and approved destination roots. Always release
   the response reader; disk errors cancel network work. Do not publish a zero-byte
   or known-truncated file. Keep temporary-file cleanup and atomic rename.
5. Existing profile/backend runtime guards remain with the renderer. Reject
   duplicate active transfer IDs and keep cancellation scoped to the sender;
   cancellation or window destruction must not publish an incomplete file.

Local transcription continues to resolve the indexed file, call generic loopback
`/api/transcribe/jobs` with `local_file_path` and `repair_playback_audio=true`,
register a repaired playback file before saving subtitles, and preserve source
files. The independent Python server executor is not entered by `desktop_local`
job registration.

## Parallel implementation ownership

All agents work only in the F: checkout above. Never create additional worktrees,
modify the E: checkout, install into it, reset another agent's files, commit, or
change production/settings. Agents read this document and relevant current
playbooks. Avoid unrelated refactors.

| Work item                   | Exclusive writable files                                                                                                                                                                                                      | Local verification                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Publisher                   | `apps/desktop/src/main/audiobookPublisherTransport.ts`; `apps/desktop/scripts/audiobook-publisher-transport.test.mjs`; `apps/desktop/scripts/podcast-media-protocol.test.mjs`                                                 | Publisher contract + existing Podcast media contracts                     |
| Podcast download            | new `apps/desktop/src/main/podcastDownloadTransport.ts`; `apps/desktop/src/main/fileSystemIpc.ts`; `apps/desktop/src/main/index.ts` registration options only; new `apps/desktop/scripts/podcast-download-transport.test.mjs` | Download authorization/stream/cancel contracts + existing file IPC bounds |
| Real Electron qualification | new `apps/desktop/scripts/audio-network.e2e.mjs` and narrowly scoped fixture files if needed                                                                                                                                  | Syntax first; actual execution after both implementations land            |
| Parent integration          | design/playbooks/package scripts, dependency setup and later integration corrections                                                                                                                                          | Typecheck, build, affected smoke/E2E, final diff review                   |

Pipeline each implementation into an independent read-only verifier as soon as it
finishes. Do not wait for all implementations before checking a completed item.
The final real Electron execution legitimately waits for all integrated changes.
Verifiers report failures; parent understands and applies integration fixes.

## Verification and acceptance

Reuse existing publisher and protocol tests, replacing old DNS-pinning assertions
with the accepted system-network contract. Distinct cases include proxy-side DNS,
automatic fake-IP admission, mixed private DNS refusal on DIRECT, unsafe literal
and redirect rejection, no app credentials, final URL, ranges, cancellation before
headers and during body, body cancellation, truncated response, and bounded reads.
Download tests cover the real authorization module and IPC file publication rather
than reimplementing their logic in mocks.

The isolated real Electron fixture uses temporary userData AND appData, disabled
sidecars/updater/tray/protocol registration, and no auto-launch settings. A local
HTTP proxy serves public-looking unresolvable publisher hostnames, allowing proof
that Chromium uses the selected proxy without local DNS. Exercise the real media
protocol and download IPC: audio decode/seek, downloaded bytes, progress/cancel,
no leaked cookies/bearer headers, backend-only authorization and redirect refusal.
Do not relax TLS or use a real user's profile. Synthetic proxy qualification is not
a claim of OS PAC/TUN or original-publisher acceptance; qualify a live publisher
separately when the current environment permits and report remaining limits.

Run focused Node contracts, Desktop TypeScript/build, relevant managed-audiobook
contracts and the applicable isolated smoke/E2E checks. Run the existing Web
local-transcription flow test if no broader frontend changes are required. Do not
run Python suites for unchanged Python code. Record exact executed results and
runtime limits; no mock substitutes for a real Electron claim.

## Observed acceptance

The F: implementation passed Desktop typecheck and build, focused publisher,
Podcast protocol/download and filesystem contracts, retained-audiobook download
contracts, startup recovery, and the existing isolated Desktop smoke/runtime E2E.
The unchanged Web local-transcription flow suite passed all 17 cases. No Python
code changed or Python suite was run.

The real `audio-network.e2e.mjs` fixture passed proxy-side DNS, seeded-cookie and
application-header isolation, HTMLAudio decoding and continued playback after
seek, final URL/range bytes, exact file bytes/progress, active cancellation with
server-observed closure, positive-progress truncation cleanup, and backend-only
authorization with redirect refusal.

A separate isolated built-shell probe used a public Podcast enclosure on
`traffic.megaphone.fm` through the machine's existing network configuration.
The same audio session reported DIRECT with DNS `198.18.0.57`; the opaque media
protocol returned 206 `audio/mpeg` and 65,536 bytes, and HTMLAudio decoded and
advanced playback. This qualifies that observed fake-IP path. OS PAC variants and
the original user's episode were not exercised. The running user application and
its settings were not changed. ASR engines/models and production behavior remain
outside these checks.
