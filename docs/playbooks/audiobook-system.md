---
name: Audiobook System
description: Use when modifying audiobook providers, routes, playback progress, subtitle handling, or web/mobile audiobook library and player flows.
---

# Audiobook System

The dedicated Web library caches only an allowlisted active-backend catalog
core through `useAudiobookLibraryReadModel`. Desktop local media remains a live,
non-persistent query and uses the existing exact canonical-ID/track-count union;
late local results are fenced by account scope, runtime generation and abort.
Cached backend cards can render before local discovery finishes. Shared-sidecar
entries retain `origin=auto`; a confirmed active-backend denial must not be
overridden by the same sidecar's local catalog. Independent explicit local media
and downloads remain separate from disposable client cache controls.

Hybrid device-local, authenticated managed, and remote audiobook playback with
synchronized subtitle highlighting.

## Backend

- Provider: `app/services/content_providers/audiobook_provider.py`
- API routes: `app/api/routers/content_interfaces/audiobook.py`

### Routes

- `GET /api/content/audiobook/` - list all audiobooks
- `GET /api/content/audiobook/{book_id}` - get audiobook content with subtitle segments
- `GET /api/content/audiobook/{book_id}/media-access?track=N` - authenticated live audio/cover URLs; managed URLs carry expiring scoped media tokens
- `GET /api/content/audiobook/{book_id}/audio` - stream audio file
- `GET /api/content/audiobook/{book_id}/cover` - serve local audiobook cover image when available
- `GET /api/content/audiobook/{book_id}/progress`
- `PUT /api/content/audiobook/{book_id}/progress`
- `POST /api/content/audiobook/{book_id}/transcribe` - queue subtitle generation after a synchronous transcription-runtime preflight
- `GET /api/content/audiobook/{book_id}/transcription?track=N` - live task status and current subtitle revision (not a persisted client read model)

### Transcription Contract

- The route must resolve the configured local or remote transcription engine and call `is_available()` before returning `pending`; an unsupported runtime returns HTTP 503 with `code=transcription_runtime_unavailable`.
- Never report “started” when local ASR dependencies or the configured engine are unavailable. Mobile maps the stable 503/code to actionable administrator-facing copy.
- The accepted engine instance is passed into the background task so preflight and execution use the same adapter. Runtime failures after a successful preflight remain backend errors and must never expose provider credentials or raw configuration to clients.
- `audiobook_transcription_jobs` records bounded-worker admission and terminal status; it is not a restartable provider queue. The physical audio resource has at most one active job across users and M4B chapter aliases. Short, isolated heartbeat sessions keep active leases alive; expired jobs become `failed/interrupted` and an old worker cannot publish after losing its lease.
- Engine execution, subtitle conversion, staging and fsync run outside database transactions. Publication checks the accepted audio/output versions and uses one same-directory atomic rename under a short database writer fence, before recording completion. File publication and the database commit are not one atomic resource: after a crash, live subtitle revision remains authoritative even if the job is interrupted.
- Player core contains only `subtitle_revision`, not jobs or provider configuration. Clients inspect live revision/status on entry and poll while a job is active; a new revision force-refreshes the observing subtitle core in place, while network errors retain readable cached content. Matching revisions do not force another large transcript read. SRT takes deterministic precedence over VTT/LRC so generated output becomes visible.

## Progress Contract

- Canonical progress record: `content_progress_cursors` (`ContentProgressCursor`).
- Audiobook casual and timeline modes share one resume cursor per content identity.
- Progress payload includes shared resume position as `track_index + position_seconds` and stores `last_mode` as `casual|timeline`.
- Progress routes accept `origin=local|remote`. Remote cursors retain the legacy `content_id={book_id}` so Mobile and Desktop cloud playback sync. A device-local item on a distinct Desktop content plane uses a namespaced storage identity plus a typed locator containing the real `book_id` and `content_origin`; Local-Only mode keeps the legacy identity because its active backend and media plane are the same adapter. A confirmed local/remote mirror opens with `origin=auto`: media is local-first, but progress and source-scoped learning identity use the remote `{book_id}` contract.
- Continue Learning must preserve `origin` in its route. Device-local cursors are returned only when the caller sets `include_device_local=true`; Desktop Web does this, while Mobile retains the default remote-only queue. A device-local cursor may be surfaced on Desktop even when the active remote backend cannot resolve a matching `SourceItem`.

## Authenticated Managed Audiobooks

- Uploads use the resumable session protocol under `/api/content/uploads`; see
  `docs/playbooks/content-upload.md`. Accepted upload media is MP3, AAC-LC in
  M4A/M4B, or compatible uncompressed PCM WAV. ZIP and Web/Desktop folder
  packages may include naturally ordered tracks, bounded root metadata/cover,
  and stem-matched SRT/VTT/LRC sidecars. The upload path never transcodes.
