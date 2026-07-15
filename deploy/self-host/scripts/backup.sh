#!/usr/bin/env sh
set -eu

backup_dir=/backups
retention_days=${BACKUP_RETENTION_DAYS:-14}
backup_label=${BACKUP_LABEL:-}
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
label_suffix=
if [ -n "$backup_label" ]; then
  case "$backup_label" in
    *[!A-Za-z0-9._-]*)
      echo "BACKUP_LABEL contains unsupported characters." >&2
      exit 1
      ;;
  esac
  label_suffix="-${backup_label}"
fi
target="${backup_dir}/lumoralingo-${timestamp}${label_suffix}.sql.gz"
metadata="${target}.meta"
temporary="${target}.tmp.$$"
metadata_temporary="${metadata}.tmp.$$"

case "$retention_days" in
  ''|*[!0-9]*)
    echo "BACKUP_RETENTION_DAYS must be a non-negative integer." >&2
    exit 1
    ;;
esac

mkdir -p "$backup_dir"
trap 'rm -f "$temporary" "$metadata_temporary"' EXIT HUP INT TERM

echo "Creating database backup: $target"
pg_dump --no-owner --no-privileges | gzip -c > "$temporary"
mv "$temporary" "$target"

alembic_revision=$(psql -Atqc 'SELECT version_num FROM alembic_version LIMIT 1' 2>/dev/null || true)
if [ -z "$alembic_revision" ]; then
  alembic_revision=unknown
fi
release_version=${RELEASE_VERSION:-unknown}
case "$release_version" in
  *[!A-Za-z0-9._-]*) release_version=unknown ;;
esac
{
  echo "created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "release_version=$release_version"
  echo "alembic_revision=$alembic_revision"
  echo "database=${PGDATABASE:-unknown}"
  echo "backup_file=$(basename "$target")"
} > "$metadata_temporary"
mv "$metadata_temporary" "$metadata"
trap - EXIT HUP INT TERM

if [ "$retention_days" -gt 0 ]; then
  find "$backup_dir" -type f -name 'lumoralingo-*.sql.gz' \
    -mtime "+$retention_days" -print | while IFS= read -r expired; do
      rm -f "$expired" "${expired}.meta"
    done
fi

echo "Database backup complete: $target"
echo "Backup metadata: $metadata"
