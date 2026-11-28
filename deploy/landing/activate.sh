# Run by scripts/deploy_website.py on the selected Linux host, under sh -eu.
landing=$1
revision=$2
port=$3
release=releases/$revision

fail() { printf '%s\n' "$*" >&2; exit 1; }

fetch() {
    # The origin may use a private certificate. This probe only uses loopback,
    # not a proxy, redirects, or the public TLS connection.
    http_status=$(curl -q -ksS --noproxy '*' --max-time 10 \
        --resolve "lumoralingo.com:$port:127.0.0.1" --output "$work/body" \
        --write-out '%{http_code}' "https://lumoralingo.com:$port$1")
}

verify_file() {
    fetch "$1" && [ "$http_status" = 200 ] && cmp -s -- "$2" "$work/body" \
        || fail "Origin did not serve the selected release at $1. Check the gateway setup in deploy/landing/README.md."
}

finish() {
    status=$?
    trap - EXIT
    trap '' HUP INT TERM
    if [ "$status" -ne 0 ]; then
        if [ "$switched" = yes ]; then
            if [ -n "$previous" ]; then
                mv -Tf -- "$work/previous" current \
                    || printf 'Could not restore current to %s.\n' "$previous" >&2
            else
                rm -f -- current || printf 'Could not remove the unverified current link.\n' >&2
            fi
        fi
        printf 'Website activation failed; release %s was retained.\n' "$revision" >&2
    fi
    rm -rf -- "$work" || :
    exit "$status"
}

command -v curl >/dev/null || fail 'curl is required on the website host.'
[ ! -L "$landing" ] || fail 'Landing directory may not be a symlink.'
cd -- "$landing"
# Serialize the switch, verification and any restoration without needing a
# lock file writable by both the App operator and the site-only login.
exec 8<.
flock -n 8 || fail 'Could not lock the landing directory for activation (is another activation running?).'
[ ! -L releases ] && [ ! -L "$release" ] && [ -s "$release/index.html" ] \
    || fail 'The requested website release is missing or incomplete.'
previous=
if [ -L current ]; then
    previous=$(readlink -- current)
    printf '%s\n' "$previous" | grep -Eq '^releases/[a-f0-9]{40}$' && [ "${#previous}" = 49 ] \
        || fail 'current does not point to a managed website release.'
elif [ -e current ]; then
    fail 'current exists and is not a symlink.'
fi
umask 077
work=$(mktemp -d .switch.XXXXXXXX)
switched=no
trap finish EXIT
trap 'exit 1' HUP INT TERM
if [ "$previous" != "$release" ]; then
    [ -z "$previous" ] || ln -s -- "$previous" "$work/previous"
    ln -s -- "$release" "$work/current"
    switched=yes
    mv -Tf -- "$work/current" current
fi
verify_file / "$release/index.html"
if [ -f "$release/ar-SA/index.html" ]; then
    verify_file /ar-SA/index.html "$release/ar-SA/index.html"
fi
terms="$release/terms/index.html"
privacy="$release/privacy/index.html"
# Old retained releases can predate the legal pages; a partial pair cannot publish.
if [ -e "$terms" ] || [ -e "$privacy" ]; then
    [ -s "$terms" ] && [ -s "$privacy" ] || fail 'Website release has an incomplete legal page pair.'
    verify_file /terms "$terms"
    verify_file /privacy "$privacy"
fi
fetch /api && [ "$http_status" = 404 ] || fail 'Expected HTTP 404 at /api on the website origin.'
