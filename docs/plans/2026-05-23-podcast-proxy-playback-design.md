# Podcast Proxy Playback Design

## Goal

Add an opt-in podcast playback mode that streams remote episode audio through the backend. The switch is client-side, visible on both Web and Mobile settings, and defaults to off.

## Recommended Approach

Reuse the existing authenticated podcast download stream endpoint:

`/api/podcast/episode/{episode_id}/download`

This endpoint already forwards remote audio with `Range` support, upstream `User-Agent`, content type forwarding, and proxy configuration. Playback and download can share the same backend streaming path without creating a second proxy surface.

## Backend

- Keep the current GET/HEAD endpoint paths unchanged.
- Change the auth dependency for podcast download GET/HEAD to accept media-element friendly auth:
  - `Authorization: Bearer ...`
  - `?token=...`
  - `?access_token=...`
  - refresh-token cookie fallback
- Do not change default playback behavior from the backend side.
- Continue to preserve `Range`, `Content-Length`, `Content-Range`, `Content-Type`, `Accept-Ranges`, and `Access-Control-Expose-Headers` behavior.

## Web

- Add `podcastProxyPlaybackEnabled` to `GlobalSettings` and `DEFAULT_SETTINGS`, default `false`.
- Add a toggle under Settings > Podcast Defaults.
- Update `resolvePodcastAudioSource` to accept an option for proxy playback.
- Resolution order remains:
  - desktop local file
  - offline cache by backend proxy cache key
  - offline cache by original remote URL
  - if enabled, backend proxy playback URL
  - otherwise, direct remote URL
- Use `resolveBackendResourceUrl('/api/podcast/episode/{id}/download', { accessTokenFallback: 'always' })` for proxy playback so media tags can authenticate without request headers.

## Mobile

- Add `podcastProxyPlaybackEnabled` to the shared settings store, default `false`.
- Add a switch in `apps/mobile/app/settings.tsx` under Podcast.
- In `AudioService.playEpisode`, keep downloaded local files as the highest priority.
- When no local file exists and the switch is enabled, replace the remote `audio_url` with the backend proxy playback URL.
- Build mobile proxy URLs from the current API base URL and the stored access token query fallback.

## Error Handling

- If the switch is off, behavior remains direct remote playback.
- If the switch is on and backend proxy playback fails, the existing player failure state is used; no automatic fallback is added for the first iteration to avoid hiding proxy-specific failures.
- Local/offline playback remains unaffected.

## Tests

- Backend unit coverage for query-token capable download auth wiring and existing Range/header forwarding.
- Web tests for default setting value and `resolvePodcastAudioSource` direct vs proxy fallback.
- Mobile store/default tests for the new setting.
- Mobile `AudioService` tests verifying remote URI is proxied only when enabled and local downloads still win.

## Non-Goals

- No new backend proxy endpoint.
- No global backend environment flag in this iteration.
- No changes to podcast download/offline storage semantics.
- No automatic proxy-to-direct fallback on playback error.
