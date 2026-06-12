# Mobile Podcast Playlist Row Design

## Context

The Mobile Podcast Playlists tab currently renders each playlist with a text-heavy `Play` pill on the right side. Nearby mobile podcast surfaces use compact icon actions (`IconButton`) and episode artwork overlays, so the pill feels visually louder and less integrated.

## Chosen Direction

Use a borderless right-side play icon button for playlists with episodes. Keep the row body as the primary navigation target for opening playlist detail. Preserve the existing loading and disabled behavior while matching the lightweight `p-2` treatment already used by the delete action in the same row.

## Scope

- Replace the `Play` text pill in `PodcastPlaylistListSurface` with a borderless play icon action.
- Keep empty playlists without a play action.
- Keep delete behavior unchanged.
- Keep the existing playlist data flow and playback behavior unchanged.
- Update the Storybook playlist states if needed so the visual variants still cover populated, delete-enabled, and loading states.

## Verification

Run focused Mobile checks for the playlist component or at least TypeScript/lint coverage available for the mobile package. If a full mobile gate is too broad for the change, run the smallest relevant command and report what was verified.