- Canonical publications live under
  `<CONTENT_ROOT>/library/audiobooks/managed-uploads/<asset-prefix>/<asset-id>/`
  and use `managed-<asset-id>` as `book_id`. `manifest.json`, not directory
  discovery, is authoritative for tracks and paths.
- Only ready managed assets appear in the authenticated catalog and player.
  Unauthenticated catalog/detail/tracks calls continue to expose operator-owned
  books but hide managed uploads with `404` semantics. This preserves the
  Desktop loopback content plane.
- Managed audio/cover requests accept normal authentication or a purpose-,
  book-, and track-scoped media token. Players must fetch
  `/{book_id}/media-access` live, keep returned URLs out of persisted query/player
  cores, and refresh access when needed. Range requests remain supported by
  `FileResponse`.
- Source sidecars stay immutable. User-triggered transcription writes only under
  the managed book's `derived/transcripts/` directory; derived files do not
  change package identity.
- Removal tombstones the package fingerprint while retaining progress,
  transcription records, upload claims, and learning data.

## Desktop Local Content Plane

- Device-local audiobooks live under `<CONTENT_ROOT>/library/audiobooks`.
- Mobile and ordinary Web use the active account backend catalog. Desktop with a distinct loopback content plane shows the union of device-local and active-backend catalogs; one plane failing must not hide the successful plane.
- A Desktop local-only runtime must not duplicate its catalog when the active backend and local content plane are the same origin. Determine this against the Web auth client's active-account origin first, not only `RuntimeInfo.backendBaseUrl`: an account can route API traffic to cloud while the Desktop shell still reports its loopback backend.
- `apps/web/src/api/audiobookLocalContent.ts` owns the loopback probe, URL localization, timeout, and content-plane provenance. `apps/web/src/api/audiobook.ts` owns catalog union, explicit identity merging, route construction, and adapter selection.
- Nav dashboard remote entries remain sourced from the persistent `source-summary` index; audiobook index records and previews retain `canonical_id` plus `track_count`, and the Web adapter fetches the indexed audiobook identity set when a Desktop-local catalog must be merged. It must not replace indexed remote reads with a provider scan. Client-facing provenance is always relative to the user: `This computer`, `Remote server`, or `This computer + remote server`. Backend source titles stay neutral (`Audiobook Library`) because “local” on a remote host is not local to the user.
- Equal folder names are not proof of content identity. Same-ID local and remote entries remain separate unless both `metadata.json` files declare the same non-empty `canonical_id` and retain the same playable `book_id` and positive `track_count` contract. A confirmed mirror is one card with `availability=[local,remote]` and local-first media. `canonical_id` is an explicit operator assertion, not an automatically calculated fingerprint; verify copied media manifests before assigning one stable ID to both planes.
- Catalog navigation always carries `origin=local|remote|auto`. Explicit local and remote choices never fall through to the other same-ID item; `auto` is reserved for confirmed mirrors, a shared Local-Only backend/media plane, and legacy links. At the Web API compatibility boundary, origin-less audiobook continue routes from older active-account backends are normalized to `origin=remote` so a same-ID device copy cannot capture cloud resume playback.
- The local bundle probe uses unauthenticated `GET /api/content/audiobook/{book_id}`. The authenticated `/api/content/player/...` route remains the remote adapter.
- Progress reads/writes remain on the active account backend, so cloud sync does not move audiobook media onto the network path. Remote progress reconciliation must not block exposing the local bundle or audio URL.
- When Desktop uses a distinct remote account backend, transcription of device-local media is unavailable until a separately authenticated local command seam exists; never send a local card's transcription command to a same-ID remote book.

## Shared Frontend Pieces

- Shared API client: `packages/api/src/endpoints/audiobook.ts`
- Shared playback hook: `packages/shared/src/hooks/useAudioPlayer.ts`
- Web renderer: `apps/web/src/components/content/renderers/AudioContentRenderer.tsx`

## App Surfaces

- Web views: `apps/web/src/views/audiobook/`
- Mobile views:
  - `apps/mobile/app/(tabs)/audiobook.tsx`
  - `apps/mobile/app/audiobook/[bookId].tsx`

## Operator-Managed Content Format

- Supported subtitle formats: SRT, VTT, LRC.
- Operator directory structure: `<CONTENT_ROOT>/library/audiobooks/{book_id}/`.
- `managed-uploads` is reserved for the upload module and must never be edited as
  an operator book.

Typical operator files:

- `audio.mp3`
- `subtitles.srt`
- optional `metadata.json`; set the same stable `canonical_id` on both planes
  only after verifying that local and remote copies are the same playable
  edition, folder ID, and track layout.
