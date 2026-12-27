#!/usr/bin/env bash
# Sourced by noquitlingo; uses its lifecycle lock, image identity and maintenance gates.

pgbackrest_enabled() {
  [[ "$(env_value "$RUNTIME_ENV" PGBACKREST_ENABLED || true)" == true ]]
}

pgbackrest_runtime_value() {
  local key=$1 value=$2 temporary="$SHARED_ROOT/.runtime.pgbackrest.$$"
  [[ "$key" =~ ^PGBACKREST_[A-Z_]+$ && "$value" =~ ^[A-Za-z0-9_./:@-]+$ ]] \
    || fail "Invalid physical backup runtime setting."
  umask 077
  awk -v key="$key" 'index($0,key "=") != 1 {print}' "$RUNTIME_ENV" > "$temporary"
  printf '%s=%s\n' "$key" "$value" >> "$temporary"
  chmod 0600 "$temporary"
  mv -f -- "$temporary" "$RUNTIME_ENV"
}

pgbackrest_image() {
  local image expected release platform
  image=$(env_value "$RUNTIME_ENV" PGBACKREST_IMAGE) || fail "Physical backup is not configured."
  expected=$(env_value "$RUNTIME_ENV" PGBACKREST_IMAGE_ID) || fail "Physical backup image identity is missing."
  release=$(current_release) || fail "No current Release is selected."
  platform=$(bootstrap_value "$release" RELEASE_PLATFORM)
  verify_image "$image" "$expected" "$platform" || fail "Physical backup image identity changed."
  printf '%s\n' "$image"
}

pgbackrest_exec() {
  local release=$1
  shift
  pgbackrest_enabled || fail "Online physical backup is not enabled."
  ensure_runtime_postgres_identity
  [[ "$(env_value "$RUNTIME_ENV" POSTGRES_IMAGE_ID)" == \
     "$(env_value "$RUNTIME_ENV" PGBACKREST_IMAGE_ID)" ]] || fail "Physical backup and PostgreSQL image identities differ."
  compose_for "$release" exec -T --user postgres postgres \
    python3 /runtime/pgbackrest.py "$@"
}

cmd_pgbackrest_configure() {
  local source='' repository='' image='' expected='' retention=14 auto_expire=false release platform staging
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --s3-env-file) source=${2:?}; shift ;;
      --repo-path) repository=${2:?}; shift ;;
      --image) image=${2:?}; shift ;;
      --image-id) expected=${2:?}; shift ;;
      --retention-days) retention=${2:?}; shift ;;
      --auto-expire) auto_expire=true ;;
      --no-auto-expire) auto_expire=false ;;
      *) fail "Unknown physical backup configuration option." ;;
    esac
    shift
  done
  [[ -f "$source" && -n "$repository" && -n "$image" && -n "$expected" ]] \
    || fail "configure requires --s3-env-file, --repo-path, --image and --image-id."
  [[ "$retention" =~ ^[0-9]+$ && "$retention" -ge 1 && "$retention" -le 365 ]] \
    || fail "Physical backup retention must be 1-365 days."
  [[ ! -e "$SHARED_ROOT/pgbackrest" ]] || fail "Physical backup configuration already exists; retain its encryption passphrase."
  release=$(current_release) || fail "No current Release is selected."
  platform=$(bootstrap_value "$release" RELEASE_PLATFORM)
  verify_image "$image" "$expected" "$platform" || fail "Physical backup image is missing or has a different identity."
  [[ "$(docker image inspect --format '{{index .Config.Labels "org.lumoralingo.postgresql-major"}}' "$image")" == 17 ]] \
    || fail "Physical backup image must contain the supported PostgreSQL 17 tools."
  staging=$(mktemp -d "$SHARED_ROOT/.pgbackrest.XXXXXX")
  source=$(absolute_path "$source")
  # Compose resolves dotenv as data; the secret JSON travels directly to the
  # renderer's stdin and is neither stored nor printed by the host CLI.
  if ! env "LUMORA_USER_ENV_PATH=$source" \
    docker compose --project-directory "$RUNTIME_ROOT" --env-file "$source" \
      -f "$RUNTIME_ROOT/compose.config.yml" config --format json 2>/dev/null \
    | docker run --rm -i --network none --user root \
      -v "$staging:/configuration" \
      -v "$RUNTIME_ROOT/scripts/pgbackrest.py:/runtime/pgbackrest.py:ro" \
      --entrypoint python3 "$image" /runtime/pgbackrest.py render \
      --root /configuration --repo-path "$repository" --retention-days "$retention" \
      --auto-expire "$auto_expire"; then
    rm -rf -- "$staging"
    fail "Unable to prepare private physical backup configuration."
  fi
  mv -- "$staging" "$SHARED_ROOT/pgbackrest"
  pgbackrest_runtime_value PGBACKREST_IMAGE "$image"
  pgbackrest_runtime_value PGBACKREST_IMAGE_ID "$expected"
  pgbackrest_runtime_value PGBACKREST_ENABLED false
  echo "Physical backup configured. Escrow config/repository-passphrase and recovery configuration off-host before enabling."
}

