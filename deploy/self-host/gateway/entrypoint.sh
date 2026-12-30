#!/bin/sh
set -eu

fail() {
    echo "Error: $*" >&2
    exit 1
}

validate_relative_tls_path() {
    value=$1
    printf '%s\n' "$value" | grep -Eq '^[A-Za-z0-9._/-]+$' \
        || fail "TLS file paths may contain only letters, digits, dot, underscore, slash, and dash."
    case "$value" in
        /*|..|../*|*/..|*/../*)
            fail "TLS file paths must stay inside /etc/lumoralingo/tls."
            ;;
    esac
}

mkdir -p /var/cache/nginx/podcast /etc/nginx/runtime
chown -R nginx:nginx /var/cache/nginx

write_surface() {
    origin=$1 surface=$2
    case "$origin" in
        https://*) default_port=443 ;;
        http://*) [ "$surface" = website ] || fail "The native origin requires HTTPS."; default_port=80 ;;
        *) fail "Use a complete HTTP(S) origin for $surface." ;;
    esac
    authority=${origin#*://}
    authority=${authority%/}
    host=${authority%%:*}
    case "$host" in
        ''|*[!A-Za-z0-9.-]*) fail "Invalid hostname for $surface." ;;
    esac
    case "$authority" in
        "$host"|"$host:$default_port")
            printf '    "%s|%s" %s;\n    "%s|%s:%s" %s;\n' \
                "$host" "$host" "$surface" "$host" "$host" "$default_port" "$surface"
            ;;
        *)
            port=${authority#*:}
            case "$port" in ''|*[!0-9]*|0*) fail "Invalid port for $surface." ;; esac
            [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || fail "Invalid port for $surface."
            printf '    "%s|%s" %s;\n' "$host" "$authority" "$surface"
            ;;
    esac
}

{
    printf 'map "$host|$http_host" $noquitlingo_surface {\n'
    if [ -n "${AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN:-}" ]; then
        printf '    default unknown;\n    "gateway|gateway" probe;\n    "127.0.0.1|127.0.0.1" local;\n'
        write_surface "$AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN" native
        if [ -n "${AUTH_SOCIAL_PUBLIC_ORIGIN:-}" ]; then write_surface "$AUTH_SOCIAL_PUBLIC_ORIGIN" website; fi
    else
        printf '    default legacy;\n'
    fi
    printf '}\n'
} > /etc/nginx/runtime/native-api.conf

if [ -d /var/run/lumoralingo-deployment ]; then
    # The managed route is atomically replaced on cutover. Never snapshot it or
    # fall back to a retired app when the routing mount is incomplete.
    [ -f /var/run/lumoralingo-deployment/upstream.conf ] || fail "Missing managed Gateway upstream."
    ln -sf /var/run/lumoralingo-deployment/upstream.conf /etc/nginx/runtime/upstream.conf
else
    # Standalone Compose has no routing mount.
    printf 'upstream lumora_backend { zone lumora_app 1m; resolver 127.0.0.11 valid=2s ipv6=off; resolver_timeout 2s; server app:8000 resolve; }\n' > /etc/nginx/runtime/upstream.conf
fi

runtime_config=/etc/nginx/runtime/servers.conf
temporary_config="${runtime_config}.tmp.$$"
trap 'rm -f "$temporary_config"' EXIT HUP INT TERM

case "${USE_HTTPS:-false}" in
    true|TRUE|True)
        server_name=${HTTPS_SERVER_NAME:-}
        printf '%s\n' "$server_name" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9.-]*$' \
            || fail "HTTPS_SERVER_NAME must be one DNS hostname or IPv4 address."

        https_port=${HTTPS_PORT:-443}
        case "$https_port" in
            ''|*[!0-9]*) fail "HTTPS_PORT must be an integer from 1 to 65535." ;;
        esac
        if [ "${#https_port}" -gt 5 ]; then
            fail "HTTPS_PORT must be an integer from 1 to 65535."
        fi
        if [ "$https_port" -lt 1 ] || [ "$https_port" -gt 65535 ]; then
            fail "HTTPS_PORT must be an integer from 1 to 65535."
        fi

        certificate_file=${TLS_CERTIFICATE_FILE:-fullchain.pem}
        private_key_file=${TLS_PRIVATE_KEY_FILE:-privkey.pem}
        validate_relative_tls_path "$certificate_file"
        validate_relative_tls_path "$private_key_file"

        certificate_path="/etc/lumoralingo/tls/${certificate_file}"
        private_key_path="/etc/lumoralingo/tls/${private_key_file}"
        [ -r "$certificate_path" ] \
            || fail "TLS certificate is not readable: $certificate_path"
        [ -r "$private_key_path" ] \
            || fail "TLS private key is not readable: $private_key_path"

        if [ "$https_port" = "443" ]; then
            redirect_port_suffix=
        else
            redirect_port_suffix=":${https_port}"
        fi

        sed \
            -e "s|__HTTPS_SERVER_NAME__|${server_name}|g" \
            -e "s|__HTTPS_REDIRECT_PORT_SUFFIX__|${redirect_port_suffix}|g" \
            -e "s|__TLS_CERTIFICATE_PATH__|${certificate_path}|g" \
            -e "s|__TLS_PRIVATE_KEY_PATH__|${private_key_path}|g" \
            /etc/nginx/templates/servers-https.conf.template \
            > "$temporary_config"
        ;;
    false|FALSE|False|'')
        cp /etc/nginx/templates/servers-http.conf "$temporary_config"
        ;;
    *)
        fail "USE_HTTPS must be true or false."
        ;;
esac

mv "$temporary_config" "$runtime_config"
trap - EXIT HUP INT TERM

nginx -t
exec nginx -g 'daemon off;'
