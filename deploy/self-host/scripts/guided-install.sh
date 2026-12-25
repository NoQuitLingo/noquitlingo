#!/usr/bin/env bash
# Sourced by noquitlingo. This wizard only runs for a bare, interactive first install.

GUIDED_ROOT="$NOQUITLINGO_ROOT/connection"
GUIDED_CERTS="$GUIDED_ROOT/tls"
GUIDED_CERT_NAME=noquitlingo
GUIDED_WEBROOT="$NOQUITLINGO_ROOT/acme-challenge"
GUIDED_ACME_METHOD=''
GUIDED_PORT=''

setup_read() {
  printf '%s' "$1" >&2
  IFS= read -r SETUP_ANSWER || fail 'Setup canceled. Run sudo noquitlingo install to try again.'
}

public_ipv4() {
  local a b c d octet
  [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  IFS=. read -r a b c d <<< "$1"
  for octet in "$a" "$b" "$c" "$d"; do
    [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( octet <= 255 )) || return 1
  done
  ! (( a == 0 || a == 10 || a == 127 || a >= 224 ||
    (a == 100 && b >= 64 && b <= 127) || (a == 169 && b == 254) ||
    (a == 172 && b >= 16 && b <= 31) || (a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)))) ||
    (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100))) || (a == 203 && b == 0 && c == 113) ))
}

