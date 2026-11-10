#!/usr/bin/env sh
set -eu
# BusyBox ash supports pipefail even though it is outside POSIX sh.
# shellcheck disable=SC3040
set -o pipefail

backup_dir=/backups
clip_root=/podcast-clips
retention_days=${BACKUP_RETENTION_DAYS:-14}
backup_label=${BACKUP_LABEL:-scheduled}
release_version=${RELEASE_VERSION:-}
expected_revision=${EXPECTED_ALEMBIC_REVISION:-}
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)

fail() {
  echo "Error: $*" >&2
  exit 1
}

case "$backup_label" in
  ''|*[!A-Za-z0-9._-]*) fail "BACKUP_LABEL contains unsupported characters." ;;
esac
printf '%s\n' "$release_version" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$' \
  || fail "RELEASE_VERSION is not valid SemVer."
case "$retention_days" in
  ''|*[!0-9]*) fail "BACKUP_RETENTION_DAYS must be a non-negative integer." ;;
esac

for variable in PGHOST PGUSER PGPASSWORD PGDATABASE; do
  eval "value=\${$variable:-}"
  [ -n "$value" ] || fail "$variable must be set."
done

mkdir -p "$backup_dir"
[ -d "$clip_root" ] || fail "Podcast Clip root is not mounted: $clip_root"
umask 077
target="${backup_dir}/lumoralingo-${timestamp}-${backup_label}.sql.gz"
clip_archive="${target}.podcast-clips.tar.gz"
manifest="${target}.manifest.json"
temporary="${target}.tmp.$$"
clip_temporary="${clip_archive}.tmp.$$"
manifest_temporary="${manifest}.tmp.$$"
trap 'rm -f "$temporary" "$clip_temporary" "$manifest_temporary"' EXIT HUP INT TERM

echo "Creating database backup: $target"
pg_dump --no-owner --no-privileges --lock-wait-timeout=5s | gzip -c > "$temporary"
gzip -t "$temporary"

echo "Creating Podcast Clip archive: $clip_archive"
tar -czf "$clip_temporary" -C "$clip_root" .
gzip -t "$clip_temporary"

alembic_revision=$(psql -Atqc 'SELECT version_num FROM alembic_version LIMIT 1')
[ -n "$alembic_revision" ] || fail "Database has no Alembic revision."
if [ -n "$expected_revision" ] && [ "$alembic_revision" != "$expected_revision" ]; then
  fail "Observed Alembic revision $alembic_revision does not match Release $expected_revision."
fi
postgres_version=$(psql -Atqc 'SHOW server_version')
postgres_major=${postgres_version%%.*}
case "$postgres_major" in
  ''|*[!0-9]*) fail "Unable to determine PostgreSQL major version." ;;
esac

size_bytes=$(stat -c '%s' "$temporary")
sha256=$(sha256sum "$temporary" | awk '{print $1}')
backup_filename=$(basename "$target")
clip_archive_filename=$(basename "$clip_archive")
clip_archive_size_bytes=$(stat -c '%s' "$clip_temporary")
clip_archive_sha256=$(sha256sum "$clip_temporary" | awk '{print $1}')

cat > "$manifest_temporary" <<EOF
{
  "manifest_version": 2,
  "backup_format": "postgres-plus-podcast-clips-v1",
  "filename": "$backup_filename",
  "size_bytes": $size_bytes,
  "sha256": "$sha256",
  "clip_archive_filename": "$clip_archive_filename",
  "clip_archive_size_bytes": $clip_archive_size_bytes,
  "clip_archive_sha256": "$clip_archive_sha256",
  "created_at": "$created_at",
  "label": "$backup_label",
  "database": "$PGDATABASE",
  "release_version": "$release_version",
  "alembic_revision": "$alembic_revision",
  "postgres_version": "$postgres_version",
  "postgres_major": $postgres_major
}
EOF

mv "$temporary" "$target"
mv "$clip_temporary" "$clip_archive"
mv "$manifest_temporary" "$manifest"
trap - EXIT HUP INT TERM

if [ "$retention_days" -gt 0 ]; then
  find "$backup_dir" -type f -name 'lumoralingo-*.sql.gz.manifest.json' \
    -mtime "+$retention_days" -print | while IFS= read -r expired_manifest; do
      expired_backup=${expired_manifest%.manifest.json}
      [ -f "$expired_backup" ] || continue
      expired_clip_archive="${expired_backup}.podcast-clips.tar.gz"
      rm -f "$expired_backup" "$expired_clip_archive" "$expired_manifest"
    done
fi

echo "Database backup complete: $target"
echo "Podcast Clip archive complete: $clip_archive"
echo "Backup manifest: $manifest"
