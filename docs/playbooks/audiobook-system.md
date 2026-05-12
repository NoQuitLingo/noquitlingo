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
- Directory structure: `resources/audiobooks/{book_id}/`

Expected files:

- `audio.mp3`
- `subtitles.srt`
- optional `metadata.json`
