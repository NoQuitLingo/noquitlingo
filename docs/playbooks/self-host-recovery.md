---
name: Self-host Recovery
description: Recover a failed Self-host update, rollback, restore, or interrupted command while preserving maintenance and safety backups.
---

# Self-host Recovery

## Safety Rules

- Keep `/opt/noquitlingo/shared/maintenance/enabled` in place until Release,
  database revision, images, and health agree.
- Never copy over a live PostgreSQL data directory.
- Never delete Docker volumes, protected paths, or the printed safety backup.
- Never run global `docker system prune` during recovery.
- Never edit `release-bootstrap.env` or `release-manifest.json`.
- Use `noquitlingo compose`, not a bare Compose command.

For optional Runtime 2.4.0 physical backups, use the
[online PostgreSQL backup runbook](postgres-online-backup.md). Its restore command
exports to a new isolated directory and requires separate replay and
revision/content acceptance; it does not replace the live database or clear
these recovery gates.

## Capture State

```bash
sudo noquitlingo status
sudo noquitlingo status --json > /root/noquitlingo-recovery-status.json
sudo readlink -f /opt/noquitlingo/current
sudo readlink -f /opt/noquitlingo/previous
sudo noquitlingo compose ps
sudo noquitlingo compose logs --tail=200 app dictionary-service gateway postgres
```

Do not include `shared/.env`, container environment, or secret-bearing logs in a
public issue.

## Preferred Recovery

A database-changing maintenance update, rollback, or restore creates a verified
safety backup and reports its path. A complete backup restores the database and
selects the App Release recorded by the backup.

```bash
sudo noquitlingo restore <printed-safety-backup.sql.gz> --yes
sudo noquitlingo status
```

If the recorded Release was cleaned up:

```bash
sudo noquitlingo restore <printed-safety-backup.sql.gz> \
  --release <matching-release-manifest.json> \
  --image-archive <matching-images.tar.gz> --yes
```

