---
name: Audiobook System
description: Use when modifying audiobook providers, routes, playback progress, subtitle handling, or web/mobile audiobook library and player flows.
---

# Audiobook System

Local audiobook playback with synchronized subtitle highlighting.

## Backend

- Provider: `app/services/content_providers/audiobook_provider.py`
- API routes: `app/api/routers/content_interfaces/audiobook.py`

### Routes

- `GET /api/content/audiobook/` - list all audiobooks
- `GET /api/content/audiobook/{book_id}` - get audiobook content with subtitle segments
- `GET /api/content/audiobook/{book_id}/audio` - stream audio file
- `GET /api/content/audiobook/{book_id}/cover` - serve local audiobook cover image when available
- `GET /api/content/audiobook/{book_id}/progress`
- `PUT /api/content/audiobook/{book_id}/progress`

## Progress Contract

- Canonical progress record: `content_progress_cursors` (`ContentProgressCursor`)
- Audiobook casual and timeline modes share one resume cursor.
- Progress payload includes shared resume position as `track_index + position_seconds`.
- Progress payload also stores `last_mode` as `casual|timeline`.

## Desktop Local Content Plane

- Device-local audiobooks live under `<CONTENT_ROOT>/library/audiobooks`.
- Desktop catalog, bundle, cover, and audio reads are local-first through the loopback URL exposed as `RuntimeInfo.localContentBaseUrl`; do not resolve these relative URLs through the active account backend.
- `apps/web/src/api/audiobookLocalContent.ts` owns the local-first probe, URL localization, timeout, and remote-fallback boundary.
- The local bundle probe uses unauthenticated `GET /api/content/audiobook/{book_id}`. The authenticated `/api/content/player/...` route remains the remote fallback.
- Progress reads/writes remain on the active account backend, so cloud sync does not move audiobook media onto the network path. Remote progress reconciliation must not block exposing the local bundle or audio URL.

## Shared Frontend Pieces

- Shared API client: `packages/api/src/endpoints/audiobook.ts`
- Shared playback hook: `packages/shared/src/hooks/useAudioPlayer.ts`
- Web renderer: `apps/web/src/components/content/renderers/AudioContentRenderer.tsx`

## App Surfaces

- Web views: `apps/web/src/views/audiobook/`
- Mobile views:
  - `apps/mobile/app/(tabs)/audiobook.tsx`
  - `apps/mobile/app/audiobook/[bookId].tsx`

## Content Format

- Supported subtitle formats: SRT, VTT, LRC
- Runtime directory structure: `<CONTENT_ROOT>/library/audiobooks/{book_id}/`

Expected files:

- `audio.mp3`
- `subtitles.srt`
- optional `metadata.json`