public_hostname() {
  local host=$1 label
  local -a labels
  [[ ${#host} -le 253 && "$host" =~ ^([a-z0-9-]+\.)+[a-z0-9-]+$ &&
     "${host##*.}" =~ [a-z] && "$host" != *.local && "$host" != *.localhost ]] || return 1
  IFS=. read -r -a labels <<< "$host"
  for label in "${labels[@]}"; do
    [[ ${#label} -le 63 && "$label" != -* && "$label" != *- ]] || return 1
  done
}

choose_guided_host() {
  local detected=''
  while :; do
    printf '\nHow will clients connect?\n  1) Domain name (recommended)\n  2) Direct public IPv4\n' >&2
    setup_read 'Choice [1]: '
    case "${SETUP_ANSWER:-1}" in
      1)
        setup_read 'Domain name (no scheme or port): '
        GUIDED_HOST=${SETUP_ANSWER,,}
        if public_hostname "$GUIDED_HOST"; then return; fi
        warn 'Enter a public hostname such as learn.example.com.'
        ;;
      2)
        echo 'Looking up the public IPv4 address using api.ipify.org.' >&2
        detected=$(curl --disable --ipv4 --fail --silent --noproxy '*' --proto '=https' \
          --connect-timeout 3 --max-time 5 --max-filesize 64 https://api.ipify.org) || detected=''
        public_ipv4 "$detected" || detected=''
        if [[ -n "$detected" ]]; then setup_read "Public IPv4 [$detected]: "; else setup_read 'Public IPv4: '; fi
        GUIDED_HOST=${SETUP_ANSWER:-$detected}
        if public_ipv4 "$GUIDED_HOST"; then return; fi
        warn 'Enter the public IPv4 clients will use, not a private or loopback address.'
        ;;
      *) warn 'Choose 1 or 2.' ;;
    esac
  done
}

setup_port_free() {
  local sockets published
  sockets=$(ss -Hltn "sport = :$1") || fail 'Could not inspect TCP ports with ss.'
  [[ -z "$sockets" ]] || return 1
  # With the Docker userland proxy off, a published port need not have a socket.
  published=$(docker ps --format '{{.Ports}}') || fail 'Could not inspect Docker port publications.'
  awk -v port="$1" '
    {
      n = split($0, entries, /, */)
      for (i = 1; i <= n; i++) {
        if (entries[i] !~ /->.*\/tcp$/) continue
        split(entries[i], mapping, "->")
        sub(/^.*:/, "", mapping[1])
        count = split(mapping[1], range, "-")
        if (port >= range[1]+0 && port <= range[count]+0) occupied = 1
      }
    }
    END { exit occupied }
  ' <<< "$published"
}

check_guided_port() {
  setup_port_free "$GUIDED_PORT" || \
    fail "TCP $GUIDED_PORT became occupied. NoQuitLingo did not change the listener; inspect with noquitlingo status before retrying."
}

pick_guided_port() {
  local attempt
  for ((attempt=0; attempt<48; attempt++)); do
    GUIDED_PORT=$((20000 + RANDOM % 10000))
    setup_port_free "$GUIDED_PORT" && return
  done
  fail 'Could not find a free TCP port. No existing listener was changed.'
}

prompt_guided_https_port() {
  while :; do
    setup_read 'HTTPS port (press Enter for a random free port): '
    if [[ -z "$SETUP_ANSWER" ]]; then
      GUIDED_PORT=''
      return
    fi
    if [[ ! "$SETUP_ANSWER" =~ ^[1-9][0-9]{0,4}$ ]] || (( SETUP_ANSWER > 65535 )); then
      warn 'Enter a TCP port from 1 to 65535.'
    elif [[ "$GUIDED_MODE" == automatic && "$SETUP_ANSWER" == 80 ]]; then
      warn 'TCP 80 must remain available for automatic certificate validation. Choose a different HTTPS port.'
    elif ! setup_port_free "$SETUP_ANSWER"; then
      warn "TCP $SETUP_ANSWER is already in use. Choose a different HTTPS port."
    else
      GUIDED_PORT=$SETUP_ANSWER
      return
    fi
  done
}

guided_certificate_matches() {
  local host=$1 cert=$2 key=$3 leaf accepted
  local -a check=(-verify_hostname "$host")
  if public_ipv4 "$host"; then check=(-verify_ip "$host"); fi
  [[ -f "$cert" && -f "$key" ]] || return 1
  # Browser/OS hostname verification requires SAN, not a legacy CN-only certificate.
  leaf=$(openssl x509 -in "$cert" -noout -ext subjectAltName 2>/dev/null) || return 1
  if public_ipv4 "$host"; then [[ "$leaf" == *'IP Address:'* ]] || return 1
  else [[ "$leaf" == *'DNS:'* ]] || return 1; fi
  openssl verify -purpose sslserver "${check[@]}" -untrusted "$cert" "$cert" >/dev/null 2>&1 || return 1
  leaf=$(openssl x509 -in "$cert" -noout -pubkey 2>/dev/null) || return 1
  accepted=$(openssl pkey -in "$key" -passin pass: -pubout 2>/dev/null) || return 1
  [[ -n "$leaf" && "$leaf" == "$accepted" ]]
}

publish_guided_certificate() {
  local host=$1 cert=$2 key=$3 bundle previous next
  mkdir -p -- "$GUIDED_CERTS" && chmod 0700 "$GUIDED_ROOT" "$GUIDED_CERTS" \
    || fail 'Could not prepare private certificate storage.'
  # Validate a private snapshot; inputs may be externally renewed symlinks.
  bundle=$(mktemp -d "$GUIDED_CERTS/bundle.XXXXXXXX") || fail 'Could not stage a certificate.'
  if ! (umask 077; cp -- "$cert" "$bundle/fullchain.pem" && cp -- "$key" "$bundle/privkey.pem") ||
     ! guided_certificate_matches "$host" "$bundle/fullchain.pem" "$bundle/privkey.pem"; then
    rm -rf -- "$bundle"
    warn 'The certificate must be trusted for the chosen address and match the readable, unencrypted key.'
    return 1
  fi
  if cmp -s -- "$bundle/fullchain.pem" "$GUIDED_CERTS/current/fullchain.pem" &&
     cmp -s -- "$bundle/privkey.pem" "$GUIDED_CERTS/current/privkey.pem"; then
    rm -rf -- "$bundle"
    return
  fi
  previous=$(readlink -- "$GUIDED_CERTS/current" || true)
  next="$GUIDED_CERTS/.next-$$"
  ln -s -- "${bundle##*/}" "$next" && mv -Tf -- "$next" "$GUIDED_CERTS/current" \
    || fail 'Could not select the validated certificate.'
  if [[ "$previous" =~ ^bundle\.[A-Za-z0-9]{8}$ ]]; then rm -rf -- "$GUIDED_CERTS/$previous"; fi
}

safe_certbot_defaults() {
  [[ ! -e "$1" && ! -L "$1" ]] || awk '
    /^[[:space:]]*($|[#;])/ { next }
    /^[[:space:]]*max-log-backups[[:space:]]*=[[:space:]]*[0-9]+[[:space:]]*$/ { next }
    { exit 1 }
  ' "$1"
}

guided_certbot() {
  local host=$1
  shift
  # An explicit --config does not stop Certbot from also reading its global
  # cli.ini. Never let that file select plugins, server options or service hooks.
  safe_certbot_defaults /etc/letsencrypt/cli.ini || {
    warn 'Global Certbot settings are active in /etc/letsencrypt/cli.ini. Use your existing certificate or HTTPS proxy; NoQuitLingo did not change this file.'
    return 1
  }
  local root="$GUIDED_ROOT/acme/$host"
  (umask 077; mkdir -p -- "$root") || fail 'Could not prepare isolated Certbot state.'
  XDG_CONFIG_HOME="$root/xdg" timeout --kill-after=15s 5m certbot --config-dir "$root/config" \
    --work-dir "$root/work" --logs-dir "$root/logs" --no-directory-hooks --non-interactive \
    --pre-hook /bin/true --post-hook /bin/true --deploy-hook /bin/true "$@"
}

use_automatic_certificate() {
  local host=$1 root="$GUIDED_ROOT/acme/$1" version
  local -a method=() identity=(-d "$host")
  if ! command -v certbot >/dev/null || ! command -v timeout >/dev/null; then
    warn 'Automatic HTTPS needs Certbot and timeout installed. NoQuitLingo does not install system packages.'
    return 1
  fi
  if ! command -v pgrep >/dev/null || ! { pgrep -x cron >/dev/null || pgrep -x crond >/dev/null; }; then
    warn 'Automatic HTTPS needs a running host cron service for renewal. NoQuitLingo does not start it.'
    return 1
  fi
  if public_ipv4 "$host"; then
    version=$(certbot --version 2>/dev/null) || version=''
    if [[ ! "$version" =~ ^certbot[[:space:]]+([0-9]+\.[0-9]+\.[0-9]+) ]] ||
       [[ "$(printf '%s\n' 5.4.0 "${BASH_REMATCH[1]}" | sort -V | head -n1)" != 5.4.0 ]]; then
      warn 'Automatic public IP certificates need Certbot 5.4 or newer.'
      return 1
    fi
    identity=(--ip-address "$host" --required-profile shortlived)
  fi
  if setup_port_free 80; then
    method=(--standalone --preferred-challenges http)
    echo 'Public TCP 80 must reach this server for validation and renewal. NoQuitLingo uses it temporarily, only to serve the certificate challenge.' >&2
  else
    (umask 022; mkdir -p -- "$GUIDED_WEBROOT/.well-known/acme-challenge") || fail 'Could not prepare the challenge webroot.'
    printf 'TCP 80 is in use. NoQuitLingo will not stop or edit that service.\n' >&2
    printf 'To continue automatically, have it serve /.well-known/acme-challenge/ from %s. This route must also work for renewal.\n' "$GUIDED_WEBROOT" >&2
    setup_read 'Is that route configured? [y/N]: '
    [[ "${SETUP_ANSWER,,}" == y ]] || return 1
    method=(--webroot --webroot-path "$GUIDED_WEBROOT")
  fi
  setup_read 'Email for Let’s Encrypt: '
  [[ "$SETUP_ANSWER" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || { warn 'Enter a valid contact email.'; return 1; }
  local email=$SETUP_ANSWER
  setup_read 'Agree to the Let’s Encrypt terms (https://letsencrypt.org/repository/)? [y/N]: '
  [[ "${SETUP_ANSWER,,}" == y ]] || return 1
  if [[ "${method[0]}" == --standalone ]] && ! setup_port_free 80; then
    warn 'TCP 80 became occupied. Retry to set up a webroot route or choose another HTTPS option.'
    return 1
  fi
  if ! guided_certbot "$host" certonly --server https://acme-v02.api.letsencrypt.org/directory \
      --cert-name "$GUIDED_CERT_NAME" --keep-until-expiring --agree-tos --no-eff-email --email "$email" "${method[@]}" "${identity[@]}" >&2; then
    warn 'Could not obtain a certificate. Check DNS and the public TCP 80 validation route or choose another HTTPS option.'
    return 1
  fi
  if [[ "${method[0]}" == --standalone ]] && ! setup_port_free 80; then
    warn 'TCP 80 became occupied before the renewal rehearsal. No existing listener was changed.'
    return 1
  fi
  if ! guided_certbot "$host" renew --cert-name "$GUIDED_CERT_NAME" --dry-run --no-random-sleep-on-renew "${method[@]}" >&2; then
    warn 'The renewal rehearsal failed. Keep the HTTP-01 route available or choose another HTTPS option.'
    return 1
  fi
  # The method is supplied to renew as well, so switching from standalone to an
  # operator-configured route before the first successful setup is unambiguous.
  GUIDED_ACME_METHOD=${method[0]#--}
  publish_guided_certificate "$host" "$root/config/live/$GUIDED_CERT_NAME/fullchain.pem" "$root/config/live/$GUIDED_CERT_NAME/privkey.pem"
}

choose_guided_https() {
  local cert key engine
  while :; do
    choose_guided_host
    while :; do
      printf '\nHTTPS setup:\n  1) Get a certificate automatically (Let’s Encrypt)\n  2) Use my own certificate files\n' >&2
      if public_hostname "$GUIDED_HOST"; then printf '  3) Use my existing HTTPS reverse proxy\n' >&2; fi
      printf '  b) Choose a different address\n  q) Quit setup\n' >&2
      setup_read 'Choice: '
      case "$SETUP_ANSWER" in
        1)
          if use_automatic_certificate "$GUIDED_HOST"; then GUIDED_MODE=automatic; return; fi
          ;;
        2)
          setup_read 'Full certificate chain (file path): '; cert=$SETUP_ANSWER
          setup_read 'Private key (file path): '; key=$SETUP_ANSWER
          if publish_guided_certificate "$GUIDED_HOST" "$cert" "$key"; then GUIDED_MODE=certificate; return; fi
          ;;
        3)
          if ! public_hostname "$GUIDED_HOST"; then warn 'The guided reverse proxy option is for domains.'; continue; fi
          engine=$(docker version --format '{{.Server.Version}}') || engine=''
          # Older Docker versions can expose a loopback-published port to L2 peers.
          if [[ ! "$engine" =~ ^([0-9]+)\. ]] || (( BASH_REMATCH[1] < 28 )); then
            warn 'The private reverse proxy path requires Docker Engine 28 or newer. No daemon setting was changed.'
            continue
          fi
          GUIDED_MODE=proxy; return
          ;;
        b) break ;;
        q) fail 'Setup canceled before App installation.' ;;
        *) warn 'Choose an available HTTPS option.' ;;
      esac
    done
  done
}

choose_guided_connection() {
  local docker_endpoint
  require_command curl
  require_command openssl
  require_command ss
  require_command sha256sum
  docker_endpoint=${DOCKER_HOST:-}
  if [[ -n "${DOCKER_CONTEXT:-}" || -z "$docker_endpoint" ]]; then
    docker_endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}') || \
      fail 'Could not inspect the Docker endpoint.'
  fi
  [[ "$docker_endpoint" == unix:///* ]] || fail 'Guided setup needs Docker Engine on this host.'
  [[ "$GUIDED_CERTS" != *[\'\$,$'\r\n']* ]] || fail 'Choose a Runtime root without quotes, $, commas, or newlines.'
  choose_guided_https
  if [[ "$GUIDED_MODE" != proxy ]]; then prompt_guided_https_port; fi
}

prepare_guided_env() {
  local env_file=$1 line tls=false publish authority=$GUIDED_HOST project tls_path
  if [[ -z "$GUIDED_PORT" ]]; then pick_guided_port; fi
  if [[ "$GUIDED_MODE" == proxy ]]; then
    publish="127.0.0.1:$GUIDED_PORT:80"
  else
    tls=true
    publish="$GUIDED_PORT:443"
    if [[ "$GUIDED_PORT" != 443 ]]; then authority+=":$GUIDED_PORT"; fi
    printf '\nNoQuitLingo will listen on TCP %s. Existing services on other ports will not be changed.\n' "$GUIDED_PORT" >&2
    echo 'If needed, allow or forward this TCP port in your network settings.' >&2
  fi
  project=$(openssl rand -hex 8) || fail 'Could not create a unique Docker Compose project name.'
  tls_path=$(absolute_path "$GUIDED_CERTS")
  (
    umask 077
    while IFS= read -r line || [[ -n "$line" ]]; do
      case "$line" in
        COMPOSE_PROJECT_NAME=*) line="COMPOSE_PROJECT_NAME=noquitlingo-$project" ;;
        USE_HTTPS=*) line="USE_HTTPS=$tls" ;;
        HTTPS_PORT=*) line="HTTPS_PORT=$GUIDED_PORT" ;;
        HTTPS_SERVER_NAME=*) line="HTTPS_SERVER_NAME=$GUIDED_HOST" ;;
        TLS_CERTS_PATH=*) line="TLS_CERTS_PATH='$tls_path'" ;;
        TLS_CERTIFICATE_FILE=*) line='TLS_CERTIFICATE_FILE=current/fullchain.pem' ;;
        TLS_PRIVATE_KEY_FILE=*) line='TLS_PRIVATE_KEY_FILE=current/privkey.pem' ;;
        CORS_ALLOWED_ORIGINS=*|WS_ALLOWED_ORIGINS=*) line="${line%%=*}='[\"https://$authority\"]'" ;;
      esac
      printf '%s\n' "$line"
    done < "$env_file"
    printf 'NOQUITLINGO_GUIDED_MODE=%s\nNOQUITLINGO_GUIDED_AUTHORITY=%s\nNOQUITLINGO_GUIDED_PUBLISH=%s\n' "$GUIDED_MODE" "$authority" "$publish"
    printf 'NOQUITLINGO_GUIDED_ACME_METHOD=%s\n' "${GUIDED_ACME_METHOD:-}"
  ) > "$env_file.guided" || fail 'Could not write the guided configuration.'
  mv -f -- "$env_file.guided" "$env_file"
}

