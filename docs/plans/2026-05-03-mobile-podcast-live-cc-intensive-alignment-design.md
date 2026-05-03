# Mobile Podcast Live CC And Intensive Listening Alignment Design

**Date:** 2026-05-03

## Context

The web podcast experience already has two separate caption-related behaviors:

| Behavior | Web surface | User-facing name |
| --- | --- | --- |
| Live realtime captions during ordinary playback | `apps/web/src/components/podcast/PlayerBar.tsx` | `Live CC` / `Live Captions` |
| Transcript-backed deep learning | `apps/web/src/views/player/UnifiedPlayerView.tsx` | `Intensive Listening`, with `Focus Listening` as an internal mode |

Native mobile currently has the right building blocks but an unclear product shape:

| Surface | Current role | Problem |
| --- | --- | --- |
| `apps/mobile/app/podcast/player.tsx` | Normal podcast player and transcript action button | No Live CC surface yet |
| `apps/mobile/app/podcast/[id].tsx` | Feed detail, starts mobile transcription jobs and opens `/player/podcast/{id}` when ready | Mostly aligned with web terminology |
| `apps/mobile/src/features/podcast/screens/PodcastHomeScreen.tsx` | Downloads/favorites shortcuts | Directly opens old `/podcast/intensive` and bypasses transcript status |
| `apps/mobile/app/player/[sourceType]/[contentId].tsx` | Mobile unified player for podcast/audiobook | Product copy says `unified intensive`; bottom CTA sends podcast users back to old native intensive player |
| `apps/mobile/app/podcast/intensive.tsx` | Old native intensive page | Thin learning experience, stale `Desktop only` transcription copy, no longer the canonical mobile path |

The user-facing vocabulary must remain aligned with web. Do not introduce new top-level product names such as `Listen`, `Study`, or `Prepared Transcript`.

## Product Decisions

### Decision 1: Keep Web Vocabulary

Use only these user-facing concepts:

| Concept | Meaning |
| --- | --- |
| Podcast playback | Ordinary podcast listening. No new visible label is needed. |
| `Live CC` / `Live Captions` | Realtime captions during ordinary podcast playback. |
| `Transcript` | The generated transcript asset and status. |
| `Intensive Listening` | Transcript-backed learning player. |
| `Focus Listening` | Internal mode inside Intensive Listening. |

Avoid user-facing labels such as `Study`, `Listen`, `Prepared Transcript`, `Realtime Learning`, or `Native Intensive Player`.

### Decision 2: Live CC Belongs To Normal Podcast Playback

`Live CC` is not a separate learning mode and is not a competitor to `Intensive Listening`.

It is an active state of the normal mobile podcast player. The user is still in ordinary podcast playback, but the primary visual area shifts from episode artwork/title to live language output.

### Decision 3: Live CC May Take Over The Artwork And Title Stage

When `Live CC` is off, the mobile podcast player keeps the current structure:

1. Header / collapse control / playback status.
2. Main stage with artwork, title, and episode metadata.
3. Transcript action and playback controls.

When `Live CC` is on, the same main stage becomes a live caption stage:

| Area | Live CC active behavior |
| --- | --- |
| Main artwork | Hidden or reduced to a small supporting thumbnail. |
| Episode title | Reduced to one compact line near the caption stage. |
| Caption text | Largest element in the stage, 2 to 4 lines, optimized for glanceable reading while listening. |
| Previous caption | Optional smaller, muted line above the current caption. |
| Idle state | `Listening...` |
| Ineligible state | A direct reason, for example `Live CC requires downloaded audio.` |
| Error state | A direct recovery message, for example `Live captions unavailable. Try again later.` |

This is the intended visual hierarchy. During Live CC, the language is the content; the cover is secondary packaging.

### Decision 4: Intensive Listening Uses Transcript Segments, Not Live CC Output

`Intensive Listening` should remain transcript-backed.

Reasons:

1. Intensive interactions need stable segment identity, timestamps, and text.
2. Lookup, collocation highlighting, unclear marks, saved sentences, and review enqueueing require durable transcript segments.
3. Realtime captions may revise, drift, or omit words.

Live CC can help the user decide to generate a transcript, but Live CC text must not be treated as the canonical transcript unless a later explicit review/promotion workflow is designed.

### Decision 5: Remove Old Native Intensive As A Product Surface

Because the app is not public-facing yet, there is no need for a temporary user-facing compatibility path.

`apps/mobile/app/podcast/intensive.tsx` should not remain a selectable product surface. The canonical mobile podcast learning path is:

```text
Normal podcast playback or feed action
-> transcript status check
-> mobile transcription job if needed
-> /player/podcast/{episodeId}
-> Intensive Listening
```

If the route file is kept for developer deep-link safety, it should redirect immediately and should not render the old UI. Product documentation should treat the old page as removed.

## Mobile User Flows

### Normal Playback With Live CC Off

1. User opens the normal podcast player from a feed, download, favorite, playlist, or continue entry.
2. The player shows artwork, title, episode metadata, playback controls, and transcript action.
3. The `Live CC` / `CC` control is available only when the app can actually start realtime captions for the current audio source.
4. The transcript action follows the existing status labels such as `Generate Transcript`, `Transcribing`, `Transcript Ready`, and `Retry Transcript`.

### Normal Playback With Live CC On

