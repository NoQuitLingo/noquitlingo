# Superseded Podcast Play Queue Playlist Implementation Plan

This implementation plan has been superseded by `docs/plans/2026-06-03-podcast-playlists-current-playback-list-implementation.md`.

The superseded plan implemented a protected default `Play Queue` as a user-visible playlist. That is no longer the target product architecture.

Use the new implementation plan for the refactor toward:

- user-created podcast playlists as saved collections;
- a player-owned current podcast playback list;
- source-based playback contexts for channel, playlist, and single-episode playback;
- Continue behavior that resumes the player directly instead of routing through playlist detail as a side effect.