sha256_file() {
  local result
  result=$(sha256sum < "$1") || return
  printf '%s\n' "${result%% *}"
}

record_guided_digest() {
  local file=$1 digest=$2 temp
  (umask 077; mkdir -p -- "$GUIDED_ROOT") || return
  temp=$(mktemp "$GUIDED_ROOT/.digest.XXXXXXXX") || return
  printf '%s\n' "$digest" > "$temp" && mv -Tf -- "$temp" "$file"
}

save_guided_pending() {
  local hash
  if [[ "$GUIDED_MODE" != proxy ]]; then
    hash=$(sha256_file "$GUIDED_CERTS/current/fullchain.pem")
    record_guided_digest "$GUIDED_ROOT/loaded-cert.sha256" "$hash"
  fi
  hash=$(sha256_file "$USER_ENV")
  record_guided_digest "$GUIDED_INSTALL_STATE" "$hash"
}

install_guided_renewal_job() {
  local project root cron_file temp
  [[ "$(env_value "$USER_ENV" NOQUITLINGO_GUIDED_MODE)" == automatic ]] || return 0
  project=$(env_value "$USER_ENV" COMPOSE_PROJECT_NAME) || fail 'Missing Compose project for TLS renewal.'
  [[ "$project" =~ ^noquitlingo-[a-f0-9]{16}$ && "$NOQUITLINGO_ROOT$NOQUITLINGO_BIN_PATH" != *[%$'\r\n']* ]] || fail 'Invalid renewal schedule paths.'
  root=${NOQUITLINGO_CRON_ROOT:-/etc/cron.d}
  mkdir -p -- "$root"
  cron_file="$root/$project-tls"
  temp=$(mktemp "$root/.noquitlingo-tls.XXXXXXXX")
  {
    printf 'SHELL=/bin/bash\nPATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin\n'
    printf '23 */6 * * * root NOQUITLINGO_ROOT=%q %q renew-tls\n' "$NOQUITLINGO_ROOT" "$NOQUITLINGO_BIN_PATH"
  } > "$temp"
  chmod 0644 "$temp"
  if cmp -s -- "$temp" "$cron_file"; then rm -f -- "$temp"; else mv -Tf -- "$temp" "$cron_file"; fi
}