cmd_pgbackrest_enable() {
  local yes=false escrowed=false release image identity_before identity_after version
  local marker="$SHARED_ROOT/pgbackrest/enable-incomplete" retry=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --yes) yes=true ;;
      --passphrase-escrowed) escrowed=true ;;
      *) fail "Unknown physical backup enable option." ;;
    esac
    shift
  done
  [[ "$escrowed" == true ]] || fail "Escrow the repository passphrase off-host, then use --passphrase-escrowed."
  [[ ! -f "$marker" ]] || retry=true
  [[ ! -f "$RECOVERY_INCOMPLETE" ]] || fail "Complete content recovery before enabling physical backup."
  if [[ "$retry" != true ]]; then
    [[ ! -f "$MAINTENANCE_ROOT/enabled" ]] || fail "Complete maintenance before enabling physical backup."
    pgbackrest_enabled && fail "Physical backup is already enabled."
  fi
  release=$(current_release) || fail "No current Release is selected."
  image=$(pgbackrest_image)
  if [[ "$retry" == true ]]; then
    [[ "$(< "$marker")" == "$release" ]] || fail "The Release changed during incomplete backup enablement; inspect recovery state."
  else
    ensure_runtime_postgres_identity
    # Expand the identity probe inside PostgreSQL's container.
    # shellcheck disable=SC2016
    identity_before=$(compose_for "$release" exec -T postgres sh -c 'printf "%s:%s:%s" "$(id -u postgres)" "$(id -g postgres)" "$PGDATA"')
    identity_after=$(docker run --rm --network none --entrypoint sh "$image" -c 'printf "%s:%s:%s" "$(id -u postgres)" "$(id -g postgres)" "$PGDATA"')
    [[ "$identity_before" == "$identity_after" && "$identity_after" == *:/var/lib/postgresql/data ]] \
      || fail "PostgreSQL filesystem identity or PGDATA would change."
    version=$(docker run --rm --network none --entrypoint postgres "$image" --version)
    [[ "$version" =~ PostgreSQL\)\ 17\. ]] || fail "Physical backup image PostgreSQL major is incompatible."
    [[ "$(observed_postgres_version "$release")" == "${version##* }" ]] \
      || fail "Keep the same PostgreSQL version when enabling online backups."
  fi
  confirm_operation "$yes" "Enable online backup and restart PostgreSQL?"
  enable_maintenance
  stop_writers "$release"
  if [[ "$retry" != true ]]; then
    create_backup "$release" pgbackrest-enable
    umask 077
    printf '%s\n' "$release" > "$marker"
    chmod 0600 "$marker"
  fi
  compose_for "$release" stop postgres >/dev/null
  write_runtime_image "$image" "$(env_value "$RUNTIME_ENV" PGBACKREST_IMAGE_ID)"
  pgbackrest_runtime_value PGBACKREST_ENABLED true
  compose_for "$release" up -d --no-build --no-deps postgres
  wait_for_service "$release" postgres 180 || fail "PostgreSQL did not start with archiving enabled."
  pgbackrest_exec "$release" run stanza-create
  pgbackrest_exec "$release" run backup --release "$(bootstrap_value "$release" RELEASE_VERSION)"
  rm -- "$marker"
  start_application_services "$release"
  complete_health "$release"
  echo "Online physical backups enabled; existing SQL safety backups retained."
}

