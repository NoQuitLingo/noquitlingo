# Run by scripts/deploy_website.py on the selected Linux host, under sh -eu.
landing=$1
revision=$2
port=$3
domain=$4
release=releases/$revision
homepage=$release/index.html

fail() { printf '%s\n' "$*" >&2; exit 1; }

fetch() {
    # The origin may use a private certificate. This probe only uses loopback,
    # not a proxy, redirects, or the public TLS connection.
    http_status=$(curl -q -ksS --noproxy '*' --max-time 10 \
        --resolve "$domain:$port:127.0.0.1" --dump-header "$work/headers" --output "$work/body" \
        --write-out '%{http_code}' "https://$domain:$port$1")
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
[ ! -L "$landing" ] && cd -- "$landing" \
    || fail 'Set up the landing directory on the selected host. See deploy/landing/README.md.'
# Serialize the switch, verification and any restoration without needing a
# lock file writable by both the App operator and the site-only login.
exec 8<.
flock -n 8 || fail 'Could not lock the landing directory for activation (is another activation running?).'
[ ! -L releases ] && [ ! -L "$release" ] || fail 'Website release directories may not be symlinks.'
[ -s "$homepage" ] || fail 'The requested website release is missing index.html.'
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
fetch / && [ "$http_status" = 200 ] && cmp -s -- "$homepage" "$work/body" \
    || fail 'Origin did not serve the selected homepage. Check the gateway setup in deploy/landing/README.md.'
if [ -f "$release/study-tools.js" ]; then
    grep -iq "^Content-Security-Policy:.*; script-src 'self'; media-src blob:[[:space:]]*$" "$work/headers" \
        || fail 'The website Gateway does not allow personal-study scripts and local audio. Render and install the updated website virtual host.'
    fetch /study-tools.js && [ "$http_status" = 200 ] \
        && cmp -s -- "$release/study-tools.js" "$work/body" \
        && grep -Eiq '^Content-Type:[[:space:]]*(application|text)/javascript([;[:space:]]|$)' "$work/headers" \
        || fail 'Origin did not serve the personal-study script as JavaScript.'
fi
fetch /api && [ "$http_status" = 404 ] || fail 'Expected HTTP 404 at /api on the website origin.'