setup_instance_header() {
  awk '/^\r?$/ { exit } tolower($0) ~ /^x-noquitlingo-instance:/ {
    sub(/^[^:]+:[[:blank:]]*/, ""); sub(/[[:space:]]+$/, ""); print
  }'
}

setup_ready_body() {
  awk 'body { print } /^\r?$/ { body=1 }' | \
    grep -E '^\{.*"status"[[:space:]]*:[[:space:]]*"ready".*"db_connected"[[:space:]]*:[[:space:]]*true[[:space:]]*\}$' >/dev/null
}

verify_guided_address() {
  local release=$1 authority=$2 local_health instance response code result
  local_health=$(compose_for "$release" exec -T app curl --disable -fsS --max-time 5 \
    --include http://127.0.0.1:8000/readyz) || { warn 'Could not read the local App identity.'; return 1; }
  instance=$(setup_instance_header <<< "$local_health")
  if [[ ! "$instance" =~ ^[A-Za-z0-9_-]+$ ]] || ! setup_ready_body <<< "$local_health"; then
    warn 'The local App did not report a healthy instance. Check noquitlingo status and logs.'
    return 1
  fi
  # A server-side probe is not proof that an outside client can reach the host.
  # Do not follow redirects, skip TLS verification, or print arbitrary upstream content.
  if response=$(curl --disable --noproxy '*' --proto '=https' --silent --connect-timeout 4 --max-time 8 \
    --max-filesize 32768 --include --write-out '\n%{http_code}' "https://$authority/health"); then
    code=${response##*$'\n'}
  else
    result=$?
    case "$result" in
      6) warn "Could not resolve $authority. Check the hostname and its DNS records." ;;
      7) warn "Could not connect to https://$authority from this server. Check the published TCP port, routing, and inbound rules." ;;
      28) warn "The check for https://$authority timed out from this server. Check DNS and whether this network can reach the public address." ;;
      35|51|60) warn "Trusted HTTPS failed for $authority. Check the certificate name, expiry and full chain." ;;
      *) warn "HTTPS check for $authority failed (curl exit $result)." ;;
    esac
    return 1
  fi
  if [[ "$code" != 200 ]]; then
    warn "https://$authority/health returned HTTP $code. Check the published address or proxy destination."
    return 1
  fi
  # Ignore response headers when checking readiness. Never accept a proxy's
  # generic 200/HTML page or merely a similar-looking status header.
  if [[ "$(setup_instance_header <<< "$response")" != "$instance" ]] ||
     ! setup_ready_body <<< "${response%$'\n'*}"; then
    warn "https://$authority/health did not return this NoQuitLingo instance's healthy response. Check the destination and preserve its response headers."
    return 1
  fi
}

