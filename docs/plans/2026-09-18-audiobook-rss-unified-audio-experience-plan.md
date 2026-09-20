# Audiobook RSS and Unified Audio Experience Plan

**Date:** 2026-09-18
**Status:** Implemented. The current runtime contract is documented in
[Audiobook System](../playbooks/audiobook-system.md); this file retains the
architectural and product decisions only.

## Goal

Make podcasts and audiobooks feel like one listening-and-learning product while
preserving their distinct organization, permissions, progress authorities, and
learning semantics.

## Product Decisions

- RSS audiobook subscriptions appear in the Audio library alongside local and
  uploaded audiobooks.
- Book Details is cover-first. Subscribed, Play, Download all, and Remove
  downloads remain in one stable toolbar; Play, Download, and Remove are
  icon-only with accessible names and tooltips.
- Chapters owns chapter selection, download status, retries, bulk actions, and
  removal. There is no separate audiobook Downloads page.
- Listen and Intensive Listening reuse Podcast-derived presentation controls,
  but audiobook chapters never become Podcast episodes.
- Intensive Listening is transcript-backed, starts masked, and keeps bookmark
  actions hidden until the relevant text is revealed. Podcast-only Live CC and
  Clip Plans remain Podcast capabilities.
- Removing a subscription does not remove retained downloads, progress, or
  learning history. Removing downloads removes only managed device media and
  retained media snapshots.
- Non-English editions remain playable. English-specific dictionary and review
  capabilities are shown only when supported.

## Identity and Ownership

- An RSS edition has deterministic feed/book identity and private per-user
  membership.
- Chapters use opaque stable `track_id` values. Display order and legacy indexes
  are presentation fields, not durable identity.
- Removed chapters are tombstoned. Their progress, bookmarks, and retained
  downloads remain addressable, and retired ordinals are never recycled.
- Feed/source revision and exact media revision are separate facts. Exact media
  and transcript identity is based on verified bytes, not URL, title, duration,
  publication date, or current order.
- Local/operator books, managed uploads, and RSS editions remain separate
  content planes. RSS integration must not let one indexer deactivate another
  plane's content.

## Feed and Backend Boundaries

- Preview and acceptance are separate operations. Acceptance refetches the feed
  and verifies the signed material revision and redirect-final identity before
  publishing membership.
- Feed parsing is bounded and fail-closed for unsafe URLs, redirects, embedded
  credentials, malformed documents, unsupported media, and conflicting
  identities.
- A complete, unique explicit episode number defines order; otherwise document
  order is preserved. Publication date is not audiobook chapter order.
- Refresh uses conditional requests, durable leases, and short write phases.
  Shared automatic checks default to weekly metadata refresh. Initial subscription,
  manual refresh, and one broken-link refresh remain immediate. Refresh never
  downloads audio or starts ASR automatically. Network, parsing, media acquisition,
  and provider waits occur outside database transactions.
- Shared feed metadata and prepared artifacts do not expose another user's
  membership, job identity, provider diagnostics, or credentials.
- Fixed feed/library routes are registered before legacy `/{book_id}` routes.

## Direct Media and Immutable Transcripts

- Desktop and Mobile download directly from publishers; ordinary browser Web is
  streaming/study only. Media access resolves authorized metadata without an
  audio probe or mandatory server copy. Desktop main resolves a signed backend
  capability itself rather than accepting renderer-selected publisher URLs.
- Backend relay is disabled by default. When enabled, it is one streaming fallback
  for eligible direct network/access failures and follows existing proxy/bypass
  rules. Cancellation, storage failures, invalid files, and removed content do not
  relay. Streaming preserves `HEAD`, `206`, `Content-Range`, and `416`.
- Client publication requires complete positive bounded bytes, response length
  verification when supplied, local SHA-256, and atomic publication. Unknown
  publisher length is supported. No partial file is completion evidence.
