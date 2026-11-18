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

if [ -f /var/run/lumoralingo-deployment/upstream.conf ]; then
    ln -sf /var/run/lumoralingo-deployment/upstream.conf /etc/nginx/runtime/upstream.conf
else
    printf 'upstream lumora_backend { server app:8000; }\n' > /etc/nginx/runtime/upstream.conf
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
