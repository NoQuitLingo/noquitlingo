# Superseded Podcast Play Queue Playlist Design

This design has been superseded by `docs/plans/2026-06-03-podcast-playlists-current-playback-list-design.md`.

The superseded approach treated a protected default `Play Queue` as a real user-visible podcast playlist. That product model is no longer the target direction.

Current decision:

- User-created podcast playlists are saved collections only.
- The current podcast playback list is player-owned and is not shown as a playlist in Podcast tabs.
- Direct channel playback should use the channel as playback source context, not append episodes to a default playlist.
- Add-to-playlist should target user-created playlists only.