cmd_pgbackrest_backup() {
  local release scheduled=false
  if [[ ${1:-} == --scheduled ]]; then scheduled=true; shift; fi
  [[ $# -eq 0 ]] || fail "Unknown physical backup option."
  if [[ -f "$MAINTENANCE_ROOT/enabled" || -f "$RECOVERY_INCOMPLETE" ]]; then
    if [[ "$scheduled" == true ]]; then
      echo '{"status":"skipped","reason":"maintenance_or_recovery"}'
      return
    fi
    fail "Online backup is unavailable during maintenance or incomplete recovery."
  fi
  release=$(current_release) || fail "No current Release is selected."
  pgbackrest_image >/dev/null
  pgbackrest_exec "$release" run backup --release "$(bootstrap_value "$release" RELEASE_VERSION)"
}

cmd_pgbackrest_info() {
  local repository_target='' image
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --repo-target-time) repository_target=${2:?}; shift ;;
      *) fail "Unknown repository information option." ;;
    esac
    shift
  done
  image=$(pgbackrest_image)
  local -a arguments=(info)
  [[ -z "$repository_target" ]] || arguments+=(--repo-target-time "$repository_target")
  # Recovery inspection does not connect to PostgreSQL or require live PGDATA.
  docker run --rm --read-only --user postgres \
    -v "$SHARED_ROOT/pgbackrest/config:/etc/lumora-pgbackrest:ro" \
    -v "$SHARED_ROOT/pgbackrest/state:/var/lib/lumora-pgbackrest" \
    -v "$RUNTIME_ROOT/scripts/pgbackrest.py:/runtime/pgbackrest.py:ro" \
    --entrypoint python3 "$image" /runtime/pgbackrest.py "${arguments[@]}"
}

cmd_pgbackrest_restore() {
  local selected='' target='' repository_target='' destination='' backup_root image
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --set) selected=${2:?}; shift ;;
      --target) target=${2:?}; shift ;;
      --repo-target-time) repository_target=${2:?}; shift ;;
      --destination) destination=${2:?}; shift ;;
      *) fail "Unknown physical restore option." ;;
    esac
    shift
  done
  [[ -n "$selected" && -n "$destination" ]] || fail "restore requires --set and --destination."
  image=$(pgbackrest_image)
  verify_backup_destination
  backup_root=$(absolute_path "$(env_value "$USER_ENV" BACKUP_ROOT)")
  destination=$(absolute_path "$destination")
  [[ "$destination/" == "$backup_root/physical-exports/"* && \
     "$destination" != "$backup_root/physical-exports" && ! -e "$destination" ]] \
    || fail "Physical restore requires a new directory below BACKUP_ROOT/physical-exports."
  install -d -m 0700 -- "$destination" "$destination/pgdata"
  docker run --rm --network none --user root -v "$destination/pgdata:/restore" \
    --entrypoint sh "$image" -c 'chown postgres:postgres /restore && chmod 0700 /restore'
  local -a arguments=(restore --set "$selected")
  [[ -z "$target" ]] || arguments+=(--target "$target")
  [[ -z "$repository_target" ]] || arguments+=(--repo-target-time "$repository_target")
  # Export only: running PostgreSQL/App and their PGDATA are not mounted.
  # Restored PostgreSQL must replay in isolation with archiving disabled.
  if ! docker run --rm --user postgres \
    -v "$SHARED_ROOT/pgbackrest/config:/etc/lumora-pgbackrest:ro" \
    -v "$SHARED_ROOT/pgbackrest/state:/var/lib/lumora-pgbackrest" \
    -v "$RUNTIME_ROOT/scripts/pgbackrest.py:/runtime/pgbackrest.py:ro" \
    -v "$destination/pgdata:/restore" \
    --entrypoint python3 "$image" /runtime/pgbackrest.py "${arguments[@]}" \
    > "$destination/database-export.json"; then
    chmod 0600 "$destination/database-export.json"
    fail "Physical restore export failed; preserve its directory for diagnosis."
  fi
  chmod 0600 "$destination/database-export.json"
  printf 'Database export prepared: %s\n' "$destination"
  echo "Replay in isolation and verify revision, roles and required media. This export does not permit App startup or replace the live database."
}