finish_guided_connection() {
  local release=$1 mode authority publish
  require_command curl
  mode=$(env_value "$USER_ENV" NOQUITLINGO_GUIDED_MODE) || fail 'Missing saved HTTPS setup.'
  authority=$(env_value "$USER_ENV" NOQUITLINGO_GUIDED_AUTHORITY) || fail 'Missing saved public address.'
  publish=$(env_value "$USER_ENV" NOQUITLINGO_GUIDED_PUBLISH) || fail 'Missing saved port mapping.'
  install_guided_renewal_job
  if [[ "$mode" == proxy ]]; then
    printf '\nRoute this hostname in your existing host HTTPS proxy (NoQuitLingo will not edit or reload it):\n  https://%s -> http://%s\n' "$authority" "${publish%:80}" >&2
    echo 'Forward all paths and WebSocket upgrades to this destination.' >&2
  fi
  while ! verify_guided_address "$release" "$authority"; do
    echo 'NoQuitLingo is installed locally. Connection setup is pending; no App or database reinstall is needed.' >&2
    printf 'Address to check after fixing the route: https://%s\n' "$authority" >&2
    if [[ ! -t 0 || ! -t 1 ]]; then exit 4; fi
    printf 'Retry the connection check? [y/N]: ' >&2
    if ! IFS= read -r SETUP_ANSWER || [[ "${SETUP_ANSWER,,}" != y ]]; then
      echo 'Run sudo noquitlingo install again to resume this check.' >&2
      exit 4
    fi
  done
  rm -- "$GUIDED_INSTALL_STATE"
  printf '\nServer address: https://%s\n' "$authority"
  echo 'Trusted HTTPS and NoQuitLingo health verified from this host. Check access from your client network.'
  echo 'Paste this address into NoQuitLingo on desktop, Android, or iPhone.'
}

