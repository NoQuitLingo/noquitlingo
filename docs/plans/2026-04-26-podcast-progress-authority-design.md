# Podcast Progress Authority Design

> Superseded by `docs/plans/2026-04-27-podcast-single-current-progress.md`, which replaces the split resume/furthest model with single `position_seconds` plus sticky `is_finished`.

## Problem

Podcast progress is currently split across two tables with different update semantics.

- `content_progress_cursors` preserves a high-water position and powers `/api/content/continue`.
- `user_episode_states` stores the latest synced episode position and powers podcast feed list progress.

This creates inconsistent UI. A user can see a podcast at about 85% in "Pick up where you left off", then open the feed and see the same episode around 8-12% complete because mobile recently synced a lower resume position.

## Product Semantics

Podcast progress needs two separate concepts:

- `resume_position_seconds`: the latest intentional playback position. It can move backward when the user rewinds or restarts from an earlier point. Continue playback should use this value.
- `furthest_position_seconds`: the furthest point reached in the episode. It should not move backward during normal playback. Completion badges and progress bars should use this value.

If a user listened to 85%, then intentionally rewinds to 8% and pauses, the next resume should start from 8%, while the feed list should still show 85% complete.

## Chosen Approach

Create a podcast-specific authoritative progress model and stop treating generic content cursors as the podcast source of truth.

The model should include:

- `user_id`
- `episode_id`
- `resume_position_seconds`
- `furthest_position_seconds`
- `duration_seconds`
- `is_finished`
- `last_mode`
- `device_id`
- `device_type`
- `last_synced_at`
- `created_at`
- `updated_at`

The unique key is `(user_id, episode_id)`.

`user_episode_states` may be replaced by this model or migrated into it, depending on implementation scope. The important contract is that podcast API callers read one authoritative progress source with explicit resume and completion fields.

## Data Flow

Playback updates should write one authoritative record.

On normal progress sync:

- `resume_position_seconds` becomes the latest synced position when the update is accepted as current.
- `furthest_position_seconds` becomes `max(existing_furthest, position_seconds)`.
- `duration_seconds` is updated when a valid duration is known.
- `is_finished` becomes true when playback reaches natural end or effective completion threshold.

On user rewind or replay:

- `resume_position_seconds` may decrease.
- `furthest_position_seconds` does not decrease.

On explicit reset, if implemented later:

- both resume and furthest positions may be cleared by a dedicated endpoint.

## API Contract

Podcast episode responses should expose both progress concepts.

Recommended response fields:

- `current_position`: kept temporarily as an alias for `resume_position_seconds` if needed by existing UI.
- `resume_position_seconds`
- `furthest_position_seconds`
- `progress_percent`
- `is_finished`

`/api/content/continue` for podcast should use the same authoritative record:

- `position_seconds` returns `resume_position_seconds`.
- `progress_percent` returns `furthest_position_seconds / duration_seconds`.

Podcast feed, favorites, downloads, batch episode fetches, recently played, and unified player entry should all derive progress from the same model.

## Local Storage Policy

IndexedDB remains an offline cache, not the online authority.

When online:

- Fetch server progress before playback.
- Use server `resume_position_seconds` as the default start position.
- Do not allow stale local IndexedDB data to override a newer server record just because the local timestamp is newer.

When offline:

- Use local progress for playback.
- Queue or best-effort sync on reconnect.
- Sync should preserve the same split semantics: resume can move backward, furthest only moves forward.

## Migration

Because the product is not public, the migration can be breaking and should clean up ambiguity.

Backfill existing data as follows:

- `resume_position_seconds = user_episode_states.current_position_seconds` when present, otherwise `content_progress_cursors.position_seconds`.
- `furthest_position_seconds = greatest(user_episode_states.current_position_seconds, content_progress_cursors.position_seconds)`.
- `duration_seconds = greatest(valid stored progress duration, podcast_episodes.duration_seconds)` where available.
- `is_finished = user_episode_states.is_finished OR content_progress_cursors.is_finished OR furthest percent >= 99`.
- `last_mode = content_progress_cursors.last_mode` when available, otherwise normal podcast mode.

After migration, podcast code should no longer write podcast rows into `content_progress_cursors`.

## Alternatives Considered

### Keep Two Tables And Synchronize Them

This is the smallest patch but preserves the root cause: two sources continue to claim progress authority. Future UI paths can still read the wrong one.

### Use High-Water Position Everywhere

This makes UI consistent but violates the chosen product behavior. A user who intentionally rewinds to 8% would be forced back to 85% on resume.

### Device-Scoped Resume

This can be useful later, but it adds complexity before the core global model is correct. The first product version should use one global resume position and one global furthest position.

## Testing

Tests should cover:

- Podcast sync accepts a lower resume position without lowering furthest position.
- Feed list percent uses furthest position.
- Continue item start position uses resume position.
- Migration backfills split progress from existing production-shaped rows.
- Local/server conflict resolution does not let stale local-only progress incorrectly overwrite authoritative server progress online.

## Rollout

This can ship as a breaking internal migration.

Recommended rollout order:

1. Add the new schema and migration.
2. Switch backend write paths to the new model.
3. Switch backend read paths to the new model.
4. Update web consumers to use explicit resume and furthest fields.
5. Remove or ignore old podcast cursor writes.
6. Run a one-time production data verification query for episode progress consistency.