cmd_pgbackrest_cleanup_begin() {
  [[ $# -eq 2 && "$1" == --token && "$2" =~ ^[0-9a-f]{64}$ ]] \
    || fail "cleanup-begin requires --token with a 64-character hexadecimal identifier."
  local token=$2 release context image_id
  [[ ! -f "$MAINTENANCE_ROOT/enabled" && ! -f "$RECOVERY_INCOMPLETE" ]] \
    || fail "Cleanup is unavailable during maintenance or incomplete recovery."
  require_backup_enable_complete
  require_backup_cleanup_complete
  release=$(current_release) || fail "No current Release is selected."
  pgbackrest_image >/dev/null
  context=$(pgbackrest_exec "$release" cleanup-context) || return $?
  image_id=$(env_value "$RUNTIME_ENV" PGBACKREST_IMAGE_ID)
  [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "Invalid physical backup image identity."
  umask 077
  printf '%s\n' "$token" > "$SHARED_ROOT/pgbackrest/cleanup-incomplete"
  chmod 0600 "$SHARED_ROOT/pgbackrest/cleanup-incomplete"
  printf '{"image_id":"%s","repository":%s}\n' "$image_id" "$context"
}

cmd_pgbackrest_cleanup_end() {
  local token='' stopped=false yes=false marker="$SHARED_ROOT/pgbackrest/cleanup-incomplete"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --token) token=${2:?}; shift ;;
      --worker-stopped) stopped=true ;;
      --yes) yes=true ;;
      *) fail "Unknown cleanup release option." ;;
    esac
    shift
  done
  [[ "$token" =~ ^[0-9a-f]{64}$ && "$stopped" == true ]] \
    || fail "cleanup-end requires --token and --worker-stopped after verifying the off-host container has stopped."
  [[ -f "$marker" && "$(< "$marker")" == "$token" ]] \
    || fail "Cleanup reservation does not match; retain it for investigation."
  confirm_operation "$yes" "Release cleanup reservation after verifying the off-host worker has stopped?"
  rm -- "$marker"
  printf '{"status":"released"}\n'
}

cmd_pgbackrest() {
  local action=${1:-}
  [[ -z "$action" ]] || shift
  case "$action" in
    configure) cmd_pgbackrest_configure "$@" ;;
    enable) cmd_pgbackrest_enable "$@" ;;
    backup) cmd_pgbackrest_backup "$@" ;;
    restore) cmd_pgbackrest_restore "$@" ;;
    info) cmd_pgbackrest_info "$@" ;;
    cleanup-begin) cmd_pgbackrest_cleanup_begin "$@" ;;
    cleanup-end) cmd_pgbackrest_cleanup_end "$@" ;;
    check|status)
      local release quiet=false check=false minimum=1073741824
      if [[ "$action" == status ]]; then
        while [[ $# -gt 0 ]]; do
          case "$1" in
            --check) check=true ;;
            --quiet) quiet=true ;;
            --min-free-bytes) minimum=${2:?}; shift ;;
            *) fail "Unknown physical backup status option." ;;
          esac
          shift
        done
        [[ "$minimum" =~ ^[0-9]+$ ]] || fail "Minimum free space must be a nonnegative byte count."
      else
        [[ $# -eq 0 ]] || fail "check accepts no options."
      fi
      release=$(current_release) || fail "No current Release is selected."
      if [[ "$action" == check ]]; then
        pgbackrest_exec "$release" run check
      elif [[ "$check" == true ]]; then
        if [[ -f "$SHARED_ROOT/pgbackrest/cleanup-incomplete" ]]; then
          printf '{"status":"unhealthy","error_code":"backup.cleanup_incomplete"}\n'
          return 1
        fi
        local result code=0
        result=$(pgbackrest_exec "$release" status --check --min-free-bytes "$minimum") || code=$?
        [[ "$quiet" == true && "$code" == 0 ]] || printf '%s\n' "$result"
        return "$code"
      else
        pgbackrest_exec "$release" status --min-free-bytes "$minimum"
      fi
      ;;
    *) fail "Usage: noquitlingo pgbackrest configure|enable|backup|status|check|info|restore|cleanup-begin|cleanup-end [options]" ;;
  esac
}