1. User toggles `Live CC` from the normal player.
2. The main stage replaces artwork/title with the live caption stage.
3. Playback controls remain visible and stable.
4. `Live CC` can be turned off without stopping normal playback.
5. Seeking or changing episode clears partial caption text and starts from the new playback position if the caption session supports it.

### Intensive Listening Entry

All mobile entry points must use one transcript state decision:

| Entry point | Required behavior |
| --- | --- |
| Feed detail episode row | Use transcript status action, then open `/player/podcast/{episodeId}` only when completed. |
| Normal podcast player | Use transcript status action, then open `/player/podcast/{episodeId}` only when completed. |
| Downloads tab | Use transcript status action; downloaded audio can satisfy exact-audio upload prerequisites. |
| Favorites tab | Same as downloads; never deep-link to old native intensive. |
| Continue Learning | Normal playback progress opens normal podcast playback; intensive progress opens `/player/podcast/{episodeId}` only when transcript is completed. |
| Legacy `/podcast/intensive` deep link | Not a product route. Remove it or redirect without rendering old UI. |

## Transcript Status Contract

Keep current web/mobile terminology. Do not rename the flow to `Prepare Study` or similar.

| Status | User message | Primary action | Next step |
| --- | --- | --- | --- |
| `none` | Transcript needed for Intensive Listening. | `Generate Transcript` | Download if needed, then start mobile transcription job. |
| active download | Downloading audio for transcription. | Disabled progress state | Start upload/transcription when the download completes. |
| `pending` | Transcription queued. | Disabled progress state | Poll canonical episode status. |
| `processing` | Transcription in progress. | Disabled progress state | Poll canonical episode status. |
| `completed` | Transcript ready. | `Open Intensive Listening` or existing `Transcript Ready` action | Open `/player/podcast/{episodeId}`. |
| `failed` | Transcription failed. | `Retry Transcript` | Start forced transcription retry. |

Use `Transcript`, `Transcription`, and `Intensive Listening` in copy so mobile remains aligned with web.

## Intensive Listening Mobile IA

The route `/player/podcast/{episodeId}` remains the canonical mobile Intensive Listening surface.

It should not present itself as `Unified Player` to users. `Unified` can remain an internal route/component name, but user-visible copy should use `Intensive Listening` and `Focus Listening`.

Target layout:

| Region | Responsibility |
| --- | --- |
| Header | Back, title, feed/title context, `Intensive Listening` or `Focus Listening` label. |
| Current segment stage | Current transcript segment, selected text, word/collocation affordances, saved/unclear state. |
| Playback controls | Play/pause, back/forward, replay current segment, speed, progress, subtitle offset access. |
| Transcript navigation | Scrollable segment list with current, saved, unclear, wordbook, and collocation signals. |
| Bottom actions | Three high-frequency actions: mark unclear, save sentence, explain/lookup selected word or segment. |
| Tool sheet | Study Basket, Unclear Marks, Saved Sentences, Collocation Level, Subtitle Offset, Review enqueue. |

Avoid a long stack of equal-weight cards. The screen should feel like a transcript-backed listening workspace, not a settings list.

## Mobile Live CC Technical Boundary

Native mobile currently has no implemented Live CC pipeline. Web can tap an `HTMLAudioElement` with Web Audio; Expo AV does not provide the same browser audio graph.

Implementation must choose a mobile-safe audio transport before showing an enabled `Live CC` button:

| Option | Description | Tradeoff |
| --- | --- | --- |
| Native/local audio frame pipeline | Stream PCM chunks from the downloaded file or decoder in sync with playback. | Best user fidelity, likely needs native module or deeper Expo audio work. |
| Backend source streamer | Backend streams caption audio from an episode URL or staged file according to client playback snapshots. | Avoids mobile PCM tapping, but must solve seek/pause/range/dynamic ad identity. |
| Upload/stage then stream | Mobile uploads the downloaded file, backend streams that exact file to realtime captions. | Preserves exact-audio identity but adds latency/storage/cost. |

Until one of these is implemented, mobile should not show an enabled `Live CC` control. If a disabled or explanatory state is necessary, it must be placed in normal playback, not Intensive Listening.

## Non-Goals

1. Do not create new product concepts beyond web terminology.
2. Do not persist Live CC output as canonical transcript segments.
3. Do not keep old native intensive as a visible fallback.
4. Do not put Live CC controls inside Intensive Listening.
5. Do not use `Desktop only` mobile copy for transcription, because mobile upload transcription exists.

## Acceptance Criteria

1. Mobile user-facing copy uses `Live CC` / `Live Captions`, `Transcript`, `Intensive Listening`, and `Focus Listening` consistently with web.
2. Opening Live CC in the normal mobile player replaces the artwork/title stage with a live caption stage.
3. Every mobile `Intensive Listening` entry goes through transcript status and opens `/player/podcast/{episodeId}` only when transcript is completed.
4. The old native intensive page is not reachable from visible product UI.
5. `/player/podcast/{episodeId}` no longer includes `Open Native Intensive Player` or user-visible `Unified Player` copy for podcast users.
6. Intensive Listening has no Live CC controls and relies on saved transcript segments.
7. Mobile transcription copy no longer claims desktop-only behavior.

## Product Judgment

Live CC should boldly take over the normal player stage when active. Intensive Listening should stay transcript-backed, stable, and aligned with the existing web vocabulary.
