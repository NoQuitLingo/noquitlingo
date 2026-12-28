# Desktop Local-Only Recovery

This procedure requires a Desktop build that runs a local backend. The [connected-only Windows installer](desktop-runtime-release.md#connected-only-windows-package) does not include Local-Only or its recovery tools.

The full recovery archive is distinct from the portable logical JSON export and
from disposable client read caches. Python owns business snapshot/validation and
archive staging; Electron owns the fixed local profile path, approved content
roots, native dialogs and stopping/restarting its processes for installation.
Never expose arbitrary backup/restore paths or SQL through renderer IPC.

## Archive boundary

- Include complete Online Backup API snapshots of the local business database
  and Electron profile database. Preserve the original LocalProfile/device
  identity; generating a replacement profile makes existing `local:<id>` data
  inaccessible.
- Include the configured content root and local dictionary artifacts as files,
  with manifest SHA-256/size checks. Reject symlinks/reparse points and changes
  during collection; never chase references to arbitrary outside files. Record
  approved roots canonically after rejecting a linked root itself, so an allowed
  ancestor alias (such as macOS `/var`) matches managed local receipts. A live
  WAL side file inside a content tree requires the owning import/task to finish
  before backup, not a raw-copy approximation of its database. Exclude only the
  fixed content-root `.managed-work` subtree: it contains disposable parser/
  materialization work and live lifetime locks, not durable content. Keep
  `.managed-objects`, originals and similarly named directories inside imported
  books. Never close a live owner's lock or delete scratch just to take a backup.
- The archive is an unencrypted, user-selected local file containing private
  learning data. Do not upload it, include remote-account credentials/browser
  profiles, or present it as encrypted. Provider credentials are configured
  separately after moving devices. Existing content outside the restored root
  and remote accounts must remain untouched.
- ZIP members are stored, not compressed. Require the versioned manifest, exact
  member set, bounded sizes/counts, unique portable relative names, matching
  checksums, both valid databases and matching profile identity. Validate stored
  generated columns with `table_xinfo`; `table_info` omits them. Business-database
  triggers must match the complete SQL definitions emitted by the account write
  protection installer. Missing, modified or additional triggers and all views
  are rejected; a trusted name alone is insufficient. Profile databases admit
  no triggers or views. Do not call `extractall`, trust archive absolute paths,
  execute archive code or open an unverified archive as the active database.
- Archive publication is atomic/no-overwrite. Database snapshots and filesystem
  work run outside pooled transactions and off the event loop. The old logical
  export remains available and is not relabeled as a complete recovery backup.
- Accept complete known local migration histories from revision 3 onward, not
  only the current head. Validate the actual tables/columns required at that
  recorded revision; an empty, gapped, renamed or future ledger is unsupported.
  Staging stays read-only with respect to the database. After closed-owner
  installation, the normal Python bootstrap applies the remaining migrations
  before serving requests. When adding a schema revision, update the recovery
  structural requirements and older-archive restart tests together.

## Restore boundary

Stage and validate first. Installation must stop local owners and preserve a
safety copy of current business/profile state before replacing either database.
Use owner-resolved destinations, not original absolute paths from the manifest.
New content goes in an owned recovery directory; original content is retained.
Any stored path rebasing is restricted to known source/dictionary metadata, never
user-authored text or arbitrary string values. Managed local-object intent and
receipt `location` fields are rebound only from the archive's exact
`content/.managed-objects` root to the new owner-resolved root. Preserve object
IDs, keys, hashes, versions, lifecycle timestamps and all S3 references unchanged.
Ready/retired local objects must have their recorded bytes included; missing
pending/failed/deleting/deleted bytes can be valid recovery evidence and must not
prevent restoration. Validate this in the private database copy before installing
active files, never by relaxing ordinary managed-read location checks.

Multi-file installation must be recoverable after interruption before any owner
opens the profile/database. Restore acceptance includes an actual Local-Only
restart under the restored identity and access to notes/outbox/content, not just
`quick_check`. Destructive confirmation names the replaced local profile/data
and retained safety copy, original content and remote accounts.

## Offline relocation of retained Podcast Clips

For a Local-Only profile with old Clip files, make and verify a complete Local
Recovery archive first. Rehearse on a disposable restored copy; then quit the app
and confirm that its sidecar and every Clip writer have exited before conversion.

The installed `resources/backend/noquitlingo-backend` (with `.exe` on Windows)
accepts `--migrate-local-podcast-review-assets --dry-run`. Set
`NOQUITLINGO_LOCAL_DATABASE_PATH` to that profile's existing absolute
`local/noquitlingo.sqlite`, `DATABASE_URL` to the `sqlite+aiosqlite` URL for the
same file, and `CONTENT_ROOT` to the profile's configured absolute content root.
Use local storage (`CONTENT_STORAGE_BACKEND=local`, no S3 bucket); the command
does not start the app, open an HTTP listener, or upgrade its schema.

Apply only the reviewed inventory: replace `--dry-run` with
`--apply --expected-fingerprint <sha256> --acknowledge-offline`. The acknowledgement
is an operator assertion, not a lock. This copies the verified audio into managed
storage without reencoding, changing review history or deleting legacy files. A
failed/incomplete report is not a completed migration. Reopen the same profile
and play a saved Clip before accepting the conversion; keep the original archive
and files until independently verified. Restore from the archive if recovery is
needed; do not replace individual history or audio records by hand.

## Implementation and verification

`scripts/desktop_sidecar_backend.py --local-recovery` is the frozen worker
entry point. Development uses `python -m scripts.desktop_sidecar_backend
--local-recovery` from the repository root, automatically invoked by Electron;
it is not another service the user needs to start. The worker reads bounded JSON
from stdin and returns stable codes, never raw exceptions or an HTTP server.
Renderer-facing operations still belong behind trusted IPC and native dialogs.

The settings page exposes backup/restore only for app-managed Local-Only; the
startup diagnostic page can restore even when the existing profile is damaged.
Normal application quit rejects new recovery admission and waits for an active
backup/restore operation to finish, including its worker's temporary cleanup and
release of the settings freeze, before stopping services or closing databases.
An archive appearing on disk does not mean its worker has retired. The idle
wait is bounded; a timeout defers quit through the existing retry/cancel flow,
without cancelling an unknown writer or treating partial shutdown as complete.
The main frame never supplies paths: the native chooser resolves them, and the
native destructive confirmation defaults to cancel. A settings write freeze
drains previously queued changes before capturing the context. Installation
destroys renderers and confirms the owned backend/dictionary process trees have
exited before closing profile and cache owners. Any remaining HTTP response on
the old backend or dictionary port blocks installation, including an unhealthy
response; both app-managed service origins must be loopback.

On POSIX, process-group signal-zero probes may transiently return `EPERM` while
an owned group is being reaped (observed on macOS). This is unknown liveness,
not proof of either a live writer or successful shutdown. Keep polling within
the existing bounded stop deadline; require both child/pipe closure and an
`ESRCH` group probe before proceeding. Persistent permission denial still fails
closed. Never drop group checks or change host permissions to make recovery pass.

Normally only current/restored LocalProfile read-cache scopes are invalidated.
If a disposable cache cannot be opened/cleared, after confirmed cache closure
its exact dedicated files are moved to `cache/recovery-quarantine-<uuid>` for
rebuild. This fallback retires read caches for all accounts but keeps the old
bytes; it does not touch accounts, explicit media downloads or business data.

An install intent is persisted before spawning the worker. All worker operations
take the same OS file lock. Startup recovery cancels the intent while holding
that lock, so a delayed pre-crash worker cannot start installing after new owners
have opened. A worker that already owns the lock blocks startup safely instead.

The installation journal only addresses the fixed business/profile SQLite main
and side files plus `desktop-settings.json`. Before publishing replacement main
files, it moves all old files into an owned `local/recovery-history/<id>` bank.
Startup processes a prepared journal by rolling back, or finalizes a committed
journal. Unknown changed bytes fail closed instead of being overwritten. A new
content root lives under `local/recovered/<id>`; no original content directory is
deleted. Legacy `source_items.detail_json.source_path` is rebased independently
of authored text, revision identifiers and pending mutations.

Windows file transitions use same-volume, no-overwrite moves with
`MOVEFILE_WRITE_THROUGH`; only replacement of the owned journal uses
`MOVEFILE_REPLACE_EXISTING`. See [Microsoft's MoveFileExW contract](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw).
Journal/snapshot files are flushed, and POSIX parent directories are synced.
Tests simulate process interruption at every save/install/rollback boundary;
they are not a claim of hardware power-loss certification.

Focused gates:

```powershell
uv run pytest tests/test_local_recovery_archive.py tests/test_local_recovery_managed_files.py tests/test_local_recovery_install.py tests/test_sqlite_online_backup.py -q -o addopts=
pnpm --filter @noquitlingo/desktop test:e2e:local-recovery
pnpm --filter @noquitlingo/desktop test:e2e:local-recovery --damaged-cache
```

Packaged E2E defaults to `release/linux-unpacked/noquitlingo` on Linux and
the executable in `release/mac-arm64/NoQuitLingo.app` (`release/mac` on Intel).
Set `NOQUITLINGO_RECOVERY_TEST_EXECUTABLE` to test a different sidecar build.
There is no Windows default: the standard connected-only installer cannot
restore a local profile. Both frozen helpers are required. The test's
temporary profiles, backend homes and dynamic service ports are separate from
real user data. It runs both frozen backend and dictionary owners and drives
the actual settings UI, substitutes only native chooser/confirmation responses,
and explicitly observes relaunch before starting the next isolated instance.

The final acceptance must additionally cover the actual Electron restore dialog,
closed-owner installation, cache invalidation and the restarted Local-Only
business UI. Module/worker tests alone do not complete that acceptance.