resume_guided_connection() {
  local release actual
  [[ -f "$GUIDED_INSTALL_STATE" && ! -L "$GUIDED_INSTALL_STATE" ]] || fail 'Invalid pending connection state.'
  actual=$(sha256_file "$USER_ENV") || fail 'Could not read the saved configuration.'
  [[ "$(< "$GUIDED_INSTALL_STATE")" == "$actual" ]] || \
    fail 'Saved configuration changed. Refusing to resume against different inputs.'
  release=$(current_release) || fail 'Pending connection setup has no selected App Release.'
  validate_release_path "$release"
  [[ ! -e "$MAINTENANCE_ROOT/enabled" && ! -e "$RECOVERY_INCOMPLETE" ]] || fail 'Finish maintenance or recovery before verifying the connection.'
  prepare_common_tools
  echo 'Resuming the connection check without reinstalling NoQuitLingo.'
  finish_guided_connection "$release"
}

cmd_renew_tls() {
  local host mode root hash loaded=''
  local -a options
  host=$(env_value "$USER_ENV" HTTPS_SERVER_NAME) || fail 'No guided HTTPS setup is configured.'
  public_hostname "$host" || public_ipv4 "$host" || fail 'Invalid saved HTTPS address.'
  mode=$(env_value "$USER_ENV" NOQUITLINGO_GUIDED_MODE) || fail 'No guided HTTPS setup is configured.'
  current_release >/dev/null || fail 'No current Release is selected.'
  require_command openssl
  require_command sha256sum
  case "$mode" in
    automatic)
      [[ $# -eq 0 ]] || fail 'Automatic renewal accepts no certificate paths.'
      root="$GUIDED_ROOT/acme/$host/config/live/$GUIDED_CERT_NAME"
      case "$(env_value "$USER_ENV" NOQUITLINGO_GUIDED_ACME_METHOD)" in
        standalone)
          require_command ss
          setup_port_free 80 || fail 'TCP 80 is occupied; restore the saved HTTP-01 route without stopping other services.'
          options=(--standalone --preferred-challenges http)
          ;;
        webroot) options=(--webroot --webroot-path "$GUIDED_WEBROOT") ;;
        *) fail 'Unknown saved certificate validation method.' ;;
      esac
      guided_certbot "$host" renew --cert-name "$GUIDED_CERT_NAME" --no-random-sleep-on-renew "${options[@]}" || \
        fail 'Automatic renewal failed. Check the TCP 80 validation route; NoQuitLingo did not stop or reconfigure any service.'
      publish_guided_certificate "$host" "$root/fullchain.pem" "$root/privkey.pem" || return
      ;;
    certificate)
      [[ $# -eq 2 ]] || fail 'Usage: sudo noquitlingo renew-tls <fullchain.pem> <privkey.pem>'
      publish_guided_certificate "$host" "$1" "$2" || return
      ;;
    *) fail 'The existing HTTPS proxy owns certificate renewal.' ;;
  esac
  hash=$(sha256_file "$GUIDED_CERTS/current/fullchain.pem")
  if [[ -f "$GUIDED_ROOT/loaded-cert.sha256" ]]; then loaded=$(< "$GUIDED_ROOT/loaded-cert.sha256"); fi
  if [[ "$loaded" != "$hash" ]]; then
    # The caller already holds the lifecycle lock. A failed reload leaves the
    # digest untouched so the next scheduled check can retry the reload.
    cmd_reload_tls
    record_guided_digest "$GUIDED_ROOT/loaded-cert.sha256" "$hash"
  fi
}
