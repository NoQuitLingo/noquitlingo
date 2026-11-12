---
name: Self-host Recovery
description: Recover a failed Self-host update, rollback, restore, or interrupted command while preserving maintenance and safety backups.
---

# Self-host Recovery

## Safety Rules

- Keep `/opt/lumoralingo/shared/maintenance/enabled` in place until Release,
  database revision, images, and health agree.
- Never copy over a live PostgreSQL data directory.
- Never delete Docker volumes, protected paths, or the printed safety backup.
- Never run global `docker system prune` during recovery.
- Never edit `release-bootstrap.env` or `release-manifest.json`.
- Use `lumora compose`, not a bare Compose command.

For optional Runtime 2.4.0 physical backups, use the
[online PostgreSQL backup runbook](postgres-online-backup.md). Its restore command
exports to a new isolated directory and requires separate replay and
revision/content acceptance; it does not replace the live database or clear
these recovery gates.

## Capture State

```bash
sudo lumora status
sudo lumora status --json > /root/lumora-recovery-status.json
sudo readlink -f /opt/lumoralingo/current
sudo readlink -f /opt/lumoralingo/previous
sudo lumora compose ps
sudo lumora compose logs --tail=200 app dictionary-service gateway postgres
```

Do not include `shared/.env`, container environment, or secret-bearing logs in a
public issue.

## Preferred Recovery

Every database-changing lifecycle command creates and verifies a safety backup.
The failure output prints its path. Restore that backup to return the database
and selected App Release to the state recorded by the backup:

```bash
sudo lumora restore <printed-safety-backup.sql.gz> --yes
sudo lumora status
```

If the recorded Release was cleaned up:

```bash
sudo lumora restore <printed-safety-backup.sql.gz> \
  --release <matching-release-manifest.json> \
  --image-archive <matching-images.tar.gz> --yes
```

Restore is same-PostgreSQL-major and in-place. It creates another safety backup
before replacing the canonical database.

## Failed Update

After a same-revision update failure, expected state is target `current` and old
Release `previous`. The operation does not proactively enter maintenance, but a
failed final ingress check enables it as a fail-closed response. Inspect logs
and rollback directly when appropriate. A migration failure leaves maintenance
enabled and prints its safety backup.

If the database reached the target revision and the failure was only App or
Gateway health, inspect logs, correct user-owned configuration or TLS, and start
the selected Release again:

```bash
sudo lumora compose config --quiet
sudo lumora compose up -d --no-build --no-deps \
  dictionary-service app gateway
sudo lumora status
```

If the migration failed, prefer restoring the printed pre-update backup.
`lumora rollback` is also valid when its dry-run recognizes
the observed revision as current or previous:

```bash
sudo lumora rollback --dry-run
sudo lumora rollback --yes
```

Do not manually point `current` at the old Release while the database remains at
the target revision.

## Failed Rollback

A rollback can fail before or after symlink swap. Because Alembic downgrade may
already have changed data, do not infer state from symlinks alone. Restore the
printed pre-rollback backup to return to its exact newer Release:

```bash
sudo lumora restore <pre-rollback-backup.sql.gz> --yes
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

Before starting App after SQL import, keep writers stopped, restore into a
staging content directory, verify every required file's size and SHA-256, and
compare the imported managed inventory with the recorded source inventory.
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
and dictionary readiness pass; run `lumora resume` only after business acceptance.
Retention preserves the newest complete backup even when it has expired.

Treat separately captured SQL, managed and legacy content as an experimental
recovery set until their inventories and bytes agree. Independent read-only
captures are not evidence of a coordinated live production snapshot.

## Failed Restore

A failure after restore enters maintenance keeps it enabled. When the active
installation was complete, the CLI records a verified pre-restore safety backup;
early validation failures may occur before any backup is made. The canonical
database may be absent, empty or partially imported after an interrupted attempt.
An incomplete retry checks database existence through the maintenance database;
when it is absent, the CLI explains that no forensic SQL was available and
continues from the verified complete input. Otherwise it preserves forensic
SQL without a recovery manifest before replacement. Retry the original verified
complete input, or an earlier verified complete safety backup:

```bash
sudo lumora restore <verified-complete-backup.sql.gz> --yes
```

A partial forensic SQL archive is evidence for manual inspection, not a complete
recovery input.

Do not run Alembic against a partial import.

## Interrupted Before Database Mutation

Temporary descriptor directories are named `/opt/lumoralingo/.release.*`.
`lumora cleanup` may remove incomplete staging after confirming `current` and
the database were not changed:

```bash
sudo lumora status
sudo lumora cleanup
```

An installed but unselected immutable Release may remain after cancellation.
It is safe for cleanup once it is neither current nor previous.

## Manual Database Import

Use only when `lumora restore` cannot run and a verified SQL.gz plus matching
manifest and Release are available. Keep maintenance enabled. Before the
incomplete marker exists, stop writers; if it already exists, use the read-only
service listing to confirm all writers are stopped. Do not continue this manual
procedure if any writer is running.

```bash
if ! sudo test -f /opt/lumoralingo/shared/recovery-incomplete; then
  sudo lumora compose stop app dictionary-service backup-cron content-export content-restore
fi
sudo lumora compose ps --all app dictionary-service backup-cron content-export content-restore
sudo touch /opt/lumoralingo/shared/recovery-incomplete \
  /opt/lumoralingo/shared/local-recovery
sudo lumora compose exec -T postgres sh -c \
  'dropdb --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" -O "$POSTGRES_USER" "$POSTGRES_DB"'
gzip -dc <backup.sql.gz> | sudo lumora compose exec -T postgres sh -c \
  'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

This is a database-only forensic import: keep App stopped and preserve both
markers. SQL import alone does not qualify content or remove source receipts.
Use `lumora restore` with a verified complete backup to perform offline content
verification and rebinding before application startup.

## Exit Maintenance

Ordinary successful `update` and `rollback` exit maintenance after their health
gates. Complete `restore` intentionally keeps it enabled. Verify authenticated
learning/content/audio flows, selected image IDs, revision and readiness, then:

```bash
sudo lumora status
sudo lumora resume
sudo lumora status
```

Resume runs the full internal and ingress/Web-root checks and re-enables
maintenance on failure. It refuses incomplete content recovery; do not delete
markers to bypass that gate.
