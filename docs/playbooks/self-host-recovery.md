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
  dictionary-service app backup-cron gateway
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

## Failed Restore

Restore failure leaves maintenance enabled and prints a pre-restore safety
backup. The canonical database may be empty or partially imported. Restore the
pre-restore safety backup:

```bash
sudo lumora restore <pre-restore-backup.sql.gz> --yes
```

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
manifest and Release are available. Keep maintenance enabled and stop writers:

```bash
sudo lumora compose stop app dictionary-service backup-cron
sudo lumora compose exec -T postgres sh -c \
  'dropdb --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" -O "$POSTGRES_USER" "$POSTGRES_DB"'
gzip -dc <backup.sql.gz> | sudo lumora compose exec -T postgres sh -c \
  'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

Then select only the exact Release recorded by the backup, start it with
`--no-build`, verify revision and health, and remove maintenance only after all
checks pass. Prefer the supported `lumora restore` path whenever possible.

## Exit Maintenance

Successful `update`, `rollback`, or `restore` removes maintenance automatically.
For a fully manual recovery, verify first:

```bash
sudo lumora status
sudo lumora compose exec -T gateway nginx -t
```

Only when image IDs, Alembic revision, PostgreSQL, App readiness, ingress, and
Web root all match may the operator remove the marker and recheck ingress:

```bash
sudo rm /opt/lumoralingo/shared/maintenance/enabled
sudo lumora status
```