- Source revisions are recording-change hints based on enclosure identity, size,
  and duration, not audio checksums. Title/order changes preserve chapter identity.
  A client hash does not establish byte equality with independently fetched ASR
  input.
- URL-capable engines fetch the publisher URL themselves. File-only engines use
  bounded temporary input retained until their worker exits, then cleaned up.
  Transcription and user downloads are independent; no permanent server audio
  cache is required.
- Prepared transcripts are immutable publications bound to stable chapter,
  source revision, language, and transcript content revision. Ordinary requests
  reuse ready output; explicit regeneration may append a new revision without
  overwriting published files. Source-matching snapshots may be retained offline.
- Transcript artifacts may be shared among authorized subscribers while
  transcription jobs remain private to their requester.

## Playback and Offline Access

- Web and Mobile normal audiobook playback are app-lived and route-independent.
  Navigation must not destroy healthy playback or reset chapter identity.
- Podcast normal playback, audiobook normal playback, and Intensive Listening
  participate in one generation-fenced process audio owner. Late releases from
  displaced owners cannot clear the replacement.
- Retained downloads remain playable after an authentication display lease
  expires or the network is unavailable. A download owner binding is not login
  and cannot authorize new server operations.
- Explicit logout, account removal/switch, or runtime mismatch synchronously
  withdraws retained-media admission, playback ownership, task publication, and
  late asynchronous publication.
- Browser Web keeps IndexedDB progress/learning outboxes but no managed audiobook
  payloads or audio worker. General PWA and Podcast behavior are unchanged.
  Mobile uses account-scoped managed files and durable indexes. Desktop main owns
  large media; renderer IndexedDB owns small snapshots, with a separate cover-only
  cache. Audio bytes never cross Desktop IPC as base64.
- Desktop capability admission is same-backend-only; publisher transfers are
  credential-free with DNS/redirect validation. Retained-media access is
  owner-admitted, path-confined, symlink-safe, range-capable, and fail-closed after
  revocation, including A → B → A.

## Progress, Learning, and Current Activity

- `content_progress_cursors` remains audiobook progress authority. Listen and
  Intensive Listening share one cursor.
- Clients stage progress durably before synchronization. Events are idempotent,
  conditional, account-fenced, and preserve intentional rewinds.
- Conflicting device/server cursors are surfaced for explicit user choice;
  clients never resolve them by blindly choosing the furthest position.
- Audiobook Study Basket state is scoped by account, origin, book, and stable
  chapter identity. Media/transcript revisions and timing snapshots are item
  evidence, not durable scope identity.
- Removal tombstones suppress stale resurrection; restoration requires an
  explicit revival mutation. Learning outboxes remain separate from removable
  audio payloads.
- Current Activity uses `track_id` as the resource ID and book ID as source ID.
  Background tasks are filtered to the admitted account/platform and never
  expose private owner scope.

## Platform Qualification

Automated tests cover identity, persistence, ownership fencing, locally verified
publication, range behavior, and offline admission. Direct download, optional
relay/proxy, and URL/file ASR journeys also require real service boundaries. Physical-device checks are
still required before claiming unattended background transitions or lock-screen
behavior on a platform; browser stories and JS unit tests are not substitutes.
Follow the platform testing playbooks rather than recording individual test runs
in this document.

## References

- [Audiobook System](../playbooks/audiobook-system.md)
- [Podcast Runtime](../playbooks/podcast-system-runtime.md)
- [Content Source Library](../playbooks/content-source-subscriptions-v1.md)
- [API Client](../playbooks/api-client.md)
- [Client Read Cache](../playbooks/client-read-cache.md)
- [Desktop Runtime](../playbooks/desktop-runtime-release.md)
- [Mobile Architecture](../playbooks/mobile-architecture.md)
- [Frontend and Mobile Testing](../playbooks/frontend-mobile-testing.md)
- [Backend Testing](../playbooks/backend-testing.md)
- [Post-change Verification](../playbooks/post-change-verification.md)