Restore is same-PostgreSQL-major and in-place. It creates another safety backup
before replacing the canonical database. The commands above require a complete
v3 backup for application recovery. For v2 SQL/Clip backups that depend on
unchanged original storage, see [Retained-content recovery](#retained-content-recovery).

## Successful Deferred Update

With Runtime 2.4.4+, `noquitlingo update <release-manifest.json> --keep-maintenance
--defer-start` deliberately succeeds with the target selected, any ordinary schema
migration completed, maintenance enabled, and managed writers stopped. No target
application startup, health checks, or Release/image cleanup have run. This is not
a failed deployment to repair, nor proof of application health. `--keep-maintenance`
alone instead starts services, checks internal health and performs normal cleanup.

Keep operator-managed/external writers stopped too. Perform the authorized offline
work and independent data audits before normal `noquitlingo resume`; do not manually
start App or remove maintenance to bypass this gate. No new recovery marker is
created. Resume performs the existing full health gate without migrating SQL,
rotating Releases or pruning retained descriptors/tags. Older artifacts remain
available, including Releases outside `current`/`previous`; a later ordinary update
or `noquitlingo cleanup` can still remove them. If schema migration failed, use the
failed-update recovery below rather than treating it as a successful deferred gate.

## Paused Blue/Green Update

Check `noquitlingo status` for the deployment phase and observed Alembic revision.
Migration errors and candidate startup errors leave ingress with the source App.
Use `noquitlingo drain` or the local helper's `--drain` to continue the recorded update.
The host retries the upgrade from the recorded starting revision, proceeds to
candidate startup at the recorded target revision, and stops for inspection if
PostgreSQL reports another revision. A drain timeout after cutover keeps new
traffic on the candidate while old requests and work finish.

After a completed blue/green cutover, `noquitlingo rollback` can switch back to the
recorded compatible App while preserving the expanded schema and data.

## Failed Update

On Runtime 2.5.10+, `Automatically restored NoQuitLingo …` means the previous
Release passed its health checks and is serving again.
The failed update still returns a nonzero exit status. Use `noquitlingo status` to
confirm the selected Release and observed database revision before retrying.

If automatic recovery is unavailable or fails, capture the selected Release,
observed revision, and maintenance status. Use the manual recovery path after
a successful schema change, an interrupted command, an update begun in
maintenance, or an explicit `--keep-maintenance` update.

If the database matches `current`, inspect the service logs and correct the
failure. Once the selected Release is ready to serve, use `noquitlingo resume` to
start it and verify readiness and ingress:

```bash
sudo noquitlingo resume
sudo noquitlingo status
```

If the database still matches `previous` and that Release is the intended
recovery target, `noquitlingo rollback` can start it with the existing database.
Check the observed revision and run the dry run before applying:

```bash
sudo noquitlingo rollback --dry-run
sudo noquitlingo rollback --yes
```

For a failed migration with an intermediate revision or incompatible schema,
keep maintenance enabled and use the verified pre-update backup and its required
recovery mode. Select the old Release through the recovery command.

## Failed Rollback

A rollback can fail before or after symlink swap. Because Alembic downgrade may
already have changed data, do not infer state from symlinks alone. Restore the
printed pre-rollback backup to return to its exact newer Release:

```bash
sudo noquitlingo restore <pre-rollback-backup.sql.gz> --yes
```

If the downgrade completed and only previous-Release startup failed, inspect
target logs before deciding whether to fix target configuration or restore the
newer safety backup.

## Complete content recovery gate

Runtime 2.3.0 complete-recovery manifests bind the SQL hash/Release/revision to exact
managed-object source receipts and verified destination bytes, plus the legacy
content tree and upload staging. SQL/clip v1/v2 manifests remain partial inputs.
They must not automatically reopen a database whose required content has not
been restored and verified. An explicit `--database-only` restore permits
forensic SQL/clip import while retaining maintenance and the incomplete marker.
Runtime 2.4.3 adds a separate, explicit v2-only `--retain-content` attestation for
same-host recovery dependent on unchanged original storage; it is not complete
content recovery.

The complete backup destination must have capacity for the SQL and all required
bytes and must be outside App's writable data mounts. Runtime 2.3.1 preflight
budgets twice the physical database size for SQL gzip, plus a separate clip
archive allowance of twice the uncompressed clip bytes and 1 KiB per member.
The content copy and 256 MiB headroom are additional. These are conservative
estimates: do not assume SQL or media compression will supply missing space,
and monitor the destination during backup. Use independently mounted
off-host storage when the production root disk cannot hold that copy. Never
stage a multi-gigabyte archive on a root filesystem that lacks the space. App
must not receive backup destination credentials or a writable destination mount.
The CLI compares effective Compose mounts before capture or destructive restore:
App, both content tools and the clip archiver must address the same storage.
Runtime 2.3.2 explicitly includes all Compose profiles when resolving these
mounts, so inactive tool services are still checked.
A custom App volume with helpers still bound to another host directory is
rejected; configure the tool mounts consistently before retrying.
Configuration, dictionaries, TLS and other operator files have their own host
backup policy; the content exporter does not read private-key files.

For complete restore, before starting App after SQL import, keep writers stopped,
restore into a staging content directory, verify every required file's size and
SHA-256, and compare the imported managed inventory with the recorded source inventory.
Rebind every managed object's backend, intent and receipt consistently to the
isolated local managed root, preserving logical IDs, hashes, states and domain
references. The restored installation records local recovery mode so future
service-environment rendering forces local storage and clears source S3
credentials, endpoint and bucket. An incomplete recovery marker blocks normal
application startup until verified complete content has been activated.
Non-required retired/deleted entries also lose their original S3 location, so an
early collector cannot operate on the source store. Missing
required or corrupt bytes abort before App start and retain maintenance.

Complete byte export is separate from application recovery acceptance. Only
after normal authenticated login, retained learning-state comparisons, content
reads and audio Range access pass may the recovered installation reopen. Never
point a disposable restore at the production S3 credentials or start App while
original S3 receipts remain active. Complete restore holds maintenance after App
and dictionary readiness pass; run `noquitlingo resume` only after business acceptance.
Retention preserves the newest complete backup even when it has expired.

Treat separately captured SQL, managed and legacy content as an experimental
recovery set until their inventories and bytes agree. Independent read-only
captures are not evidence of a coordinated live production snapshot.

## Retained-content recovery

Runtime 2.4.3 supports an explicit same-host SQL/Clip restore when the original
content has not changed:

```bash
sudo noquitlingo restore <verified-v2-sql-clip-backup.sql.gz> --retain-content --yes
# Verify authenticated learning/content/audio flows while maintenance stays enabled.
sudo noquitlingo resume
```

`--retain-content` is the operator's attestation, including with `--yes`, that the
original same-host local content, S3 objects and storage configuration/credentials
remain available and unchanged. It depends on that external storage and access;
it does not verify retained local/S3 bytes, copy S3 files, or provide independent
or offline recovery. Keep legacy files, dictionaries and operator archives in
place. SQL and Podcast Clips are restored; managed bindings and S3 configuration
are not rebound or stripped. Do not use this mode for a disposable/off-host
restore or after content-changing migrations.

Only v2 SQL/Clip inputs are accepted. `--database-only` is mutually exclusive;
v1/v3 inputs and an existing `shared/local-recovery` marker are rejected before
destructive operations. A prior database-only or complete local-rebound recovery
cannot be converted with this flag; never remove its markers to bypass the guard.

Normal SQL hash/gzip, Clip archive, Release/revision, PostgreSQL-major, mount and
role checks remain. Maintenance, stopped writers and a verified pre-restore safety
backup precede database replacement. The safety backup follows the existing
`BACKUP_INCLUDE_CONTENT` setting; keep it `false` for SQL/Clip-only capture without
S3 copying. The CLI sets `shared/recovery-incomplete` but not `shared/local-recovery`.
After SQL revision, Clip import, role provisioning, mount and quiescence checks
succeed, it clears the incomplete marker through the normal command, starts App
and dictionary services and checks health. Maintenance stays enabled until business
acceptance and normal `noquitlingo resume`. This is not evidence of S3 byte integrity.

If a retained-content attempt fails with only `recovery-incomplete` present,
retry the original verified v2 input with `--retain-content` while the attestation
still holds. The normal forensic backup path preserves an existing partial
database (or reports its absence); no manual marker removal is needed.

## Failed Restore

A failure after restore enters maintenance keeps it enabled. When the active
installation was complete, the CLI records a verified pre-restore safety backup;
early validation failures may occur before any backup is made. The canonical
database may be absent, empty or partially imported after an interrupted attempt.
An incomplete retry checks database existence through the maintenance database;
when it is absent, the CLI explains that no forensic SQL was available and
continues from the verified restore input. Otherwise it preserves forensic
SQL without a recovery manifest before replacement. Retry the original verified
input with its original restore mode: complete v3 recovery below, or retained v2
recovery as described above. An earlier verified complete safety backup is also
eligible:

```bash
sudo noquitlingo restore <verified-complete-backup.sql.gz> --yes
```

A partial forensic SQL archive is evidence for manual inspection, not a complete
recovery input.

Do not run Alembic against a partial import.

## Interrupted Before Database Mutation

Temporary descriptor directories are named `/opt/noquitlingo/.release.*`.
`noquitlingo cleanup` may remove incomplete staging after confirming `current` and
the database were not changed:

```bash
sudo noquitlingo status
sudo noquitlingo cleanup
```

An installed but unselected immutable Release may remain after cancellation.
It is safe for cleanup once it is neither current nor previous.

## Manual Database Import

Use only when `noquitlingo restore` cannot run and a verified SQL.gz plus matching
manifest and Release are available. Keep maintenance enabled. Before the
incomplete marker exists, stop writers; if it already exists, use the read-only
service listing to confirm all writers are stopped. Do not continue this manual
procedure if any writer is running.

```bash
if ! sudo test -f /opt/noquitlingo/shared/recovery-incomplete; then
  sudo noquitlingo compose stop app dictionary-service backup-cron content-export content-restore
fi
sudo noquitlingo compose ps --all app dictionary-service backup-cron content-export content-restore
sudo touch /opt/noquitlingo/shared/recovery-incomplete \
  /opt/noquitlingo/shared/local-recovery
sudo noquitlingo compose exec -T postgres sh -c \
  'dropdb --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" -O "$POSTGRES_USER" "$POSTGRES_DB"'
gzip -dc <backup.sql.gz> | sudo noquitlingo compose exec -T postgres sh -c \
  'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

This is a database-only forensic import: keep App stopped and preserve both
markers. SQL import alone does not qualify content or remove source receipts.
Use `noquitlingo restore` with a verified complete backup to perform offline content
verification and rebinding before application startup.

## Exit Maintenance

Ordinary successful `update` and `rollback` exit maintenance after their health
gates. Held updates and complete/retained-content `restore` intentionally keep it
enabled. For `--defer-start`, first pass the stopped-writer data gates described
above; application readiness is still pending until resume starts services. For
already-started held updates and restores, verify authenticated learning/content/audio
flows, selected image IDs, revision and readiness, then:

```bash
sudo noquitlingo status
sudo noquitlingo resume
sudo noquitlingo status
```

Resume runs the full internal and ingress/Web-root checks and re-enables
maintenance on failure. It refuses incomplete content recovery; do not delete
markers to bypass that gate.
